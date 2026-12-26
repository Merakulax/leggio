/**
 * Leggio – Notenzeichen an der Form ihres Umrisses erkennen, unabhängig von Schrift und Zeichencode.
 *
 * Jeder Umriss wird auf seinen Rahmen gebracht und in ein Raster von 12 × 12 Feldern mit ihrer Deckung gelegt. Verglichen
 * wird mit den Rastern freier Notenschriften (glyphshapes.data.js, erzeugt von tools/zeichenformen.mjs). Dazu zählen
 * Seitenverhältnis und wirkliche Größe: Ein Kopf ist einen Zwischenraum hoch, ein Violinschlüssel sieben.
 *
 * Maßeinheit ist überall ein Zwischenraum, y zeigt nach oben (wie in Schriften). Was die Form allein nicht entscheidet:
 *  – Ganze und halbe Pause sind dasselbe Rechteck. Mit bekanntem Bezugspunkt der Schrift entscheidet, ob es darunter hängt
 *    oder darauf liegt, sonst die Notenlinie (restOnStaff in shapemarks.js).
 *  – Halbe und ganze Note liegen in Handschriften nah beieinander: Die halbe hat einen Hals (shapemarks.js).
 *  – Verlängerungspunkt, Staccato und Wiederholungspunkte: immer 'dot', die Lage klärt printread.js.
 *  – Ziffern: Taktart, N-tole und Fingersatz unterscheiden sich nur in Größe und Lage; die Form nennt 'time:n' oder 'digit:n'.
 * Läuft ohne DOM.
 */

import { PATH_ARGS } from './fontoutline.js';
import { SHAPES } from './glyphshapes.data.js';

export const GRID = 12;
const FINE = 5; // Abtastzeilen je Feld
/** Kleinste Übereinstimmung, die als erkannt gilt. */
export const MIN_SCORE = 0.7;

/** Pfad als Vielecke, umgerechnet mit m: [[x, y, x, y, …], …], jedes geschlossen. */
export function flatten(path, m = [1, 0, 0, 1, 0, 0]) {
  const rings = [];
  let ring = null, x = 0, y = 0;
  const X = (a, b) => m[0] * a + m[2] * b + m[4], Y = (a, b) => m[1] * a + m[3] * b + m[5];
  for (let i = 0; i < path.length;) {
    const op = path[i++], n = PATH_ARGS[op];
    if (n === undefined) return [];
    if (op === 0) { x = X(path[i], path[i + 1]); y = Y(path[i], path[i + 1]); rings.push(ring = [x, y]); } else if (op === 4) { if (ring) { x = ring[0]; y = ring[1]; } } else {
      if (!ring) rings.push(ring = [x, y]);
      const p = [x, y];
      for (let k = 0; k < n; k += 2) p.push(X(path[i + k], path[i + k + 1]), Y(path[i + k], path[i + k + 1]));
      if (op === 1) ring.push(p[2], p[3]);
      else for (let k = 1; k <= 8; k++) {
        const t = k / 8, u = 1 - t;
        if (op === 2) ring.push(u * u * u * p[0] + 3 * u * u * t * p[2] + 3 * u * t * t * p[4] + t * t * t * p[6], u * u * u * p[1] + 3 * u * u * t * p[3] + 3 * u * t * t * p[5] + t * t * t * p[7]);
        else ring.push(u * u * p[0] + 2 * u * t * p[2] + t * t * p[4], u * u * p[1] + 2 * u * t * p[3] + t * t * p[5]);
      }
      x = p[p.length - 2]; y = p[p.length - 1];
    }
    i += n;
  }
  return rings.filter((r) => r.length > 4);
}

/** Rahmen einer Liste von Vielecken: [x0, y0, x1, y1]. */
export function boundsOf(rings) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings) for (let i = 0; i < r.length; i += 2) { if (r[i] < x0) x0 = r[i]; if (r[i] > x1) x1 = r[i]; if (r[i + 1] < y0) y0 = r[i + 1]; if (r[i + 1] > y1) y1 = r[i + 1]; }
  return [x0, y0, x1, y1];
}

