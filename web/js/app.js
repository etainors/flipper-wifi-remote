// Web app entry: wires the RPC client to the device view, file browser, CLI console and device panel.

import { Connection, RpcClient } from './rpc.js';
import { FileType } from './proto.js';
import { Screen } from './screen.js';

const $ = (id) => document.getElementById(id);
const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
const conn = new Connection(wsUrl);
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
$('takeover').addEventListener('click', () => { $('takeover').hidden = true; message('connecting…'); conn.connect(); });
conn.addEventListener('hello', (e) => {
  const h = e.detail;
  $('pill-backend').textContent = h.backend;
  const native = h.caps && h.caps.cli === 'native';
  $('cli-off').hidden = native;
  $('cli-form').hidden = !native;
});
conn.addEventListener('status', (e) => {
  const s = e.detail;
  pill('pill-flipper', !!s.flipper);
  pill('pill-rpc', !!(s.flipper && s.rpc));
  $('screen').classList.toggle('stale', !(s.flipper && s.rpc));
  $('takeover').hidden = !conn.takenOver;
  if (conn.takenOver) message('another client took over the connection');
  else if (!s.flipper) message('Flipper not connected');
});

rpc.addEventListener('frame', (e) => screen.draw(e.detail));
rpc.addEventListener('session', async () => {
  message('');
  try {
    await rpc.startScreenStream();
  } catch (err) {
    message(`screen stream: ${err.message}`);
  }
  if (!deviceName) loadDevice();
  if (!filesLoaded) listDir($('f-path').value);
});

// ------------------------------------------------------------ buttons ----
const LONG_MS = 500;
const held = {};

function send(key, type) {
  rpc.input(key, type).catch((err) => message(`input: ${err.message}`));
}
function keyDown(key) {
  if (held[key]) return;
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
    const out = await rpc.cli(line);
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

// ------------------------------------------------------------- device ----
const DEVICE_KEYS = [
  'hardware_name', 'hardware_model', 'hardware_ver', 'hardware_region_provisioned',
  'firmware_version', 'firmware_branch', 'firmware_commit', 'firmware_build_date',
  'firmware_api_major', 'firmware_api_minor', 'radio_stack_major', 'radio_stack_minor',
];

async function loadDevice() {
  try {
    const [info, proto] = [await rpc.deviceInfo(), await rpc.protobufVersion()];
    deviceName = info.hardware_name || 'Flipper';
    $('name').textContent = deviceName;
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
const stage = $('stage');
function fit() {
  const k = Math.min(1, (innerWidth - 24) / 900);
  stage.style.transform = `scale(${k})`;
  stage.style.marginBottom = `${380 * (k - 1)}px`;
}
addEventListener('resize', fit);
fit();

conn.connect();
