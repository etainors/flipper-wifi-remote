// Backend connection (WebSocket + JSON control channel) and the Flipper RPC client.
// See docs/PROTOCOL.md for the wire format.

import {
  CommandStatus, InputKey, InputType, RebootMode, StreamDecoder, contentOf, frameMain, statusName,
} from './proto.js';
import { RpcError } from './errors.js';
import { Helper } from './helper.js';

export { RpcError };

/**
 * WebSocket to a backend. Reconnects automatically.
 * Events: 'open', 'close', 'hello' (detail: hello msg), 'status' (detail: status msg),
 *         'binary' (detail: Uint8Array), 'control' (detail: any other JSON message),
 *         'authfail' (detail: error text; the backend wants a login and the token is missing or invalid),
 *         'role' (detail: 'controller' | 'viewer').
 * With `token`, a backend that asks for a password (hello caps.auth "password") is sent it right away.
 *
 * Roles: one client controls the Flipper; a controller that another client takes over stays connected as a
 * viewer (screen only). After that, reconnects ask to watch (`?role=viewer`, auth `role`), so that a viewer
 * whose connection dropped does not take control back by accident. takeControl() asks for control.
 */
export class Connection extends EventTarget {
  constructor(url, { WebSocketImpl = globalThis.WebSocket, reconnect = true, token = '' } = {}) {
    super();
    this.token = token;
    this.url = url;
    this.WebSocketImpl = WebSocketImpl;
    this.reconnect = reconnect;
    this.ws = null;
    this.hello = null;
    this.status = { flipper: false, rpc: false };
    this.nextId = 1;
    this.waiting = new Map();  // control request id -> {resolve, reject, timer}
    this.delay = 500;
    this.stopped = false;
    this.role = null;    // 'controller' | 'viewer' | null (not known yet, or an older backend)
    this.view = false;   // ask to watch on the next connect
  }

  connect() {
    this.stopped = false;
    this.takenOver = false;
    const ws = new this.WebSocketImpl(this.view ? `${this.url}?role=viewer` : this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { this.delay = 500; this.emit('open'); };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') this._onText(ev.data);
      else this.emit('binary', new Uint8Array(ev.data));
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.status = { flipper: false, rpc: false, reason: 'backend closed' };
      this._setRole(null);
      for (const [, w] of this.waiting) { clearTimeout(w.timer); w.reject(new RpcError('connection closed')); }
      this.waiting.clear();
      this.emit('status', this.status);
      this.emit('close');
      if (this.reconnect && !this.stopped) {
        setTimeout(() => { if (!this.stopped) this.connect(); }, this.delay);
        this.delay = Math.min(this.delay * 2, 5000);
      }
    };
    ws.onerror = () => {};  // onclose follows
  }

  close() {
    this.stopped = true;
    if (this.ws) this.ws.close();
  }

  get open() { return !!this.ws && this.ws.readyState === 1; }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  _onText(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.type === 'hello') {
      this.hello = msg;
      this.emit('hello', msg);
      if (msg.caps && msg.caps.auth === 'password') this._login();
      return;
    }
    if (msg.type === 'status') {
      if (msg.role) {
        this.view = msg.role === 'viewer';
        this._setRole(msg.role);
      } else if (msg.reason === 'taken over' && !msg.rpc) {
        // Older backend without viewers: it closes us. Do not reconnect on our own, or two clients would
        // keep taking the connection from each other. connect() again to take control back.
        this.stopped = true; this.takenOver = true;
      }
      if (msg.reason === 'logged out' && !msg.rpc) { this.stopped = true; this.emit('authfail', 'logged out'); }
      this.status = msg;
      this.emit('status', msg);
      return;
    }
    if (msg.id !== undefined && this.waiting.has(msg.id)) {
      const w = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      clearTimeout(w.timer);
      w.resolve(msg);
      return;
    }
    this.emit('control', msg);
  }

  _setRole(role) {
    if (role === this.role) return;
    this.role = role;
    this.emit('role', role);
  }

  get viewer() { return this.role === 'viewer'; }

  /** Become the controller: ask the backend, or connect if the connection is down. */
  async takeControl() {
    this.view = false;
    if (!this.open) { this.connect(); return; }
    const r = await this.request({ type: 'control' });
    if (!r.ok) throw new RpcError(r.error || 'control refused');
  }

  async _login() {
    if (!this.token) { this.stopped = true; this.emit('authfail', 'login required'); return; }
    try {
      const auth = { type: 'auth', token: this.token };
      if (this.view) auth.role = 'viewer';
      const r = await this.request(auth);
      if (!r.ok) { this.stopped = true; this.emit('authfail', r.error || 'login failed'); this.ws && this.ws.close(); }
    } catch { /* connection closed: reconnect logic handles it */ }
  }

  sendBinary(bytes) {
    if (!this.open) throw new RpcError('not connected');
    this.ws.send(bytes);
  }

  sendJson(obj) {
    if (!this.open) throw new RpcError('not connected');
    this.ws.send(JSON.stringify(obj));
  }

  /** Send a control request and wait for the answer with the same id. */
  request(obj, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new RpcError(`${obj.type}: no answer`));
      }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      try { this.sendJson({ ...obj, id }); } catch (e) {
        clearTimeout(timer); this.waiting.delete(id); reject(e);
      }
    });
  }
}

