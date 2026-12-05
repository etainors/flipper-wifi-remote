import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firmwareText, guessTarget, otaText, waitForConfirmed } from '../js/ota.js';

test('otaText describes progress messages', () => {
  assert.equal(otaText({ type: 'ota', target: 'firmware', state: 'writing', done: 524288, total: 1048576 }),
    'Firmware update: 50 % of 1.00 MB');
  assert.equal(otaText({ target: 'assets', state: 'ok', reboot: false }), 'Web app update: done, reload the page');
  assert.equal(otaText({ target: 'firmware', state: 'ok', reboot: true }), 'Firmware update: done, the board restarts');
  assert.equal(otaText({ target: 'firmware', state: 'error', error: 'sha256 mismatch' }),
    'Firmware update failed: sha256 mismatch');
});

test('firmwareText names the slots and a rollback', () => {
  const lines = firmwareText({
    version: '0.5.0', running: 'web_a', state: 'valid',
    other: { slot: 'web_b', version: '0.5.0-broken', state: 'aborted' }, rolled_back_from: 'web_b',
  });
  assert.deepEqual(lines, [
    'Firmware 0.5.0, running from web_a',
    'Other slot web_b: 0.5.0-broken (aborted)',
    'Rolled back from web_b (that image did not confirm itself)',
  ]);
  assert.equal(firmwareText({ version: '0.5.0', running: 'web_b', state: 'pending', other: { slot: 'web_a', version: null } })[1],
    'Other slot web_a: empty');
});

test('guessTarget tells a LittleFS image from firmware', () => {
  assert.equal(guessTarget({ name: 'littlefs.bin', size: 1 }, 327680), 'assets');
  assert.equal(guessTarget({ name: 'x.bin', size: 327680 }, 327680), 'assets');
  assert.equal(guessTarget({ name: 'firmware.bin', size: 900000 }, 327680), 'firmware');
});

test('waitForConfirmed waits through the restart and the pending state', async () => {
  const answers = [new Error('down'), { version: '0.5.0-broken', running: 'web_b', state: 'pending' },
    new Error('down'), { version: '0.5.0', running: 'web_a', state: 'valid' }];
  const seen = [];
  const info = await waitForConfirmed((t) => seen.push(t), {
    get: async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; },
    everyMs: 1, timeoutMs: 60000, firstDelayMs: 0,
  });
  assert.equal(info.running, 'web_a');
  assert.ok(seen.some((t) => t.includes('confirm itself')));
});
