// Neon LED colors: red → magenta → blue → cyan → green → yellow and back to red, one round in NEON_MS.
// Neighbouring colors differ in one channel, so a step needs one `led` command.

export const NEON = [[255, 0, 0], [255, 0, 255], [0, 0, 255], [0, 255, 255], [0, 255, 0], [255, 255, 0]];
export const NEON_MS = 3000;

/** [r, g, b] at `ms` milliseconds into the cycle (linear fade between the colors). */
export function neonColor(ms) {
  const p = (((ms % NEON_MS) + NEON_MS) % NEON_MS / NEON_MS) * NEON.length;
  const i = Math.floor(p), f = p - i;
  const a = NEON[i], b = NEON[(i + 1) % NEON.length];
  return a.map((v, k) => Math.round(v + (b[k] - v) * f));
}
