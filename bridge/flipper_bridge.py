#!/usr/bin/env python3
"""Desktop USB bridge for flipper-wifi-remote.

Serves the web app and forwards raw RPC bytes between one browser (WebSocket /ws) and a Flipper Zero
connected by USB. Feature logic lives in the web app; this program only moves bytes, reports status and
runs native CLI lines on request (see docs/PROTOCOL.md).

  python3 bridge/flipper_bridge.py [--http-port 8080] [--bind 127.0.0.1] [--port /dev/...] [--cli helper]

--cli helper turns native CLI passthrough off and tells the web app to use the helper FAP instead,
like the Wi-Fi board does. Use it to test the helper path over USB.
"""
import argparse
import json
import mimetypes
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from serial_link import FlipperLink  # noqa: E402
from websocket import OP_BINARY, OP_TEXT, Closed, WebSocket, accept_key  # noqa: E402

VERSION = '0.1.0'
PROTOBUF = '0.25'
WEB_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'web')
CLI_MAX_LINE = 512
CLI_MAX_TIMEOUT = 60


def log(*args):
    print(time.strftime('%H:%M:%S'), *args, flush=True)


class Hub:
    """Connects the serial link with the single active WebSocket client."""

    def __init__(self, port, rpc_log=None, cli_mode='native'):
        self.cli_mode = cli_mode
        self.lock = threading.Lock()
        self.active = None
        self.rpc_log = rpc_log
        self.link = FlipperLink(port, on_message=self.from_flipper, on_status=self.on_status, log=log)

    # ----------------------------------------------------- flipper side --
    def from_flipper(self, msg):
        self._record('in', msg)
        ws = self.active
        if ws:
            try:
                ws.send_binary(msg)
            except Closed:
                pass

    def on_status(self, state):
        self.send(dict(type='status', **state))

    def send(self, obj):
        ws = self.active
        if ws:
            try:
                ws.send_json(obj)
            except Closed:
                pass

    def _record(self, direction, data):
        if self.rpc_log:
            self.rpc_log.write(json.dumps({'t': round(time.time(), 3), 'dir': direction, 'hex': data.hex()}) + '\n')
            self.rpc_log.flush()

    # ----------------------------------------------------- browser side --
    def attach(self, ws):
        with self.lock:
            old, self.active = self.active, ws
        ws.send_json({'type': 'hello', 'backend': 'usb-bridge', 'version': VERSION, 'protobuf': PROTOBUF,
                      'caps': {'cli': self.cli_mode, 'auth': 'none', 'ota': False}})
        if old:
            try:
                old.send_json(dict(type='status', flipper=True, rpc=False, reason='taken over'))
            except Closed:
                pass
            old.close()
            log('client taken over')
            # Reset the session the previous client left behind; statuses go to the new client.
            threading.Thread(target=self.link.restart_rpc, args=('reset',), daemon=True).start()
        else:
            ws.send_json(dict(type='status', reason='hello', **self.link.state()))

    def detach(self, ws):
        with self.lock:
            if self.active is not ws:
                return
            self.active = None
        log('client disconnected')
        threading.Thread(target=self.link.restart_rpc, args=('client left',), daemon=True).start()

    def handle_text(self, ws, text):
        try:
            msg = json.loads(text)
        except ValueError:
            ws.send_json({'type': 'error', 'error': 'bad json'})
            return
        kind, mid = msg.get('type'), msg.get('id')
        if kind == 'cli' and self.cli_mode != 'native':
            ws.send_json({'type': 'error', 'id': mid, 'error': 'native cli disabled'})
        elif kind == 'cli':
            threading.Thread(target=self._cli, args=(ws, msg), daemon=True).start()
        elif mid is not None:
            ws.send_json({'type': 'error', 'id': mid, 'error': 'unknown type'})

    def _cli(self, ws, msg):
        mid, line = msg.get('id'), msg.get('line')
        if not isinstance(line, str) or not line.strip() or '\r' in line or '\n' in line \
                or len(line) > CLI_MAX_LINE:
            ws.send_json({'type': 'cli', 'id': mid, 'ok': False, 'error': 'invalid line', 'output': ''})
            return
        try:
            timeout = min(max(float(msg.get('timeout', 10)), 0.5), CLI_MAX_TIMEOUT)
        except (TypeError, ValueError):
            timeout = 10
        log('cli:', line)
        ok, output, error = self.link.run_cli(line, timeout)
        reply = {'type': 'cli', 'id': mid, 'ok': ok, 'output': output}
        if error:
            reply['error'] = error
        try:
            ws.send_json(reply)
        except Closed:
            pass

    def handle_binary(self, ws, data):
        if ws is not self.active:
            return
        self._record('out', data)
        self.link.write_rpc(data)


