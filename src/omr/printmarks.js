/**
 * Leggio – Zeichen im gedruckten Takt, die inkcheck.js nicht liest, für Reparaturvorschläge im Takt-Editor:
 *  - Vorzeichen mit Doppel-b und Doppelkreuz (`signAt`): das Netz in accnet.js kennt nur Kreuz, Auflöser und B
 *  - gestrichelte 8va-Linien (`dashedLines`)
 *  - Schlüsselwechsel (`clefMarks`), verglichen mit dem Schlüssel am Zeilenanfang derselben Seite
 *  - hohle Köpfe (`hollowHeads`); printedHeads findet nur gefüllte
 *  - kleine Köpfe kurz vor einem gewöhnlichen (`smallHeads`), Hilfslinien, Hälse und Pausen zur Gegenprobe
 * Alles Hinweise, keine Gewissheit. Pixel des Analysebildes wie in geometry.js, läuft ohne DOM.
 */

import { readAccidental } from './accnet.js';
import { accidentalPatch } from './inkcheck.js';
import { staffAt, stepOffset } from './staffdetect.js';

const DARK = 128;
const dark = (img, x, y) => x >= 0 && y >= 0 && x < img.width && y < img.height && img.data[y * img.width + x] < DARK;

/** Gerader dünner Strich in Spalte cx über Höhe y? Die Schlangenlinie eines Arpeggios pendelt hin und her. */
function straight(img, s, cx, y) {
  const mid = [];
  for (let yy = Math.round(y - 1.8 * s); yy <= y - 0.7 * s; yy++) {
    const c = [0, -1, 1, -2, 2].map((d) => cx + d).find((q) => dark(img, q, yy));
    if (c === undefined) continue;
    let a = c, b = c;
    while (c - a < s && dark(img, a - 1, yy)) a--;
    while (b - c < s && dark(img, b + 1, yy)) b++;
    if (b - a < 0.6 * s) mid.push((a + b) / 2); // breiter ist es eine Notenlinie
  }
  return mid.length > 0.5 * s && Math.max(...mid) - Math.min(...mid) <= 0.12 * s;
}

/** Senkrechte Striche links vom Kopf, die wie der Hals eines B aussehen: Abstand zum Kopf in Linienabständen. */
function flatStems(img, s, x, y) {
  const out = [], y0 = Math.round(y - 0.9 * s);
  for (let cx = Math.round(x - 3.6 * s); cx <= x - 1.2 * s; cx++) {
    if (!dark(img, cx, y0)) continue;
    let u = y0, v = y0;
    while (y0 - u < 5 * s && dark(img, cx, u - 1)) u--;
    while (v - y0 < 5 * s && dark(img, cx, v + 1)) v++;
    const l = (v - u + 1) / s, last = out[out.length - 1];
    if (last && cx - last.b <= 2) { last.b = cx; last.l = Math.max(last.l, l); last.end = Math.max(last.end, (v - y) / s); } else out.push({ a: cx, b: cx, l, end: (v - y) / s });
  }
  // Ein B ist gut zwei Linienabstände hoch und endet knapp unter der Kopfmitte; Hälse und Taktstriche sind länger
  return out.filter((o) => o.l > 1.7 && o.l < 3.2 && o.end > 0.2 && o.end < 1.1 && (o.b - o.a) / s < 0.45 && straight(img, s, Math.round((o.a + o.b) / 2), y)).map((o) => ((o.a + o.b) / 2 - x) / s);
}

/**
 * Doppelkreuz links vom Kopf: ein kleines liegendes Kreuz auf Höhe des Kopfes, darüber und darunter ist frei. Alle
 * anderen Vorzeichen sind mindestens doppelt so hoch. Notenlinien zählen nicht mit.
 */
function doubleSharp(img, st, x, y) {
  const s = st.spacing, m = staffAt(st, x), thick = (st.lineThickness || 2) / 2 + 1;
  const onLine = (yy) => [0, 1, 2, 3, 4].some((i) => Math.abs(yy - (m.top + (i * (m.bottom - m.top)) / 4)) <= thick);
  /** Anteil dunkler Pixel im Kasten um (cx, cy), Maße in Linienabständen. */
  const ink = (cx, cy, a, b) => {
    let n = 0, all = 0;
    for (let yy = Math.round(cy - b * s); yy <= cy + b * s; yy++) if (!onLine(yy)) for (let xx = Math.round(cx - a * s); xx <= cx + a * s; xx++) { all++; if (dark(img, xx, yy)) n++; }
    return all ? n / all : 0;
  };
  for (let cx = x - 2.6 * s; cx <= x - 1.05 * s; cx++) {
    const middle = ink(cx, y, 0.18, 0.18);
    if (middle < 0.55) continue;
    const corners = Math.min(...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => ink(cx + a * 0.36 * s, y + b * 0.36 * s, 0.14, 0.14)));
    if (corners < 0.35) continue;
    const beyond = Math.max(ink(cx, y - 1.17 * s, 0.52, 0.42), ink(cx, y + 1.17 * s, 0.52, 0.42)), sides = Math.max(ink(cx - 0.42 * s, y, 0.08, 0.12), ink(cx + 0.42 * s, y, 0.08, 0.12));
    if (beyond < 0.1 && middle + corners - 2 * beyond - 0.5 * sides > 0.85) return true;
  }
  return false;
}