/** Deckung (0–1) je Feld des Rahmens, zeilenweise von unten. */
export function rasterize(rings, [x0, y0, x1, y1], evenOdd = false) {
  const out = new Float32Array(GRID * GRID), rows = GRID * FINE, sx = GRID / (x1 - x0 || 1), sy = rows / (y1 - y0 || 1);
  const hits = Array.from({ length: rows }, () => []);
  for (const r of rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const ax = (r[j] - x0) * sx, ay = (r[j + 1] - y0) * sy, bx = (r[i] - x0) * sx, by = (r[i + 1] - y0) * sy;
    if (ay === by) continue;
    const up = by > ay, from = Math.max(0, Math.ceil(Math.min(ay, by) - 0.5)), to = Math.min(rows - 1, Math.ceil(Math.max(ay, by) - 0.5) - 1);
    for (let k = from; k <= to; k++) hits[k].push([ax + ((k + 0.5 - ay) / (by - ay)) * (bx - ax), up ? 1 : -1]);
  }
  hits.forEach((list, k) => {
    list.sort((a, b) => a[0] - b[0]);
    const row = Math.floor(k / FINE) * GRID;
    for (let i = 0, wind = 0; i + 1 < list.length; i++) {
      wind += list[i][1];
      if (evenOdd ? i % 2 : !wind) continue;
      const a = Math.max(0, list[i][0]), b = Math.min(GRID, list[i + 1][0]);
      for (let c = Math.floor(a); c < b; c++) out[row + c] += (Math.min(b, c + 1) - Math.max(a, c)) / FINE;
    }
  });
  return out;
}

/** Raster weichzeichnen: Handschrift und fremde Strichstärken weichen um einen Teil eines Felds ab. */
function soft(a) {
  const t = new Float32Array(a.length), out = new Float32Array(a.length), at = (l, k, ok) => (ok ? l[k] : 0);
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) { const k = y * GRID + x; t[k] = (at(a, k - 1, x) + 2 * a[k] + at(a, k + 1, x < GRID - 1)) / 4; }
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) { const k = y * GRID + x; out[k] = (at(t, k - GRID, y) + 2 * t[k] + at(t, k + GRID, y < GRID - 1)) / 4; }
  return out;
}

/** Raster für den Vergleich: scharf (Deckung) und zweimal weichgezeichnet, dieses auf Länge 1. */
export function prepared(cells) {
  const blur = soft(soft(cells)), len = Math.hypot(...blur) || 1;
  return { cells, blur: blur.map((v) => v / len) };
}

/** Ähnlichkeit zweier vorbereiteter Raster, 0–1: gemeinsame durch gesamte Fläche, gemittelt mit dem Gleichlauf der weichen Bilder. */
export function likeness(a, b) {
  let both = 0, all = 0, dot = 0;
  for (let i = 0; i < a.cells.length; i++) {
    const p = a.cells[i], q = b.cells[i];
    if (p < q) { both += p; all += q; } else { both += q; all += p; }
    dot += a.blur[i] * b.blur[i];
  }
  return ((all ? both / all : 0) + dot * dot) / 2;
}

let templates = null;
/** Vorlagen entpacken: je Zeichen Breite, Höhe, Bezugspunkt und Vorschub in Hundertsteln, dann das Raster mit vier Stufen. */
function load() {
  return SHAPES.flatMap(([kind, text]) => text.split(' ').map((one) => {
    const b = Uint8Array.from(atob(one), (c) => c.charCodeAt(0)), v = new DataView(b.buffer);
    const [w, h, dx, dy, adv] = Array.from({ length: 5 }, (_, i) => v.getInt16(2 * i) / 100);
    return { kind, w, h, dx, dy, adv, fixed: FIXED.test(kind), ...prepared(Float32Array.from({ length: GRID * GRID }, (_, i) => ((b[10 + (i >> 2)] >> (2 * (i & 3))) & 3) / 3)) };
  }));
}

