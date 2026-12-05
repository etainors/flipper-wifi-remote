import test from 'node:test';
import assert from 'node:assert/strict';
import { Connection, RpcClient } from '../js/rpc.js';

// Minimal WebSocket stand-in: records what the client sends and lets the test play the backend.
class FakeWs {
  static last = null;
  constructor(url) { this.url = url; this.readyState = 1; this.sent = []; FakeWs.last = this; }
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.onclose && this.onclose(); }
  text(obj) { this.onmessage({ data: JSON.stringify(obj) }); }
}
const status = (extra) => ({ type: 'status', flipper: true, rpc: true, ...extra });

test('a taken-over controller stays connected as a viewer and cannot send RPC', async () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeWs, reconnect: false });
  const rpc = new RpcClient(conn);
  const roles = [];
  conn.addEventListener('role', (e) => roles.push(e.detail));
  conn.connect();
  const ws = FakeWs.last;
  assert.equal(ws.url, 'ws://x/ws');
  ws.text({ type: 'hello', caps: { auth: 'none' } });
  ws.text(status({ reason: 'hello', role: 'controller' }));
  assert.equal(conn.viewer, false);
  ws.text(status({ reason: 'taken over', role: 'viewer' }));
  assert.equal(conn.viewer, true);
  assert.equal(conn.stopped, false);   // still connected, unlike the old "taken over" behaviour
  assert.equal(conn.takenOver, false);
  assert.deepEqual(roles, ['controller', 'viewer']);
  await assert.rejects(rpc.ping(), /watching only/);
  assert.equal(ws.sent.length, 0);
});

test('a viewer reconnects as a viewer and asks for control explicitly', async () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeWs, reconnect: false, token: 't' });
  conn.connect();
  let ws = FakeWs.last;
  ws.text({ type: 'hello', caps: { auth: 'password' } });
  assert.deepEqual(JSON.parse(ws.sent[0]), { type: 'auth', token: 't', id: 1 });
  ws.text({ type: 'auth', id: 1, ok: true });
  ws.text(status({ reason: 'taken over', role: 'viewer' }));
  ws.close();
  assert.equal(conn.role, null);
  conn.connect();
  ws = FakeWs.last;
  assert.equal(ws.url, 'ws://x/ws?role=viewer');
  ws.text({ type: 'hello', caps: { auth: 'password' } });
  assert.equal(JSON.parse(ws.sent[0]).role, 'viewer');
  const auth = JSON.parse(ws.sent[0]);
  ws.text({ type: 'auth', id: auth.id, ok: true });
  ws.text(status({ reason: 'hello', role: 'viewer' }));
  const asked = conn.takeControl();
  const req = JSON.parse(ws.sent[1]);
  assert.equal(req.type, 'control');
  ws.text({ type: 'control', id: req.id, ok: true });
  await asked;
  ws.text(status({ reason: 'control', role: 'controller' }));
  assert.equal(conn.viewer, false);
  assert.equal(conn.view, false);
});

test('older backends without roles still stop on "taken over"', () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeWs, reconnect: false });
  conn.connect();
  FakeWs.last.text({ type: 'status', flipper: true, rpc: false, reason: 'taken over' });
  assert.equal(conn.takenOver, true);
  assert.equal(conn.stopped, true);
  assert.equal(conn.viewer, false);
});
