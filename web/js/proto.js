// Minimal hand-written protobuf codec for the Flipper Zero RPC subset.
// Field numbers are copied from flipperzero-protobuf tag 0.25 (see docs/PROTOCOL.md).
//
// A schema entry is  name: [fieldNumber, type, repeated?]
// where type is one of 'uint32', 'uint64', 'int32', 'bool', 'enum', 'string', 'bytes'
// or the name of another message in SCHEMA. Unknown fields are skipped on decode.

export const CommandStatus = {
  OK: 0, ERROR: 1, ERROR_DECODE: 2, ERROR_NOT_IMPLEMENTED: 3, ERROR_BUSY: 4,
  ERROR_CONTINUOUS_COMMAND_INTERRUPTED: 14, ERROR_INVALID_PARAMETERS: 15,
  ERROR_STORAGE_NOT_READY: 5, ERROR_STORAGE_EXIST: 6, ERROR_STORAGE_NOT_EXIST: 7,
  ERROR_STORAGE_INVALID_PARAMETER: 8, ERROR_STORAGE_DENIED: 9, ERROR_STORAGE_INVALID_NAME: 10,
  ERROR_STORAGE_INTERNAL: 11, ERROR_STORAGE_NOT_IMPLEMENTED: 12, ERROR_STORAGE_ALREADY_OPEN: 13,
  ERROR_STORAGE_DIR_NOT_EMPTY: 18,
  ERROR_APP_CANT_START: 16, ERROR_APP_SYSTEM_LOCKED: 17, ERROR_APP_NOT_RUNNING: 21,
  ERROR_APP_CMD_ERROR: 22,
  ERROR_VIRTUAL_DISPLAY_ALREADY_STARTED: 19, ERROR_VIRTUAL_DISPLAY_NOT_STARTED: 20,
  ERROR_GPIO_MODE_INCORRECT: 58, ERROR_GPIO_UNKNOWN_PIN_MODE: 59,
};

export const statusName = (code) =>
  Object.keys(CommandStatus).find((k) => CommandStatus[k] === code) || `STATUS_${code}`;

export const InputKey = { UP: 0, DOWN: 1, RIGHT: 2, LEFT: 3, OK: 4, BACK: 5 };
export const InputType = { PRESS: 0, RELEASE: 1, SHORT: 2, LONG: 3, REPEAT: 4 };
export const FileType = { FILE: 0, DIR: 1 };
export const RebootMode = { OS: 0, DFU: 1, UPDATE: 2 };
export const AppState = { CLOSED: 0, STARTED: 1 };

export const SCHEMA = {
  Main: {
    commandId: [1, 'uint32'],
    commandStatus: [2, 'enum'],
    hasNext: [3, 'bool'],
    // oneof content
    empty: [4, 'Empty'],
    stopSession: [19, 'Empty'],
    systemPingRequest: [5, 'Ping'],
    systemPingResponse: [6, 'Ping'],
    systemRebootRequest: [31, 'RebootRequest'],
    systemDeviceInfoRequest: [32, 'Empty'],
    systemDeviceInfoResponse: [33, 'KeyValue'],
    systemProtobufVersionRequest: [39, 'Empty'],
    systemProtobufVersionResponse: [40, 'ProtobufVersion'],
    storageStatRequest: [24, 'PathRequest'],
    storageStatResponse: [25, 'FileResponse'],
    storageListRequest: [7, 'ListRequest'],
    storageListResponse: [8, 'ListResponse'],
    storageReadRequest: [9, 'PathRequest'],
    storageReadResponse: [10, 'FileResponse'],
    storageWriteRequest: [11, 'WriteRequest'],
    storageDeleteRequest: [12, 'DeleteRequest'],
    storageMkdirRequest: [13, 'PathRequest'],
    storageMd5sumRequest: [14, 'PathRequest'],
    storageMd5sumResponse: [15, 'Md5sumResponse'],
    appStartRequest: [16, 'AppStartRequest'],
    appLockStatusRequest: [17, 'Empty'],
    appLockStatusResponse: [18, 'Locked'],
    appExitRequest: [47, 'Empty'],
    appStateResponse: [58, 'AppStateResponse'],
    appDataExchangeRequest: [65, 'DataExchange'],
    guiStartScreenStreamRequest: [20, 'Empty'],
    guiStopScreenStreamRequest: [21, 'Empty'],
    guiScreenFrame: [22, 'ScreenFrame'],
    guiSendInputEventRequest: [23, 'InputEvent'],
    desktopIsLockedRequest: [66, 'Empty'],
    desktopUnlockRequest: [67, 'Empty'],
    desktopStatusSubscribeRequest: [68, 'Empty'],
    desktopStatusUnsubscribeRequest: [69, 'Empty'],
    desktopStatus: [70, 'DesktopStatus'],
  },
  Empty: {},
  Ping: { data: [1, 'bytes'] },
  RebootRequest: { mode: [1, 'enum'] },
  KeyValue: { key: [1, 'string'], value: [2, 'string'] },
  ProtobufVersion: { major: [1, 'uint32'], minor: [2, 'uint32'] },
  File: {
    type: [1, 'enum'], name: [2, 'string'], size: [3, 'uint32'], data: [4, 'bytes'], md5sum: [5, 'string'],
  },
  PathRequest: { path: [1, 'string'] },
  ListRequest: { path: [1, 'string'], includeMd5: [2, 'bool'], filterMaxSize: [3, 'uint32'] },
  ListResponse: { file: [1, 'File', true] },
  FileResponse: { file: [1, 'File'] },
  WriteRequest: { path: [1, 'string'], file: [2, 'File'] },
  DeleteRequest: { path: [1, 'string'], recursive: [2, 'bool'] },
  Md5sumResponse: { md5sum: [1, 'string'] },
  AppStartRequest: { name: [1, 'string'], args: [2, 'string'] },
  Locked: { locked: [1, 'bool'] },
  DataExchange: { data: [1, 'bytes'] },
  AppStateResponse: { state: [1, 'enum'] },
  ScreenFrame: { data: [1, 'bytes'], orientation: [2, 'enum'] },
  InputEvent: { key: [1, 'enum'], type: [2, 'enum'] },
  DesktopStatus: { locked: [1, 'bool'] },
};

