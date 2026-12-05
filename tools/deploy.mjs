#!/usr/bin/env node
// Build and deploy to the Wi-Fi board over the network (docs/ARCHITECTURE.md §6, docs/PROTOCOL.md §2.4).
//
//   node tools/deploy.mjs                 build and upload the web app, then the firmware
//   node tools/deploy.mjs --web           web app only (LittleFS image of web/ -> "assets", no restart)
//   node tools/deploy.mjs --firmware      firmware only (inactive A/B slot, restart, wait for it to confirm)
//   node tools/deploy.mjs --broken-test   rollback test: upload a build that never confirms itself and check
//                                         that the board goes back to the running firmware by itself
//
// Options: --host http://name.local[:port] (default $FWR_HOST or http://flipper.local), --login (ask for the
// admin password, not echoed; the token is kept in $FWR_TOKEN_FILE or ~/.fwr-bench-token, outside the
// repository), --no-build (upload what was built last), --status (only show the firmware slots).
// Build: $PIO (default "pio") is run in firmware/; set REQUESTS_CA_BUNDLE etc. as your PlatformIO needs.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { login, sessionToken, TOKEN_FILE } from '../web/test/bench_session.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FW = join(ROOT, 'firmware');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const has = (name) => args.includes(name);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kb = (n) => `${Math.round(n / 1024)} KB`;

function die(msg) {
  console.error(`deploy: ${msg}`);
  process.exit(1);
}

function pio(env, ...extra) {
  const cmd = process.env.PIO || 'pio';
  console.log(`$ ${cmd} run -e ${env} ${extra.join(' ')}`.trim());
  const r = spawnSync(cmd, ['run', '-e', env, ...extra], { cwd: FW, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (r.error) die(`cannot run ${cmd}: ${r.error.message} (set PIO to your PlatformIO)`);
  if (r.status !== 0) {
    process.stderr.write(r.stdout.slice(-4000) + r.stderr.slice(-2000));
    die(`build failed (${env})`);
  }
}

// Resolve the name once: mDNS lookups can be slow on some systems, and we poll the board.
async function baseUrl(host) {
  const u = new URL(host);
  try {
    const { address, family } = await lookup(u.hostname);
    u.hostname = family === 6 ? `[${address}]` : address;
  } catch {
    die(`cannot find ${u.hostname} (is the board on this network?)`);
  }
  return u.origin;
}

let base = '';
let token = '';

async function call(path, { method = 'GET', body, headers = {}, timeout = 15000 } = {}) {
  const r = await fetch(`${base}/${path}`, {
    method, body,
    headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(timeout),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
}

async function otaInfo() {
  const r = await call('api/ota');
  if (r.status === 404) die('the board has no update support yet (firmware before 0.5.0: flash once over USB)');
  return r;
}

function show(info) {
  console.log(`  running ${info.version} from ${info.running} (${info.state})`);
  if (info.other) console.log(`  other slot ${info.other.slot}: ${info.other.version || 'empty'} (${info.other.state})`);
  if (info.rolled_back_from) console.log(`  last rollback from ${info.rolled_back_from}`);
}

async function upload(target, file) {
  const body = readFileSync(file);
  const sha = createHash('sha256').update(body).digest('hex');
  console.log(`uploading ${target}: ${kb(body.length)}, sha256 ${sha.slice(0, 16)}…`);
  const t0 = Date.now();
  const r = await call(`api/ota/${target}`, {
    method: 'POST', body, timeout: 180000,
    headers: { 'content-type': 'application/octet-stream', 'x-content-sha256': sha },
  });
  if (!r.ok) die(`${target} upload failed: ${r.error || `HTTP ${r.status}`}`);
  const s = (Date.now() - t0) / 1000;
  console.log(`  ok in ${s.toFixed(1)} s (${kb(body.length / s)}/s)${r.slot ? `, written to ${r.slot}` : ''}`);
  return r;
}

// After a firmware upload: back up and no longer "pending" (confirmed, or rolled back by the bootloader).
async function waitConfirmed() {
  const start = Date.now();
  let last = '';
  await sleep(3000);
  while (Date.now() - start < 180000) {
    let info = null;
    try { info = await call('api/ota', { timeout: 5000 }); } catch { /* restarting */ }
    const line = !info || !info.version ? 'waiting for the board…'
      : info.status === 401 ? 'logged out by the restart'
        : `running ${info.version} from ${info.running} (${info.state})`;
    if (line !== last) { console.log(`  ${Math.round((Date.now() - start) / 1000)} s: ${line}`); last = line; }
    if (info && info.status === 401) die('the board no longer knows the token; run again with --login to check it');
    if (info && info.version && info.state !== 'pending') return info;
    await sleep(2000);
  }
  die('the board did not come back within 3 minutes (USB reflash may be needed, see README)');
}

async function main() {
  if (has('--help') || has('-h')) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 15).join('\n').replace(/^\/\/ ?/gm, ''));
    return;
  }
  const broken = has('--broken-test');
  const status = has('--status');
  let web = has('--web'), fw = has('--firmware') || broken;
  if (!web && !fw && !status) web = fw = true;
  const host = opt('--host', process.env.FWR_HOST || 'http://flipper.local');

  if (!has('--no-build') && !status) {
    if (web) pio('devboard', '-t', 'buildfs');  // packs web/ (gzip) and makes littlefs.bin
    if (fw) pio(broken ? 'devboard-broken' : 'devboard');
  }

  base = await baseUrl(host);
  token = await sessionToken(base, args);
  let info = await otaInfo();
  if (info.status === 401) {
    if (!process.stdin.isTTY) die(`not logged in: run with --login in a terminal (token file ${TOKEN_FILE})`);
    console.log('not logged in');
    token = await login(base);
    info = await otaInfo();
  }
  if (!info.version) die(`unexpected answer from ${host}: HTTP ${info.status}`);
  console.log(`board at ${host}`);
  show(info);
  if (status) return;

  if (web) {
    await upload('assets', join(FW, '.pio', 'build', 'devboard', 'littlefs.bin'));
    console.log('  web app replaced; reload open pages');
  }
  if (!fw) return;

  if (info.state === 'pending') die('the running firmware has not confirmed itself yet; try again in a minute');
  const from = info.running, target = info.other && info.other.slot;
  if (broken) {
    console.log(`rollback test: ${target} gets a build that never confirms itself; ${from} (${info.version}, ${info.state}) is where the board must return`);
  }
  const env = broken ? 'devboard-broken' : 'devboard';
  const r = await upload('firmware', join(FW, '.pio', 'build', env, 'firmware.bin'));
  console.log('  the board restarts into it; waiting until it confirms itself (or rolls back, up to ~2 minutes)');
  const after = await waitConfirmed();
  show(after);
  if (broken) {
    if (after.running === from && after.rolled_back_from === r.slot) console.log(`ROLLBACK OK: back on ${from} by itself`);
    else die(`rollback test failed: running ${after.version} from ${after.running}`);
  } else if (after.running === r.slot && after.version === r.version) {
    console.log(`FIRMWARE OK: ${after.version} confirmed in ${after.running}`);
  } else {
    die(`the new firmware did not confirm itself; the board went back to ${after.version} in ${after.running}`);
  }
}

main().catch((err) => die(err.message));
