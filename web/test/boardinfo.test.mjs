import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtUptime, healthRows, linkRows, restartText } from '../js/boardinfo.js';

test('uptime reads in the two largest units', () => {
  assert.equal(fmtUptime(12_400), '12 s');
  assert.equal(fmtUptime(247_000), '4 min 07 s');
  assert.equal(fmtUptime(2 * 3600_000 + 5 * 60_000), '2 h 05 min');
  assert.equal(fmtUptime(3 * 86400_000 + 4 * 3600_000 + 59_000), '3 d 4 h');
});

test('health rows show what the board reports', () => {
  const rows = Object.fromEntries(healthRows({
    version: '0.6.14', firmware: { running: 'web_a' }, uptime_ms: 61_000, heap_free: 102_400, heap_min: 51_200,
    psram_free: 2_048_000, temperature_c: 41.26, rssi: -57, viewers: 1,
  }));
  assert.equal(rows.firmware, '0.6.14 (web_a)');
  assert.equal(rows['up for'], '1 min 01 s');
  assert.equal(rows['free memory'], '100 KB (lowest 50 KB)');
  assert.equal(rows['chip temperature'], '41.3 °C');
  assert.equal(rows['Wi-Fi signal'], '-57 dBm');
  assert.deepEqual(healthRows({}), []);
});

test('link rows mark error counters above zero', () => {
  const rows = linkRows({ flipper: true, rpc: true, baud: 921600, frames_tx: 10, frames_rx: 12, nacks: 0, checksum_errors: 3 });
  const by = Object.fromEntries(rows.map((r) => [r[0], r]));
  assert.equal(by.state[1], 'up, RPC open');
  assert.equal(by.state[2], false);
  assert.equal(by.speed[1], '921600 baud');
  assert.deepEqual(by['checksum errors'].slice(1), ['3', true]);
  assert.deepEqual(by.nacks.slice(1), ['0', false]);
  assert.equal(linkRows({ flipper: false, requested_baud: 230400 })[0][2], true);
  assert.deepEqual(linkRows(undefined), []);
});

test('only crashes, watchdogs and brownouts count as bad restarts', () => {
  assert.equal(restartText({ reason: 'crash (panic)' }).bad, true);
  assert.equal(restartText({ reason: 'task watchdog' }).bad, true);
  assert.equal(restartText({ reason: 'brownout' }).bad, true);
  assert.equal(restartText({ reason: 'power-on' }).bad, false);
  assert.equal(restartText({ reason: 'software restart' }).bad, false);
  assert.equal(restartText(undefined).text, 'unknown');
});
