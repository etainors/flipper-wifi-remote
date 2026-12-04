// Login for the live test scripts (link_bench.mjs, baud_sweep.mjs) against the Wi-Fi board.
// `--login` asks for the admin password on the terminal (not echoed) and stores the session token in a
// file outside the repository (FWR_TOKEN_FILE, default ~/.fwr-bench-token, mode 600), so later runs
// reuse it until it expires. The password itself is never stored.

import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const TOKEN_FILE = process.env.FWR_TOKEN_FILE || join(homedir(), '.fwr-bench-token');

/** http://host[:port] for a ws://host[:port]/ws URL. */
export function httpBase(wsUrl) {
  const u = new URL(wsUrl);
  return `${u.protocol === 'wss:' ? 'https' : 'http'}://${u.host}`;
}

function askHidden(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) { reject(new Error('--login needs a terminal')); return; }
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    let s = '';
    const done = (err) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
      if (err) reject(err); else resolve(s);
    };
    const onData = (buf) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') return done(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') s = s.slice(0, -1);
        else s += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/** Log in (asks for the password) and store the token. */
export async function login(base) {
  const password = await askHidden('Admin password: ');
  const r = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`login failed: ${j.error || r.status}${j.retry ? `, retry in ${j.retry} s` : ''}`);
  writeFileSync(TOKEN_FILE, j.token, { mode: 0o600 });
  console.log(`logged in, token stored in ${TOKEN_FILE}`);
  return j.token;
}

/** Token from --login or the token file; '' when there is none (backends without login). */
export async function sessionToken(base, args) {
  if (args.includes('--login')) return login(base);
  return existsSync(TOKEN_FILE) ? readFileSync(TOKEN_FILE, 'utf8').trim() : '';
}

export function forgetToken() { if (existsSync(TOKEN_FILE)) unlinkSync(TOKEN_FILE); }

/** JSON API call with the bearer token. */
export async function api(base, token, path, method = 'GET') {
  const r = await fetch(`${base}/${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error(`${path}: not logged in (run with --login)`);
  if (!r.ok || j.ok === false) throw new Error(`${path}: ${j.error || r.status}`);
  return j;
}
