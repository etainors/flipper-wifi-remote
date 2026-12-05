// Find panel: fox hunt (signal strength of one access point or station over time), motion sensing from
// the board's own connection (CSI), distance by fine timing measurement (FTM) and drones broadcasting
// Remote ID in Wi-Fi beacons (decoded here from the raw element the board passes on).

import { rssiPath } from './tools.js';

const UA_TYPES = ['none', 'aeroplane', 'multirotor/helicopter', 'gyroplane', 'hybrid lift', 'ornithopter', 'glider',
  'kite', 'free balloon', 'captive balloon', 'airship', 'parachute', 'rocket', 'tethered', 'ground obstacle', 'other'];
const ID_TYPES = ['none', 'serial number', 'registration', 'UTM id', 'session id'];

const hexBytes = (hex) => Uint8Array.from(hex.match(/../g) || [], (h) => parseInt(h, 16));
const text = (b, from, len) => String.fromCharCode(...b.slice(from, from + len)).replace(/\0.*$/s, '').trim();

/**
 * Decodes an ASTM F3411 Remote ID vendor element (hex of OUI FA:0B:BC, type 0x0D, counter, message pack).
 * Returns {uas_id, id_type, ua_type, lat, lon, alt_m, height_m, speed_ms, dir, op_lat, op_lon, self_id,
 * operator_id} with what was present.
 */
export function decodeRemoteId(hex) {
  const b = hexBytes(hex);
  const out = {};
  if (b.length < 8 || b[0] !== 0xfa || b[1] !== 0x0b || b[2] !== 0xbc || b[3] !== 0x0d) return out;
  let o = 5;  // after OUI, type and message counter
  const msgs = [];
  if (b[o] >> 4 === 0xf) {  // message pack
    const size = b[o + 1], count = b[o + 2];
    for (let i = 0, p = o + 3; i < count && p + size <= b.length; i++, p += size) msgs.push(b.slice(p, p + 25));
  } else {
    msgs.push(b.slice(o, o + 25));
  }
  const dv = (m) => new DataView(m.buffer, m.byteOffset, m.byteLength);
  for (const m of msgs) {
    if (m.length < 25) continue;
    const v = dv(m);
    switch (m[0] >> 4) {
      case 0:
        out.id_type = ID_TYPES[m[1] >> 4] || String(m[1] >> 4);
        out.ua_type = UA_TYPES[m[1] & 15];
        out.uas_id = text(m, 2, 20);
        break;
      case 1: {
        const ew = m[1] & 2, mult = m[1] & 1;
        out.dir = m[2] + (ew ? 180 : 0);
        out.speed_ms = mult ? m[3] * 0.75 + 63.75 : m[3] * 0.25;
        const lat = v.getInt32(5, true), lon = v.getInt32(9, true);
        if (lat || lon) { out.lat = lat / 1e7; out.lon = lon / 1e7; }
        const geo = v.getUint16(15, true), h = v.getUint16(17, true);
        if (geo) out.alt_m = geo * 0.5 - 1000;
        if (h) out.height_m = h * 0.5 - 1000;
        break;
      }
      case 3: out.self_id = text(m, 2, 23); break;
      case 4: {
        const lat = v.getInt32(2, true), lon = v.getInt32(6, true);
        if (lat || lon) { out.op_lat = lat / 1e7; out.op_lon = lon / 1e7; }
        break;
      }
      case 5: out.operator_id = text(m, 2, 20); break;
      default: break;
    }
  }
  return out;
}

/** Signal strength as 0..100 for the fox-hunt meter (-95 dBm → 0, -35 dBm → 100). */
export const meter = (rssi) => (rssi === null || rssi === undefined ? 0 : Math.max(0, Math.min(100, Math.round(((rssi + 95) * 100) / 60))));

