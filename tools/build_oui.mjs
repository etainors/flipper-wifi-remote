#!/usr/bin/env node
// Builds web/data/oui.txt: MAC address prefix -> vendor name, from the IEEE MA-L registry (oui.csv).
//
//   node tools/build_oui.mjs              downloads oui.csv with curl into a temporary folder
//   node tools/build_oui.mjs oui.csv      uses a copy you already have
//
// Format (read by web/js/recon/vendor.js): vendor names one per line, a blank line, then one line per
// prefix: six hex digits followed by the name's line number in base 36. Names are shortened (legal
// suffixes dropped) and the most common come first, so their numbers stay short. Vendors with a single
// prefix block are left out: that halves the table (about 100 KB gzipped) and keeps every brand big
// enough to show up in a home.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const URL = 'https://standards-oui.ieee.org/oui/oui.csv';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'data', 'oui.txt');

function load(path) {
  if (path) return readFileSync(path, 'utf8');
  const dir = mkdtempSync(join(tmpdir(), 'oui-'));
  try {
    const file = join(dir, 'oui.csv');
    // curl uses the system's certificate store; verification stays on.
    execFileSync('curl', ['-fsSL', '--retry', '2', '-A', 'oui-table-builder', '-o', file, URL], { stdio: 'inherit' });
    return readFileSync(file, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Splits one CSV line (quoted fields may contain commas and doubled quotes). */
export function csvFields(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const SUFFIX = /[,.\s]+(inc|incorporated|corp|corporation|co|company|ltd|limited|llc|l\.l\.c|gmbh|ag|sa|s\.a|srl|s\.r\.l|bv|b\.v|nv|oy|ab|as|a\/s|kg|plc|pty|pte|kk|k\.k|spa|s\.p\.a|sas|sarl|lda|ltda|co\.?,? ?ltd|technology|technologies|electronics|international)\.?$/i;

/** Short display name: no legal suffixes, at most 32 characters. */
export function shortName(name) {
  let n = name.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i++) {
    const m = n.replace(SUFFIX, '').trim();
    if (m === n || m.length < 2) break;
    n = m;
  }
  return n.replace(/[,.\s]+$/, '').slice(0, 32);
}

const csv = load(process.argv[2]);
const prefixes = [];
for (const line of csv.split(/\r?\n/).slice(1)) {
  if (!line) continue;
  const [registry, hex, org] = csvFields(line);
  if (registry !== 'MA-L' || !/^[0-9A-F]{6}$/.test(hex) || !org) continue;
  prefixes.push([hex, shortName(org)]);
}
if (prefixes.length < 10000) throw new Error(`only ${prefixes.length} prefixes: not the IEEE oui.csv?`);

const count = new Map();
for (const [, n] of prefixes) count.set(n, (count.get(n) || 0) + 1);
for (let i = prefixes.length - 1; i >= 0; i--) if (count.get(prefixes[i][1]) < 2) { count.delete(prefixes[i][1]); prefixes.splice(i, 1); }
const names = [...count.keys()].sort((a, b) => count.get(b) - count.get(a) || a.localeCompare(b));
const index = new Map(names.map((n, i) => [n, i.toString(36)]));
prefixes.sort((a, b) => a[0].localeCompare(b[0]));
const text = `${names.join('\n')}\n\n${prefixes.map(([h, n]) => h + index.get(n)).join('\n')}\n`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, text);
console.log(`${prefixes.length} prefixes, ${names.length} vendors: ${text.length} bytes, ${gzipSync(text, { level: 9 }).length} gzipped`);
