// Unit tests for the helper client (web/js/helper.js) against a simulated helper FAP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Helper, cleanOutput } from '../js/helper.js';
import { RpcError } from '../js/errors.js';
import { AppState, CommandStatus } from '../js/proto.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Minimal stand-in for RpcClient: answers app requests the way the firmware and the FAP do. */
class FakeRpc extends EventTarget {
  constructor({ locked = false, installed = true, answers = {} } = {}) {
    super();
    this.locked = locked;
    this.installed = installed;
    this.answers = answers;  // line -> array of [kind, text] messages
    this.running = false;
    this.starts = 0;
    this.sent = [];
  }
  emitMain(m) { queueMicrotask(() => this.dispatchEvent(new CustomEvent('message', { detail: m }))); }
  data(kind, text) { this.emitMain({ appDataExchangeRequest: { data: enc.encode(kind + text) } }); }
  async appLocked() { return this.locked || this.running; }
  async appStart(name, args) {
    assert.equal(args, 'RPC');
    if (!this.installed) throw new RpcError('ERROR_INVALID_PARAMETERS', CommandStatus.ERROR_INVALID_PARAMETERS);
    this.starts++;
    this.running = true;
    this.emitMain({ appStateResponse: { state: AppState.STARTED } });
  }
  async appExit() {
    if (!this.running) throw new RpcError('ERROR_APP_NOT_RUNNING', CommandStatus.ERROR_APP_NOT_RUNNING);
    this.running = false;
    this.emitMain({ appStateResponse: { state: AppState.CLOSED } });
  }
  async appDataExchange(bytes) {
    const req = dec.decode(bytes);
    this.sent.push(req);
    if (req === 'ver') { this.data('v', '1'); return; }
    const m = /^cli (\d+) (.*)$/.exec(req);
    if (!m) throw new RpcError('ERROR_APP_CMD_ERROR', CommandStatus.ERROR_APP_CMD_ERROR);
    for (const [kind, text] of this.answers[m[2]] || [['e', 'ok']]) this.data(kind, text);
  }
}

test('cleanOutput strips ANSI codes and trailing blank lines', () => {
  assert.equal(cleanOutput('\x1b[32mhelp\x1b[0m\r\nline 2\n\n'), 'help\nline 2');
  assert.equal(cleanOutput(''), '');
});

test('cli starts the helper, joins output chunks and exits after the linger time', async () => {
  const rpc = new FakeRpc({ answers: { uptime: [['o', 'Uptime: '], ['o', '0h1m\n'], ['e', 'ok']] } });
  const h = new Helper(rpc, { linger: 20 });
  assert.equal(await h.cli('uptime'), 'Uptime: 0h1m');
  assert.equal(rpc.sent[0], 'cli 10000 uptime');
  assert.equal(await h.cli('free'), '');          // still running: no second start
  assert.equal(rpc.starts, 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(rpc.running, false);
  assert.equal(h.running, false);
});

test('a multi-byte character split across chunks survives', async () => {
  const bytes = enc.encode('é');
  const rpc = new FakeRpc();
  const h = new Helper(rpc, { linger: 10 });
  rpc.appDataExchange = async () => {
    rpc.emitMain({ appDataExchangeRequest: { data: Uint8Array.of(0x6f, bytes[0]) } });
    rpc.emitMain({ appDataExchangeRequest: { data: Uint8Array.of(0x6f, bytes[1]) } });
    rpc.data('e', 'ok');
  };
  assert.equal(await h.cli('echo'), 'é');
  await h.stop();
});

test('busy when another app is open, missing when not installed', async () => {
  const busy = new Helper(new FakeRpc({ locked: true }));
  await assert.rejects(busy.cli('uptime'), (e) => e.code === 'busy');
  const missing = new Helper(new FakeRpc({ installed: false }));
  await assert.rejects(missing.cli('uptime'), (e) => e.code === 'missing');
});

test('timeout keeps the partial output; fallback info is reported', async () => {
  const rpc = new FakeRpc({
    answers: {
      top: [['o', 'partial\n'], ['e', 'timeout']],
      'led r 9': [['i', 'fallback'], ['e', 'ok']],
    },
  });
  const h = new Helper(rpc, { linger: 10 });
  await assert.rejects(h.cli('top', 1), (e) => e.code === 'timeout' && e.output === 'partial');
  assert.equal(rpc.sent[0], 'cli 1000 top');
  assert.equal(await h.cli('led r 9'), '');
  assert.deepEqual(h.lastInfo, ['fallback']);
  await h.stop();
});

test('invalid lines are rejected before anything is sent', async () => {
  const rpc = new FakeRpc();
  const h = new Helper(rpc);
  await assert.rejects(h.cli('a\nb'), (e) => e.code === 'error');
  await assert.rejects(h.cli('   '), (e) => e.code === 'error');
  assert.equal(rpc.starts, 0);
});

test('a lost RPC session fails the running request', async () => {
  const rpc = new FakeRpc();
  rpc.appDataExchange = async () => {};  // never answers
  const h = new Helper(rpc);
  const p = h.cli('uptime');
  await new Promise((r) => setTimeout(r, 10));
  rpc.dispatchEvent(new CustomEvent('down', { detail: {} }));
  await assert.rejects(p, (e) => e.code === 'closed');
  assert.equal(h.running, false);
});

test('version and check()', async () => {
  const rpc = new FakeRpc();
  const h = new Helper(rpc, { linger: 10 });
  assert.equal(await h.version(), '1');
  const fap = Uint8Array.of(1, 2, 3);
  rpc.stat = async () => { throw new RpcError('ERROR_STORAGE_NOT_EXIST', CommandStatus.ERROR_STORAGE_NOT_EXIST); };
  assert.equal(await h.check(fap), 'missing');
  rpc.stat = async () => ({ size: 3 });
  rpc.read = async () => Uint8Array.of(1, 2, 3);
  assert.equal(await h.check(fap), 'current');
  rpc.read = async () => Uint8Array.of(1, 2, 4);
  assert.equal(await h.check(fap), 'outdated');
  await h.stop();
});
