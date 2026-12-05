// Wi-Fi tools client (docs/PROTOCOL.md §2.5): starts a job on the board and waits for its result.
//
// Jobs that stay on the network are polled every second. Jobs that leave the network (monitor mode with
// channel hopping) cannot be reached while they run: the client waits out the announced time, then polls
// until the board has rejoined and answers again.

const POLL_MS = 1000;
const OFFLINE_POLL_MS = 2000;
const REJOIN_GRACE_MS = 120000;  // how long after the announced time the board may take to come back

export class ReconError extends Error {
  constructor(message, data = {}) {
    super(message);
    this.data = data;
  }
}

/**
 * @param {object} deps
 *   api(path, {method, form}) -> parsed JSON with httpStatus (session.js api), may throw when unreachable
 *   sleep(ms) -> Promise, now() -> ms   (injectable for tests)
 */
export class ReconClient {
  constructor({ api, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() }) {
    this.api = api;
    this.sleep = sleep;
    this.now = now;
  }

  async status() {
    return this.api('api/recon');
  }

  async stop() {
    return this.api('api/recon/stop', { method: 'POST' });
  }

  /**
   * Runs `job` with `params` and resolves with the finished job ({state, result, ...}).
   * onPhase({phase, id, offline_s, until, progress}) reports: 'running', 'offline', 'rejoining', 'done'.
   * `signal` (AbortSignal) stops waiting and asks the board to stop the job.
   */
  async run(job, params = {}, { onPhase = () => {}, signal } = {}) {
    const start = await this.api('api/recon/start', {
      method: 'POST', form: { job, params: JSON.stringify(params) },
    });
    if (!start.ok) throw new ReconError(start.error || `HTTP ${start.httpStatus}`, start);
    const { id } = start;
    const offline = start.offline_s || 0;
    let stopAsked = false;
    const askStop = async () => {
      if (stopAsked) return;
      stopAsked = true;
      try { await this.stop(); } catch { /* off the network: the board stops at its deadline */ }
    };

    if (offline > 0) {
      const until = this.now() + offline * 1000;
      onPhase({ phase: 'offline', id, offline_s: offline, until });
      while (this.now() < until) {
        if (signal && signal.aborted) break;  // cannot reach the board now; keep waiting for it
        await this.sleep(Math.min(1000, until - this.now()));
      }
      onPhase({ phase: 'rejoining', id, offline_s: offline });
      const giveUp = this.now() + REJOIN_GRACE_MS;
      for (;;) {
        let r = null;
        try { r = await this.api(`api/recon/job?id=${id}`); } catch { r = null; }
        if (r && r.ok && r.state !== 'running') return this.finish(r, onPhase);
        if (r && r.httpStatus === 404) throw new ReconError('the board restarted; the result is lost', r);
        if (r && r.httpStatus === 401) throw new ReconError('login expired', r);
        if (this.now() > giveUp) throw new ReconError('the board did not come back; check its Wi-Fi', r || {});
        await this.sleep(OFFLINE_POLL_MS);
      }
    }

    onPhase({ phase: 'running', id, progress: 0 });
    for (;;) {
      if (signal && signal.aborted) await askStop();
      await this.sleep(POLL_MS);
      let r;
      try { r = await this.api(`api/recon/job?id=${id}`); } catch { continue; }  // a hiccup: try again
      if (!r.ok) throw new ReconError(r.error || `HTTP ${r.httpStatus}`, r);
      if (r.state !== 'running') return this.finish(r, onPhase);
      onPhase({ phase: 'running', id, progress: r.progress || 0 });
    }
  }

  finish(r, onPhase) {
    onPhase({ phase: 'done', id: r.id, state: r.state });
    if (r.state === 'failed') throw new ReconError(r.error || 'the job failed', r);
    return r;
  }
}

/** Human text for a phase report. */
export function phaseText(p, now = Date.now()) {
  switch (p.phase) {
    case 'offline': {
      const left = Math.max(0, Math.ceil((p.until - now) / 1000));
      return `The board is off the network (monitor mode), back in about ${left} s…`;
    }
    case 'rejoining': return 'Waiting for the board to rejoin the network…';
    case 'running': return p.progress ? `Running… ${p.progress} %` : 'Running…';
    case 'done': return p.state === 'stopped' ? 'Stopped.' : 'Done.';
    default: return '';
  }
}
