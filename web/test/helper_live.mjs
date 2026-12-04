// Live test of the helper FAP against a running backend in helper mode and a real Flipper Zero.
//   python3 bridge/flipper_bridge.py --cli helper        (in another terminal)
//   node web/test/helper_live.mjs [ws://127.0.0.1:8080/ws] [--fap helper-fap/dist/fwr_helper.fap]
//        [--matrix] [--led] [--vibro] [--lock] [--busy] [--latency N]
//
// Default steps: install/check the FAP, start-up latency, a few CLI commands, Ctrl-C on timeout.
//   --matrix   probe which CLI commands run while the helper holds the loader (no side effects:
//              commands that could act are sent without arguments, so they only print usage)
//   --led      set the LED blue through the helper, exit, turn it off after 8 s (watch the device;
//              this also clears the charge indicator until the charge state changes)
//   --vibro    vibrate for 0.4 s through the helper
//   --lock     keypad-lock the desktop if needed (Up, then OK on "Lock"), run a command; unlocks over
//              RPC only if it locked the desktop itself
//   --busy     open Passport, check that the helper refuses to start, press Back to close it
//              (unlocks a keypad-locked desktop for the test and locks it again)
// Requires the desktop to be shown (no app open) at the start.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Connection, RpcClient } from '../js/rpc.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const url = args.find((a) => a.startsWith('ws')) || 'ws://127.0.0.1:8080/ws';
const fapPath = opt('--fap', fileURLToPath(new URL('../../helper-fap/dist/fwr_helper.fap', import.meta.url)));
const latencyRuns = Number(opt('--latency', 3));

const conn = new Connection(url, { reconnect: false });
const rpc = new RpcClient(conn);
const helper = rpc.helper;
let frames = 0, lastFrame = null;
rpc.addEventListener('frame', (e) => { frames++; lastFrame = e.detail; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = (target, type, ms = 8000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`no ${type} event`)), ms);
  target.addEventListener(type, (e) => { clearTimeout(t); resolve(e.detail); }, { once: true });
});
const sameFrame = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i]);
const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push([true, name]);
    console.log(`ok   ${name} (${Date.now() - t0} ms)${note ? ` - ${note}` : ''}`);
  } catch (e) {
    results.push([false, name]);
    console.log(`FAIL ${name}: ${e.code ? `[${e.code}] ` : ''}${e.message}${e.output ? `\n     output: ${e.output.slice(0, 200)}` : ''}`);
  }
}
const firstLine = (s) => (s.split('\n').find((l) => l.trim()) || '').trim().slice(0, 70);

const session = waitFor(rpc, 'session');
const hello = waitFor(conn, 'hello');
conn.connect();
await step('hello (helper mode)', async () => {
  const h = await hello;
  if (h.caps.cli !== 'helper') throw new Error(`backend cli=${h.caps.cli}; start the bridge with --cli helper`);
  return `${h.backend} ${h.version}`;
});
await session;
await rpc.startScreenStream();
await sleep(500);

await step('native cli is refused by the bridge', async () => {
  const r = await conn.request({ type: 'cli', line: 'uptime' });
  if (r.type !== 'error') throw new Error(`unexpected answer ${JSON.stringify(r)}`);
  return r.error;
});

await step('desktop state', async () => {
  const [app, desk] = [await rpc.appLocked(), await rpc.desktopLocked()];
  if (app) throw new Error('an app is open; return to the desktop first');
  return `app lock=${app}, keypad lock=${desk}`;
});

const fap = new Uint8Array(readFileSync(fapPath));
await step('install / update FAP', async () => {
  const before = await helper.check(fap);
  if (before !== 'current') await helper.install(fap);
  const after = await helper.check(fap);
  if (after !== 'current') throw new Error(`still ${after}`);
  return `${before} -> ${after} (${fap.length} bytes)`;
});

await step(`start-up latency (${latencyRuns} runs)`, async () => {
  const rows = [];
  for (let i = 0; i < latencyRuns; i++) {
    await helper.stop();
    await sleep(300);
    const f0 = frames, shot = lastFrame;
    const t0 = performance.now();
    const v = await helper.version();
    const tv = performance.now() - t0;
    const fStart = frames - f0;
    const t1 = performance.now();
    await helper.stop();
    const ts = performance.now() - t1;
    await sleep(300);
    rows.push(`start ${helper.lastStart.ready} ms (app start answer ${helper.lastStart.request} ms), ` +
      `first request ${Math.round(tv)} ms, exit ${Math.round(ts)} ms, frames during start ${fStart}, ` +
      `screen after ${sameFrame(shot, lastFrame) ? 'unchanged' : 'CHANGED'}, protocol ${v}`);
  }
  return `\n     ${rows.join('\n     ')}`;
});

