// Web app entry: wires the RPC client to the device view, file browser, CLI console and device panel.

import { Connection, RpcClient } from './rpc.js';
import { FileType } from './proto.js';
import { Screen } from './screen.js';
import { HELPER_PATH } from './helper.js';
import { getToken, logout } from './session.js';
import { neonColor } from './neon.js';
import { otaText } from './ota.js';
import { initRecon } from './recon/ui.js';
import { initBoardLed } from './boardled.js';
import { initBoardInfo } from './boardinfo.js';
import { BUTTHURT_MAX, DOLPHIN_PATH, moodText, parseDolphin, withButthurt } from './dolphin.js';

const $ = (id) => document.getElementById(id);
const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
const conn = new Connection(wsUrl, { token: getToken() });
const rpc = new RpcClient(conn);
const screen = new Screen($('screen'));
let deviceName = '';

// ------------------------------------------------------------- status ----
function pill(id, on) {
  const el = $(id);
  el.classList.toggle('up', on);
  el.classList.toggle('down', !on);
}
function message(text) { $('msg').textContent = text; }

conn.addEventListener('open', () => pill('pill-backend', true));
conn.addEventListener('close', () => {
  pill('pill-backend', false);
  if (!conn.takenOver) message('backend disconnected, retrying…');
});
$('takeover').addEventListener('click', async () => {
  $('takeover').hidden = true;
  message(conn.open ? 'taking control…' : 'connecting…');
  try {
    await conn.takeControl();
  } catch (err) {
    message(`take control: ${err.message}`);
    showRole();
  }
});

// Viewer: another client (another tab, a script) controls the Flipper. This page keeps showing the screen
// and feeding the TV view, but its controls are disabled until "Take control".
const CONTROLS = ['disc', 'back', 'unlock', 'auto-unlock-opt', 'tab-files', 'tab-cli', 'tab-device', 'tab-wifi'];
function showRole() {
  const viewer = conn.viewer;
  document.body.classList.toggle('viewer', viewer);
  for (const id of CONTROLS) $(id).inert = viewer;
  $('takeover').hidden = !(viewer || conn.takenOver);
  if (viewer) {
    Object.keys(held).forEach(keyUp);
    showLock(null);
    message('watching: another client is in control');
  } else if (conn.takenOver) {
    message('another client took over the connection');
  }
}
conn.addEventListener('role', () => showRole());
conn.addEventListener('hello', (e) => {
  const h = e.detail;
  $('pill-backend').textContent = h.backend;
  $('pill-backend').title = h.version ? `${h.backend} ${h.version}` : h.backend;  // firmware or bridge version
  const login = !!(h.caps && h.caps.auth === 'password');
  $('settings').hidden = !login;
  $('logout').hidden = !login;
  const mode = rpc.cliMode;
  $('cli-off').hidden = mode !== 'none';
  $('cli-form').hidden = mode === 'none';
  $('cli-hint-native').hidden = mode !== 'native';
  $('cli-hint-helper').hidden = mode !== 'helper';
  for (const id of ['led-set', 'led-off', 'neon', 'vibro', 'bl-on', 'bl-off']) $(id).disabled = mode === 'none';
  document.querySelectorAll('#swatches .sw').forEach((b) => { b.disabled = mode === 'none'; });
  if (h.caps && h.caps.board_led && !boardLed) boardLed = initBoardLed($);
  if (h.caps && h.caps.recon) initRecon(conn);  // Wi-Fi tools switched on in the board's settings
});
// The backend wants a login (Wi-Fi board): no token, an expired one, or we were logged out.
conn.addEventListener('authfail', (e) => {
  location.replace(`login.html${e.detail === 'logged out' ? '?out=1' : ''}`);
});
$('logout').addEventListener('click', async () => {
  conn.close();
  await logout();
  location.replace('login.html?out=1');
});

conn.addEventListener('control', (e) => {
  if (e.detail.type === 'ota') message(otaText(e.detail));  // an update started from the setup page or deploy
});

conn.addEventListener('status', (e) => {
  const s = e.detail;
  pill('pill-flipper', !!s.flipper);
  pill('pill-rpc', !!(s.flipper && s.rpc));
  $('screen').classList.toggle('stale', !(s.flipper && s.rpc));
  tvState();
  if (conn.viewer || conn.takenOver) showRole();
  else if (!s.flipper) message('Flipper not connected');
});

