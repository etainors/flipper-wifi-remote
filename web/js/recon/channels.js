// How crowded each 2.4 GHz channel is, from the access points of a scan. Channels are 5 MHz apart and a
// 20 MHz network spills over two to three channels on each side, so neighbours count with less weight.

const WEIGHT = [1, 0.75, 0.5, 0.25];  // by channel distance 0..3

export function congestion(aps, channels = 13) {
  const out = [];
  for (let ch = 1; ch <= channels; ch++) {
    let primary = 0;
    let overlap = 0;
    let strongest = null;
    let score = 0;
    for (const ap of aps) {
      if (!(ap.ch >= 1 && ap.ch <= 14)) continue;
      const d = Math.abs(ap.ch - ch);
      if (d >= WEIGHT.length) continue;
      if (d === 0) primary++;
      overlap++;
      const rssi = typeof ap.rssi === 'number' ? ap.rssi : -90;
      if (strongest === null || rssi > strongest) strongest = rssi;
      score += WEIGHT[d] * Math.max(0, rssi + 100);  // -100 dBm counts nothing, -30 dBm counts 70
    }
    out.push({ ch, primary, overlap, strongest, score: Math.round(score) });
  }
  return out;
}

/** The least crowded of the non-overlapping channels 1, 6 and 11. */
export function bestChannel(rows) {
  const candidates = rows.filter((r) => [1, 6, 11].includes(r.ch));
  candidates.sort((a, b) => a.score - b.score || a.ch - b.ch);
  return candidates.length ? candidates[0].ch : null;
}
