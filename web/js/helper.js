// Client for the Remote Helper FAP (helper-fap/), which runs CLI lines on the Flipper when the backend
// has no native CLI (the Wi-Fi board). See docs/PROTOCOL.md section 3.
//
// The helper is started with RPC app start (args "RPC"), receives requests via RPC app data exchange and
// answers the same way. It only starts while no other app is open, and it exits shortly after the last
// request so that it does not keep the loader locked.

import { AppState, CommandStatus } from './proto.js';
import { RpcError } from './errors.js';

export const HELPER_PATH = '/ext/apps/Tools/fwr_helper.fap';
export const HELPER_PROTOCOL = '1';
const START_TIMEOUT = 5000;
const LINGER_MS = 1500;  // keep the helper for follow-up commands (e.g. led r, g, b)

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const enc = new TextEncoder();

/** Same clean-up as the USB bridge: no ANSI codes, no trailing blank lines or prompt. */
export function cleanOutput(text) {
  const lines = text.replace(ANSI, '').replace(/\r/g, '').split('\n');
  while (lines.length && ['', '>:'].includes(lines[lines.length - 1].trim())) lines.pop();
  return lines.join('\n');
}

/**
 * error.code: 'busy' (another app is open), 'missing' (FAP not installed), 'cant-start',
 * 'timeout', 'closed' (helper or session went away), 'error'.
 */
export class HelperError extends RpcError {
  constructor(code, message, status) {
    super(message, status);
    this.name = 'HelperError';
    this.code = code;
  }
}

export class Helper extends EventTarget {
  constructor(rpc, { path = HELPER_PATH, linger = LINGER_MS } = {}) {
    super();
    this.rpc = rpc;
    this.path = path;
    this.linger = linger;
    this.running = false;
    this.job = null;          // the request waiting for its 'e'/'v' answer
    this.stateWaiters = [];   // {state, resolve, timer}
    this.tail = Promise.resolve();
    this.lingerTimer = null;
    this.lastStart = null;    // {ms} timing of the last start, for diagnostics
    rpc.addEventListener('message', (e) => this._onMain(e.detail));
    const lost = () => this._lost('rpc session changed');
    rpc.addEventListener('session', lost);
    rpc.addEventListener('down', lost);
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  _serial(fn) {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => {});
    return run;
  }

  _setRunning(on) {
    if (this.running === on) return;
    this.running = on;
    this.emit('state', on);
  }

  _lost(why) {
    this._setRunning(false);
    clearTimeout(this.lingerTimer);
    this._finish(new HelperError('closed', why));
  }

  _onMain(m) {
    if (m.appStateResponse) {
      const state = m.appStateResponse.state;
      this._setRunning(state === AppState.STARTED);
      if (state === AppState.CLOSED) this._finish(new HelperError('closed', 'helper exited'));
      for (const w of this.stateWaiters.filter((x) => x.state === state)) { clearTimeout(w.timer); w.resolve(); }
      this.stateWaiters = this.stateWaiters.filter((x) => x.state !== state);
      return;
    }
    if (m.appDataExchangeRequest) this._onData(m.appDataExchangeRequest.data);
  }

  _onData(bytes) {
    const job = this.job;
    if (!job || !bytes.length) return;
    const kind = String.fromCharCode(bytes[0]);
    const text = job.decoder.decode(bytes.subarray(1), { stream: kind === 'o' });
    if (kind === 'o') job.out += text;
    else if (kind === 'i') job.info.push(text);
    else if (kind === 'v' || kind === 'e') {
      if (kind === 'v') job.out = text;
      else job.end = text;
      this._finish(null);
    }
  }

  /** Settle the current job: with err, or by its 'e' status. */
  _finish(err) {
    const job = this.job;
    if (!job) return;
    this.job = null;
    clearTimeout(job.timer);
    if (err) {
      err.output = cleanOutput(job.out);
      job.reject(err);
      return;
    }
    const end = job.end || 'ok';
    const result = { output: job.kind === 'cli' ? cleanOutput(job.out) : job.out, info: job.info };
    if (end === 'ok' || job.kind === 'ver') { job.resolve(result); return; }
    const [code, ...rest] = end.split(' ');
    const e = new HelperError(code === 'timeout' ? 'timeout' : 'error', end);
    e.output = result.output;
    if (rest.join(' ') === 'shell stuck') this.stop().catch(() => {});
    job.reject(e);
  }

