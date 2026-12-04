// Link benchmark against a running backend and a real Flipper Zero.
//   node web/test/link_bench.mjs [ws://host/ws] [--login] [--size 32768] [--pings 50] [--menu] [--seconds 10]
// --login asks for the admin password of the Wi-Fi board (see bench_session.mjs); later runs reuse the token.
// Measures RPC round-trip time (ping), storage write and read throughput (writes and removes
// /ext/.fwr_bench.bin) and the screen stream. With --menu it also measures the interactive frame
// rate: it opens the main menu with OK, moves Down/Up as fast as frames come back, then presses Back.
// Only use --menu when the Flipper shows the desktop.

import { Connection, RpcClient } from '../js/rpc.js';
import { api, httpBase, sessionToken } from './bench_session.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? Number(args[i + 1]) : def;
};
const url = args.find((a) => a.startsWith('ws')) || 'ws://127.0.0.1:8080/ws';
const size = opt('--size', 32768);
const pings = opt('--pings', 50);
const seconds = opt('--seconds', 10);
const menu = args.includes('--menu');
const PATH = '/ext/.fwr_bench.bin';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = httpBase(url);
const token = await sessionToken(base, args);
const conn = new Connection(url, { reconnect: false, token });
const rpc = new RpcClient(conn, { timeout: 15000 });
let frames = 0;
rpc.addEventListener('frame', () => { frames++; });

const session = new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('no rpc session')), 10000);
  rpc.addEventListener('session', () => { clearTimeout(t); resolve(); }, { once: true });
  conn.addEventListener('authfail', () => { clearTimeout(t); reject(new Error('login needed: run with --login')); });
});
conn.connect();
await session;
console.log(`backend: ${conn.hello.backend} ${conn.hello.version}`);
const info = token ? await api(base, token, 'api/info').catch(() => null) : null;
if (info) console.log(`link: ${info.link.baud} baud, Wi-Fi RSSI ${info.rssi} dBm`);

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

// Ping round trips (empty payload and a 200-byte payload, which spans 4 Expansion data frames).
for (const len of [0, 200]) {
  const times = [];
  const data = new Uint8Array(len).fill(0x5a);
  for (let i = 0; i < pings; i++) {
    const t = performance.now();
    await rpc.ping(data);
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  console.log(`ping ${len} B: median ${pct(times, 0.5).toFixed(1)} ms, p95 ${pct(times, 0.95).toFixed(1)} ms`);
}

// Storage throughput.
const data = new Uint8Array(size).map((_, i) => (i * 31 + 7) & 0xff);
let t = performance.now();
await rpc.write(PATH, data);
let dt = (performance.now() - t) / 1000;
console.log(`write ${size} B: ${dt.toFixed(2)} s, ${(size / 1024 / dt).toFixed(1)} KB/s`);
t = performance.now();
const back = await rpc.read(PATH);
dt = (performance.now() - t) / 1000;
const same = back.length === data.length && back.every((b, i) => b === data[i]);
console.log(`read  ${size} B: ${dt.toFixed(2)} s, ${(size / 1024 / dt).toFixed(1)} KB/s${same ? '' : ' CONTENT MISMATCH'}`);
await rpc.remove(PATH);

// Passive screen stream: frames arrive only when the screen changes.
await rpc.startScreenStream();
frames = 0;
await sleep(seconds * 1000);
console.log(`screen stream (passive): ${frames} frames in ${seconds} s = ${(frames / seconds).toFixed(1)} fps`);

if (menu) {
  if (await rpc.appLocked()) {
    console.log('menu test skipped: an app is open');
  } else if (await rpc.desktopLocked()) {
    console.log('menu test skipped: desktop is keypad-locked');
  } else {
    await rpc.press('ok');
    await sleep(800);
    frames = 0;
    let moves = 0;
    const end = performance.now() + seconds * 1000;
    const lat = [];
    while (performance.now() < end) {
      const before = frames;
      const t0 = performance.now();
      await rpc.press(moves % 2 ? 'up' : 'down');
      moves++;
      while (frames === before && performance.now() - t0 < 1000) await sleep(2);
      lat.push(performance.now() - t0);
    }
    const got = frames;
    await rpc.press('back');
    lat.sort((a, b) => a - b);
    console.log(`menu: ${moves} moves, ${got} frames in ${seconds} s = ${(got / seconds).toFixed(1)} fps; ` +
      `press-to-frame median ${pct(lat, 0.5).toFixed(0)} ms, p95 ${pct(lat, 0.95).toFixed(0)} ms`);
  }
}
await rpc.stopScreenStream().catch(() => {});
if (info) {
  const after = await api(base, token, 'api/info').catch(() => null);
  if (after) {
    const keys = ['link_drops', 'checksum_errors', 'ack_timeouts', 'rx_timeouts', 'nacks', 'dropped_events', 'tx_overflows'];
    console.log(`link errors during the run: ${keys.map((k) => `${k} ${after.link[k] - info.link[k]}`).join(', ')}`);
  }
}
conn.close();
process.exit(0);