rpc.addEventListener('frame', (e) => { screen.draw(e.detail); tvSend({ type: 'frame', data: e.detail }); });
rpc.addEventListener('session', async () => {
  if (conn.viewer) return;  // the controller runs the screen stream; frames reach viewers too
  message('');
  try {
    await rpc.startScreenStream();
  } catch (err) {
    message(`screen stream: ${err.message}`);
  }
  watchLock();
  if (!deviceName) loadDevice();
  if (!filesLoaded) listDir($('f-path').value);
  if (rpc.cliMode === 'helper' && !helperChecked) checkHelper();
  if (bhPending !== null) checkDolphin();
  if (localStorage.getItem(NEON_LEFT) && !neon) {  // a neon left running by a closed or reloaded page
    localStorage.removeItem(NEON_LEFT);
    if (boardLed) boardLed.flipperNeonStopped();
    if (rpc.cliMode !== 'none') setLed(0, 0, 0);
  }
});

// ------------------------------------------------------------ buttons ----
const LONG_MS = 500;
const held = {};

// Key events wait for keyGate: a key press first stops the neon LED (and, in helper mode, closes the
// helper app so the key reaches the Flipper's own screen). Chaining keeps the events in order.
let keyGate = Promise.resolve();
function send(key, type) {
  keyGate.then(() => rpc.input(key, type)).catch((err) => message(`input: ${err.message}`));
}
function keyDown(key) {
  if (held[key] || conn.viewer) return;
  if ($('screen').classList.contains('bl-off')) {
    $('screen').classList.remove('bl-off');  // any key lights the Flipper's backlight
    tvState();
  }
  if (neon) keyGate = stopNeon(true);
  if (locked && $('auto-unlock').checked) keyGate = keyGate.then(() => unlock(true));
  send(key, 'press');
  const h = { long: false };
  h.timer = setTimeout(() => { h.long = true; send(key, 'long'); }, LONG_MS);
  held[key] = h;
  document.querySelector(`[data-k=${key}]`).classList.add('on');
}
function keyUp(key) {
  const h = held[key];
  if (!h) return;
  clearTimeout(h.timer);
  if (!h.long) send(key, 'short');
  send(key, 'release');
  delete held[key];
  document.querySelector(`[data-k=${key}]`).classList.remove('on');
}

document.querySelectorAll('.b').forEach((b) => {
  const key = b.dataset.k;
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); keyDown(key); });
  b.addEventListener('pointerup', () => keyUp(key));
  b.addEventListener('pointercancel', () => keyUp(key));
});

