/**
 * Leggio – Gegenprobe zur Pixelprüfung: Was steht gedruckt da, das in den gelesenen Noten fehlt?
 *
 * `layoutNotes` fragt für jede gelesene Note, ob dort ein Kopf ist. Hier die umgekehrte Richtung:
 *  - gedruckte, gefüllte Notenköpfe, die keine gelesene Note für sich beansprucht
 *    (`unclaimed`)
 *  - Vorzeichen: Verlangt die gelesene Tonhöhe ein Vorzeichen, links vom Kopf ist aber nichts? Oder steht
 *    dort eins, das die Tonhöhe nicht erklärt? (`accidentals`, Zweifel 0..1)
 *
 * Alle Koordinaten in Pixeln des Analysebildes, wie in geometry.js. Läuft ohne DOM.
 */

import { readAccidental } from './accnet.js';
import { bottomLineDiatonic, diatonic, staffAt, stepOffset } from './staffdetect.js';

const DARK = 128;
const SHARPS = 'FCGDAEB';

/** Läuft die Tinte von (x, y) nach links oder rechts als Balken weiter, auch schräg? */
function onBeam(img, x, y, s) {
  const h = Math.max(1, Math.round(0.14 * s));
  for (const dir of [-1, 1]) for (let m = -0.8; m <= 0.81; m += 0.1) {
    let on = 0, all = 0;
    for (let d = 0.8 * s; d <= 1.9 * s; d += 1) {
      const xx = Math.round(x + dir * d), yc = Math.round(y + m * d);
      for (let yy = yc - h; yy <= yc + h; yy++, all++) if (dark(img, xx, yy)) on++;
    }
    if (on >= 0.93 * all) return true;
  }
  return false;
}

/** Vorzeichnung: Alteration einer Stufe bei `fifths` Kreuzen (+) oder Been (−). */
export function keyAlter(step, fifths) {
  const i = SHARPS.indexOf(step);
  return fifths > 0 ? (i < fifths ? 1 : 0) : fifths < 0 ? (6 - i < -fifths ? -1 : 0) : 0;
}

/**
 * Welche Noten eines Takts brauchen im Druck ein Vorzeichen? Es gilt je Stufe und Oktave bis zum
 * Taktende. Übergebundene Noten brauchen keins und ändern den Stand nicht.
 * @returns {Map<string, 'needed'|'optional'|'none'>} je Noten-id; `optional` = Warnvorzeichen denkbar
 */
export function expectedAccidentals(measure) {
  const out = new Map(), state = new Map();
  const list = measure.notes.filter((n) => !n.rest && n.step).slice().sort((a, b) => a.onset - b.onset || (b.grace ? 1 : 0) - (a.grace ? 1 : 0));
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && Math.abs(list[j].onset - list[i].onset) < 1e-6 && list[j].grace === list[i].grace) j++;
    const group = list.slice(i, j), before = new Map(state);
    for (const n of group) {
      const k = `${n.staff}:${n.step}${n.octave}`;
      const have = before.has(k) ? before.get(k) : keyAlter(n.step, n.fifths ?? measure.keyFifths);
      if (n.tieStop) { out.set(n.id, 'optional'); continue; }
      out.set(n.id, have !== n.alter ? 'needed' : before.has(k) ? 'optional' : 'none');
      state.set(k, n.alter);
    }
    i = j;
  }
  return out;
}

const dark = (img, x, y) => x >= 0 && y >= 0 && x < img.width && y < img.height && img.data[y * img.width + x] < DARK;

/** Ausschnitt links vom Kopf für die Vorzeichen-Erkennung, in Linienabständen und Rasterzellen. */
export const PATCH = { x0: -3.6, x1: -0.5, y0: -1.7, y1: 1.7, w: 18, h: 18 };

/**
 * Schwärzung je Rasterzelle, 0..255. Andere Köpfe werden ausgeblendet, damit ein Nachbarakkord nicht wie
 * ein Vorzeichen aussieht.
 * @param {Array<{x:number,y:number}>} others  Lage der übrigen Köpfe des Takts
 */
