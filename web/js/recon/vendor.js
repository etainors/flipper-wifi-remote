// Vendor names for MAC addresses, from a compact table of IEEE OUI assignments (data/oui.txt, built by
// tools/build_oui.mjs). Randomized (locally administered) addresses have no vendor.

import { isRandomMac } from './lists.js';

let table = null;    // Map "AABBCC" -> name
let loading = null;

/** Parses data/oui.txt: a names section, a blank line, then "AABBCC<index in base 36>" lines. */
export function parseOui(text) {
  const [namesPart, ouiPart = ''] = text.split('\n\n');
  const names = namesPart.split('\n');
  const map = new Map();
  for (const line of ouiPart.split('\n')) {
    if (line.length < 7) continue;
    const name = names[parseInt(line.slice(6), 36)];
    if (name) map.set(line.slice(0, 6), name);
  }
  return map;
}

/** Loads the table once; `onLoaded` runs when names become available. */
export function loadVendors(onLoaded) {
  if (table || loading) return loading;
  loading = fetch('data/oui.txt', { cache: 'force-cache' })
    .then((r) => (r.ok ? r.text() : ''))
    .then((t) => { table = parseOui(t); if (onLoaded) onLoaded(); })
    .catch(() => { table = new Map(); });
  return loading;
}

export function vendorOf(mac, map = table) {
  if (!mac) return '';
  if (isRandomMac(mac)) return 'random';
  if (!map) return '';
  return map.get(mac.replace(/[:-]/g, '').slice(0, 6).toUpperCase()) || '';
}

export const vendorCell = (mac) => vendorOf(mac);