const KEYS = ['up', 'down', 'left', 'right', 'ok', 'back'];
const KEYMAP = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'ok', ' ': 'ok', Backspace: 'back', Escape: 'back',
};
const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
addEventListener('keydown', (e) => {
  const key = KEYMAP[e.key];
  if (!key || typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  if (!e.repeat) keyDown(key);
});
addEventListener('keyup', (e) => {
  const key = KEYMAP[e.key];
  if (!key || !held[key]) return;
  e.preventDefault();
  keyUp(key);
});
addEventListener('blur', () => Object.keys(held).forEach(keyUp));

// --------------------------------------------------------- keypad lock ----
// The Flipper pushes its lock state after a desktop status subscription (protobuf 0.25+); firmware without
// it is polled instead. Unlocking uses RPC desktop unlock, or Back x3 where that is missing.
let locked = null;  // true / false, null while unknown
let lockPoll = null;
const AUTO_UNLOCK = 'fwr-auto-unlock';

function showLock(v) {
  locked = v;
  const p = $('pill-lock');
  p.hidden = v === null;
  p.textContent = v ? 'locked' : 'unlocked';
  pill('pill-lock', !v);
  $('unlock').hidden = v !== true;
  tvState();
}

async function watchLock() {
  clearInterval(lockPoll);
  lockPoll = null;
  try {
    await rpc.desktopSubscribe();
  } catch {
    lockPoll = setInterval(() => rpc.desktopLocked().then(showLock).catch(() => {}), 3000);
  }
  try { showLock(await rpc.desktopLocked()); } catch { showLock(null); }
}

/** Unlock the keypad. quiet: part of a key press (auto unlock), errors go to the key's message. */
async function unlock(quiet = false) {
  if (!quiet) message('unlocking…');
  try {
    try {
      await rpc.desktopUnlock();
    } catch {
      await rpc.unlockWithBack();
    }
    if (lockPoll) showLock(await rpc.desktopLocked());
    else await sleep(150);  // the pushed state follows within about 100 ms; let the lock screen close
    if (!quiet) message('');
  } catch (err) {
    message(`unlock: ${err.message}`);
  }
}

rpc.addEventListener('lock', (e) => showLock(e.detail));
rpc.addEventListener('down', () => { clearInterval(lockPoll); lockPoll = null; showLock(null); });
$('unlock').addEventListener('click', () => unlock());
$('auto-unlock').checked = localStorage.getItem(AUTO_UNLOCK) === '1';
$('auto-unlock').addEventListener('change', (e) => localStorage.setItem(AUTO_UNLOCK, e.target.checked ? '1' : '0'));

// ------------------------------------------------------------- TV view ----
// tv.html shows only the screen, for a TV. Two ways to get it there:
// - "TV view" opens it in a tab, which the user casts with Chrome's Cast tab. That tab gets frames from this
//   page over a BroadcastChannel (no second backend connection, which would take over this one) and may
//   send keys back.
// - "Cast" (Presentation API, secure contexts only: HTTPS or localhost) asks Chrome to show tv.html on a
//   Cast device itself. Chrome renders it in a hidden tab of its own, out of reach of BroadcastChannel, so
//   frames go over the PresentationConnection: binary messages are frames, text messages are JSON state.
const tv = new BroadcastChannel('fwr-tv');
let cast = null;  // open PresentationConnection
function tvSend(msg) {
  tv.postMessage(msg);
  if (cast && cast.state === 'connected') {
    try { cast.send(msg.type === 'frame' ? msg.data.slice().buffer : JSON.stringify(msg)); } catch { /* closing */ }
  }
}
function tvState() {
  const s = conn.status;
  tvSend({
    type: 'state', live: !!(s.flipper && s.rpc), locked, name: deviceName,
    dim: $('screen').classList.contains('bl-off'),
  });
}
function tvHello() {
  tvState();
  if (screen.frame) tvSend({ type: 'frame', data: screen.frame });
}
function tvMessage(m) {
  if (m.type === 'hello') tvHello();
  else if (m.type === 'key' && KEYS.includes(m.key)) {
    if (m.down) keyDown(m.key); else keyUp(m.key);
  }
}
tv.addEventListener('message', (e) => tvMessage(e.data || {}));
$('tv').addEventListener('click', () => window.open('tv.html', 'fwr-tv'));

function castShow(on, title) {
  $('cast').textContent = on ? 'Stop casting' : 'Cast';
  $('cast').classList.toggle('on', on);
  if (title) $('cast').title = title;
}
function useCast(c) {
  cast = c;
  c.binaryType = 'arraybuffer';
  castShow(true);
  c.onconnect = () => { castShow(true); tvHello(); };
  c.onmessage = (e) => { try { tvMessage(JSON.parse(e.data)); } catch { /* ignore */ } };
  c.onclose = c.onterminate = () => { if (cast === c) { cast = null; castShow(false); } };
  if (c.state === 'connected') tvHello();
}
// No feature checks: on pages where Chrome withholds the Presentation API (plain http://), the click fails
// and the error shows in the console and the status line.
$('cast').hidden = false;
let castRequest = null;
$('cast').addEventListener('click', async () => {
  if (cast) { cast.terminate(); return; }
  try {
    if (!castRequest) {
      castRequest = new PresentationRequest([new URL('tv.html', location.href).href]);
      castRequest.addEventListener('connectionavailable', (e) => useCast(e.connection));
    }
    useCast(await castRequest.start());
  } catch (err) {
    console.error('cast:', err);
    message(`cast: ${err.name}: ${err.message}`);
  }
});

$('png').addEventListener('click', async () => {
  if (!screen.frame) return;
  download(await screen.toPng(), `screen-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
});

// --------------------------------------------------------------- tabs ----
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === `tab-${b.dataset.tab}`));
  if (b.dataset.tab === 'cli') $('cli-line').focus();
}));

// -------------------------------------------------------------- files ----
let filesLoaded = false;
let currentDir = '/ext';
let currentEntries = [];

const joinPath = (dir, name) => (dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`);
const parentOf = (p) => p.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';
function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
function fileStatus(text) { $('f-status').textContent = text; }

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function listDir(path) {
  path = path.trim() || '/';
  fileStatus('loading…');
  try {
    const files = await rpc.list(path);
    files.sort((a, b) => (b.type - a.type) || a.name.localeCompare(b.name));
    currentDir = path;
    currentEntries = files;
    filesLoaded = true;
    $('f-path').value = path;
    renderFiles();
    fileStatus(`${files.length} item${files.length === 1 ? '' : 's'}`);
  } catch (err) {
    fileStatus(`error: ${err.message}`);
  }
}

function renderFiles() {
  const body = $('f-table').tBodies[0];
  body.replaceChildren();
  for (const f of currentEntries) {
    const tr = document.createElement('tr');
    const isDir = f.type === FileType.DIR;
    tr.className = isDir ? 'is-dir' : 'is-file';
    const name = document.createElement('td');
    const a = document.createElement('a');
    a.textContent = isDir ? `${f.name}/` : f.name;
    a.title = isDir ? 'Open folder' : 'Download';
    a.addEventListener('click', () => (isDir ? listDir(joinPath(currentDir, f.name)) : readFile(f)));
    name.append(a);
    const size = document.createElement('td');
    size.className = 'num';
    size.textContent = isDir ? '' : fmtSize(f.size);
    tr.append(name, size);
    body.append(tr);
  }
}

async function readFile(f) {
  const path = joinPath(currentDir, f.name);
  fileStatus(`reading ${f.name}…`);
  try {
    const data = await rpc.read(path, (done) => fileStatus(`reading ${f.name}: ${fmtSize(done)} / ${fmtSize(f.size)}`));
    download(new Blob([data]), f.name);
    fileStatus(`downloaded ${f.name} (${fmtSize(data.length)})`);
  } catch (err) {
    fileStatus(`read failed: ${err.message}`);
  }
}

async function uploadFiles(list) {
  for (const file of list) {
    const path = joinPath(currentDir, file.name);
    if (currentEntries.some((e) => e.name === file.name) && !confirm(`Replace ${path}?`)) continue;
    fileStatus(`uploading ${file.name} (${fmtSize(file.size)})…`);
    try {
      await rpc.write(path, new Uint8Array(await file.arrayBuffer()));
      const st = await rpc.stat(path);
      if (!st || st.size !== file.size) throw new Error(`size check failed (${st && st.size})`);
    } catch (err) {
      fileStatus(`upload failed: ${err.message}`);
      return;
    }
  }
  await listDir(currentDir);
  fileStatus(`uploaded ${list.length} file${list.length === 1 ? '' : 's'}`);
}

$('f-go').addEventListener('click', () => listDir($('f-path').value));
$('f-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') listDir($('f-path').value); });
$('f-up').addEventListener('click', () => listDir(parentOf(currentDir)));
$('f-refresh').addEventListener('click', () => listDir(currentDir));
$('f-upload').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) uploadFiles(files);
});

