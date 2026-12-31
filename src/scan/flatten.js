/**
 * Leggio – aus dem Foto einer Notenseite ein gerades, helles Seitenbild machen. Ohne KI, ohne DOM (Node und Browser).
 *
 *   findPage   die vier Ecken des Blatts im Foto (nur ein Vorschlag, am Tablet lassen sie sich verschieben)
 *   flatten    1. Perspektive aus den Ecken herausrechnen, 2. an den Notenlinien geradeziehen: Sie waren im Druck waagerecht, also
 *              verrät jede Krümmung, wie sich das Papier wölbt, 3. Schatten und Farbstich aus dem Papierweiß herausrechnen
 *
 * Alle drei Schritte rechnen nur die Zuordnung aus; abgetastet wird das Foto ein einziges Mal, sonst würde es mit jedem Schritt
 * unschärfer. Messwerte und Vorgehen: docs/FOTOS.md, Aufruf `npm run fotoprobe`.
 *
 * Ein Bild ist hier { data: RGBA, width, height }, eine Ecke [x, y] in Pixeln, die Reihenfolge links oben, rechts oben,
 * rechts unten, links unten.
 */
import { analyzePage, staffAt, toGray } from '../omr/staffdetect.js';

/** Breite, in der die Notenlinien gesucht werden: dafür sind die Schwellen von staffdetect.js ausgelegt. */
const LOOK = 1800;
const SMALL = 420;
/** So viel Rand bleibt um das Blatt weg: Dort liegen Tischkante und Schatten. */
const INSET = 0.004;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ---------------------------------------------------------------- Rechnen mit Ecken

/** Lineares Gleichungssystem lösen (Gauß mit Zeilentausch). */
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** Projektive Abbildung, die das Rechteck w × h auf die vier Ecken legt. @returns {number[]|null} acht Zahlen */
export function homography(w, h, quad) {
  const from = [[0, 0], [w, 0], [w, h], [0, h]], A = [], b = [];
  from.forEach(([x, y], i) => {
    const [u, v] = quad[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(u, v);
  });
  return solve(A, b);
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
/** Lassen sich mit diesen Ecken Seiten rechnen: überschlagen sie sich nicht, und ist das Viereck groß genug? */
export function goodQuad(q, min = 40) {
  return q?.length === 4 && q.every((p) => p.every(Number.isFinite)) && q.every((p, i) => dist(p, q[(i + 1) % 4]) >= min && cross(p, q[(i + 1) % 4], q[(i + 2) % 4]) > 0);
}
export const wholeImage = ({ width, height }) => [[0, 0], [width, 0], [width, height], [0, height]];

/** Seitenverhältnis Höhe : Breite. Schräg von oben fotografiert sehen beide Seiten verkürzt aus, das gleicht die Brennweite aus. */
function aspect(q, { width, height }) {
  const flat = (dist(q[0], q[3]) + dist(q[1], q[2])) / (dist(q[0], q[1]) + dist(q[3], q[2]));
  // Aus einer Aufnahme eines Rechtecks folgt sein wahres Verhältnis, wenn der Bildmittelpunkt in der Achse liegt (Zhang/He 2003)
  const at = ([x, y]) => [x - width / 2, y - height / 2, 1];
  const x = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [m1, m2, m4, m3] = q.map(at); // links oben, rechts oben, rechts unten, links unten
  const k2 = dot(x(m1, m4), m3) / dot(x(m2, m4), m3), k3 = dot(x(m1, m4), m2) / dot(x(m3, m4), m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]), n3 = m3.map((v, i) => k3 * v - m1[i]);
  const f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]), size = Math.max(width, height);
  // Nur mit glaubhafter Brennweite; bei fast senkrechter Aufnahme ist sie nicht bestimmbar, dann stimmt das Bild ohnehin
  if (!(f2 > (0.5 * size) ** 2 && f2 < (2.5 * size) ** 2)) return flat;
  const len = (n) => (n[0] ** 2 + n[1] ** 2) / f2 + n[2] ** 2;
  const real = Math.sqrt(len(n3) / len(n2));
  return clamp(real, flat * 0.75, flat * 1.35);
}

// ---------------------------------------------------------------- Blatt finden

