// Updates over Wi-Fi (Wi-Fi board only, docs/PROTOCOL.md §2.4): firmware into the inactive A/B slot and the
// web app's LittleFS image into the "assets" partition. Used by the setup page; otaText() also by the remote
// page for the {"type":"ota"} progress messages on the WebSocket.

import { getToken } from './session.js';

const KB = 1024;

function size(n) {
  return n >= KB * KB ? `${(n / KB / KB).toFixed(2)} MB` : `${Math.round(n / KB)} KB`;
}

/** One line for an {"type":"ota"} WebSocket message. */
export function otaText(m) {
  const what = m.target === 'assets' ? 'Web app update' : 'Firmware update';
  switch (m.state) {
    case 'writing':
      return m.total ? `${what}: ${Math.floor((100 * (m.done || 0)) / m.total)} % of ${size(m.total)}` : `${what}: writing`;
    case 'verifying': return `${what}: verifying`;
    case 'ok': return m.reboot ? `${what}: done, the board restarts` : `${what}: done, reload the page`;
    case 'error': return `${what} failed: ${m.error || 'unknown error'}`;
    default: return `${what}: ${m.state}`;
  }
}

/** Short description of GET /api/ota for people. */
export function firmwareText(info) {
  const lines = [`Firmware ${info.version}, running from ${info.running}${info.state === 'pending' ? ' (not confirmed yet)' : ''}`];
  if (info.other) {
    lines.push(info.other.version
      ? `Other slot ${info.other.slot}: ${info.other.version} (${info.other.state})`
      : `Other slot ${info.other.slot}: empty`);
  }
  if (info.rolled_back_from) lines.push(`Rolled back from ${info.rolled_back_from} (that image did not confirm itself)`);
  return lines;
}

/** Which upload a file is, from its name and size: 'assets' (whole LittleFS image) or 'firmware'. */
export function guessTarget(file, assetsSize) {
  if (/littlefs|assets|spiffs/i.test(file.name) || (assetsSize && file.size === assetsSize)) return 'assets';
  return 'firmware';
}

/**
 * POST a file to /api/ota/<target> with upload progress. Resolves with the JSON answer (ok, error, ...).
 * XMLHttpRequest because fetch() has no upload progress.
 */
export function upload(target, file, { token, onProgress, base = '' } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${base}api/ota/${target}`);
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      data.httpStatus = xhr.status;
      resolve(data);
    };
    xhr.onerror = () => reject(new Error('the board does not answer'));
    xhr.send(file);
  });
}

/**
 * After a firmware upload: waits until the board is back and its firmware is no longer "pending" (it either
 * confirmed itself, or did not and the board restarted into the previous slot). Resolves with GET /api/ota.
 * `get` defaults to fetch() with the login token; the token survives the board's restart.
 */
export async function waitForConfirmed(onWait, { get = getOta, timeoutMs = 180000, everyMs = 3000, firstDelayMs = 3000 } = {}) {
  const start = Date.now();
  await sleep(firstDelayMs);  // the board answers, then restarts 1.5 s later
  while (Date.now() - start < timeoutMs) {
    let info = null;
    try { info = await get(); } catch { /* restarting */ }
    if (info && info.version) {
      if (info.state !== 'pending') return info;
      if (onWait) onWait(`Running ${info.version} from ${info.running}, waiting for it to confirm itself…`);
    } else if (onWait) {
      onWait('Waiting for the board to come back…');
    }
    await sleep(everyMs);
  }
  throw new Error('the board did not come back');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getOta() {
  const token = getToken();
  const r = await fetch('api/ota', { cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