// ---------------------------------------------------------------- CLI ----
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const history = [];
let historyPos = 0;

function cliPrint(text, cls) {
  const out = $('cli-out');
  const span = document.createElement('span');
  if (cls) span.className = cls;
  span.textContent = text.replace(ANSI, '') + '\n';
  out.append(span);
  out.scrollTop = out.scrollHeight;
}

$('cli-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('cli-line');
  const line = input.value.trim();
  if (!line) return;
  history.push(line);
  historyPos = history.length;
  input.value = '';
  cliPrint(`>: ${line}`, 'cmd');
  input.disabled = true;
  try {
    const out = await runCli(line);
    if (out) cliPrint(out);
  } catch (err) {
    if (err.output) cliPrint(err.output);
    cliPrint(`[${err.message}]`, 'err');
  } finally {
    input.disabled = false;
    input.focus();
  }
});
$('cli-line').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();
  historyPos = Math.max(0, Math.min(history.length, historyPos + (e.key === 'ArrowUp' ? -1 : 1)));
  e.target.value = history[historyPos] || '';
});
$('cli-clear').addEventListener('click', () => $('cli-out').replaceChildren());

/**
 * rpc.cli() plus the helper prompts: "return to the desktop" when another app is open, and
 * "install the helper" when it is missing.
 */