/** Verkleinern durch Mitteln. @returns {{r,g,b:Float32Array, w, h, scale}} */
function shrink({ data, width, height }, size) {
  const scale = Math.max(1, Math.max(width, height) / size), w = Math.floor(width / scale), h = Math.floor(height / scale);
  const r = new Float32Array(w * h), g = new Float32Array(w * h), b = new Float32Array(w * h), step = Math.max(1, Math.floor(scale / 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let n = 0, i = y * w + x;
    for (let yy = Math.floor(y * scale); yy < (y + 1) * scale && yy < height; yy += step) for (let xx = Math.floor(x * scale); xx < (x + 1) * scale && xx < width; xx += step) {
      const o = (yy * width + xx) * 4;
      r[i] += data[o]; g[i] += data[o + 1]; b[i] += data[o + 2]; n++;
    }
    r[i] /= n; g[i] /= n; b[i] /= n;
  }
  return { r, g, b, w, h, scale };
}

/** Größter (max) oder kleinster Wert im Quadrat ±rad, in zwei Durchgängen. */
function spread(a, w, h, rad, max) {
  const pick = max ? Math.max : Math.min;
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = a[y * w + x]; for (let k = Math.max(0, x - rad); k <= Math.min(w - 1, x + rad); k++) v = pick(v, a[y * w + k]); t[y * w + x] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = t[y * w + x]; for (let k = Math.max(0, y - rad); k <= Math.min(h - 1, y + rad); k++) v = pick(v, t[k * w + x]); o[y * w + x] = v; }
  return o;
}

/** Schwelle nach Otsu: trennt am besten in zwei Gruppen. */
function otsu(a) {
  const hist = new Float64Array(256);
  for (const v of a) hist[clamp(Math.round(v), 0, 255)]++;
  let sum = 0, sumB = 0, wB = 0, best = 0, at = 128;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = a.length - wB; if (!wF) break;
    sumB += i * hist[i];
    const v = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (v > best) { best = v; at = i; }
  }
  return at;
}

/** Gerade durch Punkte, ohne die Ausreißer. @returns {{p:number[], d:number[]}|null} */
function fitLine(pts) {
  let use = pts, line = null;
  for (let round = 0; round < 6 && use.length >= 8; round++) {
    const n = use.length, mx = use.reduce((a, p) => a + p[0], 0) / n, my = use.reduce((a, p) => a + p[1], 0) / n;
    let xx = 0, xy = 0, yy = 0;
    for (const [x, y] of use) { xx += (x - mx) ** 2; xy += (x - mx) * (y - my); yy += (y - my) ** 2; }
    const t = 0.5 * Math.atan2(2 * xy, xx - yy), d = [Math.cos(t), Math.sin(t)];
    line = { p: [mx, my], d };
    const off = (p) => Math.abs((p[0] - mx) * d[1] - (p[1] - my) * d[0]), all = use.map(off).sort((a, b) => a - b), lim = Math.max(0.8, 2 * all[Math.floor(n * 0.6)]);
    const next = pts.filter((p) => off(p) <= lim);
    if (next.length === use.length) break;
    use = next;
  }
  return line;
}
function meet(a, b) {
  const det = a.d[0] * b.d[1] - a.d[1] * b.d[0];
  if (Math.abs(det) < 0.2) return null;
  const t = ((b.p[0] - a.p[0]) * b.d[1] - (b.p[1] - a.p[1]) * b.d[0]) / det;
  return [a.p[0] + t * a.d[0], a.p[1] + t * a.d[1]];
}

/** Kein Blattrand, sondern ein Schatten: Die Helligkeit fällt langsam statt auf wenigen Pixeln. Was am Fotorand liegt, zählt nicht. */
function softEdge(a, c, lum, w, h) {
  const L = dist(a, c), n = [-(c[1] - a[1]) / L, (c[0] - a[0]) / L], drops = []; // n zeigt nach innen
  const at = (x, y) => lum[clamp(Math.round(y - 0.5), 0, h - 1) * w + clamp(Math.round(x - 0.5), 0, w - 1)];
  for (let t = 0.06; t <= 0.94; t += 0.02) {
    const x = a[0] + t * (c[0] - a[0]), y = a[1] + t * (c[1] - a[1]);
    if (Math.min(x, y, w - x, h - y) < 5) continue;
    let near = 0; // größter Sprung über 4 Pixel in der Nähe der Kante
    for (let k = -4; k <= 4; k++) near = Math.max(near, at(x + (k + 2) * n[0], y + (k + 2) * n[1]) - at(x + (k - 2) * n[0], y + (k - 2) * n[1]));
    drops.push(near);
  }
  drops.sort((p, q) => p - q);
  return drops.length > 5 && drops[drops.length >> 1] < 22;
}

