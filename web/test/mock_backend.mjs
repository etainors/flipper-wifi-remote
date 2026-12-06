#!/usr/bin/env node
// Mock backend: serves web/ and answers the WebSocket like a Wi-Fi board with a made-up Flipper behind it
// (a menu screen that follows Up/Down, a small SD card, any login accepted). For trying the UI without
// hardware and for screenshots that contain no personal data.
//   node web/test/mock_backend.mjs [port, default 8091]     then open http://127.0.0.1:<port>/
// http://127.0.0.1:<port>/mock-login logs in and opens the remote in one step (headless screenshots).
// Binds to 127.0.0.1 only. Uses no real network or device data.

import { createHash } from 'node:crypto';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frameMain, StreamDecoder, contentOf, CommandStatus, InputKey, InputType } from '../js/proto.js';

const port = Number(process.argv[2]) || 8091;
const root = fileURLToPath(new URL('..', import.meta.url));
const repo = join(root, '..');
const version = readFileSync(join(repo, 'firmware', 'src', 'version.h'), 'utf8').match(/#else\s+#define FWR_VERSION "([^"]+)"/)[1];
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.fap': 'application/octet-stream',
};

// ------------------------------------------------------------- screen ----
// The 5x7 font of the board's setup screen (firmware/src/setup_screen.cpp), parsed from the source.
const fontSrc = readFileSync(join(repo, 'firmware', 'src', 'setup_screen.cpp'), 'utf8');
const CHARS = fontSrc.match(/kChars\[\] = "([^"]+)"/)[1];
const GLYPHS = [...fontSrc.matchAll(/\{(0x[0-9A-F]{2}(?:, 0x[0-9A-F]{2}){6})\}/g)].map((m) => m[1].split(', ').map(Number));

const MENU = ['SUB-GHZ', 'RFID', 'NFC', 'INFRARED', 'GPIO', 'IBUTTON', 'BAD USB', 'U2F', 'APPS', 'SETTINGS'];
let cursor = 3;

function render() {
  const px = new Uint8Array(128 * 64);  // 1 = black
  const set = (x, y, v = 1) => { if (x >= 0 && x < 128 && y >= 0 && y < 64) px[y * 128 + x] = v; };
  const text = (s, x, y, v = 1) => {
    for (const ch of s) {
      const i = CHARS.indexOf(ch);
      if (i >= 0) GLYPHS[i].forEach((row, r) => { for (let c = 0; c < 5; c++) if (row & (0x10 >> c)) set(x + c, y + r, v); });
      x += 6;
    }
  };
  const top = Math.min(Math.max(0, cursor - 2), MENU.length - 5);
  for (let i = 0; i < 5; i++) {
    const item = MENU[top + i], y = 4 + i * 12;
    if (top + i === cursor) {
      for (let yy = y - 2; yy < y + 9; yy++) for (let xx = 2; xx < 120; xx++) set(xx, yy);
      text(item, 8, y, 0);
    } else text(item, 8, y);
  }
  const thumb = Math.round((cursor / (MENU.length - 1)) * 52);  // scroll bar
  for (let y = 2; y < 62; y += 2) set(125, y);
  for (let y = thumb + 2; y < thumb + 10; y++) { set(124, y); set(125, y); set(126, y); }
  const frame = new Uint8Array(1024);  // 8 pages of 128 columns, LSB = top pixel
  for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) if (px[y * 128 + x]) frame[(y >> 3) * 128 + x] |= 1 << (y & 7);
  return frame;
}

// ------------------------------------------------------------- storage ---
const TREE = {
  '/': ['ext', 'int'],
  '/ext': ['apps', 'badusb', 'infrared', 'nfc', 'subghz', 'update'],
  '/ext/apps': ['Tools', 'Games'],
  '/ext/apps/Tools': [['fwr_helper.fap', 9452]],
  '/ext/apps/Games': [['snake.fap', 6120]],
  '/ext/infrared': [['tv_remote.ir', 2304], ['fan.ir', 812], ['projector.ir', 1650]],
  '/ext/nfc': [['demo_card.nfc', 1184]],
  '/ext/subghz': [['doorbell_demo.sub', 2048]],
  '/ext/badusb': [['hello_world.txt', 96]],
  '/ext/update': [],
  '/int': [],
};
// The SD card's helper app is the bundled one when there is one, so the page reports it as current.
const helperPath = '/ext/apps/Tools/fwr_helper.fap';
const helper = (() => { try { return readFileSync(join(root, 'helper', 'fwr_helper.fap')); } catch { return null; } })();
if (helper) TREE['/ext/apps/Tools'] = [['fwr_helper.fap', helper.length]];
const fileAt = (path) => {
  if (path === helperPath && helper) return helper;
  const dir = path.slice(0, path.lastIndexOf('/')) || '/', name = path.slice(path.lastIndexOf('/') + 1);
  const e = (TREE[dir] || []).find((x) => Array.isArray(x) && x[0] === name);
  return e ? Buffer.alloc(e[1], 0x20) : null;
};
const listing = (path) => (TREE[path] || []).map((e) =>
  (Array.isArray(e) ? { type: 0, name: e[0], size: e[1] } : { type: 1, name: e }));