async function runCli(line, timeoutSec) {
  try {
    const out = await rpc.cli(line, timeoutSec);
    $('cli-busy').hidden = true;
    $('cli-missing').hidden = true;
    return out;
  } catch (err) {
    $('cli-busy').hidden = err.code !== 'busy';
    $('cli-missing').hidden = err.code !== 'missing';
    if (err.code === 'busy') message('An app is open on the Flipper: return to the desktop and try again');
    if (err.code === 'missing') { message('Remote Helper app not installed: see the Device tab'); helperStatus('not installed'); }
    throw err;
  }
}

// -------------------------------------------------------- LED / vibro ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function ledStatus(text) { $('led-status').textContent = text; }

/** Mirror the LED color on the device picture's LED dot. */
function setDot(r, g, b) {
  const dot = $('dot');
  const c = `rgb(${r},${g},${b})`;
  dot.style.background = r || g || b ? c : '';
  dot.style.boxShadow = r || g || b ? `0 0 10px 3px ${c}` : '';
}

async function setLed(r, g, b) {
  ledStatus('…');
  try {
    for (const [ch, v] of [['r', r], ['g', g], ['b', b]]) {
      const out = await runCli(`led ${ch} ${v}`);
      if (out.trim()) throw new Error(out.trim());
    }
    setDot(r, g, b);
    ledStatus(r || g || b ? `LED ${r},${g},${b}` : 'LED off');
  } catch (err) {
    ledStatus(`LED: ${err.message}`);
  }
}

// Neon: red → magenta → blue → cyan → green → yellow, one round in 3 s. The color follows the clock, so the
// round takes 3 s however fast the backend is; consecutive colors differ in one channel, so each update is
// one `led` command. Any Flipper key, Set LED and LED off stop it; Vibrate does not.
let neon = null;  // {on, done, updates, t0, failed}
let boardLed = null;  // Wi-Fi board's own LED (boardled.js), when the backend has one
let boardInfo = null;  // Wi-Fi board health on the Device tab (boardinfo.js), when the backend is the board
// Set while the neon runs. A page closed or reloaded mid-neon leaves the Flipper LED on its last color and
// the board's neon running on its own: the next page load switches both back.
const NEON_LEFT = 'fwr-neon-running';

async function neonLoop(n) {
  const cur = [-1, -1, -1];
  let lag = 0;  // ms from picking a color until the Flipper shows it (running average of command time)
  try {
    while (n.on) {
      // Ask for the color of a moment `lag` ahead, so the LED is on time (and in step with the board's).
      const c = neonColor(performance.now() - n.t0 + lag);
      const t = performance.now();
      let sent = false;
      for (let k = 0; k < 3 && n.on; k++) {
        if (c[k] === cur[k]) continue;
        const out = await runCli(`led ${'rgb'[k]} ${c[k]}`);
        if (out.trim()) throw new Error(out.trim());
        cur[k] = c[k];
        if (cur.every((v) => v >= 0)) setDot(...cur);
        n.updates++;
        sent = true;
      }
      if (sent) lag = lag ? lag * 0.9 + (performance.now() - t) * 0.1 : performance.now() - t;
      if (!sent) await sleep(20);
      const s = (performance.now() - n.t0) / 1000;
      if (s > 1) ledStatus(`neon, ${(n.updates / s).toFixed(1)} updates/s`);
    }
  } catch (err) {
    n.failed = true;
    ledStatus(`neon: ${err.message}`);
    if (neon === n) { neon = null; $('neon').classList.remove('on'); localStorage.removeItem(NEON_LEFT); if (boardLed) boardLed.flipperNeonStopped(); }
  }
}

function startNeon() {
  if (neon) return;
  neon = { on: true, updates: 0, t0: performance.now() };
  neon.done = neonLoop(neon);
  localStorage.setItem(NEON_LEFT, '1');
  if (boardLed) boardLed.flipperNeonStarted(neon.t0);
  $('neon').classList.add('on');
  ledStatus('neon…');
}

