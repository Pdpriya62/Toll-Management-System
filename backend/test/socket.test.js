import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { io as connect } from 'socket.io-client';

process.env.JWT_SECRET ??= 'test-secret';
const { initSocket, emitLaneEvent } = await import('../src/sockets/lane.js');
const { generateToken } = await import('../src/middleware/auth.js');

const server = createServer();
initSocket(server, ['*']);
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}`;
const sockets = [];
const open = (user) => {
  const s = connect(url, { transports: ['websocket'], auth: user ? { token: generateToken(user) } : {}, reconnection: false });
  sockets.push(s);
  return s;
};
const once = (s, ev, ms = 500) => new Promise((resolve) => {
  const t = setTimeout(() => resolve(null), ms);
  s.once(ev, (v) => { clearTimeout(t); resolve(v ?? true); });
});

test('connection without a token is refused', async () => {
  const err = await once(open(null), 'connect_error');
  assert.equal(err.message, 'unauthorized');
});

test('supervisor gets lane events; operator cannot join the supervisor room', async () => {
  const sup = open({ id: 1, username: 'sup', role: 'supervisor' });
  const op = open({ id: 2, username: 'op', role: 'operator' });
  await Promise.all([once(sup, 'connect'), once(op, 'connect')]);
  sup.emit('join_supervisor');
  op.emit('join_supervisor');
  await new Promise((r) => setTimeout(r, 100));
  const [supGot, opGot] = await Promise.all([
    once(sup, 'transaction_created'),
    once(op, 'transaction_created'),
    new Promise((r) => setTimeout(() => r(emitLaneEvent(1, 'transaction_created', { id: 9 })), 50)),
  ]);
  assert.deepEqual(supGot, { id: 9 });
  assert.equal(opGot, null);
});

test.after(() => { sockets.forEach((s) => s.close()); server.close(); });
