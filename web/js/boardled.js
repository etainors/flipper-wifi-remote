// The Wi-Fi board's own RGB LED (GET/POST api/led): a status light by default, or a color or neon cycle set
// from here. The board runs its neon itself; when the Flipper's neon runs too, the board's is half a round
// apart (180° out of phase).

import { getToken } from './session.js';
import { NEON_MS } from './neon.js';

/** Phase (0..1) the board's neon starts at, `elapsedMs` into the Flipper's neon: half a round ahead. */
export const antiphase = (elapsedMs) => (((elapsedMs / NEON_MS + 0.5) % 1) + 1) % 1;

const MODES = { status: 'status light', color: 'color', neon: 'neon' };

export function initBoardLed($) {
  let flipperNeonT0 = null;  // performance.now() when the Flipper's neon started, while it runs

  async function call(params) {
    const r = await fetch('api/led', {
      method: params ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${getToken()}` },
      body: params ? new URLSearchParams(params) : undefined,
      cache: 'no-store',
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  function show(j) {
    $('bled-status-on').checked = !!j.status_light;
    $('bled-neon').classList.toggle('on', j.mode === 'neon');
    $('bled-state').textContent = j.mode === 'status'
      ? (j.status_light ? `status light (${j.status})` : 'status light switched off')
      : MODES[j.mode] || j.mode;
  }

  async function set(params) {
    $('bled-state').textContent = '…';
    try { show(await call(params)); } catch (err) { $('bled-state').textContent = `LED: ${err.message}`; }
  }

  const neonParams = () => ({ mode: 'neon', period: NEON_MS,
    phase: flipperNeonT0 === null ? 0 : antiphase(performance.now() - flipperNeonT0) });

  document.querySelectorAll('#bswatches .sw').forEach((b) => b.addEventListener('click', () => {
    const [r, g, bl] = b.dataset.c.split(',');
    set({ mode: 'color', r, g, b: bl });
  }));
  $('bled-set').addEventListener('click', () => {
    const hex = $('bled-color').value;
    set({ mode: 'color', r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
  });
  $('bled-off').addEventListener('click', () => set({ mode: 'color', r: 0, g: 0, b: 0 }));
  $('bled-neon').addEventListener('click', () => set(neonParams()));
  $('bled-auto').addEventListener('click', () => set({ mode: 'status' }));
  $('bled-status-on').addEventListener('change', () => set({ status_light: $('bled-status-on').checked ? 1 : 0 }));

  $('bled').hidden = false;
  set(null);

  return {
    /** The Flipper's neon started at performance.now() = t0: run the board's half a round apart. */
    flipperNeonStarted(t0) { flipperNeonT0 = t0; set(neonParams()); },
    /** The Flipper's neon stopped: the board goes back to its status light. */
    flipperNeonStopped() { flipperNeonT0 = null; set({ mode: 'status' }); },
  };
}
