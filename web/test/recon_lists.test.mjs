import test from 'node:test';
import assert from 'node:assert/strict';
import { Lists, isRandomMac, isIPv4 } from '../js/recon/lists.js';
import { congestion, bestChannel } from '../js/recon/channels.js';

test('merge keeps data, tracks best RSSI and counts sightings', () => {
  const l = new Lists();
  l.merge('aps', [{ bssid: 'aa:bb:cc:00:11:22', ssid: 'Home', ch: 6, rssi: -60 }], 1000);
  l.merge('aps', [{ bssid: 'AA-BB-CC-00-11-22', ssid: '', ch: 6, rssi: -70 }], 2000);
  const e = l.aps.get('AA:BB:CC:00:11:22');
  assert.equal(e.ssid, 'Home');  // empty SSID (hidden beacon) does not erase the name
  assert.equal(e.rssi, -70);
  assert.equal(e.best, -60);
  assert.equal(e.seen, 2);
  assert.equal(e.first, 1000);
  assert.equal(e.last, 2000);
});

test('arrays are unioned (e.g. probed SSIDs, open ports)', () => {
  const l = new Lists();
  l.merge('stations', [{ mac: '02:00:00:00:00:01', probes: ['A'] }]);
  l.merge('stations', [{ mac: '02:00:00:00:00:01', probes: ['B', 'A'] }]);
  assert.deepEqual(l.stations.get('02:00:00:00:00:01').probes, ['A', 'B']);
});

test('add validates, select and selected work, save/load round trip', () => {
  const l = new Lists();
  assert.match(l.add('hosts', { ip: '300.1.1.1' }), /IPv4/);
  assert.equal(l.add('hosts', { ip: '192.0.2.5' }), '');
  assert.match(l.add('aps', { bssid: 'nope' }), /MAC/);
  assert.equal(l.add('aps', { bssid: '00:11:22:33:44:55', ssid: 'Lab', ch: 1 }), '');
  l.select('aps', '00:11:22:33:44:55', true);
  assert.equal(l.selected('aps').length, 1);
  const copy = new Lists();
  copy.load(JSON.parse(JSON.stringify(l)));
  assert.equal(copy.selected('aps')[0].ssid, 'Lab');
  assert.equal(copy.hosts.get('192.0.2.5').manual, true);
  assert.throws(() => copy.load({ hello: 1 }), /not a Wi-Fi tools list/);
});

test('rows: hosts by address, radio lists strongest first', () => {
  const l = new Lists();
  l.merge('hosts', [{ ip: '192.0.2.20' }, { ip: '192.0.2.3' }]);
  assert.deepEqual(l.rows('hosts').map((h) => h.ip), ['192.0.2.3', '192.0.2.20']);
  l.merge('aps', [{ bssid: '00:00:00:00:00:01', rssi: -80 }, { bssid: '00:00:00:00:00:02', rssi: -40 }]);
  assert.equal(l.rows('aps')[0].bssid, '00:00:00:00:00:02');
});

test('helpers', () => {
  assert.ok(isRandomMac('DA:A1:19:00:00:01'));
  assert.ok(!isRandomMac('00:1A:11:00:00:01'));
  assert.ok(isIPv4('10.0.0.1'));
  assert.ok(!isIPv4('10.0.0'));
});

test('congestion weighs neighbours and picks the quietest of 1/6/11', () => {
  const rows = congestion([{ ch: 1, rssi: -40 }, { ch: 2, rssi: -50 }, { ch: 11, rssi: -85 }]);
  assert.equal(rows.length, 13);
  assert.equal(rows[0].primary, 1);
  assert.equal(rows[0].overlap, 2);
  assert.equal(rows[0].strongest, -40);
  assert.equal(rows[5].overlap, 0);  // channel 6: nothing within 3 channels... ch 2 is 4 away
  assert.equal(bestChannel(rows), 6);
});

import { logWithTimes } from '../js/recon/networks.js';
import { parseOui, vendorOf } from '../js/recon/vendor.js';

test('sighting log: uptime becomes wall-clock time', () => {
  const csv = 'uptime_ms,bssid,ssid,channel,rssi,auth\n1000,00:11:22:33:44:55,"A ""b""",6,-50,WPA2\n';
  const now = new Date(2026, 0, 2, 3, 4, 10).getTime();
  const out = logWithTimes(csv, 11000, now);  // the sighting was 10 s ago
  assert.equal(out, 'time,bssid,ssid,channel,rssi,auth\n2026-01-02 03:04:00,00:11:22:33:44:55,"A ""b""",6,-50,WPA2\n');
});

test('OUI table parsing and lookup', () => {
  const map = parseOui('Alpha\nBeta\n\n0011220\n0CBBCC1\n');
  assert.equal(vendorOf('00:11:22:33:44:55', map), 'Alpha');
  assert.equal(vendorOf('0c-bb-cc-00-00-00', map), 'Beta');
  assert.equal(vendorOf('02:11:22:33:44:55', map), 'random');
  assert.equal(vendorOf('00:00:01:00:00:00', map), '');
});

import { namedHosts, portInfo, hostLabel } from '../js/recon/lan.js';

