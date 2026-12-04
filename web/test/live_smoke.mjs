// Live smoke test against a running backend and a real Flipper Zero.
//   node web/test/live_smoke.mjs [ws://127.0.0.1:8080/ws] [--buttons] [--long]
// Writes and removes /ext/.fwr_smoke_test.bin. With --buttons it presses OK then Back on the device
// (opens and closes the main menu when the desktop is shown and unlocked). With --long it sends a long
// press of Up on the desktop, which keypad-locks it (a short press would open the lock menu instead);
// a desktop that was unlocked before is unlocked again over RPC afterwards.

import { Connection, RpcClient } from '../js/rpc.js';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('ws')) || 'ws://127.0.0.1:8080/ws';
const buttons = args.includes('--buttons');
const longPress = args.includes('--long');
const TEST_PATH = '/ext/.fwr_smoke_test.bin';

const conn = new Connection(url, { reconnect: false });
const rpc = new RpcClient(conn);
let frames = 0, lastFrame = null;
rpc.addEventListener('frame', (e) => { frames++; lastFrame = e.detail; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = (target, type, ms = 8000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`no ${type} event`)), ms);
  target.addEventListener(type, (e) => { clearTimeout(t); resolve(e.detail); }, { once: true });
});
const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push([true, name]);
    console.log(`ok   ${name} (${Date.now() - t0} ms)${note ? ` - ${note}` : ''}`);
  } catch (e) {
    results.push([false, name]);
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const session = waitFor(rpc, 'session');
const hello = waitFor(conn, 'hello');
conn.connect();
await step('hello', async () => { const h = await hello; return `${h.backend} ${h.version} cli=${h.caps.cli}`; });
await step('rpc session', async () => { await session; });
await step('ping', async () => {
  const data = Uint8Array.from([1, 2, 3, 250]);
  const back = await rpc.ping(data);
  if (back.join() !== data.join()) throw new Error('ping data mismatch');
});
await step('protobuf version', async () => {
  const v = await rpc.protobufVersion();
  if (v !== '0.25') throw new Error(`device speaks ${v}, expected 0.25`);
  return v;
});
await step('device info', async () => {
  const info = await rpc.deviceInfo();
  const n = Object.keys(info).length;
  if (n < 10) throw new Error(`only ${n} keys`);
  return `${n} keys, firmware ${info.firmware_version}`;
});
await step('screen stream', async () => {
  await rpc.startScreenStream();
  const t = Date.now();
  while (!frames && Date.now() - t < 3000) await sleep(50);
  if (!frames || lastFrame.length !== 1024) throw new Error('no 1024-byte frame');
  return `${frames} frame(s)`;
});
const data = new Uint8Array(3000).map((_, i) => (i * 7 + 13) & 0xff);
await step('storage write', () => rpc.write(TEST_PATH, data));
await step('storage stat', async () => {
  const f = await rpc.stat(TEST_PATH);
  if (!f || f.size !== data.length) throw new Error(`size ${f && f.size}`);
});
await step('storage read', async () => {
  const back = await rpc.read(TEST_PATH);
  if (back.length !== data.length || back.some((b, i) => b !== data[i])) throw new Error('content mismatch');
  return `${back.length} bytes`;
});
await step('storage list', async () => {
  const files = await rpc.list('/ext');
  if (!files.some((f) => f.name === TEST_PATH.slice(5))) throw new Error('test file not listed');
  return `${files.length} entries in /ext`;
});
if (conn.hello && conn.hello.caps.cli === 'native') {
  await step('cli (and session comes back)', async () => {
    const again = waitFor(rpc, 'session');
    const out = await rpc.cli(`storage remove ${TEST_PATH}`);
    await again;
    return JSON.stringify(out);
  });
  await step('cli output', async () => {
    const out = await rpc.cli('uptime');
    if (!/uptime/i.test(out)) throw new Error(JSON.stringify(out));
    return out.split('\n')[0];
  });
  await step('cli timeout ends interactive command', async () => {
    try { await rpc.cli('top', 1.5); } catch (e) { if (e.message === 'timeout') return 'timeout as expected'; throw e; }
    throw new Error('expected timeout');
  });
  await step('rpc works after cli', async () => {
    await rpc.startScreenStream();
    const f = await rpc.stat(TEST_PATH).catch((e) => e);
    if (!(f instanceof Error) || !/NOT_EXIST/.test(f.message)) throw new Error('test file still there');
  });
} else {
  await step('storage delete', async () => {
    await rpc.remove(TEST_PATH);
    const f = await rpc.stat(TEST_PATH).catch((e) => e);
    if (!(f instanceof Error) || !/NOT_EXIST/.test(f.message)) throw new Error('test file still there');
  });
}
if (buttons) {
  await step('buttons OK then Back change the screen', async () => {
    await sleep(300);
    const before = lastFrame.slice();
    await rpc.press('ok');
    await sleep(700);
    const changed = lastFrame.some((b, i) => b !== before[i]);
    await rpc.press('back');
    await sleep(700);
    const restored = lastFrame.filter((b, i) => b !== before[i]).length;
    if (!changed) throw new Error('screen did not change after OK');
    return `changed after OK; ${restored} bytes differ after Back (animations may differ)`;
  });
}
if (longPress) {
  await step('long press Up on the desktop locks it', async () => {
    if (await rpc.appLocked()) throw new Error('an app is open; return to the desktop first');
    const wasLocked = await rpc.desktopLocked();
    if (wasLocked) await rpc.desktopUnlock();
    await sleep(500);
    if (await rpc.desktopLocked()) throw new Error('could not unlock first');
    await rpc.press('up', true);
    await sleep(1000);
    const locked = await rpc.desktopLocked();
    if (!wasLocked) await rpc.desktopUnlock();  // leave the device as we found it
    if (!locked) throw new Error('desktop not locked after the long press');
    return `locked by the long press${wasLocked ? ' (left locked, as before)' : '; unlocked again'}`;
  });
}
conn.close();
const failed = results.filter((r) => !r[0]).length;
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