// ------------------------------------------------------------- RPC -------
function answer(m, send) {
  const id = m.commandId, kind = contentOf(m);
  const ok = (content = { empty: {} }, more = {}) => send(frameMain({ commandId: id, ...content, ...more }));
  switch (kind) {
    case 'systemPingRequest': return ok({ systemPingResponse: { data: m.systemPingRequest.data } });
    case 'systemProtobufVersionRequest': return ok({ systemProtobufVersionResponse: { major: 0, minor: 25 } });
    case 'systemDeviceInfoRequest': {
      const kv = [['hardware_name', 'Flipper'], ['hardware_model', 'Flipper Zero'], ['firmware_version', '1.5.1'],
        ['firmware_api_major', '88'], ['firmware_api_minor', '2'], ['protobuf_version_major', '0'], ['protobuf_version_minor', '25']];
      kv.forEach(([key, value], i) => ok({ systemDeviceInfoResponse: { key, value } }, { hasNext: i < kv.length - 1 }));
      return;
    }
    case 'storageListRequest': {
      const files = listing(m.storageListRequest.path.replace(/\/$/, '') || '/');
      return ok({ storageListResponse: { file: files } });
    }
    case 'storageStatRequest': {
      const f = fileAt(m.storageStatRequest.path);
      if (!f) return ok({ empty: {} }, { commandStatus: CommandStatus.ERROR_STORAGE_NOT_EXIST });
      return ok({ storageStatResponse: { file: { type: 0, name: '', size: f.length } } });
    }
    case 'storageReadRequest': {
      const f = fileAt(m.storageReadRequest.path);
      if (!f) return ok({ empty: {} }, { commandStatus: CommandStatus.ERROR_STORAGE_NOT_EXIST });
      for (let o = 0; o < f.length || o === 0; o += 512) {
        ok({ storageReadResponse: { file: { type: 0, data: f.subarray(o, o + 512) } } }, { hasNext: o + 512 < f.length });
      }
      return;
    }
    case 'desktopIsLockedRequest': return ok({ empty: {} }, { commandStatus: CommandStatus.ERROR });  // not locked
    case 'desktopStatusSubscribeRequest':
      ok();
      return send(frameMain({ commandId: 0, desktopStatus: { locked: false } }));
    case 'guiStartScreenStreamRequest':
      ok();
      return send(frameMain({ commandId: 0, guiScreenFrame: { data: render() } }));
    case 'guiSendInputEventRequest': {
      ok();
      const { key, type } = m.guiSendInputEventRequest;
      if (type === InputType.SHORT || type === InputType.REPEAT) {
        if (key === InputKey.UP) cursor = (cursor + MENU.length - 1) % MENU.length;
        if (key === InputKey.DOWN) cursor = (cursor + 1) % MENU.length;
        send(frameMain({ commandId: 0, guiScreenFrame: { data: render() } }));
      }
      return;
    }
    case 'appStartRequest': return ok({ empty: {} }, { commandStatus: CommandStatus.ERROR_APP_CANT_START });
    default: return ok();
  }
}

// ------------------------------------------------------------- WebSocket -
function wsSend(sock, data, binary) {
  const body = Buffer.from(data);
  const head = body.length < 126 ? Buffer.from([binary ? 0x82 : 0x81, body.length])
    : body.length < 65536 ? Buffer.from([binary ? 0x82 : 0x81, 126, body.length >> 8, body.length & 255])
      : (() => { const h = Buffer.alloc(10); h[0] = binary ? 0x82 : 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(body.length), 2); return h; })();
  sock.write(Buffer.concat([head, body]));
}

function attach(sock) {
  const json = (o) => wsSend(sock, JSON.stringify(o), false);
  const send = (bytes) => wsSend(sock, bytes, true);
  const rpc = new StreamDecoder();
  let buf = Buffer.alloc(0);
  json({ type: 'hello', backend: 'wifi-board', version, protobuf: '0.25', caps: { cli: 'helper', auth: 'password', ota: true } });
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 15;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len)).map((b, i) => b ^ mask[i & 3]);
      buf = buf.subarray(off + 4 + len);
      if (op === 8) { sock.end(); return; }
      if (op === 9) { sock.write(Buffer.from([0x8a, 0])); continue; }
      if (op === 1) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'auth') {
          json({ type: 'auth', id: msg.id, ok: true });
          json({ type: 'status', flipper: true, rpc: true, role: 'controller', reason: 'hello' });
        } else if (msg.type === 'txfree') json({ type: 'txfree', id: msg.id, free: 131072 });
        else if (msg.id !== undefined) json({ type: msg.type, id: msg.id, ok: true });
      } else if (op === 2) {
        for (const m of rpc.push(new Uint8Array(data))) answer(m, send);
      }
    }
  });
  sock.on('error', () => {});
}

// ------------------------------------------------------------- HTTP ------
const API = {
  '/api/state': { configured: true, wifi_mode: 'client', has_ap_password: false, version },
  '/api/ota': { version, running: 'web_a', state: 'valid', other: { version, state: 'valid' } },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/mock-login') {  // stores a token and opens the remote (for headless screenshots)
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(`<script>localStorage.setItem('fwr-token','mock');location.replace('/${url.search}')</script>`);
  }
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(url.pathname === '/api/login' ? { ok: true, token: 'mock' } : API[url.pathname] || {}));
  }
  const rel = normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)).replace(/^([/\\])+/, '');
  if (rel.split(sep).includes('..') || rel.startsWith('test')) { res.writeHead(404); return res.end(); }
  try {
    const body = await readFile(join(root, rel));
    res.writeHead(200, { 'content-type': TYPES[extname(rel)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});

server.on('upgrade', (req, sock) => {
  if (!req.url.startsWith('/ws')) return sock.destroy();
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  attach(sock);
});

server.listen(port, '127.0.0.1', () => console.log(`mock backend: http://127.0.0.1:${port}/ (any password works)`));