export function accidentalPatch(img, st, x, y, others) {
  const s = st.spacing, out = new Uint8Array(PATCH.w * PATCH.h), N = 3;
  const cw = ((PATCH.x1 - PATCH.x0) / PATCH.w) * s, ch = ((PATCH.y1 - PATCH.y0) / PATCH.h) * s;
  const mask = others.filter((o) => o.x < x - 0.9 * s && o.x > x - 4.6 * s && Math.abs(o.y - y) < 2.6 * s);
  for (let r = 0; r < PATCH.h; r++) for (let c = 0; c < PATCH.w; c++) {
    const mx = x + PATCH.x0 * s + (c + 0.5) * cw, my = y + PATCH.y0 * s + (r + 0.5) * ch;
    if (mask.some((o) => ((mx - o.x) / (0.85 * s)) ** 2 + ((my - o.y) / (0.65 * s)) ** 2 < 1)) continue;
    let n = 0;
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
      if (dark(img, Math.round(x + PATCH.x0 * s + (c + (a + 0.5) / N) * cw), Math.round(y + PATCH.y0 * s + (r + (b + 0.5) / N) * ch))) n++;
    }
    out[r * PATCH.w + c] = Math.round((255 * n) / (N * N));
  }
  return out;
}

/** Lage einer Note in halben Linienabständen unter der obersten Linie. */
export const stepBelowTop = (n, clef) => 8 - (diatonic(n.step, n.octave) - bottomLineDiatonic(clef));

/**
 * Gedruckte, gefüllte Notenköpfe in einem Kasten: Flecken in Kopfgröße auf Linien und Zwischenräumen.
 * Findet auch einzelne Reste anderer Zeichen (Schlüssel, Balkenenden); `score` sagt, wie voll der Fleck ist.
 * @returns {Array<{x:number,y:number,k:number,score:number}>}
 */
export function printedHeads(img, st, x0, x1, [k0, k1] = [-7, 15]) {
  const s = st.spacing, { data, width, height } = img;
  const a = 0.52 * s, b = 0.33 * s, half = Math.max(1, Math.ceil((st.lineThickness || 1) / 2));
  const found = [];
  const stepX = Math.max(1, Math.round(s / 8));
  for (let cx = Math.ceil(x0 + 0.5 * s); cx <= x1 - 0.5 * s; cx += stepX) {
    const top = staffAt(st, cx).top;
    for (let k = k0; k <= k1; k++) {
      const cy = Math.round(top + stepOffset(k, st));
      if (cy < s || cy >= height - s || data[cy * width + cx] >= DARK) continue;
      let c = 0, n = 0;
      for (let dy = -Math.floor(b); dy <= b; dy++) {
        const onLine = k % 2 === 0 ? Math.abs(dy) <= half : Math.abs(Math.abs(dy) - s / 2) <= half;
        if (onLine) continue; // Notenlinie sagt nichts über den Kopf
        const w = Math.floor(a * Math.sqrt(1 - (dy / (b + 0.5)) ** 2)), o = (cy + dy) * width;
        for (let dx = -w; dx <= w; dx++, n++) if (data[o + cx + dx] < DARK) c++;
      }
      const score = n ? c / n : 0;
      if (score < 0.86) continue;
      // Breite auf Kopfhöhe: Balken laufen weiter, Hälse und Vorzeichen sind schmaler
      let min = Infinity, max = 0;
      for (const d of [-0.22, 0.22]) {
        const y = Math.round(cy + d * s);
        let l = cx, r = cx;
        while (l > cx - 2.6 * s && dark(img, l - 1, y)) l--;
        while (r < cx + 2.6 * s && dark(img, r + 1, y)) r++;
        const w = (r - l + 1) / s;
        min = Math.min(min, w); max = Math.max(max, w);
      }
      if (min < 0.85 || max > 2.6) continue;
      // Höhe links und rechts der Mitte: Balken sind flacher als Köpfe
      const tall = [-0.25, 0, 0.25].map((d) => {
        const x = Math.round(cx + d * s);
        let u = cy, v = cy;
        while (u > cy - s && dark(img, x, u - 1)) u--;
        while (v < cy + s && dark(img, x, v + 1)) v++;
        return (v - u + 1) / s;
      }).sort((p, q) => p - q)[1];
      if (tall < 0.8) continue;
      found.push({ x: cx, y: cy, k, score, clear: !onBeam(img, cx, cy, s) });
    }
  }
  found.sort((p, q) => q.score - p.score);
  // Der volle Fleck ist breiter als das Prüffenster: gleich gute Nachbarn zur Mitte zusammenfassen
  const out = [];
  for (const f of found) {
    const g = out.find((o) => Math.abs(o.x - f.x) < s && Math.abs(o.k - f.k) < 2);
    if (!g) out.push({ ...f, xs: [f.x] });
    else if (g.k === f.k && f.score >= g.score - 0.03) { g.xs.push(f.x); g.clear ||= f.clear; }
  }
  for (const o of out) { o.x = o.xs.reduce((p, q) => p + q, 0) / o.xs.length; delete o.xs; }
  return out;
}

