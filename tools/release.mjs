#!/usr/bin/env node
// Build every release file into dist/ (docs/GUIDE.md "Release files"):
//
//   flipper-wifi-remote-<v>-first-flash.bin   bootloader + partition table + boot_app0 + app + web assets,
//                                             one image written at 0x0 (erases saved settings)
//   flipper-wifi-remote-<v>-firmware.bin      firmware (OTA image; also the app written at 0x10000)
//   flipper-wifi-remote-<v>-littlefs.bin      web assets image ("assets" partition, 0x3b0000)
//   flipper-wifi-remote-<v>-bootloader.bin, -partitions.bin, -boot_app0.bin
//                                             the other parts, for a USB recovery that keeps settings
//   fwr_helper-<v>.fap                        helper app for the Flipper (also inside the assets image)
//   flipper-wifi-remote-<v>-third-party-sources.tar.gz
//                                             source of the libraries compiled into the firmware (LGPL)
//   FLASHING.txt, SHA256SUMS
//
//   node tools/release.mjs              build everything, then collect
//   node tools/release.mjs --no-build   collect what was built last
//
// Needs ufbt ($UFBT, default "ufbt") with the Flipper SDK it should build against, and PlatformIO ($PIO,
// default "pio"). The same commit gives byte-identical files on any host (see firmware/scripts/
// reproducible.py and use_mklittlefs_py.py); CI runs this script too.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FW = join(ROOT, 'firmware');
const BUILD = join(FW, '.pio', 'build', 'devboard');
const DIST = join(ROOT, 'dist');
const args = process.argv.slice(2);

// Flash layout (firmware/partitions.csv); the bootloader and table offsets are fixed for the ESP32-S2.
const OFFSETS = { bootloader: 0x1000, partitions: 0x8000, boot_app0: 0xe000, firmware: 0x10000, littlefs: 0x3b0000 };
const hex = (n) => '0x' + n.toString(16);

function die(msg) {
  console.error(`release: ${msg}`);
  process.exit(1);
}

function run(cmd, argv, opts = {}) {
  console.log(`$ ${cmd} ${argv.join(' ')}`);
  const r = spawnSync(cmd, argv, { stdio: 'inherit', ...opts });
  if (r.error) die(`cannot run ${cmd}: ${r.error.message}`);
  if (r.status !== 0) die(`${cmd} failed`);
}

