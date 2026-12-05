import test from 'node:test';
import assert from 'node:assert/strict';
import { antiphase } from '../js/boardled.js';
import { NEON_MS, neonColor } from '../js/neon.js';

test('board neon starts half a round from the Flipper neon', () => {
  assert.equal(antiphase(0), 0.5);
  assert.equal(antiphase(NEON_MS / 2), 0);
  assert.equal(antiphase(NEON_MS / 4), 0.75);
  assert.equal(antiphase(5 * NEON_MS), 0.5);
});

test('antiphase colors are opposite on the neon wheel', () => {
  // Flipper at red (0), board at half a round: cyan.
  assert.deepEqual(neonColor(0), [255, 0, 0]);
  assert.deepEqual(neonColor(antiphase(0) * NEON_MS), [0, 255, 255]);
});
