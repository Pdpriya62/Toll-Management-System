import { test, mock } from 'node:test';
import express from 'express';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

// Real SQL against an in-process Postgres (PGlite), driven through the real routes.
process.env.JWT_SECRET ??= 'test-secret';
const { mkdtempSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
process.env.OFFLINE_QUEUE_FILE = join(mkdtempSync(join(tmpdir(), 'tollq-')), 'queue.jsonl');
const db = new PGlite();
// Flip `offline` to make every query fail the way node-postgres does when Postgres is down.
let offline = false;
const query = async (sql, params) => {
  if (offline) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
  if (!params?.length && sql.trim().split(';').filter(s => s.trim()).length > 1) { const r = await db.exec(sql); return r.at(-1); }
  return db.query(sql, params);
};
const B = '../src';
// shortcut: one shared connection, so tests must run requests one at a time.
mock.module(B + '/config/db.js', { namedExports: { query, pool: {}, getClient: async () => ({ query, release() {} }) } });
mock.module(B + '/sockets/lane.js', { namedExports: { emitLaneEvent() {}, emitSupervisorEvent() {}, initSocket() {}, getIO() {} } });

const { initSchema, seedData } = await import(B + '/models/schema.js');
await initSchema(); await seedData();
await initSchema(); // second start must not fail

const app = express(); app.use(express.json());
for (const r of ['auth', 'lanes', 'transactions', 'shifts', 'rates', 'reports', 'vehicles', 'plazas', 'devices', 'fastag', 'passes'])
  app.use('/api/' + r, (await import(B + '/routes/' + r + '.js')).default);
const server = app.listen(0);
const base = 'http://localhost:' + server.address().port + '/api';
const call = async (method, path, body, token) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: body && JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text && JSON.parse(text) };
};
const login = async (u, p) => (await call('POST', '/auth/login', { username: u, password: p })).body.token;
test('shift, lane events, transitions, close and reports on real SQL', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  assert.ok(op && sup, 'login');

  const shift = await call('POST', '/shifts/open', { laneId: 1 }, op);
  assert.equal(shift.status, 201, JSON.stringify(shift.body));
  assert.equal((await call('POST', '/shifts/open', { laneId: 1 }, op)).status, 409);

  const ids = [];
  for (const [cls, mode] of [['CAR', 'CASH'], ['TRUCK', 'CASH'], ['BUS', 'QR'], ['CAR', 'CASH']]) {
    const t = await call('POST', '/lanes/event', { laneId: 1, vehicleClass: cls, vehicleNumber: 'MH12AB1234', paymentMode: mode }, op);
    assert.equal(t.status, 201, JSON.stringify(t.body));
    assert.equal(t.body.shift_id, shift.body.id);
    ids.push(t.body.id);
  }
  for (const s of ['VALIDATED', 'AUTHORIZED', 'COMPLETED', 'SETTLED']) {
    const r = await call('PATCH', '/transactions/' + ids[0] + '/transition', { status: s }, op);
    assert.equal(r.status, 200, s + ' ' + JSON.stringify(r.body));
  }
  assert.equal((await call('PATCH', '/transactions/' + ids[3] + '/transition', { status: 'VOIDED' }, sup)).status, 200);

  const closed = await call('POST', '/shifts/' + shift.body.id + '/close', { declaredCash: 160, declaredQr: 150 }, op);
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.cash_variance, -10); // 50 + 120 cash, voided car excluded
  assert.equal(closed.body.qr_variance, 0);

  for (const p of ['/lanes/1/status', '/lanes/1/transactions', '/lanes/1/summary', '/lanes/audit/transactions/' + ids[0], '/rates', '/auth/users', '/vehicles/blacklist'])
    assert.equal((await call('GET', p, null, sup)).status, 200, p);
  const audit = await call('GET', '/lanes/audit/transactions/' + ids[0], null, sup);
  assert.equal(audit.body.length, 5);
  const today = new Date().toISOString().slice(0, 10);
  for (const p of ['/reports/daily', '/reports/lane-summary', '/reports/shift?shiftId=' + shift.body.id]) {
    const r = await call('GET', p, null, sup);
    assert.equal(r.status, 200);
  }
  const shiftReport = (await call('GET', '/reports/shift?shiftId=' + shift.body.id, null, sup)).body;
  assert.equal(shiftReport.shift.operator_name, 'operator');
  assert.equal(shiftReport.shift.lane_number, 1);
  assert.equal(shiftReport.reconciliation.cash.diff, -10);
  const daily = await call('GET', '/reports/daily?date=' + today, null, sup);
  // The voided car is left out of counts and revenue: 50 + 120 + 150.
  assert.equal(daily.body.plazas[0].total_transactions, 3, 'daily report skips VOIDED');
  assert.equal(Number(daily.body.plazas[0].total_revenue), 320);
  const laneSummary = (await call('GET', '/reports/lane-summary?date=' + today, null, sup)).body;
  assert.equal(Number(laneSummary.lanes[0].total_revenue), 320);
  const csv = await fetch(base + '/reports/export/csv?fromDate=' + today + '&toDate=' + today, { headers: { Authorization: 'Bearer ' + sup } });
  const lines = (await csv.text()).trim().split(String.fromCharCode(10)); assert.equal(lines.length, 5, 'csv header + 4 rows');
  const tx = await call('GET', '/lanes/1/transactions', null, sup); assert.equal(tx.status, 200); assert.equal(tx.body.length, 4);
});