const READ_CHUNK = 512;  // PB_Storage.File.data max_size
const TX_SLICE = 4096;   // flow-controlled slice size, see _transmit

/**
 * Flipper RPC client on top of a Connection.
 * All operations go through one queue so that requests are never interleaved.
 * Events: 'session' (a new RPC session is ready), 'down' (no RPC session),
 *         'frame' (detail: Uint8Array(1024)), 'lock' (detail: true|false, pushed after desktopSubscribe()),
 *         'message' (detail: any other unsolicited Main).
 */
export class RpcClient extends EventTarget {
  constructor(conn, { timeout = 5000 } = {}) {
    super();
    this.conn = conn;
    this.timeout = timeout;
    this.decoder = new StreamDecoder();
    this.commandId = 0;
    this.pending = null;  // the one request in flight: {id, parts, resolve, reject, timer, onPart}
    this.tail = Promise.resolve();
    this.ready = false;
    this.helper = new Helper(this);
    conn.addEventListener('binary', (e) => this._onBytes(e.detail));
    conn.addEventListener('status', (e) => this._onStatus(e.detail));
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  _onStatus(s) {
    const ready = !!(s.flipper && s.rpc);
    if (ready === this.ready) return;
    this.ready = ready;
    this.decoder.reset();
    this._fail(new RpcError(`rpc session ${ready ? 'restarted' : 'closed'}${s.reason ? ` (${s.reason})` : ''}`));
    this.emit(ready ? 'session' : 'down', s);
  }

  _fail(err) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    clearTimeout(p.timer);
    p.reject(err);
  }

  _onBytes(bytes) {
    let mains;
    try {
      mains = this.decoder.push(bytes);
    } catch (e) {
      this.decoder.reset();
      this._fail(new RpcError(`decode error: ${e.message}`));
      return;
    }
    for (const m of mains) this._onMain(m);
  }

  _onMain(m) {
    const p = this.pending;
    if (p && m.commandId === p.id) {
      if (m.commandStatus !== CommandStatus.OK) {
        this.pending = null;
        clearTimeout(p.timer);
        p.reject(new RpcError(statusName(m.commandStatus), m.commandStatus));
        return;
      }
      p.parts.push(m);
      if (p.onPart) p.onPart(m);
      if (m.hasNext) { this._arm(p); return; }
      this.pending = null;
      clearTimeout(p.timer);
      p.resolve(p.parts);
      return;
    }
    if (m.guiScreenFrame) this.emit('frame', m.guiScreenFrame.data);
    else if (m.desktopStatus) this.emit('lock', m.desktopStatus.locked);
    else this.emit('message', m);
  }

