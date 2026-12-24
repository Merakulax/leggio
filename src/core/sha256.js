// SHA-256 ohne Web Crypto. Gebraucht auf dem Tablet: http://192.168.… ist kein „secure context“, dort
// fehlt crypto.subtle. Die Hashes müssen trotzdem dieselben sein wie auf dem Laptop.

const K = new Uint32Array(64);
const H0 = new Uint32Array(8);
{
  // Konstanten nach FIPS 180-4: Nachkommastellen der Wurzeln der ersten Primzahlen
  const frac = (x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  let n = 0;
  for (let c = 2; n < 64; c++) {
    let prime = true;
    for (let d = 2; d * d <= c; d++) if (c % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (n < 8) H0[n] = frac(Math.sqrt(c));
    K[n++] = frac(Math.cbrt(c));
  }
}

/** @param {Uint8Array} bytes @returns {string} Hex */
export function sha256Hex(bytes) {
  const h = H0.slice();
  const w = new Uint32Array(64);
  const full = bytes.length - (bytes.length % 64);
  const block = (d, off) => {
    for (let i = 0; i < 16; i++, off += 4) w[i] = (d[off] << 24) | (d[off + 1] << 16) | (d[off + 2] << 8) | d[off + 3];
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let a = h[0], b = h[1], c = h[2], dd = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (dd + t1) | 0; dd = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += dd; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  };
  for (let off = 0; off < full; off += 64) block(bytes, off);
  // Rest + 0x80 + Länge in Bit (64 Bit, big endian)
  const rest = bytes.length - full;
  const tail = new Uint8Array(rest < 56 ? 64 : 128);
  tail.set(bytes.subarray(full));
  tail[rest] = 0x80;
  const dv = new DataView(tail.buffer);
  dv.setUint32(tail.length - 8, Math.floor(bytes.length / 0x20000000));
  dv.setUint32(tail.length - 4, (bytes.length * 8) >>> 0);
  for (let off = 0; off < tail.length; off += 64) block(tail, off);
  return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
}