  _waitState(state, ms) {
    let w;
    const p = new Promise((resolve, reject) => {
      w = { state, resolve, timer: setTimeout(() => {
        this.stateWaiters = this.stateWaiters.filter((x) => x !== w);
        reject(new HelperError('cant-start', 'helper did not report its state'));
      }, ms) };
      this.stateWaiters.push(w);
    });
    p.cancel = () => { clearTimeout(w.timer); this.stateWaiters = this.stateWaiters.filter((x) => x !== w); };
    p.catch(() => {});
    return p;
  }

  async _ensureStarted() {
    clearTimeout(this.lingerTimer);
    if (this.running) return;
    if (await this.rpc.appLocked()) {
      throw new HelperError('busy', 'another app is open on the Flipper; return to the desktop and try again');
    }
    const t0 = performance.now();
    const started = this._waitState(AppState.STARTED, START_TIMEOUT);
    try {
      await this.rpc.appStart(this.path, 'RPC');
    } catch (e) {
      started.cancel();
      if (e.status === CommandStatus.ERROR_APP_SYSTEM_LOCKED) throw new HelperError('busy', 'another app is open on the Flipper; return to the desktop and try again', e.status);
      if (e.status === CommandStatus.ERROR_INVALID_PARAMETERS) throw new HelperError('missing', `helper app not installed (${this.path})`, e.status);
      throw new HelperError('cant-start', `helper app could not start: ${e.message}`, e.status);
    }
    const tStarted = performance.now();
    await started;
    this.lastStart = { request: Math.round(tStarted - t0), ready: Math.round(performance.now() - t0) };
    this._setRunning(true);
  }

  _request(kind, payload, waitMs) {
    return new Promise((resolve, reject) => {
      const job = { kind, out: '', info: [], end: null, resolve, reject, decoder: new TextDecoder() };
      job.timer = setTimeout(() => {
        if (this.job === job) this._finish(new HelperError('timeout', 'no answer from the helper'));
      }, waitMs);
      this.job = job;
      this.rpc.appDataExchange(enc.encode(payload)).catch((e) => {
        if (this.job === job) this._finish(new HelperError('error', `helper rejected the request: ${e.message}`, e.status));
      });
    });
  }

  _scheduleExit() {
    clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => { this.stop().catch(() => {}); }, this.linger);
  }

  /** Run one CLI line in the helper. Resolves with the output text (like RpcClient.cli). */
  cli(line, timeoutSec = 10) {
    return this._serial(async () => {
      if (typeof line !== 'string' || !line.trim() || /[\r\n]/.test(line) || line.length > 512) {
        throw new HelperError('error', 'invalid line');
      }
      const ms = Math.round(Math.min(Math.max(timeoutSec, 0.5), 60) * 1000);
      await this._ensureStarted();
      try {
        const r = await this._request('cli', `cli ${ms} ${line.trim()}`, ms + 8000);
        this.lastInfo = r.info;
        return r.output;
      } finally {
        this._scheduleExit();
      }
    });
  }

  /** Helper protocol version reported by the running FAP. */
  version() {
    return this._serial(async () => {
      await this._ensureStarted();
      try {
        return (await this._request('ver', 'ver', 5000)).output;
      } finally {
        this._scheduleExit();
      }
    });
  }

  /** Ask the helper to exit now (no-op when it is not running). */
  stop() {
    return this._serial(async () => {
      clearTimeout(this.lingerTimer);
      if (!this.running) return;
      const closed = this._waitState(AppState.CLOSED, 3000);
      try {
        await this.rpc.appExit();
        await closed;
      } catch (e) {
        closed.cancel();
        if (e.status !== CommandStatus.ERROR_APP_NOT_RUNNING) throw e;
      }
      this._setRunning(false);
    });
  }

  /** Compare the installed FAP with `bytes`: 'missing' | 'outdated' | 'current'. */
  async check(bytes) {
    let st;
    try {
      st = await this.rpc.stat(this.path);
    } catch (e) {
      if (e.status === CommandStatus.ERROR_STORAGE_NOT_EXIST) return 'missing';
      throw e;
    }
    if (!st || st.size !== bytes.length) return st ? 'outdated' : 'missing';
    const have = await this.rpc.read(this.path);
    return have.length === bytes.length && have.every((b, i) => b === bytes[i]) ? 'current' : 'outdated';
  }

  /** Install or replace the FAP on the SD card through RPC storage writes. */
  async install(bytes, onProgress) {
    await this.stop();
    await this.rpc.mkdir('/ext/apps');
    await this.rpc.mkdir('/ext/apps/Tools');
    await this.rpc.write(this.path, bytes, onProgress);
    const st = await this.rpc.stat(this.path);
    if (!st || st.size !== bytes.length) throw new HelperError('error', `size check failed (${st && st.size})`);
  }
}