/** A POSIX ustar archive of [name, file] pairs: owner 0, mode 0644, time 0. */
function ustar(list) {
  const blocks = [];
  for (const [path, file] of list) {
    const body = readFileSync(file);
    let name = path, prefix = '';
    if (Buffer.byteLength(name) > 100) {
      const cut = path.lastIndexOf('/', 155);
      prefix = path.slice(0, cut);
      name = path.slice(cut + 1);
      if (cut < 0 || Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) die(`path too long for tar: ${path}`);
    }
    const h = Buffer.alloc(512);
    const put = (str, off, len) => h.write(str, off, len, 'utf8');
    const oct = (n, off, len) => put(n.toString(8).padStart(len - 1, '0') + '\0', off, len);
    put(name, 0, 100);
    oct(0o644, 100, 8); oct(0, 108, 8); oct(0, 116, 8);
    oct(body.length, 124, 12); oct(0, 136, 12);
    h.fill(' ', 148, 156);
    put('0', 156, 1);
    put('ustar\0' + '00', 257, 8);
    put(prefix, 345, 155);
    let sum = 0;
    for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

function capture(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', ...opts });
  if (r.error || r.status !== 0) die(`${cmd} ${argv.join(' ')} failed: ${r.error?.message || r.stderr}`);
  return r.stdout;
}

const version = (readFileSync(join(FW, 'src', 'version.h'), 'utf8').match(/#else\s+#define FWR_VERSION "([^"]+)"/) ||
  die('no FWR_VERSION in firmware/src/version.h'))[1];
const pioCmd = process.env.PIO || 'pio';

if (!args.includes('--no-build')) {
  // The helper first: pack_web.py puts web/helper/fwr_helper.fap into the assets image.
  run('sh', [join(ROOT, 'helper-fap', 'build.sh')]);
  run(pioCmd, ['run', '-e', 'devboard'], { cwd: FW });
  run(pioCmd, ['run', '-e', 'devboard', '-t', 'buildfs'], { cwd: FW });
}

// boot_app0.bin and esptool come from PlatformIO's own packages, so no extra tools are needed.
const info = JSON.parse(capture(pioCmd, ['system', 'info', '--json-output'], { cwd: FW }));
const coreDir = info.core_dir.value;
const python = info.python_exe.value;
const pkgs = process.env.PLATFORMIO_PACKAGES_DIR || join(coreDir, 'packages');
const parts = {
  bootloader: join(BUILD, 'bootloader.bin'),
  partitions: join(BUILD, 'partitions.bin'),
  boot_app0: join(pkgs, 'framework-arduinoespressif32', 'tools', 'partitions', 'boot_app0.bin'),
  firmware: join(BUILD, 'firmware.bin'),
  littlefs: join(BUILD, 'littlefs.bin'),
};
const fap = join(ROOT, 'web', 'helper', 'fwr_helper.fap');
for (const f of [...Object.values(parts), fap]) if (!existsSync(f)) die(`missing ${f} (build first)`);

// The image must carry the version we name the files after.
if (!readFileSync(parts.firmware).includes(`FWR-IMAGE:flipper-wifi-remote:${version}\0`)) {
  die(`firmware.bin is not version ${version} (rebuild without --no-build)`);
}

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST);
const name = (part) => `flipper-wifi-remote-${version}-${part}.bin`;
for (const [part, file] of Object.entries(parts)) copyFileSync(file, join(DIST, name(part)));
copyFileSync(fap, join(DIST, `fwr_helper-${version}.fap`));

const esptool = join(pkgs, 'tool-esptoolpy', 'esptool.py');
run(python, [esptool, '--chip', 'esp32s2', 'merge_bin', '-o', join(DIST, name('first-flash')),
  ...Object.entries(OFFSETS).flatMap(([part, off]) => [hex(off), join(DIST, name(part))])]);

// Source of the libraries linked into the firmware, as the LGPL asks for (THIRD_PARTY.md). Written here
// with fixed order, owner, modes and dates, so the archive does not depend on the host's tar.
const libdeps = join(FW, '.pio', 'libdeps', 'devboard');
const framework = join(pkgs, 'framework-arduinoespressif32');
const srcName = `flipper-wifi-remote-${version}-third-party-sources`;
const entries = [];  // [path in archive, file on disk]
const addTree = (dir, as) => {
  for (const d of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (d.name === '.DS_Store' || d.name === '.piopm' || d.name === '.git') continue;
    if (d.isDirectory()) addTree(join(dir, d.name), `${as}/${d.name}`);
    else if (d.isFile()) entries.push([`${as}/${d.name}`, join(dir, d.name)]);
  }
};
for (const lib of readdirSync(libdeps, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
  addTree(join(libdeps, lib), `${srcName}/${lib}`);
}
for (const sub of ['cores', 'libraries']) addTree(join(framework, sub), `${srcName}/arduino-esp32/${sub}`);
entries.push([`${srcName}/arduino-esp32/package.json`, join(framework, 'package.json')]);
addTree(join(ROOT, 'LICENSES'), `${srcName}/LICENSES`);
entries.push([`${srcName}/THIRD_PARTY.md`, join(ROOT, 'THIRD_PARTY.md')]);
writeFileSync(join(DIST, `${srcName}.tar.gz`), gzipSync(ustar(entries), { level: 9 }));

writeFileSync(join(DIST, 'FLASHING.txt'), `flipper-wifi-remote ${version}

First flash over USB (erases saved settings). Put the board in download mode (hold BOOT, press and release
RESET, release BOOT), then:

  esptool --chip esp32s2 write-flash 0x0 ${name('first-flash')}

Press RESET when it is done. Recovery that keeps saved settings (Wi-Fi network, admin password):

  esptool --chip esp32s2 write-flash \\
${Object.entries(OFFSETS).map(([part, off]) => `    ${hex(off).padEnd(8)} ${name(part)}`).join(' \\\n')}

Updates over Wi-Fi: Settings > Updates on the remote, or tools/deploy.mjs (${name('firmware')} is the
firmware, ${name('littlefs')} the web app). Helper app: Device tab > Install / update, or copy
fwr_helper-${version}.fap to /ext/apps/Tools/fwr_helper.fap on the Flipper.
(esptool 4.x spells it write_flash.) Guide: docs/GUIDE.md
`);

const sums = readdirSync(DIST).filter((f) => !f.startsWith('.') && f !== 'SHA256SUMS').sort()
  .map((f) => `${createHash('sha256').update(readFileSync(join(DIST, f))).digest('hex')}  ${f}`);
writeFileSync(join(DIST, 'SHA256SUMS'), sums.join('\n') + '\n');
console.log(`\ndist/ (${version}):\n${sums.join('\n')}`);
