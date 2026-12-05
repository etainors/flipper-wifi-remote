// Wi-Fi board health on the Device tab: memory, uptime, the serial link to the Flipper (api/info) and why the
// board last restarted, with the log it wrote just before (api/recon → last_restart).

import { getToken } from './session.js';

/** "3 d 4 h", "2 h 05 min", "4 min 07 s", "12 s". */
export function fmtUptime(ms) {
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  const p = (n) => String(n).padStart(2, '0');
  if (d) return `${d} d ${h % 24} h`;
  if (h) return `${h} h ${p(m % 60)} min`;
  if (m) return `${m} min ${p(s % 60)} s`;
  return `${s} s`;
}

const kb = (n) => `${Math.round(n / 1024)} KB`;

/** [label, value] rows for the board itself. */
export function healthRows(b) {
  const rows = [];
  if (b.version) rows.push(['firmware', b.version + (b.firmware && b.firmware.running ? ` (${b.firmware.running})` : '')]);
  if (typeof b.uptime_ms === 'number') rows.push(['up for', fmtUptime(b.uptime_ms)]);
  if (typeof b.heap_free === 'number') rows.push(['free memory', `${kb(b.heap_free)} (lowest ${kb(b.heap_min || 0)})`]);
  if (typeof b.psram_free === 'number') rows.push(['free PSRAM', kb(b.psram_free)]);
  if (typeof b.temperature_c === 'number') rows.push(['chip temperature', `${b.temperature_c.toFixed(1)} °C`]);
  if (typeof b.rssi === 'number' && b.rssi) rows.push(['Wi-Fi signal', `${b.rssi} dBm`]);
  if (typeof b.viewers === 'number') rows.push(['viewers', String(b.viewers)]);
  return rows;
}

// Link counters that mean something went wrong when they are not zero.
const LINK_ERRORS = ['handshake_failures', 'link_drops', 'checksum_errors', 'ack_timeouts', 'rx_timeouts', 'nacks',
  'dropped_events', 'tx_overflows'];

/** [label, value, bad] rows for the serial link to the Flipper. */
export function linkRows(l) {
  if (!l) return [];
  const state = !l.flipper ? 'no Flipper' : l.rpc ? 'up, RPC open' : 'up';
  const rows = [
    ['state', state, !l.flipper],
    ['speed', l.baud ? `${l.baud} baud` : `— (asks ${l.requested_baud} baud)`, false],
    ['handshakes', String(l.handshakes ?? 0), false],
    ['frames sent / received', `${l.frames_tx ?? 0} / ${l.frames_rx ?? 0}`, false],
    ['RPC bytes sent / received', `${l.rpc_bytes_tx ?? 0} / ${l.rpc_bytes_rx ?? 0}`, false],
  ];
  for (const k of LINK_ERRORS) rows.push([k.replace(/_/g, ' '), String(l[k] ?? 0), (l[k] || 0) > 0]);
  if (l.last_error) rows.push(['last error', l.last_error, true]);
  return rows;
}

const BAD_RESTARTS = /crash|watchdog|brownout/;

/** {text, bad} for the last restart: power-on and software restarts are normal. */
export function restartText(lr) {
  if (!lr || !lr.reason) return { text: 'unknown', bad: false };
  const bad = BAD_RESTARTS.test(lr.reason);
  const why = {
    'power-on': 'switched on (the Flipper powered the board up)',
    'software restart': 'restarted by itself on purpose (update, setting change or restart button)',
    brownout: 'brownout: the supply voltage dropped too low',
  }[lr.reason] || lr.reason;
  return { text: why, bad };
}

export function initBoardInfo($) {
  $('board').hidden = false;
  const get = (path) => fetch(path, { headers: { Authorization: `Bearer ${getToken()}` }, cache: 'no-store' })
    .then((r) => r.json()).catch(() => ({}));

  function fill(id, rows) {
    const body = $(id).tBodies[0];
    body.replaceChildren();
    for (const [k, v, bad] of rows) {
      const tr = document.createElement('tr');
      const a = document.createElement('td'); a.textContent = k;
      const b = document.createElement('td'); b.textContent = v;
      if (bad) b.className = 'bad';
      tr.append(a, b);
      body.append(tr);
    }
  }

  async function load() {
    const [info, recon] = await Promise.all([get('api/info'), get('api/recon')]);
    fill('b-table', healthRows(info));
    const link = linkRows(info.link);
    fill('b-link-table', link);
    $('b-link-sum').textContent = link.length
      ? `Flipper link: ${link[0][1]}${link.some((r) => r[2]) ? ' · has errors' : ''}` : 'Flipper link';
    const lr = recon.last_restart;
    const r = restartText(lr);
    $('b-restart').textContent = `Last restart: ${r.text}`;
    $('b-restart').className = r.bad ? 'note bad' : 'note';
    const log = (lr && lr.log) || '';
    $('b-restart-log').textContent = log;
    $('b-restart-more').hidden = !log;
    $('b-restart-more').open = r.bad && !!log;
  }

  $('b-refresh').addEventListener('click', load);
  return { load };
}
