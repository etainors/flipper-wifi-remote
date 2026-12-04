import test from 'node:test';
import assert from 'node:assert/strict';
import { RpcClient } from '../js/rpc.js';

class FakeConn extends EventTarget {
  constructor(caps, frees) {
    super();
    this.hello = { caps };
    this.frees = frees;
    this.sent = [];
    this.asked = 0;
  }
  sendBinary(b) { this.sent.push(b.length); }
  async request(obj) {
    assert.equal(obj.type, 'txfree');
    this.asked++;
    return { free: this.frees.length > 1 ? this.frees.shift() : this.frees[0] };
  }
}

test('small requests and backends without a window are sent at once', async () => {
  const c = new FakeConn({}, [0]);
  await new RpcClient(c)._transmit(new Uint8Array(50000));
  assert.deepEqual(c.sent, [50000]);
  const w = new FakeConn({ tx_window: 131072 }, [0]);
  await new RpcClient(w)._transmit(new Uint8Array(300));
  assert.deepEqual(w.sent, [300]);
  assert.equal(w.asked, 0);
});

test('large requests go in slices within the reported free space', async () => {
  const c = new FakeConn({ tx_window: 131072 }, [0, 4096, 20480]);  // full, still too little, then room
  await new RpcClient(c)._transmit(new Uint8Array(40000));
  assert.equal(c.sent.reduce((a, b) => a + b, 0), 40000);
  assert.ok(c.sent.every((n) => n <= 4096));
  assert.ok(c.asked >= 4, `asked ${c.asked} times`);
});

test('pushed desktop status becomes a lock event', async () => {
  const { frameMain } = await import('../js/proto.js');
  const rpc = new RpcClient(new FakeConn({}, [0]));
  const seen = [];
  rpc.addEventListener('lock', (e) => seen.push(e.detail));
  rpc.addEventListener('message', () => seen.push('message'));
  // command id 0: unsolicited. locked=false is the proto3 default, so that message has an empty body.
  rpc._onBytes(frameMain({ desktopStatus: { locked: true } }));
  rpc._onBytes(frameMain({ desktopStatus: { locked: false } }));
  assert.deepEqual(seen, [true, false]);
});