/**
 * Gedrucktes Vorzeichen direkt links vom Kopf.
 * @param {Array<{x:number,y:number}>} others Lage der übrigen Köpfe
 * @param {boolean} cross  auch nach einem Doppelkreuz sehen; ohne Anhalt dafür täuscht zu viel anderes
 * @returns {{alter:null|number, p:number}} alter null = keins; p = Sicherheit 0..1
 */
export function signAt(img, st, x, y, others, cross = false) {
  const p = readAccidental(accidentalPatch(img, st, x, y, others)), top = p.indexOf(Math.max(...p));
  const stems = flatStems(img, st.spacing, x, y);
  const pair = stems.some((a) => stems.some((b) => b - a > 0.55 && b - a < 1.15 && b < -1.5));
  if (pair && p[0] < 0.6 && p[1] < 0.5) return { alter: -2, p: Math.min(1, p[3] + p[2] + 0.4) };
  if (cross && p[top] < 0.97 && doubleSharp(img, st, x, y)) return { alter: 2, p: 1 };
  // Halb sicher: Bleibt es dasselbe Zeichen, wenn der Ausschnitt ein wenig wandert, ist es eins
  if (top && p[top] > 0.4 && p[top] <= 0.8) {
    const d = 0.15 * st.spacing, moved = [[d, 0], [-d, 0], [0, d], [0, -d]].map(([a, b]) => readAccidental(accidentalPatch(img, st, x + a, y + b, others)));
    if (moved.every((q) => q[top] === Math.max(...q))) return { alter: [null, 1, 0, -1][top], p: 0.81 };
  }
  return { alter: [null, 1, 0, -1][top], p: p[top] };
}

/**
 * Zeichen in den beiden mittleren Zwischenräumen einer Zeile zwischen x0 und x1: So hoch liegt jede Pause.
 * Hälse und Taktstriche sind zu schmal, Punkte ebenso. Die Zeilenhöhe folgt der Seite.
 * @returns {Array<{x0:number,x1:number}>}
 */
export function middleSigns(img, st, x0, x1) {
  const s = st.spacing, out = [];
  let a = null;
  for (let x = Math.round(x0); x <= x1 + 1; x++) {
    const m = staffAt(st, x), step = (m.bottom - m.top) / 4;
    let on = false;
    for (const gap of [1, 2]) for (let f = 0.3; f <= 0.71 && !on; f += 0.1) on = dark(img, x, Math.round(m.top + (gap + f) * step));
    if (on && x <= x1) { a ??= x; continue; }
    if (a === null) continue;
    const last = out[out.length - 1];
    if (last && a - last.x1 < 0.25 * s) last.x1 = x - 1; else out.push({ x0: a, x1: x - 1 });
    a = null;
  }
  return out.filter((o) => o.x1 - o.x0 > 0.5 * s && o.x1 - o.x0 < 2 * s);
}

/**
 * Gestrichelte waagerechte Linien ober- oder unterhalb der Notenzeilen (8va). Ziffer und Haken gehören nicht dazu.
 * Verlangt werden gleich lange, gleich dünne Striche in gleichen Abständen mit freiem Raum darüber und darunter:
 * Gesangstext, Pedalzeichen und zerfallene Notenlinien haben auch viele kurze Stücke auf einer Höhe.
 * @returns {Array<{x0:number,x1:number,y:number,n:number}>}
 */
export function dashedLines(img, x0, x1, y0, y1, s) {
  const found = [], mid = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
  /** Dicke und Mitte eines Strichs in Spalte x. */
  const at = (x, y) => { let u = y, v = y; while (y - u < s && dark(img, x, u - 1)) u--; while (v - y < s && dark(img, x, v + 1)) v++; return { h: v - u + 1, y: (u + v) / 2 }; };
  const regular = (run) => {
    // Die Ränder dürfen angeschnitten sein
    const len = run.map(([a, b]) => b - a + 1), gap = run.slice(1).map((r, i) => r[0] - run[i][1] - 1), L = mid(len), G = mid(gap);
    if (len.slice(1, -1).some((l) => Math.abs(l - L) > Math.max(2.1, 0.22 * L)) || gap.some((g) => Math.abs(g - G) > Math.max(2.1, 0.3 * G))) return false;
    if (len[0] > L * 1.3 + 2 || len[len.length - 1] > L * 1.3 + 2) return false;
    const mids = run.map(([a, b]) => at((a + b) >> 1, run.y)), H = mid(mids.map((m) => m.h));
    if (H > 0.3 * s || mids.some((m) => Math.abs(m.h - H) > 1.6 || Math.abs(m.y - mids[0].y) > 2.1)) return false;
    let ink = 0, all = 0;
    for (let x = run[0][0]; x <= run[run.length - 1][1]; x++) for (const d of [-0.55, -0.4, 0.4, 0.55]) { all++; if (dark(img, x, Math.round(run.y + d * s))) ink++; }
    return ink < 0.08 * all;
  };
  for (let y = Math.max(0, Math.round(y0)); y <= Math.min(img.height - 1, y1); y++) {
    let run = [], start = -1;
    const flush = () => { run.y = y; if (run.length >= 5 && regular(run)) found.push({ x0: run[0][0], x1: run[run.length - 1][1], y, n: run.length }); run = []; };
    for (let x = Math.max(0, Math.round(x0)); x <= x1 + 1; x++) {
      const on = x <= x1 && dark(img, x, y);
      if (on && start < 0) start = x;
      if (on || start < 0) continue;
      const seg = [start, x - 1], w = (x - start) / s;
      start = -1;
      const last = run[run.length - 1], gap = last ? (seg[0] - last[1]) / s : 0, w0 = last ? (last[1] - last[0] + 1) / s : w;
      if (w < 0.25 || w > 1.6) { flush(); continue; }
      if (last && (gap < 0.12 || gap > 1.3 || Math.abs(w - w0) > 0.35)) flush();
      run.push(seg);
    }
    flush();
  }
  found.sort((a, b) => b.n - a.n);
  const out = [];
  for (const f of found) if (!out.some((o) => Math.abs(o.y - f.y) < 0.6 * s && f.x0 < o.x1 + s && f.x1 > o.x0 - s)) out.push(f);
  return out;
}

