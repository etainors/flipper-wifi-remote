// Networks panel: access point scan, channel congestion, the access point list and the sighting log.

import { getToken } from '../session.js';
import { congestion, bestChannel } from './channels.js';
import { vendorCell } from './vendor.js';

/** Sighting log CSV from the board, with its uptime column turned into local wall-clock time. */
export function logWithTimes(csv, boardUptime, now = Date.now()) {
  const lines = csv.split('\n').filter(Boolean);
  if (!lines.length) return '';
  const out = [`time,${lines[0].split(',').slice(1).join(',')}`];
  for (const line of lines.slice(1)) {
    const comma = line.indexOf(',');
    const t = Number(line.slice(0, comma));
    const when = new Date(now - (boardUptime - t));
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}:${pad(when.getSeconds())}`;
    out.push(`${stamp}${line.slice(comma)}`);
  }
  return `${out.join('\n')}\n`;
}

export function initNetworks(ctx) {
  const { $, lists } = ctx;

  function renderChart() {
    const aps = lists.rows('aps').filter((a) => Date.now() - (a.last || 0) < 10 * 60 * 1000);
    const rows = congestion(aps);
    const max = Math.max(1, ...rows.map((r) => r.score));
    const best = aps.length ? bestChannel(rows) : null;
    const box = $('w-chart');
    box.innerHTML = '';
    for (const r of rows) {
      const col = document.createElement('div');
      col.className = `bar${r.ch === best ? ' best' : ''}`;
      col.title = `Channel ${r.ch}: ${r.primary} on it, ${r.overlap} overlapping` +
        (r.strongest !== null ? `, strongest ${r.strongest} dBm` : '');
      const fill = document.createElement('i');
      fill.style.height = `${Math.round((100 * r.score) / max)}%`;
      const label = document.createElement('span');
      label.textContent = r.ch;
      col.append(fill, label);
      box.appendChild(col);
    }
    $('w-chart-note').textContent = aps.length
      ? `Bars: how busy each channel is (networks seen in the last 10 minutes, nearby channels count less). ` +
        `Quietest of 1/6/11: channel ${best}.`
      : 'Scan to see how busy each channel is.';
  }

  function renderAps() {
    ctx.fillTable('w-aps', [
      { key: 'ssid', label: 'Network', fmt: (a) => a.ssid || '(hidden)' },
      { key: 'bssid', label: 'BSSID' },
      { key: 'vendor', label: 'Vendor', fmt: (a) => vendorCell(a.bssid) },
      { key: 'ch', label: 'Ch', num: true, fmt: (a) => `${a.ch ?? ''}${a.ch2 || ''}` },
      { key: 'rssi', label: 'dBm', num: true, title: (a) => (a.best !== undefined ? `best ${a.best} dBm` : '') },
      { key: 'auth', label: 'Security', fmt: (a) => [a.auth, a.cipher && a.cipher !== 'none' ? a.cipher : ''].filter(Boolean).join(' ') },
      { key: 'phy', label: '802.11' },
      { key: 'flags', label: 'Notes', fmt: (a) => [a.wps && 'WPS', a.ftm && 'FTM', a.country, a.manual && 'added', ...(a.notes || [])].filter(Boolean).join(', ') },
      { key: 'last', label: 'Seen', fmt: (a) => ctx.ago(a.last) },
    ], lists.rows('aps'), { select: 'aps', empty: 'No access points yet: press Scan.' });
    $('w-ap-count').textContent = `${lists.aps.size} access point${lists.aps.size === 1 ? '' : 's'}`;
  }

  ctx.onRender(() => { renderAps(); renderChart(); });

  $('w-scan').addEventListener('click', async () => {
    const params = { passive: $('w-passive').checked };
    const ch = Number($('w-channel').value);
    if (ch) params.channel = ch;
    const r = await ctx.run('scan', params);
    if (!r) return;
    lists.merge('aps', r.result.aps || []);
    ctx.save();
  });

  $('w-ap-add').addEventListener('click', () => {
    const err = lists.add('aps', {
      bssid: $('w-ap-bssid').value, ssid: $('w-ap-ssid').value.trim(), ch: Number($('w-ap-ch').value) || undefined,
    });
    ctx.status(err || 'Added.', err ? 'bad' : 'good');
    if (!err) ctx.save();
  });

  $('w-clear').addEventListener('click', () => {
    const kind = $('w-clear-kind').value;
    if (!confirm(`Clear the ${kind === 'all' ? 'access point, station and host lists' : kind.replace('aps', 'access point') + ' list'}?`)) return;
    for (const k of kind === 'all' ? ['aps', 'stations', 'hosts'] : [kind]) lists.clear(k);
    ctx.save();
  });

  $('w-save').addEventListener('click', () => {
    ctx.download(new Blob([JSON.stringify(lists, null, 1)], { type: 'application/json' }), 'wifi-lists.json');
  });

  $('w-load').addEventListener('change', async () => {
    const f = $('w-load').files[0];
    if (!f) return;
    try {
      lists.load(JSON.parse(await f.text()));
      ctx.save();
      ctx.status(`Loaded ${f.name}.`, 'good');
    } catch (err) {
      ctx.status(`${f.name}: ${err.message}`, 'bad');
    }
    $('w-load').value = '';
  });

  $('w-log').addEventListener('click', async () => {
    const r = await fetch('api/recon/log', { headers: { Authorization: `Bearer ${getToken()}` }, cache: 'no-store' });
    if (!r.ok) { ctx.status(`Log: HTTP ${r.status}`, 'bad'); return; }
    const text = logWithTimes(await r.text(), Number(r.headers.get('X-Board-Uptime')));
    if (!text) { ctx.status('The log is empty: run a scan first.'); return; }
    const d = new Date();
    ctx.download(new Blob([text], { type: 'text/csv' }), `wifi-log-${d.toISOString().slice(0, 10)}.csv`);
  });

  $('w-log-clear').addEventListener('click', async () => {
    if (!confirm('Clear the sighting log on the board?')) return;
    const r = await ctx.api('api/recon/log/clear', { method: 'POST' });
    ctx.status(r.ok ? 'Log cleared.' : (r.error || 'failed'), r.ok ? 'good' : 'bad');
  });
}
