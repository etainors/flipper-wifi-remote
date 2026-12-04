"""USB serial link to a Flipper Zero: RPC session handling and native CLI passthrough.

The link never decodes RPC content. It only
  * splits the incoming byte stream at varint length boundaries, so whole messages are forwarded,
  * builds one RPC message itself: StopSession, to leave or reset a session.
"""
import fcntl
import glob
import os
import re
import select
import termios
import threading
import time
import tty

# PB.Main { stop_session (field 19, empty) }, command_id 0 omitted, with varint length prefix.
STOP_SESSION = bytes([0x03, 0x9A, 0x01, 0x00])
PROMPT = b'>: '
ANSI = re.compile(r'\x1b\[[0-9;?]*[A-Za-z]')

PORT_PATTERNS = (
    '/dev/cu.usbmodemflip_*',                    # macOS
    '/dev/serial/by-id/usb-Flipper_Devices*',    # Linux
)


def find_port(explicit=None):
    if explicit:
        return explicit if os.path.exists(explicit) else None
    for pattern in PORT_PATTERNS:
        found = sorted(glob.glob(pattern))
        if found:
            return found[0]
    return None


def read_varint(buf, pos):
    """Return (value, next_pos) or None when the varint is incomplete."""
    shift = value = 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        value |= (b & 0x7F) << shift
        if not b & 0x80:
            return value, pos
        shift += 7
        if shift > 63:
            raise ValueError('varint too long')
    return None


class LinkDown(Exception):
    pass