/**
 * Gedruckte Hilfslinien einer Notenzeile: kurze, dünne Striche in Kopfbreite über und unter ihr, die an beiden
 * Enden über den Kopf hinausstehen, von der Zeile aus einer nach dem anderen.
 * @returns {number[]} je Strich sein Abstand von der äußeren Notenlinie, geteilt durch den gerechneten
 */
export function ledgerGaps(img, st) {
  const s = st.spacing, limit = 1.6 * (st.lineThickness || 1) + 1.5, end = Math.max(2, Math.round(0.2 * s)), out = [];
  /** Mitte der dünnen Linie um (x, y); null = keine oder etwas Dickeres */
  const thin = (x, y) => {
    if (!dark(img, x, y)) return null;
    let a = y, b = y;
    while (b - a < limit && dark(img, x, a - 1)) a--;
    while (b - a < limit && dark(img, x, b + 1)) b++;
    return b - a + 1 <= limit ? (a + b) / 2 : null;
  };
  const middle = (xs, y) => {
    const c = xs.map((x) => thin(x, y)).filter((v) => v !== null);
    return c.length >= 0.7 * xs.length ? c.reduce((p, q) => p + q, 0) / c.length : null;
  };
  for (const dir of [-1, 1]) {
    const edge = (x) => { const h = staffAt(st, x); return dir < 0 ? h.top : h.bottom; }, seen = [];
    for (let d = Math.floor(0.85 * s); d <= 1.4 * s; d++) for (let x = Math.ceil(st.x0); x <= st.x1; x++) {
      const y = Math.round(edge(x) + dir * d);
      if (!dark(img, x, y)) continue;
      const from = x;
      while (x - from < 3 * s && dark(img, x + 1, y)) x++;
      if (x - from + 1 < 1.3 * s || x - from + 1 > 2.7 * s) continue;
      const c = (from + x) / 2, left = Array.from({ length: end }, (_, i) => from + 1 + i), right = Array.from({ length: end }, (_, i) => x - 1 - i);
      const l = middle(left, y), r = middle(right, y);
      if (l === null || r === null || Math.abs(l - r) > 0.12 * s + 0.5 || seen.some((q) => Math.abs(q - c) < s)) continue;
      const ends = [...left, ...right], zero = middle(ends, Math.round(edge(c)));
      if (zero === null) continue;
      seen.push(c);
      let far = Math.abs((l + r) / 2 - zero);
      out.push(far / s);
      for (let n = 2; n <= 5; n++) {
        const want = Math.round(zero + (dir * far * n) / (n - 1));
        let hit = null;
        for (let q = 0; q <= 0.25 * s && hit === null; q++) for (const yy of [want + q, want - q]) if (ends.every((v) => dark(img, v, yy))) hit ??= middle(ends, yy);
        if (hit === null) break;
        far = Math.abs(hit - zero);
        out.push(far / s / n);
      }
    }
  }
  return out;
}

