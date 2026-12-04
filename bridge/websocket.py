"""Minimal RFC 6455 WebSocket server side on top of a connected socket (standard library only)."""
import base64
import hashlib
import json
import struct
import threading

GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
OP_CONT, OP_TEXT, OP_BINARY, OP_CLOSE, OP_PING, OP_PONG = 0x0, 0x1, 0x2, 0x8, 0x9, 0xA
MAX_MESSAGE = 4 * 1024 * 1024


def accept_key(key):
    return base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()


class Closed(Exception):
    pass


class WebSocket:
    def __init__(self, sock, rfile):
        self.sock = sock
        self.rfile = rfile
        self.send_lock = threading.Lock()
        self.closed = False

    # -------------------------------------------------------------- send --
    def _send_frame(self, opcode, payload):
        header = bytes([0x80 | opcode])
        n = len(payload)
        if n < 126:
            header += bytes([n])
        elif n < 65536:
            header += bytes([126]) + struct.pack('>H', n)
        else:
            header += bytes([127]) + struct.pack('>Q', n)
        with self.send_lock:
            if self.closed:
                raise Closed()
            try:
                self.sock.sendall(header + payload)
            except OSError as e:
                self.closed = True
                raise Closed() from e

    def send_binary(self, data):
        self._send_frame(OP_BINARY, bytes(data))

    def send_json(self, obj):
        self._send_frame(OP_TEXT, json.dumps(obj, separators=(',', ':')).encode())

    def close(self, code=1000):
        if self.closed:
            return
        try:
            self._send_frame(OP_CLOSE, struct.pack('>H', code))
        except Closed:
            pass
        self.closed = True
        try:
            self.sock.shutdown(2)
        except OSError:
            pass

    # ----------------------------------------------------------- receive --
    def _read_exact(self, n):
        data = self.rfile.read(n)
        if data is None or len(data) < n:
            raise Closed()
        return data

    def _read_frame(self):
        b1, b2 = self._read_exact(2)
        fin, opcode = b1 & 0x80, b1 & 0x0F
        masked, n = b2 & 0x80, b2 & 0x7F
        if n == 126:
            n = struct.unpack('>H', self._read_exact(2))[0]
        elif n == 127:
            n = struct.unpack('>Q', self._read_exact(8))[0]
        if n > MAX_MESSAGE:
            raise Closed()
        mask = self._read_exact(4) if masked else None
        payload = self._read_exact(n) if n else b''
        if mask:
            payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload)) if n < 64 else _unmask(payload, mask)
        return bool(fin), opcode, payload

    def receive(self):
        """Return (opcode, payload) for the next text/binary message. Raises Closed."""
        parts, first_op = [], None
        while True:
            fin, opcode, payload = self._read_frame()
            if opcode == OP_PING:
                self._send_frame(OP_PONG, payload)
                continue
            if opcode == OP_PONG:
                continue
            if opcode == OP_CLOSE:
                self.close()
                raise Closed()
            if opcode != OP_CONT:
                first_op, parts = opcode, []
            parts.append(payload)
            if sum(map(len, parts)) > MAX_MESSAGE:
                raise Closed()
            if fin:
                return first_op, b''.join(parts)


def _unmask(payload, mask):
    # XOR via big integers: much faster than a per-byte loop for large frames.
    n = len(payload)
    key = (mask * (n // 4 + 1))[:n]
    return (int.from_bytes(payload, 'big') ^ int.from_bytes(key, 'big')).to_bytes(n, 'big')