test('supervisor lists exceptions across lanes and resolves one', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  const t = (await call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR' }, op)).body;
  for (const s of ['VALIDATED', 'AUTHORIZED', 'COMPLETED', 'EXCEPTION'])
    assert.equal((await call('PATCH', '/transactions/' + t.id + '/transition', { status: s }, op)).status, 200, s);
  assert.equal((await call('GET', '/transactions?status=EXCEPTION', null, op)).status, 403);
  const list = await call('GET', '/transactions?status=EXCEPTION', null, sup);
  assert.deepEqual(list.body.map((x) => x.id), [t.id]);
  assert.equal((await call('PATCH', '/transactions/' + t.id + '/transition', { status: 'SETTLED' }, sup)).status, 200);
  assert.equal((await call('GET', '/transactions?status=EXCEPTION', null, sup)).body.length, 0);
});

test('blacklisted plate goes to EXCEPTION; exempt plate passes free; EXEMPT refused otherwise', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  await call('POST', '/vehicles/blacklist', { vehicleNumber: 'KA05ZZ0001', reason: 'stolen' }, sup);
  await call('POST', '/vehicles/exempt', { vehicleNumber: 'KA05AM0108', reason: 'ambulance' }, sup);

  const hit = await call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', vehicleNumber: 'ka05 zz 0001' }, op);
  assert.equal(hit.status, 201);
  assert.equal(hit.body.status, 'EXCEPTION');
  assert.equal(hit.body.exception_reason, 'Blacklisted: stolen');
  const res = await call('PATCH', '/transactions/' + hit.body.id + '/transition', { status: 'SETTLED' }, op);
  assert.equal(res.status, 400, 'operator cannot clear a blacklist hit');
  assert.equal((await call('PATCH', '/transactions/' + hit.body.id + '/transition', { status: 'VOIDED' }, sup)).status, 200);

  const free = await call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', vehicleNumber: 'KA05AM0108', paymentMode: 'CASH' }, op);
  assert.equal(free.body.payment_mode, 'EXEMPT');
  assert.equal(Number(free.body.fee), 0);

  const refused = await call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', vehicleNumber: 'MH01AA1111', paymentMode: 'EXEMPT' }, op);
  assert.equal(refused.status, 400);
  assert.equal((await call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', paymentMode: 'EXEMPT' }, op)).status, 400);
});

test('plaza and lane management; closed lanes refuse vehicles', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  assert.equal((await call('POST', '/plazas', { name: 'North', code: 'NP01' }, op)).status, 403);
  const plaza = await call('POST', '/plazas', { name: 'North Plaza', code: 'NP01' }, sup);
  assert.equal(plaza.status, 201);
  assert.equal((await call('POST', '/plazas', { name: 'Dup', code: 'NP01' }, sup)).status, 409);
  assert.equal((await call('POST', '/plazas', { name: 'Bad', code: 'no spaces' }, sup)).status, 400);
  assert.equal((await call('PATCH', '/plazas/' + plaza.body.id, { name: 'North Gate' }, sup)).body.name, 'North Gate');

  const lane = await call('POST', '/plazas/' + plaza.body.id + '/lanes', { laneNumber: 1 }, sup);
  assert.equal(lane.status, 201);
  assert.equal((await call('POST', '/plazas/' + plaza.body.id + '/lanes', { laneNumber: 1 }, sup)).status, 409);
  assert.equal((await call('POST', '/plazas/9999/lanes', { laneNumber: 1 }, sup)).status, 404);

  const list = (await call('GET', '/plazas', null, op)).body;
  const north = list.find((p) => p.code === 'NP01');
  assert.deepEqual(north.lanes.map((l) => l.lane_number), [1]);

  // New plaza has no rate card yet; closing the lane blocks vehicles regardless.
  assert.equal((await call('PATCH', '/plazas/lanes/' + lane.body.id, { status: 'CLOSED' }, sup)).body.status, 'CLOSED');
  const refused = await call('POST', '/lanes/event', { laneId: lane.body.id, vehicleClass: 'CAR' }, op);
  assert.equal(refused.status, 409);
  assert.equal((await call('POST', '/lanes/event', { laneId: 9999, vehicleClass: 'CAR' }, op)).status, 404);
  assert.equal((await call('PATCH', '/plazas/lanes/' + lane.body.id, { status: 'OPEN' }, sup)).status, 200);
  assert.equal((await call('POST', '/lanes/event', { laneId: lane.body.id, vehicleClass: 'CAR' }, op)).status, 400, 'no rate card on new plaza');
});