/** Stop the neon and switch the LED off. forKey: also close the helper so a key press reaches the Flipper. */
async function stopNeon(forKey = false) {
  const n = neon;
  if (!n) return;
  neon = null;
  n.on = false;
  localStorage.removeItem(NEON_LEFT);
  $('neon').classList.remove('on');
  if (boardLed) boardLed.flipperNeonStopped();
  await n.done;
  if (!n.failed) await setLed(0, 0, 0);
  if (forKey && rpc.cliMode === 'helper') await rpc.helper.stop().catch(() => {});
}

$('neon').addEventListener('click', () => (neon ? stopNeon() : startNeon()));
$('led-set').addEventListener('click', async () => {
  await stopNeon();
  const hex = $('led-color').value;
  setLed(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));
});
document.querySelectorAll('#swatches .sw').forEach((b) => b.addEventListener('click', async () => {
  await stopNeon();
  setLed(...b.dataset.c.split(',').map(Number));
}));
$('led-off').addEventListener('click', async () => {
  if (neon) await stopNeon();
  else setLed(0, 0, 0);
});
async function setBacklight(on) {
  ledStatus('…');
  try {
    const out = await runCli(`led bl ${on ? 255 : 0}`);
    if (out.trim()) throw new Error(out.trim());
    $('screen').classList.toggle('bl-off', !on);
    tvState();
    ledStatus(on ? 'backlight on' : 'backlight off');
  } catch (err) {
    ledStatus(`backlight: ${err.message}`);
  }
}
$('bl-on').addEventListener('click', () => setBacklight(true));
$('bl-off').addEventListener('click', () => setBacklight(false));
$('vibro').addEventListener('click', async () => {
  ledStatus('…');
  try {
    const out = await runCli('vibro 1');
    await sleep(500);
    await runCli('vibro 0');
    ledStatus(out.trim() || 'vibrated 0.5 s');
  } catch (err) {
    ledStatus(`vibro: ${err.message}`);
  }
});

// ------------------------------------------------------ dolphin mood ----
// The dolphin service reads /int/.dolphin.state only at boot: applying a new value rewrites the file
// (the old one goes to the SD card first) and reboots; the value is read back once the Flipper is back.
const BACKUP_DIR = '/ext/fwr_backups';
let bhPending = null;  // value written before the reboot, checked when the session comes back
function bhStatus(text) { $('bh-status').textContent = text; }
function bhShow() { $('bh-value').textContent = moodText(Number($('bh').value)); }
function bhEnable(on) { for (const id of ['bh', 'bh-zero', 'bh-apply']) $(id).disabled = !on; }

async function readDolphin() {
  bhStatus('reading…');
  try {
    const d = parseDolphin(await rpc.read(DOLPHIN_PATH));
    $('bh').value = d.butthurt;
    bhShow();
    bhEnable(true);
    bhStatus(`XP ${d.xp}`);
    return d;
  } catch (err) {
    bhStatus(`read failed: ${err.message}`);
    throw err;
  }
}

async function applyDolphin(value) {
  if (!confirm(`Set the dolphin's sadness to ${value} and reboot the Flipper?`)) return;
  bhEnable(false);
  try {
    await stopNeon();
    bhStatus('writing…');
    const old = await rpc.read(DOLPHIN_PATH);
    parseDolphin(old);
    await rpc.mkdir(BACKUP_DIR).catch(() => {});
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    await rpc.write(`${BACKUP_DIR}/dolphin.state.${stamp}`, old);
    await rpc.write(DOLPHIN_PATH, withButthurt(old, value));
    bhPending = value;
    await rpc.reboot();
    bhStatus('rebooting…');
    message('rebooting…');
  } catch (err) {
    bhPending = null;
    bhEnable(true);
    bhStatus(`failed: ${err.message}`);
  }
}

async function checkDolphin() {
  const want = bhPending;
  bhPending = null;
  try {
    const d = await readDolphin();
    bhStatus(d.butthurt === want ? `applied, XP ${d.xp}` : `after the reboot the sadness is ${d.butthurt}, not ${want}`);
  } catch { /* readDolphin shows the error */ }
}

