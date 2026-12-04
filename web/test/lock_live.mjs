// Live test of keypad-lock detection and unlocking against a real Flipper Zero.
//   node web/test/lock_live.mjs [ws://host/ws] [--login] [--back]
// Needs the desktop shown (no app open). It locks the desktop with a long press of Up, checks that the
// lock state is pushed (desktop status subscription) and reported by is_locked, then unlocks: over RPC,
// or with --back by pressing Back three times like a person. The desktop is left unlocked.
// --login asks for the Wi-Fi board's admin password (see bench_session.mjs).

import { Connection, RpcClient } from '../js/rpc.js';
import { httpBase, sessionToken } from './bench_session.mjs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('ws')) || 'ws://127.0.0.1:8080/ws';
const viaBack = args.includes('--back');
const token = await sessionToken(httpBase(url), args);

const conn = new Connection(url, { reconnect: false, token });
const rpc = new RpcClient(conn);
const pushed = [];
rpc.addEventListener('lock', (e) => pushed.push([Date.now(), e.detail]));
conn.addEventListener('authfail', (e) => { console.log(`login needed: ${e.detail} (run with --login)`); process.exit(1); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = (target, type, ms = 8000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`no ${type} event`)), ms);
  target.addEventListener(type, (e) => { clearTimeout(t); resolve(e.detail); }, { once: true });
});
/** Wait until a pushed lock event with value `want` arrives after `since`. Resolves with the delay in ms. */
async function pushedState(want, since, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const hit = pushed.find(([t, v]) => t >= since && v === want);
    if (hit) return hit[0] - since;
  }
  throw new Error(`no pushed lock=${want} within ${ms} ms`);
}

let failed = 0;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const session = waitFor(rpc, 'session');
conn.connect();
await session;

await step('subscribe to desktop status', async () => { await rpc.desktopSubscribe(); });
await step('desktop shown and unlocked', async () => {
  if (await rpc.appLocked()) throw new Error('an app is open; return to the desktop first');
  if (await rpc.desktopLocked()) {
    await rpc.desktopUnlock();
    return 'was locked, unlocked over RPC first';
  }
});
await step('long press Up locks, lock state is pushed', async () => {
  const t0 = Date.now();
  await rpc.press('up', true);
  const ms = await pushedState(true, t0);
  if (!(await rpc.desktopLocked())) throw new Error('is_locked says unlocked');
  return `pushed ${ms} ms after the key`;
});
await sleep(2500);  // Back presses right after locking are ignored (seen over USB with 800 ms)
await step(viaBack ? 'Back x3 unlocks' : 'RPC unlock', async () => {
  const t0 = Date.now();
  if (viaBack) await rpc.unlockWithBack();
  else await rpc.desktopUnlock();
  const ms = await pushedState(false, t0);
  if (await rpc.desktopLocked()) throw new Error('is_locked says still locked');
  return `unlocked state pushed ${ms} ms after the first request`;
});
await step('unsubscribe', async () => { await rpc.desktopUnsubscribe(); });

console.log(failed ? `${failed} step(s) failed` : 'all ok');
conn.close();
process.exit(failed ? 1 : 0);
