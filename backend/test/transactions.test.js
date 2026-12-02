import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.JWT_SECRET ??= 'test-secret';

// Fake DB: users, one rate (CAR = 50), and one transaction whose status the test sets.
const users = { 1: { id: 1, username: 'sup', role: 'supervisor' }, 2: { id: 2, username: 'op', role: 'operator' } };
let txn;
const audits = [];
mock.module('../src/config/db.js', {
  namedExports: {
    query: async (sql, params = []) => {
      if (sql.includes('FROM users')) return { rows: users[params[0]] ? [users[params[0]]] : [] };
      if (sql.includes('FROM rate_cards')) return { rows: params[1] === 'CAR' ? [{ fee: '50.00' }] : [] };
      return { rows: [] };
    },
    getClient: async () => ({
      release() {},
      query: async (sql, params = []) => {
        if (sql.startsWith('SELECT * FROM transactions')) return { rows: txn && txn.id == params[0] ? [{ ...txn }] : [] };
        if (sql.startsWith('UPDATE transactions')) {
          txn = { ...txn, status: params[1] };
          return { rows: [{ ...txn }] };
        }
        if (sql.includes('INSERT INTO audit_log')) audits.push(params);
        return { rows: [] };
      },
    }),
  },
});
mock.module('../src/sockets/lane.js', { namedExports: { emitLaneEvent() {}, initSocket() {}, getIO() {} } });

const { generateToken } = await import('../src/middleware/auth.js');
const { calculateFee } = await import('../src/services/fee.js');
const { default: transactionRoutes } = await import('../src/routes/transactions.js');
const { default: rateRoutes } = await import('../src/routes/rates.js');

const app = express();
app.use(express.json());
app.use('/api/transactions', transactionRoutes);
app.use('/api/rates', rateRoutes);
const server = app.listen(0);
const base = `http://localhost:${server.address().port}/api`;

const send = (method, path, body, user) =>
  fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(user && { Authorization: `Bearer ${generateToken(user)}` }) },
    body: JSON.stringify(body),
  });
const transition = (status, user = users[2]) => send('PATCH', '/transactions/7/transition', { status }, user);

test('calculateFee returns the rate card fee as a number', async () => {
  assert.equal(await calculateFee(1, 'CAR'), 50);
});

test('calculateFee throws when no rate card exists', async () => {
  await assert.rejects(calculateFee(1, 'SPACESHIP'), /No rate card/);
});

test('happy path walks INITIATED to SETTLED and audits each step', async () => {
  txn = { id: 7, lane_id: 1, status: 'INITIATED' };
  audits.length = 0;
  for (const s of ['VALIDATED', 'AUTHORIZED', 'COMPLETED', 'SETTLED']) {
    const res = await transition(s);
    assert.equal(res.status, 200, s);
    assert.equal((await res.json()).status, s);
  }
  assert.equal(audits.length, 4);
});

test('skipping a state is rejected', async () => {
  txn = { id: 7, lane_id: 1, status: 'INITIATED' };
  const res = await transition('SETTLED');
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Invalid transition from INITIATED to SETTLED/);
});

test('terminal states cannot change', async () => {
  for (const status of ['SETTLED', 'VOIDED']) {
    txn = { id: 7, lane_id: 1, status };
    assert.equal((await transition('VALIDATED')).status, 400, status);
  }
});

test('only a supervisor can settle or void an EXCEPTION', async () => {
  txn = { id: 7, lane_id: 1, status: 'EXCEPTION' };
  const res = await transition('SETTLED');
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /supervisor/);
  assert.equal((await transition('SETTLED', users[1])).status, 200);
  txn = { id: 7, lane_id: 1, status: 'EXCEPTION' };
  assert.equal((await transition('VOIDED', users[1])).status, 200);
});

test('transition needs a token and a status', async () => {
  assert.equal((await send('PATCH', '/transactions/7/transition', { status: 'VALIDATED' })).status, 401);
  assert.equal((await send('PATCH', '/transactions/7/transition', {}, users[2])).status, 400);
});

test('operator cannot create rates', async () => {
  const res = await send('POST', '/rates', { plazaId: 1, vehicleClass: 'CAR', fee: 60 }, users[2]);
  assert.equal(res.status, 403);
});

test.after(() => server.close());
