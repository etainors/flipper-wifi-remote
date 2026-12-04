// /int/.dolphin.state: an 8-byte saved_struct header (magic 0xD0, version 1, checksum = byte sum of the
// payload) followed by DolphinStoreData; the XP counter is a u32 at offset 20, the sadness ("butthurt")
// an i32 at offset 24 (0..14, 0 = happiest). The dolphin service loads the file only at boot.

export const DOLPHIN_PATH = '/int/.dolphin.state';
export const BUTTHURT_MAX = 14;

const checksum = (d) => d.subarray(8).reduce((s, v) => (s + v) & 0xff, 0);

/** {xp, butthurt}; throws on an unexpected file. */
export function parseDolphin(d) {
  if (!(d instanceof Uint8Array) || d.length !== 40 || d[0] !== 0xd0 || d[1] !== 1 || checksum(d) !== d[2]) {
    throw new Error('unexpected .dolphin.state format');
  }
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return { xp: v.getUint32(20, true), butthurt: v.getInt32(24, true) };
}

/** A copy of `d` with a new sadness value and checksum. */
export function withButthurt(d, value) {
  parseDolphin(d);
  if (!Number.isInteger(value) || value < 0 || value > BUTTHURT_MAX) throw new Error(`sadness must be 0..${BUTTHURT_MAX}`);
  const out = d.slice();
  new DataView(out.buffer).setInt32(24, value, true);
  out[2] = checksum(out);
  return out;
}

/** Label like the Flipper's: happy up to 4, okay up to 9, then sad. */
export function moodText(value) {
  return `${value} (${value <= 4 ? 'happy' : value <= 9 ? 'okay' : 'sad'})`;
}