/** Wie dicht ist der Druck außerhalb des Vierecks, verglichen mit innen? Gezählt werden dünne dunkle Striche, die aus dem Rauschen ragen. */
function inkOutside(q, r, g, b, w, h) {
  const lum = Float32Array.from(r, (v, i) => 0.299 * v + 0.587 * g[i] + 0.114 * b[i]), pad = 0.015 * Math.max(w, h), sides = [[], []];
  for (let y = 3; y < h - 3; y++) for (let x = 1; x < w - 1; x++) {
    const off = Math.min(...q.map((p, i) => cross(p, q[(i + 1) % 4], [x, y]) / dist(p, q[(i + 1) % 4])));
    if (Math.abs(off) >= pad) sides[off > 0 ? 0 : 1].push(y * w + x); // die Kante selbst zählt nicht
  }
  const [inner, outer] = sides.map((list) => {
    // Rauschen: wie sehr ein Pixel von seinen Nachbarn links und rechts abweicht. Notenlinien laufen waagerecht und stören dabei nicht
    const jump = list.map((i) => Math.abs(lum[i - 1] - 2 * lum[i] + lum[i + 1])).sort((m, n) => m - n), noise = (jump[jump.length >> 1] || 0) * 0.6;
    const ink = (i, j) => lum[j] - lum[i] > Math.max(0.07 * lum[j], 3 * noise);
    return list.filter((i) => ink(i, i - 3 * w) && ink(i, i + 3 * w)).length / Math.max(1, list.length);
  });
  return sides[1].length < 0.02 * w * h ? 0 : outer / Math.max(1e-6, inner);
}

/**
 * Das Blatt im Foto suchen: die größte helle, wenig bunte Fläche mit vier geraden Kanten.
 * @returns {{quad:number[][], sure:boolean, why?:string, guess?:number[][]|null}} sure=false: nichts Eindeutiges gefunden, quad ist das ganze Foto;
 *   warum, und welches Viereck es fast gewesen wäre (zum Auswerten)
 */
export function findPage(img) {
  const none = (why, guess = null) => ({ quad: wholeImage(img), sure: false, why, guess });
  const { r, g, b, w, h, scale } = shrink(img, SMALL);
  const big = (z) => z.map(([x, y]) => [clamp(x * scale, 0, img.width), clamp(y * scale, 0, img.height)]);
  const paper = Float32Array.from(r, (v, i) => { const hi = Math.max(v, g[i], b[i]), lo = Math.min(v, g[i], b[i]); return Math.max(0, hi - 1.2 * (hi - lo)); });
  // Druck wegnehmen: erst alles Helle ausdehnen, dann wieder zurück
  const rad = 4, shut = spread(spread(paper, w, h, rad, true), w, h, rad, false), cut = otsu(shut);
  const seen = new Uint8Array(w * h);
  let best = null;
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] || shut[s] <= cut) continue;
    const list = [s]; seen[s] = 1;
    for (let k = 0; k < list.length; k++) {
      const i = list[k], x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < seen.length && !seen[j] && shut[j] > cut) { seen[j] = 1; list.push(j); }
    }
    if (!best || list.length > best.length) best = list;
  }
  if (!best || best.length < 0.15 * w * h || best.length > 0.985 * w * h) return none('area');
  const inside = new Uint8Array(w * h);
  for (const i of best) inside[i] = 1;
  // Rand: je Bildzeile und -spalte der erste und letzte Punkt der Fläche
  const edge = [];
  for (let y = 0; y < h; y++) { let a = -1, z = -1; for (let x = 0; x < w; x++) if (inside[y * w + x]) { if (a < 0) a = x; z = x; } if (a >= 0) edge.push([a, y + 0.5], [z + 1, y + 0.5]); }
  for (let x = 0; x < w; x++) { let a = -1, z = -1; for (let y = 0; y < h; y++) if (inside[y * w + x]) { if (a < 0) a = y; z = y; } if (a >= 0) edge.push([x + 0.5, a], [x + 0.5, z + 1]); }
  // Grobe Ecken: das größte Viereck aus den Randpunkten, begonnen bei den äußersten in vier Richtungen
  const far = (f) => edge.reduce((m, p) => (f(p) > f(m) ? p : m), edge[0]);
  let q = [far(([x, y]) => -x - y), far(([x, y]) => x - y), far(([x, y]) => x + y), far(([x, y]) => y - x)];
  const area = (z) => z.reduce((s, p, i) => s + p[0] * z[(i + 1) % 4][1] - p[1] * z[(i + 1) % 4][0], 0) / 2;
  for (let round = 0; round < 4; round++) for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], c = q[(i + 1) % 4];
    q[i] = far((p) => -cross(a, c, p) * 1 + 0); // am weitesten von der Diagonale weg, auf der Seite dieser Ecke
  }
  if (!goodQuad(q, 0.2 * Math.min(w, h))) return none('shape', big(q));
  // Kanten genau legen: Gerade durch die Randpunkte in der Nähe jeder Seite
  const sides = q.map((a, i) => {
    const c = q[(i + 1) % 4], L = dist(a, c), d = [(c[0] - a[0]) / L, (c[1] - a[1]) / L];
    const near = edge.filter((p) => { const t = (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]; return t > 0.06 * L && t < 0.94 * L && Math.abs(cross(a, c, p)) / L < 0.035 * L; });
    return near.length > 0.4 * L ? fitLine(near) : { p: a, d };
  });
  const fine = sides.map((s, i) => meet(sides[(i + 3) % 4], s));
  if (fine.every(Boolean) && fine.every((p, i) => dist(p, q[i]) < 0.12 * Math.max(w, h)) && goodQuad(fine, 0.2 * Math.min(w, h))) q = fine;
  const A = area(q);
  if (best.length < 0.85 * A || A < 0.15 * w * h) return none('frayed', big(q)); // ausgefranst: eher ein heller Tisch als ein Blatt
  if (q.some((a, i) => softEdge(a, q[(i + 1) % 4], paper, w, h))) return none('soft', big(q));
  if (inkOutside(q, r, g, b, w, h) > 0.25) return none('beside', big(q)); // Noten auch daneben: Die Kante war nur ein Schatten
  return { quad: big(q), sure: true };
}