test('device heartbeats show online; stale ones show offline', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  const hb = (body) => call('POST', '/devices/heartbeat', { laneId: 1, type: 'CAMERA', ...body }, op);
  assert.equal((await hb({ deviceId: 'lane1-cam' })).body.online, true);
  assert.equal((await hb({ deviceId: 'lane1-cam', status: 'DEGRADED', detail: 'low light' })).body.status, 'DEGRADED');
  assert.equal((await hb({ deviceId: 'bad id!' })).status, 400);
  assert.equal((await hb({ deviceId: 'x', type: 'TOASTER' })).status, 400);
  assert.equal((await hb({ deviceId: 'x', laneId: 9999 })).status, 404);
  await query("UPDATE devices SET last_seen = NOW() - INTERVAL '5 minutes' WHERE id = 'lane1-cam'", []);
  assert.equal((await call('GET', '/devices', null, op)).status, 403);
  const list = (await call('GET', '/devices', null, sup)).body;
  assert.equal(list.find((d) => d.id === 'lane1-cam').online, false);
});

test('FASTag wallet is debited, declined when short, refunded on void', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  const wallet = await call('POST', '/fastag', { vehicleNumber: 'ka 01 ft 0001', tagId: 'tag-0001', balance: 60 }, sup);
  assert.equal(wallet.status, 201);
  assert.equal(wallet.body.vehicle_number, 'KA01FT0001');
  assert.equal((await call('POST', '/fastag', { vehicleNumber: 'KA01FT0001', tagId: 'TAG-0002' }, sup)).status, 409);
  assert.equal((await call('POST', '/fastag', { vehicleNumber: 'KA01FT0003', tagId: 'x' }, op)).status, 403);

  const ev = (cls, plate = 'KA01FT0001') => call('POST', '/lanes/event', { laneId: 1, vehicleClass: cls, vehicleNumber: plate, paymentMode: 'FASTAG' }, op);
  const paid = await ev('CAR');                                          // 50 of 60
  assert.equal(paid.status, 201);
  assert.equal(paid.body.fastag_wallet_id, wallet.body.id);
  const balance = async () => Number((await call('GET', '/fastag', null, sup)).body.find((w) => w.id === wallet.body.id).balance);
  assert.equal(await balance(), 10);

  const declined = await ev('CAR');                                      // 50 > 10
  assert.equal(declined.status, 400);
  assert.match(declined.body.error, /FASTag declined/);
  assert.equal(await balance(), 10, 'nothing taken on decline');
  assert.equal((await ev('CAR', 'MH99NO0000')).status, 400, 'no tag');
  assert.equal((await call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', paymentMode: 'FASTAG' }, op)).status, 400, 'no plate');

  assert.equal((await call('PATCH', '/transactions/' + paid.body.id + '/transition', { status: 'VOIDED' }, sup)).status, 200);
  assert.equal(await balance(), 60, 'void refunds');
  assert.equal((await call('POST', '/fastag/' + wallet.body.id + '/topup', { amount: 40 }, sup)).body.balance, '100.00');
  assert.equal((await call('POST', '/fastag/' + wallet.body.id + '/topup', { amount: -5 }, sup)).status, 400);
  const audit = await call('GET', '/lanes/audit/fastag_wallets/' + wallet.body.id, null, sup);
  assert.deepEqual(audit.body.map((a) => a.action).sort(), ['CREATE', 'DEBIT', 'REFUND', 'TOPUP']);
});

test('monthly pass rides free; return within 24 h pays half, once', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  const ev = (body) => call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', ...body }, op);

  assert.equal((await ev({ vehicleNumber: 'MH04PS0001', paymentMode: 'PASS' })).status, 400, 'no pass yet');
  const pass = await call('POST', '/passes', { vehicleNumber: 'mh04 ps 0001', vehicleClass: 'CAR', plazaId: 1, amount: 900 }, sup);
  assert.equal(pass.status, 201);
  const free = await ev({ vehicleNumber: 'MH04PS0001' });
  assert.equal(free.body.payment_mode, 'PASS');
  assert.equal(Number(free.body.fee), 0);
  const truck = await ev({ vehicleNumber: 'MH04PS0001', vehicleClass: 'TRUCK' });
  assert.equal(Number(truck.body.fee), 120, 'pass covers its class only');
  assert.equal((await call('POST', '/passes/' + pass.body.id + '/deactivate', null, sup)).body.active, false);
  assert.notEqual((await ev({ vehicleNumber: 'MH04PS0001' })).body.payment_mode, 'PASS');
  assert.equal((await call('POST', '/passes', { vehicleNumber: 'MH04PS0002', vehicleClass: 'CAR', plazaId: 1, validFrom: '2026-02-10', validTo: '2026-02-01' }, sup)).status, 400);

  const out = await ev({ vehicleNumber: 'GJ05RT0001' });
  assert.equal(Number(out.body.fee), 50);
  const back = await ev({ vehicleNumber: 'GJ05RT0001' });
  assert.equal(Number(back.body.fee), 25);
  assert.equal(back.body.return_of_id, out.body.id);
  assert.equal(Number((await ev({ vehicleNumber: 'GJ05RT0001' })).body.fee), 50, 'third trip is a new single');

  const voided = await ev({ vehicleNumber: 'GJ05RT0002' });
  await call('PATCH', '/transactions/' + voided.body.id + '/transition', { status: 'VOIDED' }, sup);
  assert.equal(Number((await ev({ vehicleNumber: 'GJ05RT0002' })).body.fee), 50, 'voided trip gives no return');
});

