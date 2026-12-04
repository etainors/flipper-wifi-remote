// Development server: serves the working copy of web/ and forwards /ws and /api/ to a Wi-Fi board, so
// web app changes can be tried against the board without flashing its file system.
//   node web/test/dev_proxy.mjs <board-host-or-ip> [port, default 8090]
// Then open http://127.0.0.1:<port>/ and log in as usual (the login goes to the board). Binds to
// 127.0.0.1 only.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const [board, portArg] = process.argv.slice(2);
if (!board) { console.error('usage: node web/test/dev_proxy.mjs <board-host-or-ip> [port]'); process.exit(2); }
const port = Number(portArg) || 8090;
const root = fileURLToPath(new URL('..', import.meta.url));
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.fap': 'application/octet-stream',
};

function forward(req, res) {
  const up = http.request({ host: board, port: 80, method: req.method, path: req.url, headers: { ...req.headers, host: board } },
    (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', (e) => { res.writeHead(502); res.end(String(e.message)); });
  req.pipe(up);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) return forward(req, res);
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '') || 'index.html';
  const file = join(root, rel.endsWith(sep) || rel.endsWith('/') ? join(rel, 'index.html') : rel);
  if (!file.startsWith(root) || file.includes(`${sep}test${sep}`)) { res.writeHead(404); res.end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});

// WebSocket: pass the upgrade request to the board and splice the two sockets.
server.on('upgrade', (req, sock, head) => {
  if (!req.url.startsWith('/ws')) { sock.destroy(); return; }
  const up = http.request({ host: board, port: 80, path: req.url, headers: { ...req.headers, host: board } });
  up.on('upgrade', (r, upSock, upHead) => {
    const lines = [`HTTP/1.1 ${r.statusCode} ${r.statusMessage}`];
    for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`);
    sock.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (upHead.length) sock.write(upHead);
    if (head.length) upSock.write(head);
    upSock.pipe(sock).pipe(upSock);
    upSock.on('error', () => sock.destroy());
    sock.on('error', () => upSock.destroy());
  });
  up.on('error', () => sock.destroy());
  up.end();
});

server.listen(port, '127.0.0.1', () => console.log(`web/ on http://127.0.0.1:${port}/, /ws and /api/ -> ${board}`));
