// Live test of the Wi-Fi tools on the board (docs/PROTOCOL.md §2.5). Uses the same login token file as
// link_bench.mjs (bench_session.mjs).
//
//   node web/test/recon_live.mjs [--host http://flipper.local] [--login] status
//   node web/test/recon_live.mjs enable 1|0
//   node web/test/recon_live.mjs run <job> ['{"param":1}'] [--save out.json] [--blob out.pcap]
//   node web/test/recon_live.mjs selftest          # radio-test online and 15 s offline, checks the rejoin
//
// Only run the tools against networks and hosts you own or may test.

import { lookup } from 'node:dns/promises';
import { writeFileSync } from 'node:fs';
import { ReconClient, phaseText } from '../js/recon/client.js';
import { sessionToken, TOKEN_FILE } from './bench_session.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const host = opt('--host', process.env.FWR_HOST || 'http://flipper.local');
const saveTo = opt('--save');
const blobTo = opt('--blob');

function die(msg) { console.error(msg); process.exit(1); }

async function baseUrl(h) {
  const u = new URL(h);
  try {
    const { address, family } = await lookup(u.hostname);
    u.hostname = family === 6 ? `[${address}]` : address;
  } catch { die(`cannot find ${u.hostname} (is the board on this network?)`); }
  return u.origin;
}

const base = await baseUrl(host);
const token = await sessionToken(base, args);
const rest = args.filter((a) => a !== '--login');
if (!token) die(`not logged in: run with --login in a terminal (token file ${TOKEN_FILE})`);

async function api(path, { method = 'GET', form } = {}) {
  const headers = { authorization: `Bearer ${token}` };
  let body;
  if (form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const r = await fetch(`${base}/${path}`, { method, headers, body, signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  j.httpStatus = r.status;
  return j;
}

const client = new ReconClient({ api });
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s`;
let lastLine = '';
const onPhase = (p) => {
  const line = phaseText(p);
  if (line !== lastLine || p.phase === 'offline') console.log(`${stamp()}  ${line}`);
  lastLine = line;
};

async function run(job, params) {
  const r = await client.run(job, params, { onPhase });
  console.log(`${stamp()}  ${job}: ${r.state} in ${r.elapsed_ms} ms`);
  return r;
}

const [cmd, ...more] = rest;
if (cmd === 'status' || !cmd) {
  console.log(JSON.stringify(await api('api/recon'), null, 2));
} else if (cmd === 'enable') {
  console.log(JSON.stringify(await api('api/recon/enable', { method: 'POST', form: { enabled: more[0] === '0' ? '0' : '1' } })));
} else if (cmd === 'run') {
  const r = await run(more[0], more[1] ? JSON.parse(more[1]) : {});
  const text = JSON.stringify(r.result, null, 2);
  if (saveTo) { writeFileSync(saveTo, text); console.log(`result saved to ${saveTo}`); } else console.log(text);
  if (blobTo && r.blob) {
    const b = await fetch(`${base}/api/recon/blob?id=${r.id}`, { headers: { authorization: `Bearer ${token}` } });
    writeFileSync(blobTo, Buffer.from(await b.arrayBuffer()));
    console.log(`file saved to ${blobTo}`);
  }
} else if (cmd === 'selftest') {
  const a = await run('radio-test', { seconds: 3 });
  if (a.result.offline !== false) die('online test: expected offline=false');
  const b = await run('radio-test', { seconds: 15, offline: true });
  if (b.result.offline !== true) die('offline test: expected offline=true');
  const s = await api('api/recon');
  console.log(`back online: channel ${s.network.channel}, rssi ${s.network.rssi}, temperature ${s.temperature_c} °C`);
  console.log('selftest passed');
} else {
  die(`unknown command ${cmd}`);
}
