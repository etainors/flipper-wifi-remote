// Monitor panel: listens to Wi-Fi frames (receive only) for a while and shows what it heard: access
// points, stations and what they probe for, deauthentication/disassociation frames, special devices,
// tracked MACs, packet counts per channel, and an optional pcap file.

import { getToken } from '../session.js';
import { vendorOf } from './vendor.js';

const REASONS = {
  1: 'unspecified', 2: 'auth expired', 3: 'leaving', 4: 'inactivity', 5: 'AP busy', 6: 'not authenticated',
  7: 'not associated', 8: 'leaving BSS', 15: '4-way handshake timeout', 23: '802.1X failed',
};

/** Shifts pcap record times from board uptime to wall-clock time. `endUptimeMs` is the board's uptime
 *  when the capture ended and `endWallMs` the wall-clock time of that moment. Returns a new buffer. */
export function pcapWallClock(buf, endUptimeMs, endWallMs) {
  const out = buf.slice(0);
  const v = new DataView(out);
  if (v.byteLength < 24 || v.getUint32(0, true) !== 0xa1b2c3d4) return out;
  const offsetUs = BigInt(Math.round(endWallMs - endUptimeMs)) * 1000n;
  for (let o = 24; o + 16 <= v.byteLength;) {
    const t = BigInt(v.getUint32(o, true)) * 1000000n + BigInt(v.getUint32(o + 4, true)) + offsetUs;
    v.setUint32(o, Number(t / 1000000n), true);
    v.setUint32(o + 4, Number(t % 1000000n), true);
    o += 16 + v.getUint32(o + 8, true);
  }
  return out;
}

/** Fields of a Pwnagotchi advertisement (JSON split over beacon elements). */
export function pwnInfo(text) {
  try {
    const j = JSON.parse(text);
    return { name: j.name || '', version: j.version || '', pwnd: j.pwnd_tot ?? '', face: j.face || '' };
  } catch {
    return { name: text.slice(0, 40), version: '', pwnd: '', face: '' };
  }
}

