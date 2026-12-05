// LAN panel: hosts on the board's network (ping and ARP sweeps), their names (mDNS, SSDP/UPnP, NetBIOS),
// vendors and open ports with what the service says about itself.

import { isIPv4 } from './lists.js';
import { vendorOf } from './vendor.js';

/** names job result ({hosts: {ip: {...}}}) -> list entries. */
export function namedHosts(result) {
  return Object.entries((result && result.hosts) || {}).map(([ip, h]) => ({ ip, ...h }));
}

/** One line about an open port: HTTP title/server, the service's first line, or TLS. */
export function portInfo(p) {
  if (p.http) return [p.http.title && `"${p.http.title}"`, p.http.server, p.http.status].filter(Boolean).join(' · ');
  if (p.banner) return p.banner;
  return p.tls ? 'TLS' : '';
}

/** Best display name of a host and what it is. */
export function hostLabel(h) {
  return {
    name: h.name || h.netbios || (h.hostname || '').replace(/\.local$/, '') || '',
    model: [h.manufacturer, h.model].filter(Boolean).join(' '),
    kind: [...(h.services || []), ...(h.upnp || [])].join(', '),
  };
}

const byIp = (a, b) => {
  const n = (ip) => ip.split('.').reduce((s, x) => s * 256 + Number(x), 0);
  return n(a) - n(b);
};

export function initLan(ctx) {
  const { $, lists } = ctx;

  function renderHosts() {
    ctx.fillTable('w-hosts', [
      { key: 'ip', label: 'Address' },
      { key: 'name', label: 'Name', fmt: (h) => hostLabel(h).name, title: (h) => [h.hostname, h.netbios && `NetBIOS ${h.netbios}`, h.workgroup].filter(Boolean).join(' · ') },
      { key: 'model', label: 'Device', fmt: (h) => hostLabel(h).model, title: (h) => h.server || '' },
      { key: 'mac', label: 'MAC' },
      { key: 'vendor', label: 'Vendor', fmt: (h) => vendorOf(h.mac) },
      { key: 'kind', label: 'Services', fmt: (h) => hostLabel(h).kind },
      { key: 'ports', label: 'Open ports', fmt: (h) => (h.ports ? h.ports.map((p) => p.port).join(' ') || 'none' : '') },
      { key: 'rtt', label: 'ms', num: true },
      { key: 'last', label: 'Seen', fmt: (h) => ctx.ago(h.last) },
    ], lists.rows('hosts'), { select: 'hosts', empty: 'No hosts yet: run a ping or ARP sweep.' });
    $('w-host-count').textContent = `${lists.hosts.size} host${lists.hosts.size === 1 ? '' : 's'}`;
    renderPorts();
  }

  function renderPorts() {
    const ip = $('w-pt-ip').value.trim();
    const h = lists.hosts.get(ip);
    const rows = (h && h.ports) || [];
    $('w-pt-title').textContent = h && h.ports ? `${ip}: ${rows.length} open (scanned ${ctx.ago(h.ports_at)} ago)` : '';
    ctx.fillTable('w-ports', [
      { key: 'port', label: 'Port', num: true },
      { key: 'service', label: 'Service' },
      { key: 'info', label: 'Says', fmt: portInfo },
    ], rows, { empty: h && h.ports ? 'No open ports found.' : 'Pick a host and scan its ports.' });
  }

  ctx.onRender(renderHosts);

  async function sweep(job) {
    const r = await ctx.run(job, {});
    if (!r) return;
    lists.merge('hosts', r.result.hosts || []);
    ctx.save();
    ctx.status(`${job}: ${(r.result.hosts || []).length} of ${r.result.swept} addresses answered.`, 'good');
  }
  $('w-ping').addEventListener('click', () => sweep('ping'));
  $('w-arp').addEventListener('click', () => sweep('arp'));

  $('w-names').addEventListener('click', async () => {
    const r = await ctx.run('names', {});
    if (!r) return;
    const found = namedHosts(r.result);
    lists.merge('hosts', found);
    ctx.save();
    ctx.status(`Names found for ${found.length} host${found.length === 1 ? '' : 's'}.`, 'good');
  });

  $('w-host-add').addEventListener('click', () => {
    const err = lists.add('hosts', { ip: $('w-host-ip').value.trim() });
    ctx.status(err || 'Added.', err ? 'bad' : 'good');
    if (!err) ctx.save();
  });

  $('w-pt-ip').addEventListener('input', renderPorts);
  $('w-pt-spec').addEventListener('change', () => { $('w-pt-custom').hidden = $('w-pt-spec').value !== 'custom'; });

  ctx.onEvent((m) => {
    if (ctx.busy && ctx.busy.job === 'ports' && m.open) ctx.status(`Port scan: ${m.open} is open…`);
  });

  $('w-wol').addEventListener('click', async () => {
    let mac = $('w-wol-mac').value.trim();
    if (!mac) {
      const sel = lists.selected('hosts').find((h) => h.mac);
      if (sel) mac = sel.mac;
      $('w-wol-mac').value = mac;
    }
    const r = await ctx.api('api/recon/wol', { method: 'POST', form: { mac } }).catch(() => ({}));
    ctx.status(r.ok ? `Magic packet sent to ${mac}.` : `Wake: ${r.error || 'failed'}`, r.ok ? 'good' : 'bad');
  });

  $('w-pt-run').addEventListener('click', async () => {
    let ip = $('w-pt-ip').value.trim();
    if (!ip) {
      const sel = lists.selected('hosts').map((h) => h.ip).sort(byIp);
      if (sel.length) ip = sel[0];
      $('w-pt-ip').value = ip;
    }
    if (!isIPv4(ip)) { ctx.status('Port scan: enter an IPv4 address or tick a host.', 'bad'); return; }
    const spec = $('w-pt-spec').value;
    const ports = spec === 'custom' ? $('w-pt-custom').value.replace(/\s+/g, '') : spec;
    if (spec === 'all' && !confirm('Scanning all 65535 ports takes about 6 minutes. Go ahead?')) return;
    const r = await ctx.run('ports', { ip, ports, banners: $('w-pt-banners').checked });
    if (!r) return;
    lists.merge('hosts', [{ ip }]);
    const h = lists.hosts.get(ip);
    h.ports = r.result.open || [];
    h.ports_at = Date.now();
    ctx.save();
    ctx.status(`${ip}: ${h.ports.length} open, ${r.result.closed} closed, ${r.result.filtered} no answer.`, 'good');
  });
}
