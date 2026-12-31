/**
 * Leggio – aus einer Notenseite ein künstliches Handyfoto machen: schräg gehalten, Papier gewölbt wie im aufgeschlagenen Buch,
 * Schatten, Farbstich, Unschärfe, Rauschen, JPEG. Damit lässt sich messen, was das Geradeziehen (src/scan/flatten.js) bringt,
 * denn die richtigen Noten sind bekannt. Echte Fotos ersetzt das nicht.
 */

/** Zufall mit festem Anfang, damit jeder Lauf dieselben Fotos gibt. */
export function random(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Vier Lagen, wie sie am Klavier vorkommen. Winkel in Grad, Wölbung in Anteilen der Seitenbreite.
 *   curl: Papier steigt zum linken Rand hin an wie am Buchfalz; wave: leichte Welle; fill: Anteil des Bilds, den das Blatt füllt
 */
export const LAGEN = {
  ruhig: { pitch: 6, yaw: 3, roll: 1.5, curl: 0, wave: 0.004, fill: 0.9, shade: 0.15, table: [92, 66, 46], blur: 0.7, noise: 4 },
  schraeg: { pitch: 24, yaw: -12, roll: 6, curl: 0, wave: 0.008, fill: 0.84, shade: 0.45, table: [70, 74, 80], blur: 0.9, noise: 6 },
  buch: { pitch: 12, yaw: 5, roll: -3, curl: 0.09, wave: 0.006, fill: 0.88, shade: 0.4, table: [58, 44, 36], blur: 0.9, noise: 6 },
  randlos: { pitch: 11, yaw: 8, roll: -3, curl: 0.02, wave: 0.006, fill: 1.03, shade: 0.3, table: [200, 192, 180], blur: 0.8, noise: 5 },
};

/**
 * @param {{data:Uint8Array, width:number, height:number}} page  graue Seite
 * @param {object} o  eine der LAGEN
 * @param {{seed?:number, width?:number, height?:number}} [size]  Hochformat; 2448 × 3264 = 8 Megapixel, die Kamera einfacher Tablets
 * @returns {{data:Uint8ClampedArray, width:number, height:number, corners:number[][]}}
 */
export function photograph(page, o, { seed = 1, width = 2448, height = 3264 } = {}) {
  const rnd = random(seed), rad = Math.PI / 180, jig = (v) => v * (0.85 + 0.3 * rnd());
  const [p, y, r] = [jig(o.pitch) * rad, jig(o.yaw) * rad, jig(o.roll) * rad], ratio = page.height / page.width;
  // Drehung der Kamera; Blatt liegt in z = 0, Breite 1
  const mul = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
  const R = mul(mul([[Math.cos(r), -Math.sin(r), 0], [Math.sin(r), Math.cos(r), 0], [0, 0, 1]], [[1, 0, 0], [0, Math.cos(p), -Math.sin(p)], [0, Math.sin(p), Math.cos(p)]]), [[Math.cos(y), 0, Math.sin(y)], [0, 1, 0], [-Math.sin(y), 0, Math.cos(y)]]);
  const f = 1.15 * height, away = (f * Math.max(1 / width, ratio / height)) / o.fill;
  const phase = rnd() * 6, z = (u) => o.curl * Math.exp(-u / 0.16) + o.wave * Math.sin(u * 7 + phase); // zur Kamera hin
  const project = ([X, Y, Z]) => { const c = [0, 1, 2].map((i) => R[i][0] * X + R[i][1] * Y + R[i][2] * Z); const d = c[2] + away; return [width / 2 + (f * c[0]) / d, height / 2 + (f * c[1]) / d]; };
  const corner = (u, v) => project([u - 0.5, (v - 0.5) * ratio, -z(u)]);
  const out = new Float32Array(width * height * 3);
  // Kamera im Blattsystem: O = -Rᵀ·(0,0,away), Blickrichtung = Rᵀ·(x, y, f)
  const O = [0, 1, 2].map((j) => -R[2][j] * away), sx = rnd() * 0.6 + 0.2, warm = [1, 0.97 - 0.04 * rnd(), 0.88 - 0.06 * rnd()];
  const W = page.width, H = page.height, D = page.data;
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const a = px + 0.5 - width / 2, b = py + 0.5 - height / 2;
    const d0 = R[0][0] * a + R[1][0] * b + R[2][0] * f, d1 = R[0][1] * a + R[1][1] * b + R[2][1] * f, d2 = R[0][2] * a + R[1][2] * b + R[2][2] * f;
    let t = -O[2] / d2, u = O[0] + t * d0 + 0.5;
    for (let k = 0; k < 6; k++) { t = (-z(Math.max(0, Math.min(1, u))) - O[2]) / d2; u = O[0] + t * d0 + 0.5; }
    const v = (O[1] + t * d1) / ratio + 0.5, i = (py * width + px) * 3;
    const gx = px / width, gy = py / height;
    // Licht von einer Seite, dazu ein weicher Schatten quer durchs Bild (die eigene Hand)
    let light = 0.93 - o.shade * 0.6 * Math.abs(gx - sx) - o.shade * 0.25 * gy;
    light -= o.shade * 0.45 / (1 + Math.exp((gx * 0.7 + gy - 1.15) * -22));
    if (u >= 0 && u < 1 && v >= 0 && v < 1) {
      const slope = ((o.curl / 0.16) * Math.exp(-u / 0.16)); light *= 1 - 0.35 * Math.min(1, slope);
      const X = u * W - 0.5, Y = v * H - 0.5, x0 = Math.max(0, Math.floor(X)), y0 = Math.max(0, Math.floor(Y)), fx = Math.max(0, X - x0), fy = Math.max(0, Y - y0), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
      const ink = (D[y0 * W + x0] * (1 - fx) + D[y0 * W + x1] * fx) * (1 - fy) + (D[y1 * W + x0] * (1 - fx) + D[y1 * W + x1] * fx) * fy;
      const c = (38 + (ink / 255) * 205) * light;
      out[i] = c * warm[0]; out[i + 1] = c * warm[1]; out[i + 2] = c * warm[2];
    } else {
      const grain = 1 + 0.12 * Math.sin(px * 0.02 + 3 * Math.sin(py * 0.004)) + 0.05 * Math.sin(px * 0.13);
      for (let c = 0; c < 3; c++) out[i + c] = o.table[c] * grain * light;
    }
  }
  // Unschärfe: zweimal mitteln über drei Punkte, gewichtet, waagerecht und senkrecht; danach Rauschen
  const s = o.blur, k1 = Math.exp(-1 / (2 * s * s)), k2 = Math.exp(-4 / (2 * s * s)), n = 1 + 2 * k1 + 2 * k2;
  for (const step of [3, width * 3]) {
    const src = Float32Array.from(out);
    for (let i = 2 * step; i < out.length - 2 * step; i++) out[i] = (src[i] + k1 * (src[i - step] + src[i + step]) + k2 * (src[i - 2 * step] + src[i + 2 * step])) / n;
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    const g = (rnd() + rnd() + rnd() - 1.5) * 2 * o.noise;
    data[i] = out[j] + g; data[i + 1] = out[j + 1] + g; data[i + 2] = out[j + 2] + g; data[i + 3] = 255;
  }
  return { data, width, height, corners: [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)] };
}