export function initFind(ctx) {
  const { $, lists } = ctx;
  let live = [];
  let liveKind = '';  // fox | csi

  function drawLive() {
    if (liveKind === 'fox') {
      $('w-fox-line').setAttribute('d', rssiPath(live, 300, 100));
      const v = live[live.length - 1];
      $('w-fox-now').textContent = v === null || v === undefined ? '—' : `${v} dBm`;
      $('w-fox-bar').style.width = `${meter(v)}%`;
    } else if (liveKind === 'csi') {
      const max = Math.max(50, ...live.filter((x) => x !== null));
      $('w-csi-line').setAttribute('d', rssiPath(live.map((x) => (x === null ? null : -100 + (70 * x) / max)), 300, 100));
      const v = live[live.length - 1];
      $('w-csi-now').textContent = v === null || v === undefined ? '—' : String(v);
    }
  }

  ctx.onEvent((m) => {
    if (!ctx.busy) return;
    if (ctx.busy.job === 'fox' && 'rssi' in m) { live.push(m.rssi); drawLive(); }
    if (ctx.busy.job === 'csi' && 'motion' in m) { live.push(m.motion >= 0 ? m.motion : null); drawLive(); }
  });

  $('w-fox-sel').addEventListener('click', () => {
    const sta = lists.selected('stations')[0], ap = lists.selected('aps')[0];
    const pick = sta || ap;
    if (!pick) { ctx.status('Tick an access point or station first.', 'bad'); return; }
    $('w-fox-mac').value = pick.mac || pick.bssid;
    $('w-fox-kind').value = sta ? 'station' : 'ap';
    if (pick.ch) $('w-fox-ch').value = String(pick.ch);
  });

  $('w-fox-run').addEventListener('click', async () => {
    const kind = $('w-fox-kind').value;
    const params = { target: $('w-fox-mac').value.trim(), kind, channel: Number($('w-fox-ch').value) || 0,
      seconds: Number($('w-fox-sec').value) || 30 };
    const st = await ctx.api('api/recon').catch(() => ({}));
    const stays = kind === 'ap' || (st.network && st.network.connected && st.network.channel === params.channel);
    live = []; liveKind = 'fox'; drawLive();
    const r = await ctx.run('fox', params, {
      confirmOffline: stays ? '' : `Following a station on channel ${params.channel} takes the board off its network for ` +
        `${params.seconds} s: no live meter, the history shows afterwards. (On the home channel it stays connected.) Go ahead?`,
    });
    if (!r) return;
    live = r.result.rssi; drawLive();
    $('w-fox-note').textContent = r.result.best !== undefined
      ? `Best ${r.result.best} dBm on channel ${r.result.channel}. Stronger (closer to 0) means nearer.`
      : 'Not heard at all.';
  });

  $('w-csi-run').addEventListener('click', async () => {
    live = []; liveKind = 'csi'; drawLive();
    const r = await ctx.run('csi', { seconds: Number($('w-csi-sec').value) || 30 });
    if (!r) return;
    live = r.result.motion; drawLive();
    const v = live.filter((x) => x !== null);
    const avg = v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : 0;
    $('w-csi-note').textContent = v.length
      ? `Average ${avg}, peak ${Math.max(...v)} (${r.result.frames.reduce((a, b) => a + b, 0)} frames). ` +
        'Run once in a still room for a baseline: movement between the board and the router raises the score.'
      : 'No frames from the access point.';
  });

  $('w-ftm-run').addEventListener('click', async () => {
    const bssid = $('w-ftm-bssid').value.trim();
    const ap = lists.aps.get(bssid.toUpperCase());
    const channel = Number($('w-ftm-ch').value) || (ap && ap.ch) || 0;
    const st = await ctx.api('api/recon').catch(() => ({}));
    const stays = st.network && st.network.connected && st.network.channel === channel;
    const r = await ctx.run('ftm', { bssid, channel, rounds: 3 }, {
      confirmOffline: stays ? '' : 'Measuring an access point on another channel takes the board off its network for a few seconds. Go ahead?',
    });
    if (!r) return;
    const rounds = r.result.rounds || [];
    $('w-ftm-out').textContent = r.result.avg_cm !== undefined
      ? `About ${(r.result.avg_cm / 100).toFixed(1)} m (${rounds.filter((x) => x.cm !== undefined).map((x) => (x.cm / 100).toFixed(1)).join(', ')} m)`
      : `No distance: ${(rounds.find((x) => x.error) || {}).error || 'no answer'}.` + (ap && !ap.ftm ? ' This access point does not advertise FTM in its scan.' : '');
  });

  $('w-ftm-list').addEventListener('click', () => {
    const ftm = lists.rows('aps').filter((a) => a.ftm);
    $('w-ftm-out').textContent = ftm.length
      ? `FTM responders: ${ftm.map((a) => `${a.ssid || '(hidden)'} ${a.bssid} ch ${a.ch}`).join('; ')}`
      : 'No access point in the list advertises FTM (scan in the Networks tab first).';
  });

  $('w-rid-run').addEventListener('click', async () => {
    const seconds = Number($('w-rid-sec').value) || 30;
    const channel = Number($('w-rid-ch').value);
    const r = await ctx.run('monitor', { seconds, channel }, {
      confirmOffline: `Listening for drones takes the board off its network for about ${seconds} s. Go ahead?`,
    });
    if (!r) return;
    const rows = (r.result.remote_id || []).map((d) => ({ mac: d.mac, rssi: d.rssi, ch: d.ch, ...decodeRemoteId(d.ie) }));
    const pos = (lat, lon) => (lat === undefined ? '' : `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    ctx.fillTable('w-rid', [
      { key: 'uas_id', label: 'Drone id', title: (d) => d.id_type || '' },
      { key: 'ua_type', label: 'Type' },
      { key: 'pos', label: 'Position', fmt: (d) => pos(d.lat, d.lon) },
      { key: 'alt', label: 'Alt m', num: true, fmt: (d) => (d.alt_m ?? d.height_m ?? '') },
      { key: 'speed', label: 'm/s', num: true, fmt: (d) => (d.speed_ms !== undefined ? d.speed_ms.toFixed(1) : '') },
      { key: 'op', label: 'Operator at', fmt: (d) => pos(d.op_lat, d.op_lon) },
      { key: 'operator_id', label: 'Operator id' },
      { key: 'self_id', label: 'Says' },
      { key: 'rssi', label: 'dBm', num: true },
    ], rows, { empty: 'No Remote ID beacons heard.' });
  });
}