def make_handler(hub, web_dir):
    web_root = os.path.realpath(web_dir)

    class Handler(BaseHTTPRequestHandler):
        server_version = 'flipper-bridge/' + VERSION
        protocol_version = 'HTTP/1.1'

        def log_message(self, fmt, *args):
            pass

        def do_GET(self):
            path = self.path.split('?', 1)[0]
            if path == '/ws':
                return self._websocket()
            if path.endswith('/'):
                path += 'index.html'
            full = os.path.realpath(os.path.join(web_root, path.lstrip('/')))
            if not full.startswith(web_root + os.sep) or not os.path.isfile(full):
                return self._send(404, b'not found', 'text/plain')
            with open(full, 'rb') as f:
                body = f.read()
            ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
            if full.endswith('.js') or full.endswith('.mjs'):
                ctype = 'text/javascript'
            self._send(200, body, ctype)

        def _send(self, code, body, ctype):
            self.send_response(code)
            self.send_header('Content-Type', ctype + ('; charset=utf-8' if ctype.startswith('text/') else ''))
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            self.wfile.write(body)

        def _websocket(self):
            key = self.headers.get('Sec-WebSocket-Key')
            if not key or 'websocket' not in self.headers.get('Upgrade', '').lower():
                return self._send(400, b'websocket upgrade expected', 'text/plain')
            self.send_response(101, 'Switching Protocols')
            self.send_header('Upgrade', 'websocket')
            self.send_header('Connection', 'Upgrade')
            self.send_header('Sec-WebSocket-Accept', accept_key(key))
            self.end_headers()
            self.wfile.flush()
            self.close_connection = True
            ws = WebSocket(self.connection, self.rfile)
            log('client connected from', self.client_address[0])
            try:
                hub.attach(ws)
                while True:
                    op, payload = ws.receive()
                    if op == OP_BINARY:
                        hub.handle_binary(ws, payload)
                    elif op == OP_TEXT:
                        hub.handle_text(ws, payload.decode('utf-8', 'replace'))
            except Closed:
                pass
            finally:
                ws.close()
                hub.detach(ws)

    return Handler


def main():
    ap = argparse.ArgumentParser(description='Desktop USB bridge for flipper-wifi-remote')
    ap.add_argument('--http-port', type=int, default=8080, help='HTTP port (default 8080)')
    ap.add_argument('--bind', default='127.0.0.1', help='address to listen on (default 127.0.0.1)')
    ap.add_argument('--port', help='serial device (default: auto-detect the Flipper)')
    ap.add_argument('--web', default=WEB_DIR, help='directory with the web app')
    ap.add_argument('--cli', choices=('native', 'helper', 'none'), default='native',
                    help='CLI path offered to the web app: native passthrough (default), '
                         'helper FAP only ("helper mode", as on the Wi-Fi board), or none')
    ap.add_argument('--rpc-log', help='append every forwarded RPC message as JSON lines (debugging)')
    args = ap.parse_args()

    rpc_log = open(args.rpc_log, 'a') if args.rpc_log else None
    hub = Hub(args.port, rpc_log, args.cli)
    hub.link.start()
    server = ThreadingHTTPServer((args.bind, args.http_port), make_handler(hub, args.web))
    server.daemon_threads = True
    log('serving http://%s:%d/ (cli: %s)' % (args.bind, args.http_port, args.cli))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        hub.link.stop()


if __name__ == '__main__':
    main()