  _arm(p) {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      if (this.pending === p) this.pending = null;
      p.reject(new RpcError(`timeout (${p.what})`));
    }, p.timeout);
  }

  /** Run fn exclusively (queue). */
  enqueue(fn) {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => {});
    return run;
  }

  /**
   * Send one request (or a multi-part request: an array of content objects sharing one command id)
   * and resolve with the array of response Main parts.
   */
  call(content, { timeout = this.timeout, onPart } = {}) {
    return this.enqueue(() => this._send(content, timeout, onPart));
  }

  _send(content, timeout, onPart) {
    return new Promise((resolve, reject) => {
      if (!this.ready) { reject(new RpcError('no rpc session')); return; }
      if (this.conn.viewer) { reject(new RpcError('watching only: another client is in control')); return; }
      const id = this.commandId = (this.commandId % 0xffffffff) + 1;
      const parts = Array.isArray(content) ? content : [content];
      const chunks = parts.map((c, i) => frameMain({ commandId: id, hasNext: i < parts.length - 1, ...c }));
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const bytes = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) { bytes.set(c, o); o += c.length; }
      const what = contentOf(parts[0]) || 'request';
      const p = { id, parts: [], resolve, reject, onPart, timeout, what };
      this.pending = p;
      this._arm(p);
      this._transmit(bytes).catch((e) => this._fail(e));
    });
  }

  /**
   * Send the request bytes. A backend with a limited transmit buffer (Wi-Fi board: hello caps.tx_window)
   * gets large requests (file uploads) in slices, each only once the backend reports enough free space.
   */
  async _transmit(bytes) {
    const caps = (this.conn.hello && this.conn.hello.caps) || {};
    if (!caps.tx_window || bytes.length <= TX_SLICE) { this.conn.sendBinary(bytes); return; }
    let credit = 0;
    for (let o = 0; o < bytes.length; o += TX_SLICE) {
      const part = bytes.subarray(o, o + TX_SLICE);
      while (credit < part.length) {
        const r = await this.conn.request({ type: 'txfree' }, 5000);
        credit = (r.free || 0) - TX_SLICE;  // keep a slice of margin
        if (credit < part.length) await new Promise((res) => setTimeout(res, 30));
      }
      this.conn.sendBinary(part);
      credit -= part.length;
    }
  }

  /** How cli() runs: 'native' (backend), 'helper' (helper FAP) or 'none'. */
  get cliMode() {
    const h = this.conn.hello;
    return (h && h.caps && h.caps.cli) || 'none';
  }

  /**
   * Run one CLI line and resolve with the output text. The backend's hello decides the path:
   * native passthrough, or the helper FAP over RPC app data exchange. Same result either way.
   */
  cli(line, timeoutSec = 10) {
    if (this.cliMode === 'helper') return this.helper.cli(line, timeoutSec);
    if (this.cliMode !== 'native') return Promise.reject(new RpcError('this backend has no CLI'));
    return this.enqueue(async () => {
      const r = await this.conn.request({ type: 'cli', line, timeout: timeoutSec }, (timeoutSec + 10) * 1000);
      if (!r.ok) {
        const err = new RpcError(r.error || 'cli failed');
        err.output = r.output || '';
        throw err;
      }
      return r.output;
    });
  }

  // ------------------------------------------------------------- system --
  async ping(data = new Uint8Array(0)) {
    const [r] = await this.call({ systemPingRequest: { data } });
    return r.systemPingResponse ? r.systemPingResponse.data : new Uint8Array(0);
  }

  async deviceInfo() {
    const parts = await this.call({ systemDeviceInfoRequest: {} });
    const info = {};
    for (const p of parts) if (p.systemDeviceInfoResponse) info[p.systemDeviceInfoResponse.key] = p.systemDeviceInfoResponse.value;
    return info;
  }

  async protobufVersion() {
    const [r] = await this.call({ systemProtobufVersionRequest: {} });
    const v = r.systemProtobufVersionResponse || { major: 0, minor: 0 };
    return `${v.major}.${v.minor}`;
  }

  /** Reboot. The Flipper drops the link; the backend reports the new session when it is back. */
  reboot(mode = RebootMode.OS) {
    return this.enqueue(() => {
      if (!this.ready) throw new RpcError('no rpc session');
      if (this.conn.viewer) throw new RpcError('watching only: another client is in control');
      const id = this.commandId = (this.commandId % 0xffffffff) + 1;
      this.conn.sendBinary(frameMain({ commandId: id, systemRebootRequest: { mode } }));
    });
  }

  // ---------------------------------------------------------------- gui --
  startScreenStream() { return this.call({ guiStartScreenStreamRequest: {} }); }
  stopScreenStream() { return this.call({ guiStopScreenStreamRequest: {} }); }

  /** key: 'up'|'down'|'left'|'right'|'ok'|'back'; type: 'press'|'release'|'short'|'long'|'repeat'. */
  input(key, type) {
    const k = InputKey[key.toUpperCase()], t = InputType[type.toUpperCase()];
    if (k === undefined || t === undefined) return Promise.reject(new RpcError(`bad input ${key}/${type}`));
    return this.call({ guiSendInputEventRequest: { key: k, type: t } });
  }

  /** A complete button press: press + short|long + release. */
  async press(key, long = false) {
    await this.input(key, 'press');
    await this.input(key, long ? 'long' : 'short');
    await this.input(key, 'release');
  }

  // ---------------------------------------------------------------- app --
  /** True while any app holds the loader (the helper cannot start then). */
  async appLocked() {
    const [r] = await this.call({ appLockStatusRequest: {} });
    return !!(r.appLockStatusResponse && r.appLockStatusResponse.locked);
  }

  appStart(name, args = '') { return this.call({ appStartRequest: { name, args } }); }
  appExit() { return this.call({ appExitRequest: {} }); }
  appDataExchange(data) { return this.call({ appDataExchangeRequest: { data } }); }

  /** True when the desktop is keypad-locked (the device answers OK for locked, ERROR otherwise). */
  async desktopLocked() {
    try {
      await this.call({ desktopIsLockedRequest: {} });
      return true;
    } catch (e) {
      if (e.status === CommandStatus.ERROR) return false;
      throw e;
    }
  }

  desktopUnlock() { return this.call({ desktopUnlockRequest: {} }); }

  /** Ask the Flipper to push the desktop lock state ('lock' events) whenever it changes. */
  desktopSubscribe() { return this.call({ desktopStatusSubscribeRequest: {} }); }
  desktopUnsubscribe() { return this.call({ desktopStatusUnsubscribeRequest: {} }); }

  /** Unlock the way a person does: Back three times (the lock screen counts presses within about a second). */
  async unlockWithBack(gapMs = 120) {
    for (let i = 0; i < 3; i++) {
      await this.press('back');
      await new Promise((r) => setTimeout(r, gapMs));
    }
  }

  // ------------------------------------------------------------ storage --
  /** Delete a file or an empty folder (recursive: also a folder with content). */
  remove(path, recursive = false) { return this.call({ storageDeleteRequest: { path, recursive } }); }

  /** Create a folder. Resolves true if created, false if it already existed. */
  async mkdir(path) {
    try {
      await this.call({ storageMkdirRequest: { path } });
      return true;
    } catch (e) {
      if (e.status === CommandStatus.ERROR_STORAGE_EXIST) return false;
      throw e;
    }
  }

  async stat(path) {
    const [r] = await this.call({ storageStatRequest: { path } });
    return r.storageStatResponse ? r.storageStatResponse.file : null;
  }

  async list(path) {
    const parts = await this.call({ storageListRequest: { path } }, { timeout: 10000 });
    return parts.flatMap((p) => (p.storageListResponse ? p.storageListResponse.file : []));
  }

  /** Read a whole file. onProgress(doneBytes) is called per received part. */
  async read(path, onProgress) {
    const chunks = [];
    let done = 0;
    await this.call({ storageReadRequest: { path } }, {
      timeout: 10000,
      onPart: (m) => {
        const f = m.storageReadResponse && m.storageReadResponse.file;
        if (f && f.data.length) { chunks.push(f.data); done += f.data.length; if (onProgress) onProgress(done); }
      },
    });
    const out = new Uint8Array(done);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  /** Write (create or replace) a file. */
  async write(path, data, onProgress) {
    const parts = [];
    for (let i = 0; i < Math.max(data.length, 1); i += READ_CHUNK) {
      parts.push({ storageWriteRequest: { path, file: { data: data.subarray(i, i + READ_CHUNK) } } });
    }
    const timeout = 10000 + data.length / 10;  // generous for slow links
    await this.call(parts, { timeout });
    if (onProgress) onProgress(data.length);
  }
}