// The content field names of Main (everything except the three header fields).
export const MAIN_CONTENT = Object.keys(SCHEMA.Main).filter(
  (k) => !['commandId', 'commandStatus', 'hasNext'].includes(k));

const WT_VARINT = 0, WT_I64 = 1, WT_LEN = 2, WT_I32 = 5;
const VARINT_TYPES = new Set(['uint32', 'uint64', 'int32', 'bool', 'enum']);
const utf8enc = new TextEncoder();
const utf8dec = new TextDecoder();

// ---------------------------------------------------------------- writer ----

class Writer {
  constructor() { this.parts = []; this.length = 0; }
  push(u8) { this.parts.push(u8); this.length += u8.length; }
  varint(v) {
    // Accepts Number (>= 0, <= 2^53) or BigInt (already unsigned 64-bit).
    let n = typeof v === 'bigint' ? v : BigInt(v);
    const out = [];
    do {
      let b = Number(n & 0x7fn);
      n >>= 7n;
      if (n) b |= 0x80;
      out.push(b);
    } while (n);
    this.push(Uint8Array.from(out));
  }
  finish() {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

export function encodeVarint(v) {
  const w = new Writer();
  w.varint(v);
  return w.finish();
}

function writeValue(w, num, type, v) {
  if (VARINT_TYPES.has(type)) {
    let n;
    if (type === 'bool') n = v ? 1 : 0;
    else if (type === 'int32') n = BigInt.asUintN(64, BigInt(v));
    else n = v;
    w.varint((num << 3) | WT_VARINT);
    w.varint(n);
    return;
  }
  let payload;
  if (type === 'string') payload = utf8enc.encode(v);
  else if (type === 'bytes') payload = v instanceof Uint8Array ? v : Uint8Array.from(v);
  else payload = encode(type, v);
  w.varint((num << 3) | WT_LEN);
  w.varint(payload.length);
  w.push(payload);
}

function isDefault(type, v) {
  if (v === undefined || v === null) return true;
  if (type === 'bool') return !v;
  if (VARINT_TYPES.has(type)) return v === 0 || v === 0n;
  if (type === 'string' || type === 'bytes') return v.length === 0;
  return false;  // sub-messages are always written when present (even empty)
}

/** Encode a message object according to SCHEMA[name]. proto3: default scalars are omitted. */
export function encode(name, obj = {}) {
  const schema = SCHEMA[name];
  if (!schema) throw new Error(`unknown message ${name}`);
  const w = new Writer();
  for (const key of Object.keys(obj)) {
    const spec = schema[key];
    if (!spec) throw new Error(`${name} has no field ${key}`);
    const [num, type, repeated] = spec;
    const v = obj[key];
    if (repeated) {
      for (const item of v || []) writeValue(w, num, type, item);
    } else if (!isDefault(type, v)) {
      writeValue(w, num, type, v);
    }
  }
  return w.finish();
}

// ---------------------------------------------------------------- reader ----

/** Read a varint at buf[pos]. Returns [BigInt value, next pos], or null if incomplete. */
export function readVarint(buf, pos) {
  let result = 0n, shift = 0n;
  for (let i = pos; i < buf.length; i++) {
    const b = buf[i];
    result |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return [result, i + 1];
    shift += 7n;
    if (shift > 63n) throw new Error('varint too long');
  }
  return null;
}

function need(r) {
  if (!r) throw new Error('truncated message');
  return r;
}

function convertVarint(type, v) {
  if (type === 'bool') return v !== 0n;
  if (type === 'int32') return Number(BigInt.asIntN(32, v));
  return Number(v);
}

function defaultsFor(schema) {
  const out = {};
  for (const [key, [, type, repeated]] of Object.entries(schema)) {
    if (repeated) out[key] = [];
    else if (type === 'bool') out[key] = false;
    else if (VARINT_TYPES.has(type)) out[key] = 0;
    else if (type === 'string') out[key] = '';
    else if (type === 'bytes') out[key] = new Uint8Array(0);
    // sub-messages stay undefined unless present
  }
  return out;
}

/** Decode bytes into an object according to SCHEMA[name]. Missing scalars get proto3 defaults. */
export function decode(name, buf) {
  const schema = SCHEMA[name];
  if (!schema) throw new Error(`unknown message ${name}`);
  const byNum = new Map(Object.entries(schema).map(([k, spec]) => [spec[0], [k, ...spec]]));
  const out = name === 'Main' ? { commandId: 0, commandStatus: 0, hasNext: false } : defaultsFor(schema);
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = need(readVarint(buf, pos));
    const num = Number(key >> 3n), wt = Number(key & 7n);
    const spec = byNum.get(num);
    let raw;
    if (wt === WT_VARINT) {
      [raw, pos] = need(readVarint(buf, pos));
    } else if (wt === WT_LEN) {
      let len;
      [len, pos] = need(readVarint(buf, pos));
      const end = pos + Number(len);
      if (end > buf.length) throw new Error('truncated message');
      raw = buf.subarray(pos, end);
      pos = end;
    } else if (wt === WT_I32 || wt === WT_I64) {
      pos += wt === WT_I32 ? 4 : 8;
      if (pos > buf.length) throw new Error('truncated message');
      continue;  // no fixed-width fields in our subset
    } else {
      throw new Error(`bad wire type ${wt}`);
    }
    if (!spec) continue;  // unknown field: skip
    const [field, , type, repeated] = spec;
    let value;
    if (VARINT_TYPES.has(type)) {
      if (wt !== WT_VARINT) throw new Error(`wire type mismatch for ${name}.${field}`);
      value = convertVarint(type, raw);
    } else {
      if (wt !== WT_LEN) throw new Error(`wire type mismatch for ${name}.${field}`);
      if (type === 'string') value = utf8dec.decode(raw);
      else if (type === 'bytes') value = raw.slice();
      else value = decode(type, raw);
    }
    if (repeated) out[field].push(value);
    else out[field] = value;
  }
  return out;
}

// ------------------------------------------------------------ Main helpers --

/** Name of the content field set in a decoded Main, or null. */
export function contentOf(main) {
  for (const k of MAIN_CONTENT) if (main[k] !== undefined) return k;
  return null;
}

/** Encode a Main and prefix it with its varint length (the RPC stream format). */
export function frameMain(main) {
  const body = encode('Main', main);
  const len = encodeVarint(body.length);
  const out = new Uint8Array(len.length + body.length);
  out.set(len, 0);
  out.set(body, len.length);
  return out;
}

/**
 * Incremental splitter for the length-delimited RPC stream.
 * push(bytes) returns an array of decoded Main objects; partial data is kept.
 */
export class StreamDecoder {
  constructor() { this.buf = new Uint8Array(0); }
  reset() { this.buf = new Uint8Array(0); }
  push(chunk) {
    if (chunk.length) {
      const b = new Uint8Array(this.buf.length + chunk.length);
      b.set(this.buf, 0);
      b.set(chunk, this.buf.length);
      this.buf = b;
    }
    const out = [];
    let pos = 0;
    for (;;) {
      const r = readVarint(this.buf, pos);
      if (!r) break;
      const [len, start] = r;
      const end = start + Number(len);
      if (end > this.buf.length) break;
      out.push(decode('Main', this.buf.subarray(start, end)));
      pos = end;
    }
    this.buf = this.buf.slice(pos);
    return out;
  }
}