// ---------------------------------------------------------------- Geradeziehen

/** Grobe Schieflage in Grad: Bei der richtigen Drehung liegen die Notenlinien in denselben Bildzeilen. */
export function skewOf(gray, w, h, most = 20) {
  const pts = [];
  for (let y = 2; y < h - 2; y++) for (let x = (y * 7) % 3; x < w; x += 3) {
    const v = gray[y * w + x], up = gray[(y - 2) * w + x], down = gray[(y + 2) * w + x];
    if (v < up - 18 && v < down - 18) pts.push(x - w / 2, y - h / 2); // dünner dunkler Strich, waagerecht
  }
  if (pts.length < 400) return 0;
  const score = (deg) => {
    const t = Math.tan((deg * Math.PI) / 180), bins = new Float64Array(h + 2 * w);
    for (let i = 0; i < pts.length; i += 2) bins[Math.round(pts[i + 1] - t * pts[i]) + (bins.length >> 1)]++;
    let s = 0;
    for (const n of bins) s += n * n;
    return s;
  };
  let at = 0, top = score(0) * 1.02;
  for (let d = -most; d <= most; d += 0.5) { const s = score(d); if (s > top) { top = s; at = d; } }
  for (let d = at - 0.4; d <= at + 0.41; d += 0.1) { const s = score(d); if (s > top) { top = s; at = d; } }
  return at;
}

/** Bilinear abtasten; `map(x, y)` nennt zu jedem Punkt des Ergebnisses den Punkt im Foto (schreibt nach `at`). */
function sample({ data, width: W, height: H }, w, h, map, gray = false) {
  const out = gray ? new Uint8Array(w * h) : new Uint8ClampedArray(w * h * 4), at = [0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    map(x + 0.5, y + 0.5, at);
    const sx = at[0] - 0.5, sy = at[1] - 0.5, i = y * w + x;
    if (sx < -1 || sy < -1 || sx > W || sy > H) { if (gray) out[i] = 255; else out.fill(255, i * 4, i * 4 + 4); continue; }
    const cx = clamp(sx, 0, W - 1.001), cy = clamp(sy, 0, H - 1.001), x0 = cx | 0, y0 = cy | 0, fx = cx - x0, fy = cy - y0;
    const o = (y0 * W + x0) * 4, p = o + W * 4, a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
    const R = data[o] * a + data[o + 4] * b + data[p] * c + data[p + 4] * d, G = data[o + 1] * a + data[o + 5] * b + data[p + 1] * c + data[p + 5] * d, B = data[o + 2] * a + data[o + 6] * b + data[p + 2] * c + data[p + 6] * d;
    if (gray) out[i] = 0.299 * R + 0.587 * G + 0.114 * B;
    else { const j = i * 4; out[j] = R; out[j + 1] = G; out[j + 2] = B; out[j + 3] = 255; }
  }
  return out;
}

/**
 * Papierweiß: je Kachel ein heller Wert, geglättet. Teilt man das Bild dadurch, verschwinden Schatten und Farbstich.
 * @param {Uint8Array|Uint8ClampedArray} data
 * @param {number} n  Kanäle je Pixel (1 oder 4)
 */
