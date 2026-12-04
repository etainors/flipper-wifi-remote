import test from 'node:test';
import assert from 'node:assert/strict';
import { NEON, NEON_MS, neonColor } from '../js/neon.js';

test('neon hits each color in order, once per round', () => {
  NEON.forEach((c, i) => assert.deepEqual(neonColor((i * NEON_MS) / NEON.length), c));
  assert.deepEqual(neonColor(NEON_MS), NEON[0]);
  assert.deepEqual(neonColor(NEON_MS * 7 + 1), neonColor(1));
});

test('neon changes one channel at a time', () => {
  let prev = neonColor(0);
  for (let ms = 1; ms <= NEON_MS; ms++) {
    const c = neonColor(ms);
    assert.ok(c.filter((v, k) => v !== prev[k]).length <= 1, `two channels changed at ${ms} ms`);
    prev = c;
  }
});

test('neon fades halfway between colors', () => {
  assert.deepEqual(neonColor(NEON_MS / NEON.length / 2), [255, 0, 128]);
});