test('offline: events queue while the DB is down and replay once, in order, on reconnect', async () => {
  const { replayQueue, queueSize } = await import(B + '/services/offlineQueue.js');
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  const ev = (plate) => call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', vehicleNumber: plate }, op);

  offline = true;
  const a = await ev('DL01OF0001');
  assert.equal(a.status, 202);
  assert.equal(a.body.queued, true);
  assert.equal((await ev('DL01OF0002')).status, 202);
  assert.equal((await call('GET', '/lanes/offline-queue', null, op)).body.queued, 2);
  assert.equal((await replayQueue()).pending, true, 'still offline: nothing replayed, nothing lost');
  assert.equal(await queueSize(), 2);
  offline = false;

  const first = await replayQueue();
  assert.deepEqual([first.replayed, first.failed, first.pending], [2, 0, false]);
  assert.equal(await queueSize(), 0);
  const rows = (await query("SELECT vehicle_number, event_id FROM transactions WHERE vehicle_number LIKE 'DL01OF%' ORDER BY id", [])).rows;
  assert.deepEqual(rows.map((r) => r.vehicle_number), ['DL01OF0001', 'DL01OF0002']);
  assert.equal(rows[0].event_id, a.body.eventId);
  assert.equal((await replayQueue()).replayed, 0, 'second replay does nothing');

  // A replay that died after committing leaves the entry behind: running it again must not double-record.
  const { writeFile } = await import('node:fs/promises');
  await writeFile(process.env.OFFLINE_QUEUE_FILE, JSON.stringify({ eventId: a.body.eventId, receivedAt: new Date().toISOString(), operatorId: 2, input: { laneId: 1, vehicleClass: 'CAR', vehicleNumber: 'DL01OF0001' } }) + String.fromCharCode(10));
  await replayQueue();
  assert.equal((await query("SELECT COUNT(*)::int AS n FROM transactions WHERE vehicle_number = 'DL01OF0001'", [])).rows[0].n, 1);
  assert.equal((await call('GET', '/transactions?status=INITIATED', null, sup)).status, 200);
});