export function whiten(data, w, h, n, { tile = 40, black = 0.2, white = 0.98 } = {}) {
  const tw = Math.max(2, Math.ceil(w / tile)), th = Math.max(2, Math.ceil(h / tile)), colors = n === 1 ? 1 : 3;
  for (let c = 0; c < colors; c++) {
    let bg = new Float32Array(tw * th);
    for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
      const hist = new Uint32Array(256);
      let count = 0;
      for (let y = Math.floor((ty * h) / th); y < Math.floor(((ty + 1) * h) / th); y += 2) for (let x = Math.floor((tx * w) / tw); x < Math.floor(((tx + 1) * w) / tw); x += 2) { const v = data[(y * w + x) * n + c]; if (v < 255) { hist[v]++; count++; } } // 255: neben dem Foto
      let k = 254;
      for (let left = count * 0.2; k > 0 && (left -= hist[k]) > 0;) k--;
      bg[ty * tw + tx] = count ? k : 0;
    }
    // Kacheln voller Balken oder Köpfe sind zu dunkel: den hellsten Nachbarn nehmen, dann glätten
    bg = spread(bg, tw, th, 1, true);
    for (let left = Math.max(tw, th); left > 0 && bg.includes(0); left--) { const near = spread(bg, tw, th, 1, true); bg = bg.map((v, i) => v || near[i]); }
    for (let round = 0; round < 2; round++) bg = bg.map((_, i) => { const x = i % tw, y = (i / tw) | 0; let s = 0, m = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < tw && Y < th) { s += bg[Y * tw + X]; m++; } } return s / m; });
    const row = new Float32Array(tw);
    for (let y = 0; y < h; y++) {
      const fy = clamp(((y + 0.5) * th) / h - 0.5, 0, th - 1.001), y0 = fy | 0, ty = fy - y0;
      for (let k = 0; k < tw; k++) row[k] = bg[y0 * tw + k] * (1 - ty) + bg[(y0 + 1) * tw + k] * ty;
      for (let x = 0; x < w; x++) {
        const fx = clamp(((x + 0.5) * tw) / w - 0.5, 0, tw - 1.001), x0 = fx | 0, tx = fx - x0, i = (y * w + x) * n + c;
        data[i] = clamp((255 * (data[i] / Math.max(12, row[x0] * (1 - tx) + row[x0 + 1] * tx) - black)) / (white - black), 0, 255);
      }
    }
  }
  return data;
}

/**
 * Aus den gefundenen Notenzeilen: Um wie viel liegt das Papier an (x, y) höher oder tiefer, als es sollte?
 * @returns {{shift:Float32Array, cols:number, rows:number, step:number, most:number}|null} Raster mit Abweichungen in Pixeln
 */
function bendOf(staves, w, h, step = 24) {
  if (!staves.length) return null;
  const lines = staves.map((st) => {
    // Mitte der Zeile, an ihren Enden mit der dortigen Neigung fortgesetzt (staffAt), aber nicht beliebig weit
    const reach = 6 * st.spacing, at = (x) => staffAt(st, clamp(x, st.x0 - reach, st.x1 + reach)).top + 2 * st.spacing;
    let sum = 0, n = 0;
    for (let x = st.x0; x <= st.x1; x += step) { sum += at(x); n++; }
    return { at, y: sum / n };
  });
  const cols = Math.ceil(w / step) + 2, rows = Math.ceil(h / step) + 2, shift = new Float32Array(cols * rows);
  let most = 0;
  for (let c = 0; c < cols; c++) {
    const off = lines.map((l) => l.at(c * step) - l.y);
    for (let r = 0; r < rows; r++) {
      const y = r * step;
      let k = lines.findIndex((l) => l.y > y);
      let v;
      if (k === 0) v = off[0]; else if (k < 0) v = off.at(-1); else { const t = (y - lines[k - 1].y) / (lines[k].y - lines[k - 1].y); v = off[k - 1] * (1 - t) + off[k] * t; }
      shift[r * cols + c] = v; most = Math.max(most, Math.abs(v));
    }
  }
  return { shift, cols, rows, step, most };
}
const bendAt = ({ shift, cols, rows, step }, x, y) => {
  const fx = clamp(x / step, 0, cols - 1.001), fy = clamp(y / step, 0, rows - 1.001), c = fx | 0, r = fy | 0, a = fx - c, b = fy - r, i = r * cols + c;
  return (shift[i] * (1 - a) + shift[i + 1] * a) * (1 - b) + (shift[i + cols] * (1 - a) + shift[i + cols + 1] * a) * b;
};

/**
 * Linker und rechter Rand der Notenzeilen. Laufen sie auseinander, ist noch Perspektive übrig (Foto ohne Blattkanten).
 * @returns {{left:(y:number)=>number, right:(y:number)=>number, x0:number, x1:number}|null}
 */