await step('cli uptime', async () => firstLine(await rpc.cli('uptime')));
await step('cli free', async () => firstLine(await rpc.cli('free')));
await step('cli storage list /ext/apps/Tools', async () => {
  const out = await rpc.cli('storage list /ext/apps/Tools');
  if (!out.includes('fwr_helper.fap')) throw new Error(`helper not listed: ${out}`);
  return `${out.split('\n').length} lines`;
});
await step('cli loader info (helper holds the loader)', async () => firstLine(await rpc.cli('loader info')));
await step('cli help (long output)', async () => `${(await rpc.cli('help')).length} chars`);
await step('cli top: timeout then Ctrl-C', async () => {
  try {
    await rpc.cli('top', 2);
  } catch (e) {
    if (e.code !== 'timeout') throw e;
    return `timed out as expected, ${e.output.length} chars of output`;
  }
  throw new Error('top returned without timeout');
});
await step('cli after Ctrl-C still works', async () => firstLine(await rpc.cli('uptime')));
await step('start_rpc_session is refused', async () => {
  try { await rpc.cli('start_rpc_session'); } catch (e) { return e.message; }
  throw new Error('was accepted');
});

if (flag('--matrix')) {
  // Commands without arguments only print usage when they are allowed to run.
  const probes = ['info power', 'device_info', 'uptime', 'date', 'free_blocks', 'power', 'input', 'storage',
    'loader', 'neofetch', 'log', 'led', 'vibro', 'gpio', 'i2c', 'sysctl', 'crypto', 'bt', 'update', 'js',
    'ir', 'subghz', 'rfid', 'ikey', 'onewire', 'buzzer'];
  const table = [];
  for (const line of probes) {
    let res;
    try {
      const out = await rpc.cli(line, line === 'log' ? 1.5 : 10);
      const info = helper.lastInfo || [];
      if (info.includes('fallback')) res = 'refused -> helper fallback';
      else if (out.includes('cannot be run while an application is open')) res = 'REFUSED';
      else res = `runs: ${firstLine(out)}`;
    } catch (e) {
      res = e.code === 'timeout' ? 'runs (until Ctrl-C)' : `error: ${e.message}`;
    }
    table.push(`${line.padEnd(12)} ${res}`);
  }
  console.log(`---- command matrix ----\n${table.join('\n')}\n------------------------`);
}

if (flag('--led')) {
  // Blue, because the charge indicator (red/green) may already be on. Note that any `led` change replaces
  // the charge indicator until the charge state changes again (same as the native `led` command).
  await step('led blue via helper, then exit', async () => {
    const outs = [await rpc.cli('led r 0'), await rpc.cli('led g 0'), await rpc.cli('led b 255')];
    const info = helper.lastInfo;
    await helper.stop();
    return `outputs ${JSON.stringify(outs)}, info ${JSON.stringify(info)}; helper exited - LED should stay blue for 8 s`;
  });
  await sleep(8000);
  await step('led off', async () => {
    await rpc.cli('led b 0');
    await helper.stop();
    return 'the charge indicator stays off until the charge state changes (or set it again with led)';
  });
}

if (flag('--vibro')) {
  await step('vibro 0.4 s via helper', async () => {
    const a = await rpc.cli('vibro 1');
    await sleep(400);
    const b = await rpc.cli('vibro 0');
    return `outputs ${JSON.stringify([a, b])}, info ${JSON.stringify(helper.lastInfo)}`;
  });
}

if (flag('--lock')) {
  await step('keypad lock: helper still runs', async () => {
    await helper.stop();
    const wasLocked = await rpc.desktopLocked();
    if (!wasLocked) {
      await rpc.press('up');
      await sleep(600);
      await rpc.press('ok');   // first item of the lock menu: "Lock"
      await sleep(1200);
    }
    if (!(await rpc.desktopLocked())) throw new Error('could not lock the desktop');
    const shot = lastFrame;
    const out = await rpc.cli('uptime');
    await helper.stop();
    await sleep(300);
    const still = await rpc.desktopLocked();
    if (!wasLocked) await rpc.desktopUnlock();  // leave the device as we found it
    return `locked; uptime -> ${firstLine(out)}; still locked after: ${still}; ` +
      `screen ${sameFrame(shot, lastFrame) ? 'unchanged' : 'changed'}${wasLocked ? '' : '; unlocked again'}`;
  });
}

if (flag('--busy')) {
  await step('another app open: helper refuses to start', async () => {
    await helper.stop();
    // Keys are swallowed by the lock screen, so unlock for this test and lock again afterwards.
    const wasLocked = await rpc.desktopLocked();
    if (wasLocked) await rpc.desktopUnlock();
    await rpc.appStart('Passport');
    await sleep(800);
    let res;
    try {
      await rpc.cli('uptime');
      res = new Error('helper ran although Passport was open');
    } catch (e) {
      res = e.code === 'busy' ? `busy: ${e.message}` : e;
    }
    await rpc.press('back');
    await sleep(800);
    const closed = !(await rpc.appLocked());
    if (wasLocked) {
      await rpc.press('up');
      await sleep(600);
      await rpc.press('ok');
      await sleep(1200);
    }
    if (!closed) throw new Error('Passport still open after Back');
    if (res instanceof Error) throw res;
    return `${res}${wasLocked ? `; locked again: ${await rpc.desktopLocked()}` : ''}`;
  });
}

await helper.stop().catch(() => {});
const failed = results.filter(([ok]) => !ok).length;
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
conn.close();
process.exit(failed ? 1 : 0);