/**
 * Abstand der Hilfslinien im Verhältnis zu dem der Notenzeile: Mittel der größten Häufung. Buchstaben und
 * Striche anderer Zeichen streuen, die Hilfslinien einer Ausgabe nicht. Unter drei Strichen gilt 1.
 */
export function ledgerFactor(gaps) {
  let best = [];
  for (const a of gaps) { const near = gaps.filter((b) => Math.abs(b - a) <= 0.06); if (near.length > best.length) best = near; }
  return best.length < 3 ? 1 : best.reduce((p, q) => p + q, 0) / best.length;
}

const cache = new WeakMap();

/** Zwischenergebnisse je Bild merken (die App ruft nach jeder Korrektur neu auf). */
function remember(img, page, key, make) {
  let c = cache.get(img);
  if (!c || c.staves !== page.staves) { c = { staves: page.staves, values: new Map() }; cache.set(img, c); }
  if (!c.values.has(key)) c.values.set(key, make());
  return c.values.get(key);
}

/**
 * Alle gedruckten Köpfe der Seiten, je Notenzeile, und der Hilfslinien-Abstand der Ausgabe. Der Faktor
 * wird an den gedruckten Hilfslinien gemessen und gilt für das ganze Stück. An den Köpfen lässt er sich
 * nicht ablesen: Bei großen, schrägen Köpfen passt eine falsche Stufe mit falschem Abstand genauso gut.
 * @returns {{ledger:number, pages:Array<null|Array<Array<{x:number,y:number,k:number,score:number,clear:boolean}>>>}}
 */
export function readPrinted(images, pages) {
  const ledger = ledgerFactor(pages.flatMap((pg, i) => (images[i] ? remember(images[i], pg, 'gaps', () => pg.staves.flatMap((st) => ledgerGaps(images[i], st))) : [])));
  const heads = (img, pg) => pg.staves.map((st) => printedHeads(img, { ...st, ledger }, st.x0, st.x1));
  return { ledger, pages: pages.map((pg, i) => (images[i] ? remember(images[i], pg, `h${ledger}`, () => heads(images[i], pg)) : null)) };
}

/**
 * Gelesene Einsätze an gedruckten Kopfspalten ausrichten (beide von links nach rechts, dynamische
 * Programmierung). So hängt die waagerechte Lage nicht an geschätzten Abständen.
 * @param {Array<{onset:number, heads:Array<{staff:number,k:number,hollow:boolean}>}>} columns  gelesene Spalten
 * @param {Array<{staff:number,x:number,k:number,score:number}>} printed
 * @param {number[]} expectX  geschätzte Lage je Spalte (nur schwaches Gewicht)
 * @returns {{x:Array<number|null>, clusters:Array<{x:number, heads:Array}>}}
 */
export function alignColumns(columns, printed, expectX, s) {
  const clusters = [];
  for (const h of printed.slice().sort((a, b) => a.x - b.x)) {
    const c = clusters[clusters.length - 1];
    if (c && h.x - c.x0 < 1.0 * s) c.heads.push(h); else clusters.push({ x0: h.x, heads: [h] });
  }
  for (const c of clusters) { const xs = c.heads.map((h) => h.x).sort((a, b) => a - b); c.x = xs[xs.length >> 1]; }
  const N = columns.length, C = clusters.length;
  const lost = columns.map((c) => 0.7 * Math.min(2, c.heads.filter((h) => !h.hollow).length)); // Spalte ohne Druck
  const spare = clusters.map((c) => 0.35 * Math.min(2, c.heads.length)); // Druck ohne Spalte
  const gain = (i, j) => {
    const want = columns[i].heads, have = clusters[j].heads;
    let v = 0, hit = 0;
    for (const w of want) {
      if (have.some((h) => h.staff === w.staff && h.k === w.k)) { v += 1; hit++; }
      else if (have.some((h) => h.staff === w.staff && Math.abs(h.k - w.k) === 1)) v += 0.3;
      else if (!w.hollow) v -= 0.35;
    }
    v -= 0.25 * Math.max(0, have.length - hit);
    return v - 0.04 * Math.abs(clusters[j].x - expectX[i]) / s;
  };
  const dp = Array.from({ length: N + 1 }, () => new Float64Array(C + 1)), mv = Array.from({ length: N + 1 }, () => new Uint8Array(C + 1));
  for (let i = 0; i <= N; i++) for (let j = 0; j <= C; j++) {
    if (!i && !j) continue;
    let b = -Infinity, m = 0;
    if (i && j) { b = dp[i - 1][j - 1] + gain(i - 1, j - 1); m = 1; }
    if (i && dp[i - 1][j] - lost[i - 1] > b) { b = dp[i - 1][j] - lost[i - 1]; m = 2; }
    if (j && dp[i][j - 1] - spare[j - 1] > b) { b = dp[i][j - 1] - spare[j - 1]; m = 3; }
    dp[i][j] = b; mv[i][j] = m;
  }
  const x = columns.map(() => null);
  for (let i = N, j = C; i || j;) {
    if (mv[i][j] === 1) { x[--i] = clusters[--j].x; } else if (mv[i][j] === 2) i--; else j--;
  }
  return { x, clusters };
}