/** Zeichen, deren Größe feststeht; alle anderen gibt es auch klein (Stichnoten, Schlüsselwechsel, Ziffern). */
const FIXED = /^(rest:(whole|half)|dot|slash|sign:(tenuto|staccatissimo|tremolo))$/;
/** Wie gut die Größe passt, f = gemessen durch Vorlage: um 1 kein Abzug, verkleinert wenig, sonst schnell mehr. */
export function sizeFit(f, fixed = false) {
  if (f < 0.42 || f > 1.9) return 0;
  const off = Math.max(0, Math.abs(Math.log(f)) - 0.13);
  return Math.exp(-((off / (fixed ? 0.45 : f < 1 ? 0.95 : 0.7)) ** 2));
}
/** Eine kleine 8 am Schlüssel ändert das Bild kaum: Der Schlüssel mit Oktave muss deutlich besser passen als der ohne. */
const prior = (kind) => (/^[GF][-+]8$/.test(kind) ? 0.92 : 1);

/**
 * Die besten Vorlagen für einen Umriss, je Art eine, beste zuerst.
 * @param {number[][]} rings  flatten(…) in Zwischenräumen, y nach oben
 * @returns {Array<{kind:string, score:number, scale:number, dx:number, dy:number, w:number, box:number[]}>}
 *   dx, dy: Bezugspunkt von der linken unteren Ecke des Rahmens; w: Breite (Vorschub); scale: Größe gegenüber den Vorlagen
 */
export function rankShapes(rings, { evenOdd = false } = {}) {
  if (!rings.length) return [];
  const box = boundsOf(rings), w = box[2] - box[0], h = box[3] - box[1];
  if (!(w > 0.05 && h > 0.05 && w < 14 && h < 20)) return [];
  const own = prepared(rasterize(rings, box, evenOdd)), best = new Map();
  for (const t of (templates ||= load())) {
    const rw = w / t.w, rh = h / t.h, scale = Math.sqrt(rw * rh), skew = Math.log(rw / rh);
    if (scale < 0.42 || scale > 1.9 || Math.abs(skew) > 0.7) continue;
    const bound = sizeFit(scale, t.fixed) * Math.exp(-((skew / 0.55) ** 2)) * prior(t.kind), had = best.get(t.kind);
    if (had && had.score >= bound) continue;
    const score = bound * likeness(own, t);
    if (!had || score > had.score) best.set(t.kind, { kind: t.kind, score, scale, dx: t.dx * rw, dy: t.dy * rh, w: t.adv * rw, box });
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/**
 * Umriss erkennen, allein nach Form und Größe.
 * @param {number[]} path  Pfadbefehle wie von pdf.js (siehe fontoutline.js)
 * @param {number[]} m     Umrechnung in Zwischenräume, y nach oben
 * @param {{origin?:[number,number]|null, evenOdd?:boolean}} [opts]  origin: Bezugspunkt der Schrift, wenn bekannt
 * @returns {null|{kind:string, score:number, scale:number, dx:number, dy:number, w:number, box:number[], margin:number}}
 *   kind wie in markOf (pdfglyphs.js); margin: Vorsprung vor der nächstbesten Art
 */
export function recogniseShape(path, m, { origin = null, evenOdd = false } = {}) {
  const ranked = rankShapes(flatten(path, m), { evenOdd }), [top, next] = ranked;
  return top && top.score >= MIN_SCORE ? { ...hung(top, origin), margin: top.score - (next?.score || 0) } : null;
}

/** Ganze oder halbe Pause: Eine Notenschrift lässt die eine unter ihrem Bezugspunkt hängen und stellt die andere darauf. */
export function hung(r, origin) {
  if (!origin || !/^rest:(whole|half)$/.test(r.kind)) return r;
  const h = r.box[3] - r.box[1], mid = (r.box[1] + r.box[3]) / 2 - origin[1];
  if (Math.abs(Math.abs(mid) - h / 2) > 0.3 * h) return r;
  return mid < 0 ? { ...r, kind: 'rest:whole', dy: h } : { ...r, kind: 'rest:half', dy: 0 };
}