function edgesOf(staves, w) {
  if (staves.length < 4) return null;
  const line = (pts) => { // Theil-Sen: eingerückte und kurze Zeilen stören nicht
    const m = [];
    pts.forEach((a, i) => pts.slice(i + 1).forEach((b) => { if (b[1] - a[1] > 1) m.push((b[0] - a[0]) / (b[1] - a[1])); }));
    m.sort((a, b) => a - b);
    const k = m[m.length >> 1] || 0, c = pts.map(([x, y]) => x - k * y).sort((a, b) => a - b)[pts.length >> 1];
    const fit = pts.filter(([x, y]) => Math.abs(x - k * y - c) < 0.006 * w).length;
    return fit >= 0.7 * pts.length ? (y) => k * y + c : null;
  };
  const left = line(staves.map((s) => [s.x0, s.top])), right = line(staves.map((s) => [s.x1, s.top]));
  if (!left || !right) return null;
  const mid = (staves[0].top + staves.at(-1).top) / 2;
  return { left, right, x0: left(mid), x1: right(mid) };
}

/**
 * Werden die Notenzeilen nach unten hin gleichmäßig enger oder weiter, liegt das Blatt noch gekippt.
 * @returns {((y:number)=>number)|null}  Höhe im Ergebnis → Höhe jetzt
 */
function tiltOf(staves, h) {
  if (staves.length < 4) return null;
  const pts = staves.map((s) => [s.top + 2 * s.spacing, s.spacing]), m = [];
  pts.forEach((a, i) => pts.slice(i + 1).forEach((b) => { if (b[0] - a[0] > 0.08 * h) m.push((b[1] - a[1]) / (b[0] - a[0])); }));
  const k = m.sort((a, b) => a - b)[m.length >> 1] || 0, c = pts.map(([y, s]) => s - k * y).sort((a, b) => a - b)[pts.length >> 1], mid = c + (k * h) / 2;
  if (Math.abs(k * h) < 0.03 * mid || pts.filter(([y, s]) => Math.abs(k * y + c - s) < 0.025 * mid).length < 0.7 * pts.length) return null;
  // dy/dY = Abstand(y) / Mittel; beide Enden bleiben im Bild
  const top = Math.log(c / mid) / (k / mid), low = Math.log((c + k * h) / mid) / (k / mid);
  return (Y) => (mid * Math.exp((k / mid) * (top + ((low - top) * Y) / h)) - c) / k;
}

/**
 * @param {{data:Uint8ClampedArray, width:number, height:number}} img  Foto
 * @param {number[][]} [quad]  Ecken des Blatts; ohne sie gilt das ganze Foto
 * @param {object} [o]
 * @param {number} [o.width]  Breite des Ergebnisses
 * @param {boolean} [o.straighten]  an den Notenlinien geradeziehen
 * @param {boolean} [o.whiten]
 * @param {boolean} [o.cut]  Tisch, Hand und Nachbarseite neben den Notenzeilen wegnehmen (edgesAround)
 * @returns {{data:Uint8ClampedArray, width:number, height:number, staves:number, systems:object[], spacing:number, bend:number, skew:number, sharp:number}}
 *   bend: größte Wölbung in Linienabständen, die herausgerechnet wurde; sharp: 0..1, siehe sharpness
 */
