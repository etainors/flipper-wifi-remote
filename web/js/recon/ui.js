// Wi-Fi tab of the remote page: runs the board's Wi-Fi tools (docs/PROTOCOL.md §2.5) and shows what they
// found. Shown when the backend's hello says caps.recon. Each panel (Networks, LAN, Monitor, Find, Tools)
// lives in its own module and gets the shared context built here.

import { api } from '../session.js';
import { ReconClient, ReconError, phaseText } from './client.js';
import { Lists } from './lists.js';
import { initNetworks } from './networks.js';
import { initLan } from './lan.js';
import { initTools } from './tools.js';
import { initMonitor } from './monitor.js';
import { initFind } from './find.js';
import { loadVendors } from './vendor.js';

const STORE = 'fwr-recon-lists';
const $ = (id) => document.getElementById(id);

const client = new ReconClient({ api });
const lists = new Lists();
const renderers = new Set();
const listeners = new Set();
let busy = null;  // {job, abort}

function loadLists() {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) lists.load(JSON.parse(raw));
  } catch { /* first visit, or an old format: start empty */ }
}

function saveLists() {
  try { localStorage.setItem(STORE, JSON.stringify(lists)); } catch { /* storage full or private mode */ }
}

function status(text, kind = '') {
  $('w-status').textContent = text;
  $('w-status').className = `note ${kind}`;
}

function setBusy(job) {
  busy = job;
  $('w-stop').hidden = !job;
  document.querySelectorAll('#tab-wifi [data-run]').forEach((b) => { b.disabled = !!job; });
}

/**
 * Runs a job with status line and Stop button. Resolves with the finished job or null on error (shown).
 * Jobs that leave the network ask first: the page loses the board for that time.
 */
async function run(job, params = {}, { confirmOffline } = {}) {
  if (busy) { status('Another tool is running.', 'bad'); return null; }
  if (confirmOffline && !confirm(confirmOffline)) return null;
  const abort = new AbortController();
  setBusy({ job, abort });
  let timer = null;
  try {
    const r = await client.run(job, params, {
      signal: abort.signal,
      onPhase: (p) => {
        clearInterval(timer);
        status(phaseText(p));
        if (p.phase === 'offline') timer = setInterval(() => status(phaseText(p)), 1000);
      },
    });
    status(r.state === 'stopped' ? `Stopped (${job}).` : `Done (${job}, ${(r.elapsed_ms / 1000).toFixed(1)} s).`, 'good');
    return r;
  } catch (err) {
    status(err instanceof ReconError ? `${job}: ${err.message}` : `${job}: ${err.message || err}`, 'bad');
    return null;
  } finally {
    clearInterval(timer);
    setBusy(null);
  }
}

// ---- tables ----

/**
 * Fills <table id> from rows. cols: [{key, label, num, fmt(row) -> string|Node, title(row)}].
 * With `select` (a list kind), the first column is a checkbox that marks the row as a target.
 */
export function fillTable(id, cols, rows, { select, empty = 'Nothing yet.' } = {}) {
  const table = $(id);
  const head = table.tHead || table.createTHead();
  head.innerHTML = '';
  const hr = head.insertRow();
  if (select) hr.insertCell().textContent = '✓';
  for (const c of cols) {
    const th = document.createElement('th');
    th.textContent = c.label;
    if (c.num) th.className = 'num';
    hr.appendChild(th);
  }
  const body = table.tBodies[0] || table.createTBody();
  body.innerHTML = '';
  if (!rows.length) {
    const td = body.insertRow().insertCell();
    td.colSpan = cols.length + (select ? 1 : 0);
    td.className = 'empty';
    td.textContent = empty;
    return;
  }
  for (const row of rows) {
    const tr = body.insertRow();
    if (select) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!row.selected;
      cb.title = 'Use as target';
      const key = row.bssid || row.mac || row.ip;
      cb.addEventListener('change', () => { lists.select(select, key, cb.checked); saveLists(); });
      tr.insertCell().appendChild(cb);
    }
    for (const c of cols) {
      const td = tr.insertCell();
      const v = c.fmt ? c.fmt(row) : row[c.key];
      if (v instanceof Node) td.appendChild(v);
      else td.textContent = v === undefined || v === null ? '' : String(v);
      if (c.num) td.className = 'num';
      if (c.title) td.title = c.title(row) || '';
      else if (td.textContent.length > 24) td.title = td.textContent;  // long cells are cut with an ellipsis
    }
  }
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export const ago = (t) => {
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
};

function renderAll() {
  for (const r of renderers) r();
}

// ---- setup ----

let started = false;

/** Called with the WebSocket connection once the backend says it has Wi-Fi tools. */
export function initRecon(conn) {
  $('tab-btn-wifi').hidden = false;
  if (started) return;
  started = true;
  loadLists();
  const ctx = {
    $, api, lists, run, status, fillTable, download, ago,
    save: () => { saveLists(); renderAll(); },
    onRender: (fn) => renderers.add(fn),
    onEvent: (fn) => listeners.add(fn),  // live updates of the running job ({"type":"recon","state":"event"})
    get busy() { return busy; },
  };
  conn.addEventListener('control', (e) => {
    const m = e.detail;
    if (m && m.type === 'recon' && m.state === 'event') for (const fn of listeners) fn(m);
  });
  $('w-stop').addEventListener('click', async () => {
    if (!busy) return;
    busy.abort.abort();
    try { await client.stop(); } catch { /* off the network: it stops at its deadline */ }
  });
  document.querySelectorAll('#w-sub button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#w-sub button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('#tab-wifi .sub').forEach((s) => s.classList.toggle('on', s.id === `w-${b.dataset.sub}`));
  }));
  initNetworks(ctx);
  initMonitor(ctx);
  initFind(ctx);
  initLan(ctx);
  initTools(ctx);
  renderAll();
  loadVendors(renderAll);
  client.status().then((s) => {
    if (s.ok && s.running) status('A tool is still running on the board (started elsewhere).');
  }).catch(() => {});
}
