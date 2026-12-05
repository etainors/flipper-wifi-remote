// Tools panel: DNS lookup, traceroute, connectivity check and the RSSI history of the board's own
// connection.

/** SVG path for RSSI samples (dBm or null), oldest first, in a w×h box from -100 to -30 dBm. */
export function rssiPath(samples, w, h) {
  const lo = -100, hi = -30;
  const n = samples.length;
  if (!n) return '';
  let d = '', pen = false;
  samples.forEach((v, i) => {
    if (v === null || v === undefined) { pen = false; return; }
    const x = n === 1 ? w : (i * w) / (n - 1);
    const y = h - ((Math.min(hi, Math.max(lo, v)) - lo) * h) / (hi - lo);
    d += `${pen ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** Text summary of a connectivity check result. */
export function checkText(r) {
  const out = [];
  if (r.gateway) {
    const g = r.gateway;
    out.push(`Router ${g.ip}: ${g.replies}/${g.sent} replies` + (g.replies ? `, ${g.min}/${g.avg}/${g.max} ms (min/avg/max)` : ' — not answering ping'));
  }
  if (r.dns) {
    const d = r.dns;
    out.push(`DNS (${(d.dns_servers || []).join(', ') || 'no server'}): ${d.name} ` + (d.ok ? `→ ${d.ip} in ${d.ms} ms` : 'failed'));
  }
  if (r.tcp) {
    const ok = r.tcp.ms.filter((x) => x !== null);
    out.push(`Connect to port ${r.tcp.port}: ${ok.length}/${r.tcp.ms.length}` + (ok.length ? `, ${ok.join(' / ')} ms` : ' — blocked or offline'));
  }
  if (r.rssi !== undefined) out.push(`Board's Wi-Fi: ${r.rssi} dBm on channel ${r.channel}`);
  return out.join('\n');
}

export function traceText(r) {
  const lines = [`Route to ${r.host} (${r.ip}):`];
  for (const h of r.hops) {
    const ms = h.ms.map((x) => (x === null ? '*' : `${x} ms`)).join('  ');
    lines.push(`${String(h.ttl).padStart(2)}  ${(h.ip || '*').padEnd(15)}  ${ms}`);
  }
  if (!r.reached) lines.push('(target not reached)');
  return lines.join('\n');
}

export function initTools(ctx) {
  const { $ } = ctx;

  $('w-dns-run').addEventListener('click', async () => {
    const name = $('w-dns-name').value.trim();
    const r = await ctx.run('dns', { name });
    if (!r) return;
    const x = r.result;
    $('w-dns-out').textContent = `${x.name} → ${(x.addresses || []).join(', ')}  (${x.ms} ms via ${(x.dns_servers || []).join(', ')})`;
  });

  $('w-trace-run').addEventListener('click', async () => {
    $('w-trace-out').textContent = '';
    const r = await ctx.run('trace', { host: $('w-trace-host').value.trim() });
    if (r) $('w-trace-out').textContent = traceText(r.result);
  });

  ctx.onEvent((m) => {
    if (ctx.busy && ctx.busy.job === 'trace' && m.hop) {
      $('w-trace-out').textContent += `${m.hop}  ${m.ip || '*'}\n`;
    }
  });

  $('w-check-run').addEventListener('click', async () => {
    const name = $('w-check-name').value.trim();
    const r = await ctx.run('check', name ? { name } : {});
    if (r) $('w-check-out').textContent = checkText(r.result);
  });

  let timer = null;
  async function drawRssi() {
    const r = await ctx.api('api/recon/rssi').catch(() => ({}));
    if (!r.ok) return;
    const s = r.samples;
    $('w-rssi-line').setAttribute('d', rssiPath(s, 300, 100));
    const valid = s.filter((v) => v !== null);
    $('w-rssi-note').textContent = valid.length
      ? `Now ${valid[valid.length - 1]} dBm · min ${Math.min(...valid)} · max ${Math.max(...valid)} · last ${Math.round(s.length / 60)} min (gaps: not connected or a tool had the radio)`
      : 'No samples yet (the board samples its own connection once a second).';
  }
  $('w-rssi-live').addEventListener('change', () => {
    clearInterval(timer);
    if ($('w-rssi-live').checked) { drawRssi(); timer = setInterval(drawRssi, 2000); }
  });
  async function showMac() {
    const st = await ctx.api('api/recon').catch(() => ({}));
    const n = st.network;
    if (!n || !n.mac) return;
    $('w-mac-now').textContent = n.mac_changed ? `${n.mac} (random; original ${n.mac_factory})` : `${n.mac} (original)`;
  }

  async function changeMac(action) {
    const byIp = /^[0-9.]+$/.test(location.hostname);
    if (!confirm(`The board drops off its network for a few seconds to change its address.` +
      (byIp ? ' This page was opened by IP address and may lose the board: open it by its .local name instead.' : '') +
      ' Go ahead?')) return;
    const r = await ctx.run('mac', { action });
    if (!r) ctx.status('The board probably has a new IP address: reload this page by its .local name.', 'bad');
    showMac();
  }
  $('w-mac-random').addEventListener('click', () => changeMac('random'));
  $('w-mac-restore').addEventListener('click', () => changeMac('restore'));

  document.querySelector('#w-sub [data-sub="tools"]').addEventListener('click', () => { drawRssi(); showMac(); });
}