test('LAN helpers: names job result, port info, host label', () => {
  const hosts = namedHosts({ hosts: { '192.0.2.7': { hostname: 'tv.local', services: ['googlecast'], upnp: ['MediaRenderer'], model: 'Box' } } });
  assert.equal(hosts[0].ip, '192.0.2.7');
  assert.deepEqual(hostLabel(hosts[0]), { name: 'tv', model: 'Box', kind: 'googlecast, MediaRenderer' });
  assert.equal(portInfo({ http: { status: 'HTTP/1.0 200 OK', server: 'httpd', title: 'Router' } }), '"Router" · httpd · HTTP/1.0 200 OK');
  assert.equal(portInfo({ banner: 'SSH-2.0-OpenSSH_9' }), 'SSH-2.0-OpenSSH_9');
  assert.equal(portInfo({ tls: true }), 'TLS');
});

import { rssiPath, checkText, traceText } from '../js/recon/tools.js';

test('tools helpers: RSSI path with gaps, check and trace text', () => {
  assert.equal(rssiPath([-30, null, -100], 100, 10), 'M0.0,0.0M100.0,10.0');
  assert.equal(rssiPath([], 100, 10), '');
  const t = checkText({ gateway: { ip: '192.0.2.1', replies: 5, sent: 5, min: 1, avg: 2, max: 3 },
    dns: { name: 'example.com', dns_servers: ['192.0.2.1'], ok: true, ip: '198.51.100.1', ms: 4 },
    tcp: { port: 443, ms: [10, null, 12] } });
  assert.match(t, /5\/5 replies, 1\/2\/3 ms/);
  assert.match(t, /2\/3, 10 \/ 12 ms/);
  const tr = traceText({ host: 'h', ip: '198.51.100.1', reached: false, hops: [{ ttl: 1, ip: '192.0.2.1', ms: [1, null, 2] }, { ttl: 2, ms: [null, null, null] }] });
  assert.match(tr, / 1  192\.0\.2\.1 +1 ms {2}\* {2}2 ms/);
  assert.match(tr, /not reached/);
});

import { pcapWallClock, pwnInfo } from '../js/recon/monitor.js';

test('monitor helpers: pcap times to wall clock, Pwnagotchi fields', () => {
  const buf = new ArrayBuffer(24 + 16 + 4 + 16 + 2);
  const v = new DataView(buf);
  v.setUint32(0, 0xa1b2c3d4, true);
  v.setUint32(24, 10, true); v.setUint32(28, 500000, true); v.setUint32(32, 4, true);  // t = 10.5 s uptime
  v.setUint32(44, 11, true); v.setUint32(48, 0, true); v.setUint32(52, 2, true);       // t = 11 s
  const out = new DataView(pcapWallClock(buf, 12000, 1_700_000_000_000));  // capture ended at uptime 12 s
  assert.equal(out.getUint32(24, true), 1_699_999_998);
  assert.equal(out.getUint32(28, true), 500000);
  assert.equal(out.getUint32(44, true), 1_699_999_999);
  assert.equal(v.getUint32(24, true), 10);  // input untouched
  assert.deepEqual(pwnInfo('{"name":"pwny","version":"1.5.5","pwnd_tot":3,"face":"(^_^)"}'), { name: 'pwny', version: '1.5.5', pwnd: 3, face: '(^_^)' });
  assert.equal(pwnInfo('{broken').name, '{broken');
});

import { decodeRemoteId, meter } from '../js/recon/find.js';

test('Remote ID message pack decoding and the fox-hunt meter', () => {
  const msg = (type, fill) => { const m = new Uint8Array(25); m[0] = type << 4 | 2; fill(m, new DataView(m.buffer)); return m; };
  const basic = msg(0, (m) => { m[1] = 1 << 4 | 2; m.set([...'SN123'].map((c) => c.charCodeAt(0)), 2); });
  const loc = msg(1, (m, v) => { m[1] = 2; m[2] = 10; m[3] = 40; v.setInt32(5, 251234567, true); v.setInt32(9, 1215000000, true); v.setUint16(15, 2200, true); });
  const sys = msg(4, (m, v) => { v.setInt32(2, 251000000, true); v.setInt32(6, 1214000000, true); });
  const pack = [0xfa, 0x0b, 0xbc, 0x0d, 7, 0xf2, 25, 3, ...basic, ...loc, ...sys];
  const hex = pack.map((x) => x.toString(16).padStart(2, '0')).join('');
  const d = decodeRemoteId(hex);
  assert.equal(d.uas_id, 'SN123');
  assert.equal(d.id_type, 'serial number');
  assert.equal(d.ua_type, 'multirotor/helicopter');
  assert.equal(d.dir, 190);
  assert.equal(d.speed_ms, 10);
  assert.equal(d.lat, 25.1234567);
  assert.equal(d.lon, 121.5);
  assert.equal(d.alt_m, 100);
  assert.equal(d.op_lat, 25.1);
  assert.deepEqual(decodeRemoteId('00112233'), {});
  assert.equal(meter(-95), 0);
  assert.equal(meter(-35), 100);
  assert.equal(meter(null), 0);
});