export function flatten(img, quad = null, o = {}) {
  // Aus der Nähe sind die Notenzeilen für die Suche zu groß: dann mit einem kleineren Bild
  let best = null;
  for (const look of [LOOK, LOOK / 2, LOOK / 3]) {
    const page = flattenAt(img, quad, look, o);
    if (!best || page.staves > best.staves) best = page;
    if (best.staves > 1) break;
  }
  return best;
}
function flattenAt(img, quad, w, { width = 2200, straighten = true, whiten: light = true, cut = false }) {
  const q = goodQuad(quad) ? quad : wholeImage(img), inset = quad ? INSET : 0;
  const ratio = aspect(q, img), h = Math.round(clamp(ratio, 0.1, 4) * w), H = homography(w, h, q);
  const base = (x, y, at) => { // Blatt → Foto
    const X = w * inset + x * (1 - 2 * inset), Y = h * inset + y * (1 - 2 * inset), k = H[6] * X + H[7] * Y + 1;
    at[0] = (H[0] * X + H[1] * Y + H[2]) / k; at[1] = (H[3] * X + H[4] * Y + H[5]) / k;
  };
  const steps = []; // was nacheinander dazukommt, das Neueste zuerst angewendet
  const map = (x, y, at) => { let p = x, r = y; for (let i = steps.length - 1; i >= 0; i--) { steps[i](p, r, at); p = at[0]; r = at[1]; } base(p, r, at); };
  const look = () => { const data = whiten(sample(img, w, h, map, true), w, h, 1); return { data, width: w, height: h }; };
  let page = look(), skew = 0, bend = 0, analysis = null;
  if (straighten) {
    skew = skewOf(page.data, w, h);
    if (Math.abs(skew) > 0.4) {
      const t = (skew * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
      steps.push((x, y, at) => { const X = x - w / 2, Y = y - h / 2; at[0] = w / 2 + c * X - s * Y; at[1] = h / 2 + s * X + c * Y; });
      page = look();
    }
    for (let round = 0; round < 3; round++) {
      analysis = analyzePage(page);
      const { staves } = analysis, edges = edgesOf(staves, w), b = bendOf(staves, w, h);
      if (!b) break;
      const keystone = edges && Math.max(Math.abs(edges.left(0) - edges.left(h)), Math.abs(edges.right(0) - edges.right(h))) > 0.004 * w ? edges : null;
      const tilt = tiltOf(staves, h);
      if (b.most < 0.8 && !keystone && !tilt) break;
      bend = Math.max(bend, b.most / staves[0].spacing);
      steps.push((x, Y, at) => {
        const y = tilt ? tilt(Y) : Y;
        at[1] = y + bendAt(b, x, y);
        if (keystone) { const l = keystone.left(y), r = keystone.right(y); at[0] = l + ((x - keystone.x0) * (r - l)) / (keystone.x1 - keystone.x0); } else at[0] = x;
      });
      page = look();
    }
  }
  analysis = analyzePage(page);
  const k = width / w, outH = Math.round(h * k);
  let out = { data: sample(img, width, outH, (x, y, at) => map(x / k, y / k, at)), width, height: outH, x: 0, y: 0 }, cuts = null;
  if (cut) {
    cuts = edgesAround(out, analysis.staves.map((s) => ({ x0: s.x0 * k, x1: s.x1 * k, top: s.top * k, bottom: s.bottom * k, spacing: s.spacing * k })));
    if (cuts.some(Boolean)) out = cutOut(out, cuts, 0.004 * width);
  }
  if (light) whiten(out.data, out.width, out.height, 4, { tile: Math.round(40 * k) });
  const spacing = analysis.staves.length ? analysis.staves.reduce((a, s) => a + s.spacing, 0) / analysis.staves.length : 0;
  return { data: out.data, width: out.width, height: out.height, cuts, staves: analysis.staves.length, systems: analysis.systems, spacing: spacing * k, bend, skew, sharp: sharpness(img, analysis, map), photoSpacing: photoSpacing(analysis, map) };
}

/**
 * Blattränder von den Notenzeilen aus suchen, wenn Tisch, Hand oder Nachbarseite mit im Bild sind: je Seite die nächste lange
 * gerade Kante außerhalb der Zeilen. Jede Seite für sich; wo keine zu finden ist, bleibt das Bild, wie es ist.
 * @param {{data:Uint8ClampedArray, width:number, height:number}} img  geradegezogen, noch nicht aufgehellt
 * @param {{x0:number, x1:number, top:number, bottom:number, spacing:number}[]} staves  in Pixeln von img
 * @returns {({at:number, slope:number, from:number, to:number}|null)[]} links, oben, rechts, unten: x = at + slope · y, oben und unten vertauscht;
 *   gesehen wurde die Kante zwischen from und to
 */
export function edgesAround(img, staves) {
  if (staves.length < 4) return [null, null, null, null];
  const { r, g, b, w, h, scale } = shrink(img, 640), gap = staves.map((s) => s.spacing).sort((p, q) => p - q)[staves.length >> 1] / scale;
  const rad = Math.max(3, Math.round(gap)), shut = [r, g, b].map((c) => spread(spread(c, w, h, rad, true), w, h, rad, false)); // ohne Druck
  const box = [Math.min(...staves.map((s) => s.x0)), Math.min(...staves.map((s) => s.top)), Math.max(...staves.map((s) => s.x1)), Math.max(...staves.map((s) => s.bottom))].map((v) => v / scale);
  const find = (upright, out) => { // out: -1 nach links oder oben, 1 nach rechts oder unten
    const [n, m] = upright ? [w, h] : [h, w], px = (c, u, v) => c[upright ? v * w + u : u * w + v]; // u quer zur Kante, v an ihr entlang
    const from = box[(upright ? 0 : 1) + (out > 0 ? 2 : 0)], a = Math.max(0, Math.floor(box[upright ? 1 : 0])), z = Math.min(m - 1, Math.ceil(box[upright ? 3 : 2])), mid = (a + z) / 2;
    const near = 1.2 * gap, D = 3; // Abstand der verglichenen Streifen von der Kante
    let best = null;
    for (let u0 = from + out * near; u0 > D + 1 && u0 < n - D - 2; u0 += out) {
      for (let k = -12; k <= 12; k++) {
        const slope = k / 120, diff = [];
        for (let v = a; v <= z; v += 3) {
          const u = Math.round(u0 + slope * (v - mid));
          if (u - D < 0 || u + D >= n) continue;
          diff.push(shut.map((c) => px(c, u - out * D, v) - px(c, u + out * D, v)));
        }
        if (diff.length < 0.6 * ((z - a) / 3)) continue;
        const mean = [0, 1, 2].map((c) => diff.map((d) => d[c]).sort((p, q) => p - q)[diff.length >> 1]), size = Math.hypot(...mean);
        if (size < 12) continue;
        const hits = diff.filter((d) => (d[0] * mean[0] + d[1] * mean[1] + d[2] * mean[2]) / size > 0.5 * size).length / diff.length;
        const score = hits * Math.min(size, 60);
        if (hits >= 0.7 && (!best || score > best.score)) best = { u0, slope, score };
      }
      if (best && Math.abs(u0 - best.u0) > 2 * D + 2) break; // die nächste Kante genügt
    }
    return best && { at: (best.u0 - best.slope * mid) * scale, slope: best.slope, from: a * scale, to: z * scale };
  };
  return [find(true, -1), find(false, -1), find(true, 1), find(false, 1)];
}

/** Alles neben dem Blatt weiß, dann auf das Blatt zuschneiden. @returns {{data, width, height, x:number, y:number}} x, y: abgeschnitten */
function cutOut({ data, width: w, height: h }, [left, top, right, bottom], pad) {
  // Über und unter den Zeilen ist die Kante nur verlängert, und Papier wölbt sich: dort immer mehr Rand lassen, damit kein Titel wegfällt
  const slack = (e, v) => 0.12 * Math.max(0, e.from - v, v - e.to) - pad;
  const low = (e, v) => (e ? e.at + e.slope * v - slack(e, v) : 0), high = (e, v, n) => (e ? e.at + e.slope * v + slack(e, v) : n);
  const over = (e, n) => (e ? [0, e.from, e.to, n] : [0]); // hier liegen die äußersten Stellen
  const X0 = clamp(Math.floor(Math.min(...over(left, h).map((v) => low(left, v)))), 0, w), X1 = clamp(Math.ceil(Math.max(...over(right, h).map((v) => high(right, v, w)))), 0, w);
  const Y0 = clamp(Math.floor(Math.min(...over(top, w).map((v) => low(top, v)))), 0, h), Y1 = clamp(Math.ceil(Math.max(...over(bottom, w).map((v) => high(bottom, v, h)))), 0, h);
  const W = X1 - X0, H = Y1 - Y0, out = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x + X0, Y = y + Y0;
    if (X < low(left, Y) || X > high(right, Y, w) || Y < low(top, X) || Y > high(bottom, X, h)) continue;
    const o = (Y * w + X) * 4, p = (y * W + x) * 4;
    out[p] = data[o]; out[p + 1] = data[o + 1]; out[p + 2] = data[o + 2];
  }
  return { data: out, width: W, height: H, x: X0, y: Y0 };
}

