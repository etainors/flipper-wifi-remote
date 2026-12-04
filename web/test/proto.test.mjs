// Unit tests for web/js/proto.js.  Run: node --test web/test/
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CommandStatus, SCHEMA, StreamDecoder, contentOf, decode, encode, encodeVarint, frameMain, readVarint,
  statusName,
} from '../js/proto.js';
import { CAPTURED } from './fixtures.mjs';

const hex = (h) => Uint8Array.from(h.match(/../g).map((b) => parseInt(b, 16)));
const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const mains = (h) => new StreamDecoder().push(hex(h));

test('varint encode/decode', () => {
  const cases = [[0, '00'], [1, '01'], [127, '7f'], [128, '8001'], [300, 'ac02'],
    [0xffffffff, 'ffffffff0f'], [2 ** 53, '80808080808080 10'.replace(' ', '')]];
  for (const [n, h] of cases) {
    assert.equal(toHex(encodeVarint(n)), h, `encode ${n}`);
    const [v, next] = readVarint(hex(h), 0);
    assert.equal(Number(v), n, `decode ${h}`);
    assert.equal(next, h.length / 2);
  }
  assert.equal(readVarint(hex('80'), 0), null, 'incomplete varint');
});

test('int32 negative values use 10-byte two\'s complement', () => {
  SCHEMA.TestInt = { v: [1, 'int32'] };
  try {
    const bytes = encode('TestInt', { v: -2 });
    assert.equal(toHex(bytes), '08feffffffffffffffff01');
    assert.equal(decode('TestInt', bytes).v, -2);
  } finally {
    delete SCHEMA.TestInt;
  }
});

test('every captured message re-encodes to identical bytes', () => {
  for (const [name, h] of Object.entries(CAPTURED)) {
    const ms = mains(h);
    assert.ok(ms.length >= 1, `${name}: decoded nothing`);
    const again = ms.map((m) => toHex(frameMain(m))).join('');
    assert.equal(again, h, `${name}: round trip differs`);
  }
});

test('captured messages decode to the expected values', () => {
  const [pingReq] = mains(CAPTURED.pingRequest);
  const [pingRes] = mains(CAPTURED.pingResponse);
  assert.deepEqual([...pingReq.systemPingRequest.data], [1, 2, 3, 250]);
  assert.deepEqual([...pingRes.systemPingResponse.data], [1, 2, 3, 250]);
  assert.equal(pingRes.commandId, pingReq.commandId);

  const [ver] = mains(CAPTURED.versionResponse);
  assert.deepEqual(ver.systemProtobufVersionResponse, { major: 0, minor: 25 });

  const [ok] = mains(CAPTURED.emptyOk);
  assert.equal(contentOf(ok), 'empty');
  assert.equal(ok.commandStatus, CommandStatus.OK);

  const [frame] = mains(CAPTURED.screenFrame);
  assert.equal(frame.commandId, 0, 'frames are unsolicited');
  assert.equal(frame.guiScreenFrame.data.length, 1024);

  const writes = mains(CAPTURED.writeRequest);
  assert.equal(writes.length, 6);
  assert.deepEqual(writes.map((m) => m.hasNext), [true, true, true, true, true, false]);
  assert.ok(writes.every((m) => m.commandId === writes[0].commandId));
  const data = writes.flatMap((m) => [...m.storageWriteRequest.file.data]);
  assert.equal(data.length, 3000);
  assert.ok(data.every((b, i) => b === ((i * 7 + 13) & 0xff)));

  const [stat] = mains(CAPTURED.statResponse);
  assert.equal(stat.storageStatResponse.file.size, 3000);
  assert.equal(stat.storageStatResponse.file.type, 0);

  const [first] = mains(CAPTURED.readFirstPart);
  const [last] = mains(CAPTURED.readLastPart);
  assert.equal(first.hasNext, true);
  assert.equal(first.storageReadResponse.file.data.length, 512);
  assert.equal(last.hasNext, false);
  assert.equal(last.storageReadResponse.file.data.length, 3000 - 5 * 512);

  const [err] = mains(CAPTURED.errorNotExist);
  assert.equal(statusName(err.commandStatus), 'ERROR_STORAGE_NOT_EXIST');

  const [okShort] = mains(CAPTURED.inputOkShort);
  assert.deepEqual(okShort.guiSendInputEventRequest, { key: 4, type: 2 });
  const [backPress] = mains(CAPTURED.inputBackPress);
  assert.deepEqual(backPress.guiSendInputEventRequest, { key: 5, type: 0 });
});

test('requests built by the codec match captured requests', () => {
  const check = (name, main) => assert.equal(toHex(frameMain(main)), CAPTURED[name], name);
  check('pingRequest', { commandId: 1, systemPingRequest: { data: Uint8Array.from([1, 2, 3, 250]) } });
  check('versionRequest', { commandId: 2, systemProtobufVersionRequest: {} });
  check('streamStartRequest', { commandId: 4, guiStartScreenStreamRequest: {} });
  check('statRequest', { commandId: 6, storageStatRequest: { path: '/ext/.fwr_smoke_test.bin' } });
  check('readRequest', { commandId: 7, storageReadRequest: { path: '/ext/.fwr_smoke_test.bin' } });
});

test('stream decoder handles any split of the byte stream', () => {
  const all = hex(Object.values(CAPTURED).join(''));
  const expected = new StreamDecoder().push(all).map((m) => toHex(frameMain(m)));
  for (const step of [1, 2, 3, 7, 64, 513]) {
    const d = new StreamDecoder();
    const got = [];
    for (let i = 0; i < all.length; i += step) got.push(...d.push(all.subarray(i, i + step)));
    assert.deepEqual(got.map((m) => toHex(frameMain(m))), expected, `step ${step}`);
    assert.equal(d.buf.length, 0);
  }
});

test('unknown fields are skipped, bad input is rejected', () => {
  // Main { command_id: 5, field 99 varint 1, field 98 bytes "ab", empty {} }
  const msg = hex('0805' + '980601' + '920602' + '6162' + '2200');
  const m = decode('Main', msg);
  assert.equal(m.commandId, 5);
  assert.equal(contentOf(m), 'empty');
  assert.throws(() => decode('Main', hex('0a05')), /truncated/);
  assert.throws(() => encode('Main', { nope: 1 }), /no field/);
  assert.throws(() => encode('Nope', {}), /unknown message/);
});

test('proto3 defaults are omitted on encode and filled on decode', () => {
  assert.equal(toHex(encode('Main', { commandId: 0, hasNext: false, commandStatus: 0, empty: {} })), '2200');
  const f = decode('File', new Uint8Array(0));
  assert.deepEqual({ ...f, data: [...f.data] }, { type: 0, name: '', size: 0, data: [], md5sum: '' });
});