class FlipperLink:
    """Owns the serial port. Runs a reader thread that (re)connects automatically.

    on_message(bytes)  -- one complete length-prefixed RPC message from the Flipper
    on_status(dict)    -- {"flipper": bool, "rpc": bool, "reason": str}
    """

    def __init__(self, port=None, on_message=None, on_status=None, log=None):
        self.port_arg = port
        self.on_message = on_message or (lambda m: None)
        self.on_status = on_status or (lambda s: None)
        self.log = log or (lambda *a: None)
        self.fd = None
        self.path = None
        self.mode = 'down'                # 'down' | 'cli' | 'rpc'
        self.io_lock = threading.Lock()   # held by the reader per poll, and by CLI/restart for the whole switch
        self.write_lock = threading.Lock()
        self.want_io = threading.Event()  # someone else waits for io_lock: reader backs off
        self.running = True
        self.buf = b''
        self.thread = threading.Thread(target=self._run, name='serial-reader', daemon=True)

    # ------------------------------------------------------------- public --
    def start(self):
        self.thread.start()

    def stop(self):
        self.running = False
        self.thread.join(2)
        with self.io_lock:
            self._close('shutdown')

    def state(self):
        return {'flipper': self.mode != 'down', 'rpc': self.mode == 'rpc'}

    def write_rpc(self, data):
        """Forward raw RPC bytes from the web app. Dropped while not in an RPC session."""
        if self.mode != 'rpc':
            return False
        try:
            self._write(data)
            return True
        except OSError as e:
            self.log('write failed:', e)
            return False

    def run_cli(self, line, timeout=10.0):
        """Leave RPC, run one CLI line, return to RPC. Returns (ok, output, error)."""
        with self._exclusive():
            if self.mode != 'rpc':
                return False, '', 'flipper not connected'
            self._status(rpc=False, reason='cli')
            ok, out, err = True, '', None
            try:
                self._leave_rpc()
                self._write(line.encode('utf-8') + b'\r')
                try:
                    raw = self._read_until(b'\n' + PROMPT, timeout)
                except TimeoutError as e:
                    ok, err, raw = False, 'timeout', e.args[1] if len(e.args) > 1 else b''
                    self._write(b'\x03')              # Ctrl-C ends interactive commands
                    try:
                        self._read_until(PROMPT, 3)
                    except TimeoutError:
                        pass
                out = self._clean_cli_output(raw, line)
                self._enter_rpc()
            except (OSError, LinkDown) as e:
                self._close('port closed')
                return False, out, 'port closed: %s' % e
            self._status(reason='cli done')
            return ok, out, err

    def restart_rpc(self, reason='reset'):
        """Stop and start the RPC session (drops streams and half-finished requests)."""
        with self._exclusive():
            if self.mode != 'rpc':
                return
            self._status(rpc=False, reason=reason)
            try:
                self._leave_rpc()
                self._enter_rpc()
            except (OSError, LinkDown) as e:
                self._close('port closed: %s' % e)
                return
            self._status(reason=reason)

    # ------------------------------------------------------------ helpers --
    def _exclusive(self):
        link = self

        class _Ctx:
            def __enter__(self_):
                link.want_io.set()
                link.io_lock.acquire()
                link.want_io.clear()

            def __exit__(self_, *exc):
                link.io_lock.release()
        return _Ctx()

    def _status(self, rpc=None, reason=''):
        s = self.state()
        if rpc is not None:
            s['rpc'] = rpc
        s['reason'] = reason
        try:
            self.on_status(s)
        except Exception as e:  # never let a client error kill the link
            self.log('status callback failed:', e)

    def _write(self, data):
        with self.write_lock:
            if self.fd is None:
                raise LinkDown('no port')
            view = memoryview(data)
            while view:
                try:
                    view = view[os.write(self.fd, view):]
                except BlockingIOError:
                    select.select([], [self.fd], [], 1)

    def _read_some(self, wait):
        if self.fd is None:
            raise LinkDown('no port')
        if not select.select([self.fd], [], [], wait)[0]:
            return b''
        try:
            chunk = os.read(self.fd, 65536)
        except BlockingIOError:
            return b''
        if not chunk:
            raise LinkDown('device closed')
        return chunk

    def _read_until(self, marker, timeout):
        buf, end = b'', time.time() + timeout
        while marker not in buf:
            left = end - time.time()
            if left <= 0:
                raise TimeoutError('waiting for %r' % marker, buf)
            buf += self._read_some(min(left, 0.05))
        return buf

    def _drain(self, quiet=0.1):
        while self._read_some(quiet):
            pass

    @staticmethod
    def _clean_cli_output(raw, line):
        text = ANSI.sub('', raw.decode('utf-8', 'replace')).replace('\r', '')
        lines = text.split('\n')
        if lines and lines[0].strip() == line.strip():
            lines = lines[1:]
        while lines and lines[-1].strip() in ('', '>:'):
            lines.pop()
        return '\n'.join(lines)

    # --------------------------------------------------- session switches --
    def _enter_rpc(self):
        """CLI prompt -> RPC session (caller holds io_lock)."""
        self._write(b'start_rpc_session\r')
        self._read_until(b'start_rpc_session\r\n', 5)
        self.buf = b''
        self.mode = 'rpc'

    def _leave_rpc(self):
        """RPC session -> CLI prompt (caller holds io_lock)."""
        self.mode = 'cli'
        self._write(STOP_SESSION)
        time.sleep(0.15)
        self._drain()
        self.buf = b''
        self._write(b'\r')
        self._read_until(PROMPT, 3)

    def _open(self):
        path = find_port(self.port_arg)
        if not path:
            return False
        try:
            fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        except OSError as e:
            self.log('cannot open %s: %s' % (path, e))
            return False
        try:
            excl = getattr(termios, 'TIOCEXCL', None)
            if excl is not None:
                fcntl.ioctl(fd, excl)       # no other program may open the port while we hold it
            tty.setraw(fd)
        except OSError as e:
            os.close(fd)
            self.log('cannot configure %s: %s' % (path, e))
            return False
        self.fd, self.path, self.mode = fd, path, 'cli'
        try:
            self._write(b'\r')
            try:
                self._read_until(PROMPT, 3)
            except TimeoutError:
                # A previous program may have left an RPC session open.
                self._write(STOP_SESSION)
                time.sleep(0.2)
                self._drain()
                self._write(b'\r')
                self._read_until(PROMPT, 3)
            self._enter_rpc()
        except (OSError, LinkDown, TimeoutError) as e:
            self._close('handshake failed: %s' % e, report=False)
            return False
        self.log('connected to', path)
        self._status(reason='connected')
        return True

    def _close(self, reason, report=True):
        was_up = self.mode != 'down'
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
        self.fd, self.mode, self.buf = None, 'down', b''
        if was_up and report:
            self.log('disconnected:', reason)
            self._status(reason=reason)

    # ---------------------------------------------------------- reader ----
    def _run(self):
        while self.running:
            if self.want_io.is_set():
                time.sleep(0.005)
                continue
            with self.io_lock:
                if self.mode == 'down':
                    opened = self._open()
                else:
                    opened = True
                    if self.mode == 'rpc':
                        try:
                            self._pump()
                        except (OSError, LinkDown) as e:
                            self._close(str(e))
            if not opened:
                time.sleep(1)
            elif self.mode != 'rpc':
                time.sleep(0.01)

    def _pump(self):
        chunk = self._read_some(0.05)
        if not chunk:
            return
        self.buf += chunk
        pos = 0
        while True:
            r = read_varint(self.buf, pos)
            if r is None:
                break
            length, start = r
            end = start + length
            if end > len(self.buf):
                break
            msg = self.buf[pos:end]
            pos = end
            try:
                self.on_message(msg)
            except Exception as e:
                self.log('message callback failed:', e)
        self.buf = self.buf[pos:]