test('bad input gets 400, plates are normalized', async () => {
  const op = await login('operator', 'op123'), sup = await login('supervisor', 'admin123');
  const ev = (body) => call('POST', '/lanes/event', { laneId: 1, vehicleClass: 'CAR', ...body }, op);
  assert.equal((await ev({ laneId: 'abc' })).status, 400);
  assert.equal((await ev({ paymentMode: 'BITCOIN' })).status, 400);
  assert.equal((await ev({ vehicleClass: 'SPACESHIP' })).status, 400);
  assert.equal((await ev({ vehicleNumber: 'X'.repeat(30) })).status, 400);
  assert.equal((await ev({ evidenceRef: 'e'.repeat(101) })).status, 400);
  assert.equal((await call('GET', '/lanes/x/status', null, op)).status, 400);
  assert.equal((await call('GET', '/lanes/1/transactions?fromDate=nope', null, op)).status, 400);
  assert.equal((await call('PATCH', '/transactions/1/transition', { status: 'DONE' }, op)).status, 400);
  assert.equal((await call('POST', '/rates', { plazaId: 1, vehicleClass: 'CAR', fee: -5 }, sup)).status, 400);
  assert.equal((await call('POST', '/rates', { plazaId: 1, vehicleClass: 'CAR', fee: 60, effectiveFrom: 'soon' }, sup)).status, 400);

  // 404 inside a rate transaction must roll back; the next writes still work.
  assert.equal((await call('PATCH', '/rates/9999', { fee: 10 }, sup)).status, 404);
  assert.equal((await call('DELETE', '/rates/9999', null, sup)).status, 404);

  assert.equal((await call('POST', '/vehicles/blacklist', { vehicleNumber: 'dl-01 ca 9999', reason: 'test' }, sup)).status, 201);
  const check = await call('GET', '/lanes/check/vehicle?vehicleNumber=DL01CA9999', null, op);
  assert.equal(check.body.blacklisted, true);
  const spaced = await call('GET', '/lanes/check/vehicle?vehicleNumber=' + encodeURIComponent('dl 01 ca 9999'), null, op);
  assert.equal(spaced.body.blacklisted, true);
  const t = await ev({ vehicleNumber: 'mh 12 ab 1234' });
  assert.equal(t.status, 201);
  assert.equal(t.body.vehicle_number, 'MH12AB1234');
});

test('audit_log rejects UPDATE, DELETE and TRUNCATE', async () => {
  const before = (await query('SELECT COUNT(*)::int AS n FROM audit_log')).rows[0].n;
  assert.ok(before > 0);
  await assert.rejects(query("UPDATE audit_log SET action = 'X'", []), /append-only/);
  await assert.rejects(query('DELETE FROM audit_log', []), /append-only/);
  await assert.rejects(query('TRUNCATE audit_log', []), /append-only/);
  assert.equal((await query('SELECT COUNT(*)::int AS n FROM audit_log')).rows[0].n, before);
});

test.after(() => server.close());
