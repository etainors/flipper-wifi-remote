import test from 'node:test';
import assert from 'node:assert/strict';
import { moodText, parseDolphin, withButthurt } from '../js/dolphin.js';

function sample(xp, butthurt) {
  const d = new Uint8Array(40);
  d[0] = 0xd0; d[1] = 1;
  const v = new DataView(d.buffer);
  v.setUint32(20, xp, true);
  v.setInt32(24, butthurt, true);
  d[2] = d.subarray(8).reduce((s, x) => (s + x) & 0xff, 0);
  return d;
}

test('parses xp and sadness', () => {
  assert.deepEqual(parseDolphin(sample(1234, 7)), { xp: 1234, butthurt: 7 });
});

test('rejects a bad checksum, magic or size', () => {
  const d = sample(1, 2);
  d[2] ^= 1;
  assert.throws(() => parseDolphin(d));
  assert.throws(() => parseDolphin(sample(1, 2).subarray(0, 39)));
  const m = sample(1, 2); m[0] = 0;
  assert.throws(() => parseDolphin(m));
});

test('withButthurt keeps the rest and fixes the checksum', () => {
  const d = sample(5000, 12);
  const n = withButthurt(d, 0);
  assert.deepEqual(parseDolphin(n), { xp: 5000, butthurt: 0 });
  assert.deepEqual(parseDolphin(d), { xp: 5000, butthurt: 12 }, 'input untouched');
  assert.throws(() => withButthurt(d, 15));
  assert.throws(() => withButthurt(d, -1));
});

test('mood labels', () => {
  assert.equal(moodText(4), '4 (happy)');
  assert.equal(moodText(9), '9 (okay)');
  assert.equal(moodText(10), '10 (sad)');
});