export function initMonitor(ctx) {
  const { $, lists } = ctx;
  let last = null;  // {result, id, blob, wall}

  function apName(bssid) {
    const a = bssid && lists.aps.get(bssid.toUpperCase());
    return a ? a.ssid || '(hidden)' : '';
  }

  function renderStations() {
    ctx.fillTable('w-stations', [
      { key: 'mac', label: 'Station' },
      { key: 'vendor', label: 'Vendor', fmt: (s) => vendorOf(s.mac) },
      { key: 'bssid', label: 'Connected to', fmt: (s) => apName(s.bssid) || s.bssid || '', title: (s) => s.bssid || '' },
      { key: 'probes', label: 'Looking for', fmt: (s) => (s.probes || []).join(', ') },
      { key: 'ch', label: 'Ch', num: true },
      { key: 'rssi', label: 'dBm', num: true },
      { key: 'frames', label: 'Frames', num: true },
      { key: 'last', label: 'Seen', fmt: (s) => ctx.ago(s.last) },
    ], lists.rows('stations'), { select: 'stations', empty: 'No stations yet: start monitoring.' });
    $('w-sta-count').textContent = `${lists.stations.size} station${lists.stations.size === 1 ? '' : 's'}`;
  }

  function renderLast() {
    const box = $('w-mon-result');
    box.hidden = !last;
    if (!last) return;
    const r = last.result;
    const c = r.counts;
    $('w-mon-summary').textContent =
      `${c.total} frames in ${r.seconds.toFixed(0)} s (${r.channel ? `channel ${r.channel}` : 'all channels'}` +
      `${r.stayed_connected ? ', stayed connected' : ''}): ${c.beacon} beacons, ${c.probe_req} probe requests, ` +
      `${c.data} data, ${c.deauth} deauth, ${c.disassoc} disassoc` +
      (c.eapol_skipped ? `, ${c.eapol_skipped} key handshake frames not stored` : '') +
      (c.dropped ? `, ${c.dropped} dropped (too busy)` : '') + '.';
    const pc = r.per_channel || [];
    const max = Math.max(1, ...pc);
    const chart = $('w-mon-chart');
    chart.innerHTML = '';
    pc.forEach((n, i) => {
      const col = document.createElement('div');
      col.className = 'bar';
      col.title = `Channel ${i + 1}: ${n} frames`;
      const fill = document.createElement('i');
      fill.style.height = `${Math.round((100 * n) / max)}%`;
      const label = document.createElement('span');
      label.textContent = i + 1;
      col.append(fill, label);
      chart.appendChild(col);
    });
    ctx.fillTable('w-deauths', [
      { key: 'kind', label: 'Type' },
      { key: 'src', label: 'From', title: (d) => apName(d.src) },
      { key: 'dst', label: 'To', fmt: (d) => (d.dst === 'FF:FF:FF:FF:FF:FF' ? 'everyone' : d.dst) },
      { key: 'reason', label: 'Reason', fmt: (d) => `${d.reason} ${REASONS[d.reason] || ''}` },
      { key: 'count', label: 'Count', num: true },
      { key: 'ch', label: 'Ch', num: true },
    ], r.deauths || [], { empty: 'No deauthentication or disassociation frames heard.' });
    const special = [];
    for (const a of r.aps || []) {
      for (const n of a.notes || []) {
        if (['Pwnagotchi', 'rogue AP?', 'multi-SSID'].includes(n)) {
          special.push({ what: n, who: a.bssid, detail: n === 'multi-SSID' ? `${a.names} names: ${a.ssid}, ${a.ssid2}…` : a.ssid });
        }
      }
    }
    for (const p of r.pwnagotchi || []) {
      const i = pwnInfo(p);
      special.push({ what: 'Pwnagotchi', who: i.name, detail: [i.version && `v${i.version}`, i.pwnd !== '' && `${i.pwnd} pwned`, i.face].filter(Boolean).join(' · ') });
    }
    for (const d of r.remote_id || []) special.push({ what: 'Remote ID (drone)', who: d.mac, detail: `${d.rssi} dBm, ch ${d.ch} — see the Find tab` });
    ctx.fillTable('w-special', [
      { key: 'what', label: 'What' }, { key: 'who', label: 'Who' }, { key: 'detail', label: 'Details' },
    ], special, { empty: 'Nothing special: no Pwnagotchi, rogue-AP signs, multi-SSID access points or drones.' });
    ctx.fillTable('w-tracked', [
      { key: 'mac', label: 'Tracked MAC' },
      { key: 'frames', label: 'Frames', num: true },
      { key: 'rssi', label: 'Last dBm', num: true },
      { key: 'best', label: 'Best', num: true },
      { key: 'ch', label: 'Ch', num: true },
    ], r.tracked || [], { empty: 'No MACs tracked.' });
    $('w-pcap').hidden = !last.blob;
    $('w-pcap-note').textContent = last.blob
      ? `${Math.round(r.pcap_bytes / 1024)} KB${r.pcap_full ? ' (buffer full: the capture stops early)' : ''}`
      : '';
  }

  ctx.onRender(() => { renderStations(); renderLast(); });

  ctx.onEvent((m) => {
    if (!m.track || !ctx.busy || ctx.busy.job !== 'monitor') return;
    ctx.status(`Tracking: ${Object.entries(m.track).map(([k, v]) => `${k} ${v} dBm`).join(', ')}`);
  });

  $('w-mon-track-sel').addEventListener('click', () => {
    const macs = [...lists.selected('stations').map((s) => s.mac), ...lists.selected('aps').map((a) => a.bssid)];
    $('w-mon-track').value = [...new Set(macs)].slice(0, 8).join(', ');
  });

  $('w-mon-run').addEventListener('click', async () => {
    const channel = Number($('w-mon-ch').value);
    const params = {
      seconds: Number($('w-mon-sec').value) || 20,
      channel,
      dwell: Number($('w-mon-dwell').value) || 300,
      pcap: $('w-mon-pcap').value,
    };
    const track = $('w-mon-track').value.split(/[\s,]+/).filter(Boolean);
    if (track.length) params.track = track;
    const st = await ctx.api('api/recon').catch(() => ({}));
    const stays = channel && st.network && st.network.mode === 'client' && st.network.connected && st.network.channel === channel;
    const r = await ctx.run('monitor', params, {
      confirmOffline: stays ? '' : `The board leaves its Wi-Fi network for about ${params.seconds} s while it listens; ` +
        'this page waits and shows the result when it is back. Go ahead?',
    });
    if (!r) return;
    lists.merge('aps', r.result.aps || []);
    lists.merge('stations', r.result.stations || []);
    last = { result: r.result, id: r.id, blob: r.blob, wall: Date.now() };
    ctx.save();
  });

  $('w-mon-home').addEventListener('click', async () => {
    const st = await ctx.api('api/recon').catch(() => ({}));
    if (st.network && st.network.channel) $('w-mon-ch').value = String(st.network.channel);
    ctx.status(st.network && st.network.channel ? `Home channel: ${st.network.channel} (the board stays connected there).` : 'Home channel unknown.');
  });

  $('w-pcap').addEventListener('click', async () => {
    if (!last || !last.blob) return;
    const r = await fetch(`api/recon/blob?id=${last.id}`, { headers: { Authorization: `Bearer ${getToken()}` }, cache: 'no-store' });
    if (!r.ok) { ctx.status(`pcap: HTTP ${r.status} (older captures are dropped after a minute when another tool runs)`, 'bad'); return; }
    const buf = pcapWallClock(await r.arrayBuffer(), last.result.uptime_ms, last.wall);
    const d = new Date(last.wall);
    const pad = (n) => String(n).padStart(2, '0');
    ctx.download(new Blob([buf], { type: 'application/vnd.tcpdump.pcap' }),
      `wifi-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.pcap`);
  });
}
