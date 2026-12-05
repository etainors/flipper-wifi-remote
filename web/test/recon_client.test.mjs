import test from 'node:test';
import assert from 'node:assert/strict';
import { ReconClient, ReconError, phaseText } from '../js/recon/client.js';

// Fake clock: sleep() advances time instantly.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

test('on-network job: polls until done', async () => {
  const c = clock();
  let polls = 0;
  const api = async (path) => {
    if (path === 'api/recon/start') return { ok: true, id: 7, offline_s: 0, httpStatus: 200 };
    polls++;
    return polls < 3
      ? { ok: true, id: 7, state: 'running', progress: polls * 30, httpStatus: 200 }
      : { ok: true, id: 7, state: 'done', result: { n: 1 }, httpStatus: 200 };
  };
  const phases = [];
  const r = await new ReconClient({ api, ...c }).run('scan', {}, { onPhase: (p) => phases.push(p.phase) });
  assert.deepEqual(r.result, { n: 1 });
  assert.equal(phases.at(-1), 'done');
});

test('offline job: waits out the time, tolerates the board being unreachable, then gets the result', async () => {
  const c = clock();
  let started = 0;
  const api = async (path, opts) => {
    if (path === 'api/recon/start') {
      started = c.now();
      assert.equal(JSON.parse(opts.form.params).duration, 20);
      return { ok: true, id: 3, offline_s: 20, httpStatus: 200 };
    }
    // The board answers again 8 s after the announced time.
    if (c.now() - started < 28000) throw new TypeError('Failed to fetch');
    return { ok: true, id: 3, state: 'done', result: { frames: 99 }, httpStatus: 200 };
  };
  const phases = [];
  const r = await new ReconClient({ api, ...c }).run('sniff', { duration: 20 }, { onPhase: (p) => phases.push(p.phase) });
  assert.equal(r.result.frames, 99);
  assert.deepEqual(phases, ['offline', 'rejoining', 'done']);
});

test('offline job: gives up when the board never returns', async () => {
  const c = clock();
  const api = async (path) => {
    if (path === 'api/recon/start') return { ok: true, id: 1, offline_s: 10, httpStatus: 200 };
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(new ReconClient({ api, ...c }).run('sniff'), /did not come back/);
});

test('offline job: a restart (unknown job) is reported', async () => {
  const c = clock();
  const api = async (path) => {
    if (path === 'api/recon/start') return { ok: true, id: 1, offline_s: 5, httpStatus: 200 };
    return { ok: false, error: 'no such job', httpStatus: 404 };
  };
  await assert.rejects(new ReconClient({ api, ...c }).run('sniff'), /restarted/);
});

test('refused start and failed jobs throw ReconError', async () => {
  const c = clock();
  const busy = async () => ({ ok: false, error: 'another job is running', httpStatus: 409 });
  await assert.rejects(new ReconClient({ api: busy, ...c }).run('scan'), (e) => e instanceof ReconError && /another job/.test(e.message));
  const failing = async (path) => (path === 'api/recon/start'
    ? { ok: true, id: 2, offline_s: 0, httpStatus: 200 }
    : { ok: true, id: 2, state: 'failed', error: 'no network', httpStatus: 200 });
  await assert.rejects(new ReconClient({ api: failing, ...c }).run('scan'), /no network/);
});

test('abort asks the board to stop', async () => {
  const c = clock();
  const ctl = new AbortController();
  let stopped = false;
  const api = async (path) => {
    if (path === 'api/recon/start') return { ok: true, id: 4, offline_s: 0, httpStatus: 200 };
    if (path === 'api/recon/stop') { stopped = true; return { ok: true, httpStatus: 200 }; }
    ctl.abort();
    return stopped ? { ok: true, id: 4, state: 'stopped', result: {}, httpStatus: 200 } : { ok: true, id: 4, state: 'running', httpStatus: 200 };
  };
  const r = await new ReconClient({ api, ...c }).run('ports', {}, { signal: ctl.signal });
  assert.equal(r.state, 'stopped');
  assert.ok(stopped);
});

test('phaseText', () => {
  assert.match(phaseText({ phase: 'offline', until: 15000 }, 5000), /about 10 s/);
  assert.match(phaseText({ phase: 'running', progress: 40 }), /40 %/);
  assert.equal(phaseText({ phase: 'done', state: 'stopped' }), 'Stopped.');
});
