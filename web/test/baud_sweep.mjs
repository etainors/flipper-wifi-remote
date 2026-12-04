// Finds the highest stable Expansion baud rate of the Wi-Fi board.
//   node web/test/baud_sweep.mjs [ws://host/ws] [--login] [--rates 230400,460800,...] [--size 65536] [--keep]
// For each rate: POST /api/baud, wait until the link is back at that rate, then run 50 pings and a
// write/read/verify of --size bytes (/ext/.fwr_bench.bin, removed afterwards) and count link errors.
// Stops at the first rate that fails. Afterwards the default 921600 is set again unless --keep is given.
// The rate change lasts until the board restarts.

import { Connection, RpcClient } from '../js/rpc.js';
import { api, httpBase, sessionToken } from './bench_session.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const url = args.find((a) => a.startsWith('ws')) || 'ws://flipper.local/ws';
const rates = opt('--rates', '230400,460800,921600,1000000,1500000,2000000,3000000,4000000').split(',').map(Number);
const size = Number(opt('--size', 65536));
const DEFAULT = 921600;
const PATH = '/ext/.fwr_bench.bin';
const ERR_KEYS = ['link_drops', 'checksum_errors', 'ack_timeouts', 'rx_timeouts', 'nacks', 'dropped_events', 'tx_overflows'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = httpBase(url);
const token = await sessionToken(base, args);

async function waitLink(baud, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const i = await api(base, token, 'api/info').catch(() => null);
    if (i && i.link.rpc && i.link.baud === baud) return i;
    await sleep(300);
  }
  throw new Error(`link did not come back at ${baud}`);
}

async function session() {
  const conn = new Connection(url, { reconnect: false, token });
  const rpc = new RpcClient(conn, { timeout: 15000 });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no rpc session')), 10000);
    rpc.addEventListener('session', () => { clearTimeout(t); resolve(); }, { once: true });
    conn.addEventListener('authfail', () => { clearTimeout(t); reject(new Error('login needed: run with --login')); });
    conn.connect();
  });
  return { conn, rpc };
}

async function trial(baud) {
  await api(base, token, `api/baud?value=${baud}`, 'POST');
  await sleep(500);
  const before = await waitLink(baud);
  const { conn, rpc } = await session();
  try {
    const times = [];
    for (let i = 0; i < 50; i++) {
      const t = performance.now();
      await rpc.ping(new Uint8Array(200).fill(0x5a));
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const data = new Uint8Array(size).map((_, i) => (i * 31 + 7) & 0xff);
    let t = performance.now();
    await rpc.write(PATH, data);
    const w = size / 1024 / ((performance.now() - t) / 1000);
    t = performance.now();
    const back = await rpc.read(PATH);
    const r = size / 1024 / ((performance.now() - t) / 1000);
    await rpc.remove(PATH);
    const same = back.length === data.length && back.every((b, i) => b === data[i]);
    const after = await api(base, token, 'api/info');
    const errs = ERR_KEYS.map((k) => [k, after.link[k] - before.link[k]]).filter(([, v]) => v);
    return { ok: same && !errs.length, median: times[25], write: w, read: r, same, errs };
  } finally {
    conn.close();
  }
}

const results = [];
try {
  for (const baud of rates) {
    let res;
    try {
      res = await trial(baud);
    } catch (err) {
      res = { ok: false, error: err.message };
    }
    results.push([baud, res]);
    console.log(`${String(baud).padStart(7)}: ` + (res.error ? `FAILED (${res.error})`
      : `ping 200 B median ${res.median.toFixed(1)} ms, write ${res.write.toFixed(1)} KB/s, read ${res.read.toFixed(1)} KB/s` +
        `${res.same ? '' : ', CONTENT MISMATCH'}${res.errs.length ? `, errors ${res.errs.map(([k, v]) => `${k} ${v}`).join(' ')}` : ''}` +
        (res.ok ? '' : ' -> unstable')));
    if (!res.ok) break;
  }
} finally {
  if (!args.includes('--keep')) {
    await api(base, token, `api/baud?value=${DEFAULT}`, 'POST').catch(() => {});
    await waitLink(DEFAULT).then(() => console.log(`back at ${DEFAULT}`), (e) => console.log(e.message));
  }
}
const good = results.filter(([, r]) => r.ok).map(([b]) => b);
console.log(good.length ? `highest stable rate: ${Math.max(...good)}` : 'no stable rate found');
process.exit(0);