/**
 * Strichlinien auf Scans: Die Linie liegt schief, einzelne Striche sind zerfallen oder verschieden lang. Darum werden hier
 * die kleinen, flachen Flecken der Reihe nach verbunden, statt eine Bildzeile abzulesen (dashedLines).
 * @returns {Array<{x0:number, x1:number, y:number, n:number}>} Ketten ab drei Strichen, links nach rechts
 */
export function dashChains(img, x0, x1, y0, y1, s) {
  const left = Math.max(0, Math.round(x0)), right = Math.min(img.width - 1, Math.round(x1)), top = Math.max(0, Math.round(y0)), bottom = Math.min(img.height - 1, Math.round(y1));
  const w = right - left + 1, seen = new Uint8Array(Math.max(0, w * (bottom - top + 1))), spots = [], big = Math.ceil(1.9 * s) * Math.ceil(0.5 * s);
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
    if (seen[(y - top) * w + x - left] || !dark(img, x, y)) continue;
    const stack = [[x, y]];
    seen[(y - top) * w + x - left] = 1;
    let a = x, b = x, u = y, v = y, n = 0;
    while (stack.length) {
      const [p, q] = stack.pop();
      n++; a = Math.min(a, p); b = Math.max(b, p); u = Math.min(u, q); v = Math.max(v, q);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const i = p + dx, j = q + dy;
        if (i < left || i > right || j < top || j > bottom || seen[(j - top) * w + i - left] || !dark(img, i, j)) continue;
        seen[(j - top) * w + i - left] = 1; stack.push([i, j]);
      }
    }
    const wide = b - a + 1, high = v - u + 1;
    if (n <= big && wide >= 0.12 * s && wide <= 1.7 * s && high <= 0.42 * s && n >= 0.5 * wide * Math.min(high, 2)) spots.push({ x0: a, x1: b, y: (u + v) / 2, wide });
  }
  spots.sort((a, b) => a.x0 - b.x0);
  const out = [], used = new Set();
  for (const first of spots) {
    if (used.has(first)) continue;
    const chain = [first];
    for (;;) {
      const c = chain[chain.length - 1];
      const next = spots.find((o) => !used.has(o) && o.x0 > c.x1 && o.x0 - c.x1 < 1.6 * s && Math.abs(o.y - c.y) < 0.22 * s && Math.max(o.wide, c.wide) < 2.2 * Math.min(o.wide, c.wide) + 2);
      if (!next) break;
      chain.push(next);
    }
    if (chain.length < 3) continue;
    for (const c of chain) used.add(c);
    out.push({ x0: first.x0, x1: chain[chain.length - 1].x1, y: first.y, n: chain.length });
  }
  return out;
}

// --- Schlüssel ---------------------------------------------------------------------------------

