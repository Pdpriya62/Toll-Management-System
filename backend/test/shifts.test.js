import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.JWT_SECRET ??= 'test-secret';

// Fake DB: shifts held in memory; system cash for any shift is 100, QR is 40.
const users = { 1: { id: 1, username: 'sup', role: 'supervisor' }, 2: { id: 2, username: 'op', role: 'operator' }, 3: { id: 3, username: 'op2', role: 'operator' } };
const shifts = {};
let nextId = 1;
const audits = [];
mock.module('../src/config/db.js', {
  namedExports: {
    query: async (sql, params = []) => {
      if (sql.includes('FROM users')) return { rows: users[params[0]] ? [users[params[0]]] : [] };
      if (sql.includes('FROM shifts')) return { rows: Object.values(shifts).filter((s) => s.operator_id === params[0] && s.status === 'open') };
      return { rows: [] };
    },
    getClient: async () => ({
      release() {},
      query: async (sql, params = []) => {
        if (sql.startsWith('INSERT INTO shifts')) {
          if (Object.values(shifts).some((s) => s.operator_id === params[0] && s.status === 'open')) {
            throw Object.assign(new Error('duplicate'), { code: '23505' });
          }
          const s = { id: nextId++, operator_id: params[0], lane_id: params[1], status: 'open' };
          shifts[s.id] = s;
          return { rows: [{ ...s }] };
        }
        if (sql.startsWith('SELECT * FROM shifts')) return { rows: shifts[params[0]] ? [{ ...shifts[params[0]] }] : [] };
        if (sql.startsWith('UPDATE shifts')) {
          Object.assign(shifts[params[0]], { declared_cash: String(params[1]), declared_qr: String(params[2]), system_cash: '100.00', system_qr: '40.00', status: 'closed' });
          return { rows: [{ ...shifts[params[0]] }] };
        }
        if (sql.includes('INSERT INTO audit_log')) audits.push(params);
        return { rows: [] };
      },
    }),
  },
});

const { generateToken } = await import('../src/middleware/auth.js');
const { default: shiftRoutes } = await import('../src/routes/shifts.js');

const app = express();
app.use(express.json());
app.use('/api/shifts', shiftRoutes);
const server = app.listen(0);
const base = `http://localhost:${server.address().port}/api/shifts`;

const post = (path, body, user) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateToken(user)}` },
    body: JSON.stringify(body),
  });

test('operator opens a shift once; a second open is 409', async () => {
  const res = await post('/open', { laneId: 1 }, users[2]);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).status, 'open');
  assert.equal((await post('/open', { laneId: 1 }, users[2])).status, 409);
});

test('supervisor cannot open a shift; laneId required', async () => {
  assert.equal((await post('/open', { laneId: 1 }, users[1])).status, 403);
  assert.equal((await post('/open', {}, users[3])).status, 400);
});

test('current shift is returned', async () => {
  const res = await fetch(base + '/current', { headers: { Authorization: `Bearer ${generateToken(users[2])}` } });
  assert.equal((await res.json()).id, 1);
});

test('close rejects bad input and other operators', async () => {
  assert.equal((await post('/1/close', { declaredCash: -5 }, users[2])).status, 400);
  assert.equal((await post('/1/close', {}, users[2])).status, 400);
  assert.equal((await post('/1/close', { declaredCash: 90 }, users[3])).status, 403);
  assert.equal((await post('/99/close', { declaredCash: 90 }, users[2])).status, 404);
});

test('close reports declared-vs-system variance, then cannot close again', async () => {
  audits.length = 0;
  const res = await post('/1/close', { declaredCash: 90, declaredQr: 40 }, users[2]);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'closed');
  assert.equal(body.cash_variance, -10);
  assert.equal(body.qr_variance, 0);
  assert.equal(audits.length, 1);
  assert.equal((await post('/1/close', { declaredCash: 90 }, users[1])).status, 409);
});

test.after(() => server.close());