$('bh').max = BUTTHURT_MAX;
$('bh').addEventListener('input', bhShow);
$('bh-read').addEventListener('click', () => readDolphin().catch(() => {}));
$('bh-zero').addEventListener('click', () => { $('bh').value = 0; bhShow(); applyDolphin(0); });
$('bh-apply').addEventListener('click', () => applyDolphin(Number($('bh').value)));

// ------------------------------------------------------- helper app ----
let helperChecked = false;
let bundledFap = null;
function helperStatus(text) { $('h-status').textContent = text; }

async function bundled() {
  if (!bundledFap) {
    const r = await fetch('helper/fwr_helper.fap', { cache: 'no-cache' });
    if (!r.ok) throw new Error('no helper FAP bundled with this web app (build helper-fap/)');
    bundledFap = new Uint8Array(await r.arrayBuffer());
  }
  return bundledFap;
}

async function checkHelper() {
  helperChecked = true;
  helperStatus('checking…');
  try {
    const state = await rpc.helper.check(await bundled());
    helperStatus({ current: 'installed, up to date', outdated: 'installed, OUTDATED', missing: 'not installed' }[state]);
    if (state !== 'current' && rpc.cliMode === 'helper') message(`Remote Helper app ${state === 'missing' ? 'not installed' : 'outdated'}: see the Device tab`);
  } catch (err) {
    helperStatus(err.message);
  }
}

$('h-check').addEventListener('click', checkHelper);
$('h-install').addEventListener('click', async () => {
  try {
    const bytes = await bundled();
    helperStatus('installing…');
    await rpc.helper.install(bytes);
    helperStatus(`installed ${HELPER_PATH} (${fmtSize(bytes.length)})`);
    $('cli-missing').hidden = true;
  } catch (err) {
    helperStatus(`install failed: ${err.message}`);
  }
});

// ------------------------------------------------------------- device ----
const DEVICE_KEYS = [
  'hardware_name', 'hardware_model', 'hardware_ver', 'hardware_region_provisioned',
  'firmware_version', 'firmware_branch', 'firmware_commit', 'firmware_build_date',
  'firmware_api_major', 'firmware_api_minor', 'radio_stack_major', 'radio_stack_minor',
];

async function loadDevice() {
  if (conn.hello && conn.hello.caps && 'recon' in conn.hello.caps) {  // Wi-Fi board: its own section, also
    if (!boardInfo) boardInfo = initBoardInfo($);                     // when the Flipper does not answer
    boardInfo.load();
  }
  try {
    const [info, proto] = [await rpc.deviceInfo(), await rpc.protobufVersion()];
    deviceName = info.hardware_name || 'Flipper';
    $('name').textContent = deviceName;
    tvState();
    document.title = `${deviceName} Remote`;
    const body = $('d-table').tBodies[0];
    body.replaceChildren();
    const rows = DEVICE_KEYS.filter((k) => k in info).map((k) => [k, info[k]]);
    rows.push(['protobuf (device)', proto]);
    if (conn.hello) rows.push(['backend', `${conn.hello.backend} ${conn.hello.version}`]);
    for (const [k, v] of rows) {
      const tr = document.createElement('tr');
      const a = document.createElement('td'); a.textContent = k;
      const b = document.createElement('td'); b.textContent = v;
      tr.append(a, b);
      body.append(tr);
    }
  } catch (err) {
    message(`device info: ${err.message}`);
  }
}

$('d-refresh').addEventListener('click', loadDevice);
$('d-reboot').addEventListener('click', async () => {
  if (!confirm('Reboot the Flipper? The connection drops for a few seconds.')) return;
  try {
    await rpc.reboot();
    message('rebooting…');
  } catch (err) {
    message(`reboot: ${err.message}`);
  }
});

// ------------------------------------------------------------- layout ----
// The stage has a fixed design size (wide on desktops, upright on phones, see app.css) and is scaled
// to fit the window.
const stage = $('stage');
function fit() {
  const w = stage.offsetWidth, h = stage.offsetHeight;
  const k = Math.min(1, (innerWidth - (w < 900 ? 8 : 24)) / w);
  stage.style.transform = `scale(${k})`;
  stage.style.marginBottom = `${h * (k - 1)}px`;
}
addEventListener('resize', fit);
fit();

conn.connect();