const CELL = 0.25; // Rasterzelle in Linienabständen
/** Raster ohne Notenlinien: Schwärzung in Zellen um die Bezugslinie des Schlüssels. */
function glyph(img, st, x, ref, scale, w, up, down) {
  const s = st.spacing * scale, here = staffAt(st, x), yRef = here.bottom - (ref - 1) * st.spacing;
  const half = Math.max(1, Math.ceil((st.lineThickness || 1) / 2)), cols = Math.round(w / CELL), rows = Math.round((up + down) / CELL);
  const out = new Float32Array(cols * rows), { data, width, height } = img;
  const xs = [];
  for (let c = 0; c < cols; c++) for (const a of [0.17, 0.5, 0.83]) xs.push(Math.round(x + (c + a) * CELL * s));
  const on = (px, y) => y >= 0 && y < height && px >= 0 && px < width && data[y * width + px] < DARK;
  for (let r = 0; r < rows; r++) for (const b of [0.17, 0.5, 0.83]) {
    const py = Math.round(yRef + (-up + (r + b) * CELL) * s);
    if (py < 0 || py >= height) continue;
    // Auf einer Notenlinie zählt nur, was oben und unten über sie hinausgeht
    let line = null;
    for (let l = 0; l < 5 && line === null; l++) if (Math.abs(py - (here.bottom - l * st.spacing)) <= half + 1) line = here.bottom - l * st.spacing;
    const hi = line === null ? py : Math.round(line - half - 2), lo = line === null ? py : Math.round(line + half + 2);
    for (let i = 0; i < xs.length; i++) if (on(xs[i], py) && (line === null || (on(xs[i], hi) && on(xs[i], lo)))) out[r * cols + ((i / 3) | 0)]++;
  }
  for (let i = 0; i < out.length; i++) out[i] /= 9;
  return out;
}
function likeness(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { const p = a[i] - ma, q = b[i] - mb; ab += p * q; aa += p * p; bb += q * q; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}
const CLEFS = { G: { ref: 2, w: 2.6, up: 4.9, down: 2.5 }, F: { ref: 4, w: 2.6, up: 1.2, down: 2.4 } };

/** Muster je Schlüsselart von den Zeilenanfängen: [{sign, st, x0}] → sign → Raster. */
export function clefTemplates(img, starts) {
  const out = {};
  for (const { sign, st, x0 } of starts) {
    const c = CLEFS[sign];
    if (!c || out[sign]) continue;
    // linker Rand des Zeichens: erste Spalte mit viel Tinte abseits der Linien, hinter dem Anfangsstrich
    const s = st.spacing, here = staffAt(st, x0 + s);
    let x = null;
    for (let px = Math.round(x0 + 0.35 * s); px < x0 + 3 * s; px++) {
      let n = 0;
      for (let l = 0; l < 4; l++) for (let d = 0.25; d < 0.8; d += 0.1) if (dark(img, px, Math.round(here.bottom - (l + d) * s))) n++;
      if (n >= 2) { x = px; break; }
    }
    if (x !== null) out[sign] = glyph(img, st, x - 0.15 * s, c.ref, 1, c.w, c.up, c.down);
  }
  return out;
}

/** Schlüssel innerhalb eines Bereichs einer Zeile. @returns {Array<{x:number, sign:'G'|'F', score:number}>} */
export function clefMarks(img, st, x0, x1, templates, min = 0.67) {
  const s = st.spacing, hits = [];
  for (const [sign, tpl] of Object.entries(templates)) {
    const c = CLEFS[sign];
    const step = s * 0.14, here = staffAt(st, x0);
    for (let x = x0; x < x1; x += step) for (const scale of [0.68, 0.75, 0.82, 1]) {
      // Schlüssel haben gleich am Anfang Tinte in den Zwischenräumen; leere Stellen überspringen
      let ink = 0;
      for (let l = 0; l < 4; l++) for (let d = 0.3; d < 0.8; d += 0.2) for (const o of [0.5, 0.9, 1.3]) if (dark(img, Math.round(x + o * scale * s), Math.round(here.bottom - (l + d) * s))) ink++;
      if (ink < 5) continue;
      const score = likeness(tpl, glyph(img, st, x, c.ref, scale, c.w, c.up, c.down));
      if (score >= min) hits.push({ x: x + (c.w / 2) * scale * s, sign, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  const out = [];
  for (const h of hits) if (!out.some((o) => Math.abs(o.x - h.x) < 2.5 * s)) out.push(h);
  return out.sort((a, b) => a.x - b.x);
}

// --- Köpfe -------------------------------------------------------------------------------------

/**
 * Genaue Höhe eines gefüllten Kopfs, gemessen an den Linien direkt neben ihm: Auf Scans sind Zeilen wellig, und
 * Hilfslinien stehen weiter auseinander als gerechnet. printedHeads liegt dann leicht eine Stufe daneben.
 * @returns {{k:number, off:number}} Stufe und Rest in Stufen (−0,5..0,5); |off| nahe 0,5 = unentschieden
 */
export function exactStep(img, st, h) {
  const s = st.spacing, here = staffAt(st, h.x), th = Math.max(1, Math.round(st.lineThickness || 1));
  const row = (y, a, b) => { let n = 0, all = 0; for (let x = Math.round(a); x <= b; x++) { all++; if (dark(img, x, y)) n++; } return n / all; };
  /** Mitte der waagerechten Linie nahe y; `score` je Zeile */
  const settleLine = (y, reach, score) => {
    let best = 0; const list = [];
    for (let q = Math.round(y - reach); q <= y + reach; q++) { const v = score(q); best = Math.max(best, v); list.push([q, v]); }
    if (best < 0.55) return null;
    const on = list.filter((o) => o[1] >= best - 0.12);
    return on.reduce((a, o) => a + o[0], 0) / on.length;
  };
  // Alle fünf Linien gemeinsam verschieben
  let shift = 0, top = -1;
  for (let d = -Math.round(0.35 * s); d <= 0.35 * s; d++) {
    let v = 0;
    for (let l = 0; l < 5; l++) v += row(Math.round(here.top + l * s) + d, h.x - 2.6 * s, h.x - 0.9 * s) + row(Math.round(here.top + l * s) + d, h.x + 0.9 * s, h.x + 2.6 * s);
    v -= 0.004 * Math.abs(d);
    if (v > top) { top = v; shift = d; }
  }
  const lines = [0, 1, 2, 3, 4].map((l) => { const y = here.top + l * s + shift; return settleLine(y, 0.16 * s, (q) => Math.max(row(q, h.x - 2.4 * s, h.x - 0.8 * s), row(q, h.x + 0.8 * s, h.x + 2.4 * s))) ?? y; });
  // Hilfslinien eine nach der anderen suchen
  const grid = lines.map((y, l) => [l * 2, y]);
  for (const dir of h.k < -1 ? [-1] : h.k > 9 ? [1] : []) {
    let y = dir < 0 ? lines[0] : lines[4], gap = s;
    for (let l = dir < 0 ? -2 : 10; dir < 0 ? l >= h.k - 2 : l <= h.k + 2; l += 2 * dir) {
      const q = settleLine(y + dir * gap * 1.08, 0.22 * s, (yy) => Math.min(row(yy, h.x - 0.85 * s, h.x - 0.68 * s), row(yy, h.x + 0.68 * s, h.x + 0.85 * s)));
      const next = q ?? y + dir * gap; gap = Math.max(0.95 * s, Math.min(1.3 * s, Math.abs(next - y)));
      y = next; grid.push([l, y]);
    }
  }
  // Mitte des Kopfs: Ellipse voll, Rand darum herum leer
  let best = -Infinity, cy = h.y;
  for (let y = Math.round(h.y - 0.3 * s); y <= h.y + 0.3 * s; y++) for (let x = Math.round(h.x - 0.2 * s); x <= h.x + 0.2 * s; x += 2) {
    let on = 0, all = 0, out = 0, ring = 0;
    for (let dy = -Math.round(0.72 * s); dy <= 0.72 * s; dy++) {
      if (grid.some(([, g]) => Math.abs(g - y - dy) <= th / 2 + 1)) continue;
      for (let dx = -Math.round(0.5 * s); dx <= 0.5 * s; dx += 2) {
        const r = (dx / (0.62 * s)) ** 2 + (dy / (0.46 * s)) ** 2;
        if (r <= 0.9) { all++; if (dark(img, x + dx, y + dy)) on++; } else if (r > 1.25) { ring++; if (dark(img, x + dx, y + dy)) out++; }
      }
    }
    const v = on / Math.max(1, all) - 0.7 * (out / Math.max(1, ring)) - 0.002 * Math.abs(y - h.y);
    if (v > best) { best = v; cy = y; }
  }
  // Lage zwischen den gemessenen Linien
  grid.sort((a, b) => a[1] - b[1]);
  let i = grid.findIndex((g) => g[1] > cy);
  i = i < 0 ? grid.length - 1 : Math.max(1, i);
  const [k0, y0] = grid[i - 1], [k1, y1] = grid[i], pos = k0 + ((cy - y0) / (y1 - y0)) * (k1 - k0), k = Math.round(pos);
  return { k, off: pos - k };
}

/**
 * Hat ein Kopf außerhalb der Zeile seine Hilfslinien? Sie stehen links und rechts über den Kopf hinaus. Ohne sie ist
 * es die Note einer Tempoangabe, ein Buchstabe oder ein Kopf der Nachbarzeile.
 * @returns {number} auf wie vielen Seiten (0..2) jede Hilfslinie zu sehen ist
 */
export function ledgered(img, st, k, x) {
  const here = staffAt(st, x), s = st.spacing, dir = k < 0 ? -1 : 1, reach = Math.max(2, Math.round(0.22 * s));
  let least = 2, y = dir < 0 ? here.top : here.top + 4 * s, gap = s * (st.ledger || 1);
  for (let l = dir < 0 ? -2 : 10; dir < 0 ? l >= k : l <= k; l += 2 * dir) {
    // Von der zuletzt gefundenen Linie aus suchen: Der Abstand wächst nach außen
    const want = Math.round(y + dir * gap);
    const side = ([a, b]) => {
      for (const d of Array.from({ length: 2 * reach + 1 }, (_, i) => (i % 2 ? -1 : 1) * ((i + 1) >> 1))) {
        let n = 0, all = 0;
        for (let xx = Math.round(x + a * s); xx <= x + b * s; xx++) { all++; if (dark(img, xx, want + d) || dark(img, xx, want + d + 1)) n++; }
        if (n === all) return want + d;
      }
      return null;
    };
    const p = side([-0.8, -0.64]), q = side([0.64, 0.8]);
    least = Math.min(least, (p !== null) + (q !== null));
    y = p !== null && q !== null ? (p + q) / 2 : p ?? q ?? want;
  }
  return least;
}

/** Köpfe, die im selben Bereich mehrfach gefunden wurden, auf den besten zusammenfassen. */
function thin(found, dx) {
  found.sort((a, b) => b.score - a.score);
  const out = [];
  for (const f of found) {
    const g = out.find((o) => Math.abs(o.x - f.x) < dx && Math.abs(o.k - f.k) < 2);
    if (!g) out.push({ ...f, xs: [f.x] }); else if (g.k === f.k && f.score > g.score - 0.02) g.xs.push(f.x);
  }
  return out.map(({ xs, ...o }) => ({ ...o, x: xs.reduce((a, b) => a + b, 0) / xs.length }));
}

/**
 * Hohle Köpfe (Halbe, Ganze): eine kleine geschlossene helle Fläche in einem Umriss von Kopfbreite.
 * Linien, die durch den Kopf laufen, gelten dabei als hell. `stem` = Hals am Kopf.
 */
export function hollowHeads(img, st, x0, x1, [k0, k1] = [-7, 15]) {
  const s = st.spacing, found = [], R = Math.ceil(1.1 * s);
  // Besuchte Punkte im Fenster um die Startstelle; der Zähler spart das Leeren
  const side = 2 * R + 1, seen = new Uint32Array(side * side);
  let round = 0;
  for (let cx = Math.ceil(x0 + 0.5 * s); cx <= x1 - 0.5 * s; cx += 2) {
    const top = staffAt(st, cx).top;
    for (let k = k0; k <= k1; k++) {
      const cy = Math.round(top + stepOffset(k, st));
      if (cy < 2 * s || cy > img.height - 2 * s) continue;
      // Linien im Loch: dunkle Stellen, die senkrecht nicht dicker als eine Linie sind
      const rows = [k - 2, k - 1, k, k + 1, k + 2].filter((l) => l % 2 === 0).map((l) => top + stepOffset(l, st));
      const free = (x, y) => {
        if (!dark(img, x, y)) return true;
        if (!rows.some((r) => Math.abs(r - y) <= (st.lineThickness || 1) / 2 + 1.2)) return false;
        let n = 1;
        for (let q = y - 1; n < 9 && dark(img, x, q); q--) n++;
        for (let q = y + 1; n < 9 && dark(img, x, q); q++) n++;
        return n <= (st.lineThickness || 1) + 1.5;
      };
      if (!free(cx, cy)) continue;
      const todo = [cx, cy];
      let size = 1;
      seen[R * side + R] = ++round;
      let a = cx, b = cx, u = cy, v = cy, open = false;
      while (todo.length && !open) {
        const y = todo.pop(), x = todo.pop();
        a = Math.min(a, x); b = Math.max(b, x); u = Math.min(u, y); v = Math.max(v, y);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy, out = Math.abs(nx - cx) > R || Math.abs(ny - cy) > R, id = (ny - cy + R) * side + nx - cx + R;
          if ((!out && seen[id] === round) || !free(nx, ny)) continue;
          if (out) { open = true; break; }
          seen[id] = round; size++; todo.push(nx, ny);
        }
      }
      const w = (b - a + 1) / s, h = (v - u + 1) / s, area = size / s / s;
      if (open || w < 0.3 || w > 1.25 || h < 0.35 || h > 1.1 || area < 0.12 || Math.abs((u + v) / 2 - cy) > 0.22 * s) continue;
      // Umriss: in Kopfmitte breit wie ein Kopf (der Bauch eines B ist schmaler)
      const mx = Math.round((a + b) / 2);
      const wide = [-0.2, 0.2].map((d) => {
        const y = Math.round(cy + d * s);
        let l = mx, r = mx;
        while (l > a - 0.2 * s || (l > mx - 2 * s && dark(img, l - 1, y))) l--;
        while (r < b + 0.2 * s || (r < mx + 2 * s && dark(img, r + 1, y))) r++;
        return (r - l + 1) / s;
      });
      if (Math.max(...wide) < 1.05 || Math.min(...wide) > 2) continue;
      let stem = false;
      for (const d of [-1, 1]) for (let dx = 0.45; dx <= 0.9; dx += 0.05) {
        let l = 0; const x = Math.round(mx + d * dx * s);
        while (l < 3 * s && dark(img, x, Math.round(cy - d * (0.3 * s + l)))) l++;
        if (l > 2.2 * s) stem = true;
      }
      found.push({ x: mx, y: cy, k, score: 1 - Math.abs((u + v) / 2 - cy) / s, hollow: true, stem });
    }
  }
  return thin(found, s);
}

/**
 * Bogen zwischen zwei Köpfen auf derselben Höhe (Haltebogen): eine dünne, durchgehende Linie über oder unter
 * den Köpfen, in der Mitte weiter weg als an den Enden. xb = zweiter Kopf oder Taktstrich.
 */
export function tieArc(img, st, xa, xb, y, { open = false } = {}) {
  const s = st.spacing, from = Math.round(xa + (open ? 0.3 : 0.75) * s), to = Math.round(open ? xb - 0.5 * s : xb - 0.75 * s);
  if (to - from < 0.6 * s) return false;
  for (const dir of [-1, 1]) {
    const runs = [];
    for (let x = from; x <= to; x++) {
      const col = [], here = staffAt(st, x);
      for (let d = (open ? 0.6 : 0.15) * s; d < 3 * s; d++) {
        const py = Math.round(y + dir * d);
        if (!dark(img, x, py)) continue;
        let e = d; while (dark(img, x, Math.round(y + dir * e)) && e < 3.5 * s) e++;
        const mid = y + (dir * (d + e)) / 2, l = (here.bottom - mid) / st.spacing;
        const line = l > -0.2 && l < 4.2 && Math.abs(l - Math.round(l)) < 0.13 && e - d <= (st.lineThickness || 1) + 1;
        if (e - d <= 0.42 * s && !line) col.push((d + e) / 2 / s);
        d = e;
      }
      runs.push(col);
    }
    // Linie verfolgen; wo sie eine Notenlinie kreuzt, fehlen ein paar Spalten
    for (const d0 of new Set(runs.slice(0, Math.ceil(0.5 * s)).flat())) {
      let d = d0, hit = 0, miss = 0, top = d0, end = d0;
      for (const col of runs) {
        const n = col.filter((v) => Math.abs(v - d) < 0.16 + miss * 0.03).sort((a, b) => Math.abs(a - d) - Math.abs(b - d))[0];
        if (n === undefined) { if (++miss > 0.7 * s) break; continue; }
        d = n; hit++; miss = 0; top = Math.max(top, d); end = d;
      }
      if (hit < (open ? 0.72 : 0.8) * runs.length || miss > 0.4 * s) continue;
      if (top - d0 > (open ? 0.08 : 0.14) && (open || top - end > 0.14) && d0 < 1.8 && (open || end < 1.8)) return true;
    }
  }
  return false;
}

/**
 * Langer, flacher Haltebogen zwischen zwei gleichen Tönen. Er läuft oft ein ganzes Stück auf einer Notenlinie, dort
 * verliert tieArc ihn. Hier wird umgekehrt eine Bogenform an das Bild gehalten; Stellen auf Notenlinien zählen nicht.
 * Gesucht wird nur nahe an beiden Köpfen: Weiter weg liegen die Bögen der Nachbartöne im Akkord.
 */
export function longArc(img, st, xa, xb, y) {
  const s = st.spacing, x0 = xa + 1.1 * s, x1 = xb - s, near = [0.2, 0.35, 0.5, 0.65, 0.8, 0.95], thick = (st.lineThickness || 2) / 2 + 1;
  if (x1 - x0 < 1.2 * s) return false;
  const cols = Array.from({ length: 41 }, (_, i) => x0 + ((x1 - x0) * i) / 40);
  const lines = cols.map((x) => { const m = staffAt(st, x); return [0, 1, 2, 3, 4].map((i) => m.top + (i * (m.bottom - m.top)) / 4); });
  const ink = (x, yy) => dark(img, Math.round(x), Math.round(yy)), onLine = (i, yy, more = 0) => lines[i].some((l) => Math.abs(l - yy) <= thick + more);
  /** Darüber oder darunter dicht daneben weiß? Sonst ist es kein Strich, sondern ein Balken oder Kopf. */
  const open = (i, yy, dir) => [0.3, 0.38].some((d) => !onLine(i, yy + dir * d * s) && !ink(cols[i], yy + dir * d * s));
  for (const dir of [-1, 1]) for (const a of near) for (const b of near) for (let high = 0.2; high <= 2.6; high += 0.15) {
    let seen = 0, hit = 0;
    for (const [i, x] of cols.entries()) {
      const t = (x - xa) / (xb - xa), yy = y + dir * s * (a + (b - a) * t + high * 4 * t * (1 - t));
      if (onLine(i, yy, 0.12 * s)) continue;
      seen++;
      if ([0, -1, 1].some((d) => ink(x, yy + d)) && open(i, yy, -1) && open(i, yy, 1)) hit++;
    }
    if (seen >= 0.4 * cols.length && hit >= 0.8 * seen) return true;
  }
  return false;
}

/** Verbindet ein senkrechter Strich die Köpfe a und b (Hals eines Akkords)? */
export function stemBetween(img, s, a, b) {
  const [u, v] = a.y < b.y ? [a, b] : [b, a], y0 = Math.round(u.y), y1 = Math.round(v.y), lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
  for (let x = Math.round(lo - 0.85 * s); x <= hi + 0.85 * s; x++) {
    // Auf Scans ist der Hals nicht ganz gerade und hat Löcher
    let n = 0;
    for (let y = y0; y <= y1; y++) if (dark(img, x, y) || dark(img, x + 1, y)) n++;
    if (n >= 0.95 * (y1 - y0 + 1)) return true;
  }
  return false;
}

/**
 * Könnte zwischen xa und xb nahe der Höhe y ein kleiner gefüllter Kopf (Vorschlagsnote) stehen? Großzügig, auch
 * Vorzeichen zählen mit: Nur ein Nein ist ein Beleg. `heads` = gewöhnliche Köpfe, die nicht zählen.
 */
export function smallHead(img, s, xa, xb, y, heads = []) {
  for (let cx = Math.round(xa); cx <= xb; cx++) for (let cy = Math.round(y - 0.4 * s); cy <= y + 0.4 * s; cy++) {
    if (heads.some((h) => Math.abs(h.x - cx) < 0.95 * s && Math.abs(h.y - cy) < 0.8 * s)) continue;
    let on = 0, all = 0;
    for (let dy = -0.16; dy <= 0.161; dy += 0.08) for (let dx = -0.24; dx <= 0.241; dx += 0.06) { if ((dx / 0.27) ** 2 + (dy / 0.18) ** 2 > 1) continue; all++; if (dark(img, Math.round(cx + dx * s), Math.round(cy + dy * s))) on++; }
    if (on >= 0.92 * all) return true;
  }
  return false;
}

/**
 * Kleine gefüllte Köpfe mit Hals (Vorschlagsnoten); printedHeads kennt nur die normale Größe.
 * @param {Array<object>} staves Zeilen des Systems, von oben nach unten
 * @param {Array<{x:number,y:number}>} printed normale Köpfe; dort wird nicht gesucht
 * Es zählt nur, was dicht vor einem normalen Kopf oder vor einer weiteren Vorschlagsnote steht (sonst sind es Pausen
 * und Schlüssel am Taktende).
 * @returns {Array<{staff:number, x:number, y:number, k:number, small:true, short:boolean}>} short: nur ein kurzer Hals, weniger sicher
 */
export function smallHeads(img, staves, s, x0, x1, printed, notes = []) {
  const out = [], D = (x, y) => dark(img, x, y);
  staves.forEach((st, staff) => {
    // Außerhalb der Zeile steht ein echter Kopf auf oder über einer Hilfslinie
    const line = (k, x) => (k >= -1 && k <= 9) || (() => {
      const reach = Math.round(0.5 * s), y = Math.round(staffAt(st, x).top + stepOffset(k < 0 ? -2 : 10, st));
      for (let yy = y - 3; yy <= y + 3; yy++) { let n = 0; for (let xx = Math.round(x) - reach; xx <= x + reach; xx++) if (D(xx, yy)) n++; if (n >= 1.6 * reach) return true; }
      return false;
    })();
    for (let x = Math.ceil(x0 + 0.5 * s); x < x1 - 0.5 * s; x++) {
      const top = staffAt(st, x).top;
      for (let k = staff ? -7 : -12; k <= (staff === staves.length - 1 ? 19 : 14); k++) for (let e = -Math.floor(0.24 * s); e <= 0.24 * s; e++) {
        const y = Math.round(top + stepOffset(k, st)) + e; // kleine Köpfe sitzen selten genau auf der Stufe
        if (!D(x, y) || printed.some((h) => Math.abs(h.x - x) < 1.1 * s && Math.abs(h.y - y) < 0.9 * s)) continue;
        let n = 0, c = 0;
        for (let dy = -Math.round(0.2 * s); dy <= 0.2 * s; dy++) for (let dx = -Math.round(0.28 * s); dx <= 0.28 * s; dx++) if (((dx * 0.92 - dy * 0.39) / (0.31 * s)) ** 2 + ((dy * 0.92 + dx * 0.39) / (0.2 * s)) ** 2 <= 1) { n++; if (D(x + dx, y + dy)) c++; }
        if (c < 0.97 * n) continue;
        // Breite knapp über und unter der Mitte (dort stört keine Hilfslinie) und Höhe
        const width = (yy) => { let l = x, r = x; while (l > x - 2 * s && D(l - 1, yy)) l--; while (r < x + 2 * s && D(r + 1, yy)) r++; return (r - l + 1) / s; };
        const a = width(y - Math.round(0.16 * s)), b = width(y + Math.round(0.16 * s));
        if (Math.min(a, b) < 0.5 || Math.max(a, b) > 1.2) continue;
        let u = y, v = y;
        while (y - u < s && D(x, u - 1)) u--;
        while (v - y < s && D(x, v + 1)) v++;
        const tall = (v - u + 1) / s;
        if (tall > 0.8 || tall < 0.42) continue;
        // Der Hals (oben rechts oder unten links) ist einen Linienabstand weiter ein dünner Strich, kein Bogen eines Schlüssels
        const thinAt = (xx, yy) => { let l = xx, r = xx; while (xx - l < s && D(l - 1, yy)) l--; while (r - xx < s && D(r + 1, yy)) r++; return D(xx, yy) && (r - l + 1) / s < 0.24; };
        const run = (a0, a1, dir) => { let best = 0; for (let xx = a0; xx <= a1; xx++) { let q = 0, from = Math.round(0.1 * s); while (from < 0.3 * s && !D(xx, y + dir * from)) from++; while (q < 3 * s && D(xx, y + dir * (q + from))) q++; if (thinAt(xx, y + dir * Math.round(s))) best = Math.max(best, q / s); else if (thinAt(xx, y + dir * Math.round(0.65 * s))) best = Math.max(best, Math.min(q / s, 1.29)); } return best; };
        const stem = Math.max(run(x + Math.round(0.2 * s), x + Math.round(0.62 * s), -1), run(x - Math.round(0.62 * s), x - Math.round(0.2 * s), 1));
        if (stem < 1.05) continue;
        if (!line(k, x)) continue;
        // Rundherum ist Platz: höchstens Linien und der eigene Hals
        let ring = 0, all = 0;
        for (let q = -0.55; q <= 0.56; q += 0.11) for (const [dx, dy] of [[-0.9, q], [0.9, q], [q, -0.75], [q, 0.75]]) { all++; if (D(Math.round(x + dx * s), Math.round(y + dy * s))) ring++; }
        if (ring > 0.24 * all) continue;
        out.push({ staff, x, y, k, off: Math.abs(e), stem });
      }
    }
  });
  // Je Fleck die Stufe, die am häufigsten und am genauesten getroffen wird
  const groups = [];
  for (const h of out) { const g = groups.find((o) => Math.abs(o[0].x - h.x) < 0.8 * s && Math.abs(o[0].y - h.y) < 0.8 * s); if (g) g.push(h); else groups.push([h]); }
  const found = groups.map((g) => {
    const y = g.reduce((a, h) => a + h.y, 0) / g.length, h = g.reduce((a, b) => (Math.abs(b.y - y) + b.off < Math.abs(a.y - y) + a.off ? b : a)), xs = g.map((o) => o.x).sort((a, b) => a - b);
    return { staff: h.staff, x: xs[xs.length >> 1], y, k: h.k, small: true, short: Math.max(...g.map((o) => o.stem)) < 1.3 };
  }).sort((a, b) => b.x - a.x);
  const kept = [], main = [...printed, ...notes];
  // Ein kurzer Hals kommt nur unter dem gemeinsamen Balken mehrerer kleiner Noten vor
  const beamed = (h) => !h.short || found.some((o) => o !== h && !o.short && o.staff === h.staff && Math.abs(o.x - h.x) < 3 * s);
  for (const h of found) if (beamed(h) && !printed.some((o) => o.staff === h.staff && Math.abs(o.x - h.x) < 1.1 * s) && [...main.filter((o) => o.staff === h.staff && o.x - h.x > 0.8 * s && o.x - h.x < 4 * s && o.x < x1), ...kept.filter((o) => o.staff === h.staff && o.x - h.x < 3 * s)].length) kept.push(h);
  return kept.reverse();
}
