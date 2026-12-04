// Connection login handshake with a backend that asks for a password (Wi-Fi board), using a fake WebSocket.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../js/rpc.js';

class FakeSocket {
  static last = null;
  constructor() {
    this.readyState = 1;
    this.sent = [];
    FakeSocket.last = this;
    queueMicrotask(() => this.onopen && this.onopen());
  }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose && this.onclose(); }
  receive(obj) { this.onmessage({ data: JSON.stringify(obj) }); }
}

const HELLO = { type: 'hello', backend: 'wifi-board', caps: { cli: 'helper', auth: 'password', ota: false } };
const tick = () => new Promise((r) => setTimeout(r, 0));

test('sends the token after a password hello and continues on success', async () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeSocket, token: 't'.repeat(32) });
  const fails = [];
  conn.addEventListener('authfail', (e) => fails.push(e.detail));
  conn.connect();
  const ws = FakeSocket.last;
  ws.receive(HELLO);
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].type, 'auth');
  assert.equal(ws.sent[0].token, 't'.repeat(32));
  ws.receive({ type: 'auth', id: ws.sent[0].id, ok: true, token: 't'.repeat(32) });
  await tick();
  assert.deepEqual(fails, []);
  assert.equal(conn.stopped, false);
});

test('reports authfail and stops reconnecting on a bad token', async () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeSocket, token: 'bad' });
  const fails = [];
  conn.addEventListener('authfail', (e) => fails.push(e.detail));
  conn.connect();
  const ws = FakeSocket.last;
  ws.receive(HELLO);
  ws.receive({ type: 'auth', id: ws.sent[0].id, ok: false, error: 'bad token' });
  await tick();
  assert.deepEqual(fails, ['bad token']);
  assert.equal(conn.stopped, true);
});

test('reports authfail at once without a token', () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeSocket });
  const fails = [];
  conn.addEventListener('authfail', (e) => fails.push(e.detail));
  conn.connect();
  FakeSocket.last.receive(HELLO);
  assert.deepEqual(fails, ['login required']);
  assert.equal(FakeSocket.last.sent.length, 0);
});

test('a backend without auth gets no auth message', () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeSocket, token: 'x' });
  conn.connect();
  FakeSocket.last.receive({ ...HELLO, backend: 'usb-bridge', caps: { cli: 'native', auth: 'none' } });
  assert.equal(FakeSocket.last.sent.length, 0);
});

test('"logged out" status stops the connection and reports authfail', () => {
  const conn = new Connection('ws://x/ws', { WebSocketImpl: FakeSocket, token: 'x' });
  const fails = [];
  conn.addEventListener('authfail', (e) => fails.push(e.detail));
  conn.connect();
  FakeSocket.last.receive({ type: 'status', flipper: true, rpc: false, reason: 'logged out' });
  assert.deepEqual(fails, ['logged out']);
  assert.equal(conn.stopped, true);
});