/**
 * Gegenprobe für alle gelegten Takte.
 *  - `unclaimed`: gedruckte Köpfe ohne gelesene Note
 *  - `accidentals`: Noten, deren Tonhöhe nicht zum gedruckten Vorzeichen passt; `doubt` 0..1,
 *    `printed` = −1/0/1 (B, Auflöser, Kreuz) oder null (keins)
 *  - `filled`: als Halbe oder Ganze gelesen, gedruckt ist ein gefüllter Kopf
 * @returns {Array<null|{unclaimed:Array<{staff:number,x:number,y:number}>, accidentals:Array<{id:string,doubt:number,printed:null|number}>, filled:string[]}>}
 */
export function inkCheck(xml, pages, images, placed) {
  return placed.map((pm) => {
    const img = pm.page ? images?.[pm.page - 1] : null;
    if (!img || !pm.printed) return null;
    const pg = pages[pm.page - 1], sys = pg.systems[pm.system], s = sys.spacing;
    const m = xml.measures[pm.measureIndex];
    const need = expectedAccidentals(m);
    const heads = pm.notes.filter((n) => !n.rest);
    const out = { unclaimed: [], accidentals: [], filled: [] };
    const sure = pm.printed.filter((h) => h.score >= 0.95 && h.clear); // ohne Kreuze und Balkenenden
    for (const h of sure) {
      if (!heads.some((n) => Math.abs(n.x - h.x) < (n.grace ? 2.2 : 1.7) * s && Math.abs(n.y - h.y) < 0.75 * s)) out.unclaimed.push(h);
    }
    // Steht die Vorzeichnung direkt vor der ersten Note, sieht sie wie ein Vorzeichen aus
    const first = Math.min(...heads.map((n) => n.x));
    const afterKey = (n) => n.x < first + s && (Math.abs(pm.box.x0 - sys.x0) < 2 * s || (m.changes?.key && m.index > 0));
    for (const n of heads) {
      if (n.grace || n.check !== 'ok') continue;
      if (['half', 'whole', 'breve'].includes(n.note.type) && sure.some((h) => h.score >= 0.98 && Math.abs(h.x - n.x) < 0.5 * s && Math.abs(h.y - n.y) < 0.3 * s)) out.filled.push(n.id);
      const e = need.get(n.id);
      if (Math.abs(n.note.alter) > 1) continue;
      const p = readAccidental(accidentalPatch(img, pg.staves[sys.staffIdx[n.staff]], n.x, n.y, heads));
      const own = p[n.note.alter === 1 ? 1 : n.note.alter === 0 ? 2 : 3];
      const doubt = 1 - (e === 'needed' ? own : p[0] + own);
      if (doubt < 0.5 || (e !== 'needed' && afterKey(n))) continue;
      const top = p.indexOf(Math.max(...p));
      out.accidentals.push({ id: n.id, doubt, printed: [null, 1, 0, -1][top] });
    }
    return out;
  });
}