/** Linienabstand im Foto selbst, in Pixeln: So fein ist wirklich aufgenommen worden, egal wie groß das Ergebnis ist. */
function photoSpacing({ staves }, map) {
  const all = staves.map((s) => { const a = [0, 0], b = [0, 0], x = (s.x0 + s.x1) / 2, t = staffAt(s, x); map(x, t.top, a); map(x, t.bottom, b); return dist(a, b) / 4; }).sort((a, b) => a - b);
  return all[all.length >> 1] || 0;
}

/**
 * Wie scharf sind die Notenlinien im Foto? Gemessen wird, wie weit die Helligkeit zwischen Linie und Papier zurückkommt:
 * 1 = klar getrennt, 0 = verwischt.
 */
function sharpness(img, { staves }, map) {
  const vals = [], at = [0, 0], lum = (x, y) => { map(x, y, at); const o = (clamp(Math.round(at[1]), 0, img.height - 1) * img.width + clamp(Math.round(at[0]), 0, img.width - 1)) * 4; return 0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2]; };
  for (const st of staves) for (let i = 1; i < 40; i++) {
    const x = st.x0 + ((st.x1 - st.x0) * i) / 40, { lines, spacing } = staffAt(st, x);
    let on = 255, off = 0;
    for (let d = -0.2; d <= 0.2; d += 0.05) on = Math.min(on, lum(x, lines[2] + d * spacing));
    for (const d of [-0.5, 0.5]) off = Math.max(off, lum(x, lines[2] + d * spacing));
    if (off > 40) vals.push(1 - on / off);
  }
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1] || 0;
}

export { toGray };
