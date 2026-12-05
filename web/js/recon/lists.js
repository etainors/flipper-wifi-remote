// What the Wi-Fi tools have found, kept in the browser: access points, stations (client devices) and LAN
// hosts. Entries are merged across scans; each can be selected as a target for other tools. The lists live in
// localStorage and can be saved to / loaded from a JSON file.

export const KINDS = ['aps', 'stations', 'hosts'];
const KEY_OF = { aps: 'bssid', stations: 'mac', hosts: 'ip' };
const FORMAT = 'fwr-recon-lists';

const normMac = (m) => String(m || '').trim().toUpperCase().replace(/-/g, ':');
export const isMac = (m) => /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(normMac(m));
export const isIPv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split('.').every((n) => Number(n) <= 255);
/** Locally administered bit: randomized (private) addresses of phones and laptops. */
export const isRandomMac = (m) => isMac(m) && (parseInt(normMac(m).slice(0, 2), 16) & 2) !== 0;

function keyFor(kind, entry) {
  const k = entry[KEY_OF[kind]];
  return kind === 'hosts' ? String(k || '').trim() : normMac(k);
}

export class Lists {
  constructor() {
    for (const k of KINDS) this[k] = new Map();
  }

  /** Merges entries into a list. Fields of the new entry win, except that empty values never replace data. */
  merge(kind, entries, now = Date.now()) {
    const map = this[kind];
    for (const e of entries) {
      const key = keyFor(kind, e);
      if (!key) continue;
      const old = map.get(key);
      const next = { ...(old || { first: now, selected: false, seen: 0 }) };
      for (const [f, v] of Object.entries(e)) {
        if (v === '' || v === null || v === undefined) continue;
        if (Array.isArray(v) && Array.isArray(next[f])) next[f] = [...new Set([...next[f], ...v])];
        else next[f] = v;
      }
      next[KEY_OF[kind]] = key;
      if (typeof e.rssi === 'number') next.best = Math.max(old && typeof old.best === 'number' ? old.best : -127, e.rssi);
      next.last = now;
      next.seen = (next.seen || 0) + 1;
      map.set(key, next);
    }
  }

  /** Adds an entry typed in by the user; returns an error text or ''. */
  add(kind, entry, now = Date.now()) {
    if (kind === 'hosts' && !isIPv4(String(entry.ip || '').trim())) return 'enter an IPv4 address';
    if (kind !== 'hosts' && !isMac(entry[KEY_OF[kind]])) return 'enter a MAC address like AA:BB:CC:DD:EE:FF';
    this.merge(kind, [{ ...entry, manual: true }], now);
    return '';
  }

  select(kind, key, on) {
    const e = this[kind].get(kind === 'hosts' ? key : normMac(key));
    if (e) e.selected = !!on;
  }

  selected(kind) {
    return [...this[kind].values()].filter((e) => e.selected);
  }

  clear(kind) {
    this[kind].clear();
  }

  toJSON() {
    const out = { format: FORMAT, version: 1 };
    for (const k of KINDS) out[k] = [...this[k].values()];
    return out;
  }

  /** Replaces the lists with a saved file's content; throws on a file that is not ours. */
  load(data) {
    if (!data || data.format !== FORMAT) throw new Error('not a Wi-Fi tools list file');
    for (const k of KINDS) {
      this[k].clear();
      for (const e of Array.isArray(data[k]) ? data[k] : []) {
        const key = keyFor(k, e);
        if (key) this[k].set(key, { ...e, [KEY_OF[k]]: key });
      }
    }
  }

  /** Rows of a list, sorted: strongest first for radio lists, by address for hosts. */
  rows(kind) {
    const rows = [...this[kind].values()];
    if (kind === 'hosts') {
      const n = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
      return rows.sort((a, b) => n(a.ip) - n(b.ip));
    }
    return rows.sort((a, b) => (b.rssi ?? -127) - (a.rssi ?? -127));
  }
}
