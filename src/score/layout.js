/**
 * Leggio – Taktlage im Notenbild („Takt-Layout“).
 *
 * Wo steht Takt n auf welcher PDF-Seite? Ohne diese Antwort kann die Spielansicht weder den
 * aktuellen Takt markieren, noch „Hier bin ich“ genau treffen, noch beim Spielen mitscrollen oder
 * die Takte für breite Bildschirme neu umbrechen. Das Layout entsteht entweder beim Einlesen
 * (Taktkästen mit allen Korrekturen von Hand) oder in der Spielansicht aus PDF + MusicXML
 * (Notenlinien/Taktstriche finden, dann Takte zuordnen – dieselben Funktionen wie beim Einlesen).
 *
 * Alle Koordinaten sind Seitenanteile 0..1 (x relativ zur Seitenbreite, y zur Seitenhöhe), damit
 * sie bei jedem Zoom und jeder Ansicht gelten. Läuft ohne DOM (testbar in Node).
 *
 * @typedef {{page:number, top:number, bottom:number, x0:number, x1:number, spacing:number,
 *   bandTop:number, bandBottom:number, headerX1:number, staves:Array<{top:number,bottom:number}>}} LayoutSystem
 *   spacing = Linienabstand (Anteil der Seitenhöhe); band = Bereich inkl. Hilfslinien/Dynamik,
 *   der beim Ausschneiden mitgenommen wird; headerX1 = Ende von Schlüssel + Tonart am Systemanfang.
 * @typedef {{system:number, x0:number, x1:number}|null} LayoutMeasure   je Taktindex der Partitur
 * @typedef {{version:1, source:string, scoreKey:string, measureCount:number, pages:number,
 *   bars?:number, exact?:boolean, systems:LayoutSystem[], measures:LayoutMeasure[], log?:string[], spots?:BeatSpots}} MeasureLayout
 *   bars = Stand der Taktstrich-Suche (BARS_VERSION), exact = in jeder Zeile gleich viele Kästen wie Takte
 * @typedef {{version:number, bars:Array<Array<[number, number]>|null>}} BeatSpots
 *   je Takt [Schlag, x] der Einsätze im Druck (omr/beatspots.js), beides aufsteigend
 */

import { tr } from '../i18n.js';

export const LAYOUT_VERSION = 1;
/** Erhöhen, wenn sich die Taktstrich-Suche ändert: Ältere Layouts sucht die Spielansicht dann einmal neu. */
export const BARS_VERSION = 2;
export const SPOTS_VERSION = 2; // 2: Köpfe aus den Zeichen der PDF

const r5 = (v) => Math.round(v * 1e5) / 1e5;

/** Breite von Schlüssel + Tonart (+ Taktart) in Linienabständen – wie beim Einlesen geschätzt. */
export function headerSpaces(keyFifths = 0, withTime = false) {
  return 3.6 + Math.abs(keyFifths || 0) * 1.05 + (withTime ? 2.6 : 0) + 0.8;
}

/**
 * Aus den Analyse-Seiten (Pixel, Ergebnis von analyzePage) und der Taktzuordnung
 * (assignMeasures) das Layout in Seitenanteilen bauen.
 * @param {Array<{width:number,height:number,staves:Array,systems:Array}>} pages
 * @param {{boxes:Array}} assignment
 * @param {{measures:Array<{keyFifths?:number}>}} extracted  Ergebnis von extractNotes
 * @param {{source?:string, scoreKey?:string, log?:string[]}} [meta]
 * @returns {MeasureLayout}
 */
export function buildMeasureLayout(pages, assignment, extracted, meta = {}) {
  const systems = [];
  const sysIndex = new Map(); // "page:system" → index
  pages.forEach((pg, pi) => {
    const W = pg.width, H = pg.height;
    const list = pg.systems || [];
    list.forEach((sys, si) => {
      const staves = (sys.staffIdx || []).map((k) => pg.staves[k]).filter(Boolean);
      const sp = sys.spacing || staves[0]?.spacing || 10;
      // Band: großzügig Platz für Hilfslinien, Fingersätze und Dynamik – aber nicht ins Nachbarsystem
      const prev = list[si - 1], next = list[si + 1];
      let top = sys.top - 6 * sp, bottom = sys.bottom + 6 * sp;
      if (prev) top = Math.max(top, (prev.bottom + sys.top) / 2);
      if (next) bottom = Math.min(bottom, (sys.bottom + next.top) / 2);
      top = Math.max(0, top); bottom = Math.min(H, bottom);
      sysIndex.set(`${pi + 1}:${si}`, systems.length);
      systems.push({
        page: pi + 1,
        top: r5(sys.top / H), bottom: r5(sys.bottom / H),
        x0: r5(sys.x0 / W), x1: r5(sys.x1 / W),
        spacing: r5(sp / H), spacingX: r5(sp / W),
        bandTop: r5(top / H), bandBottom: r5(bottom / H),
        headerX1: r5(sys.x0 / W), // wird unten aus der Tonart des ersten Takts gesetzt
        staves: staves.map((s) => ({ top: r5(s.top / H), bottom: r5(s.bottom / H) })),
      });
    });
  });
  const measures = (assignment?.boxes || []).map((b) => {
    if (!b) return null;
    const k = sysIndex.get(`${b.page}:${b.system}`);
    if (k == null) return null;
    const W = pages[b.page - 1].width;
    return { system: k, x0: r5(b.x0 / W), x1: r5(b.x1 / W) };
  });
  // Kopf (Schlüssel + Tonart) je System aus dem ersten Takt darin
  const firstOf = new Map();
  measures.forEach((m, mi) => { if (m && !firstOf.has(m.system)) firstOf.set(m.system, mi); });
  systems.forEach((s, k) => {
    const mi = firstOf.get(k);
    const fifths = mi != null ? extracted?.measures?.[mi]?.keyFifths || 0 : 0;
    s.headerX1 = r5(Math.min(s.x1, s.x0 + headerSpaces(fifths, false) * s.spacingX));
  });
  return {
    version: LAYOUT_VERSION,
    bars: BARS_VERSION,
    exact: !!assignment?.exact,
    source: meta.source || 'berechnet',
    scoreKey: meta.scoreKey || '',
    measureCount: measures.length,
    pages: pages.length,
    systems,
    measures,
    log: meta.log || assignment?.log || [],
  };
}

/** Grobe Plausibilität (z. B. nach dem Laden aus dem Speicher). */
export function validLayout(layout, { measureCount, pageCount } = {}) {
  if (!layout || layout.version !== LAYOUT_VERSION || !Array.isArray(layout.systems) || !Array.isArray(layout.measures)) return false;
  if (measureCount != null && layout.measures.length !== measureCount) return false;
  if (pageCount != null && layout.pages !== pageCount) return false;
  const S = layout.systems.length, P = layout.pages;
  // aus dem Speicher geladen: kaputte Verweise nicht erst beim Zeichnen bemerken
  for (const s of layout.systems) {
    if (!s || !Number.isInteger(s.page) || s.page < 1 || (Number.isInteger(P) && s.page > P)) return false;
    if (![s.top, s.bottom, s.x0, s.x1, s.bandTop, s.bandBottom, s.spacing].every(Number.isFinite)) return false;
  }
  for (const m of layout.measures) {
    if (m == null) continue;
    if (!Number.isInteger(m.system) || m.system < 0 || m.system >= S) return false;
    if (!Number.isFinite(m.x0) || !Number.isFinite(m.x1) || m.x1 <= m.x0) return false;
  }
  return layout.measures.some(Boolean);
}

/**
 * Gespeichertes Layout aussuchen: das vom Einlesen (`own`) geht vor, außer die Spielansicht hat es schon neu gesucht (`cached`).
 * Von Hand gerichtete Kästen (`edited`) bleiben immer.
 * @returns {{layout:MeasureLayout|null, stale:boolean}}  stale = mit älterer Taktstrich-Suche entstanden, einmal neu suchen
 */
export function pickLayout(own, cached, edited = false) {
  if (own && edited) return { layout: own, stale: false };
  const layout = own && cached?.bars === BARS_VERSION && own.bars !== BARS_VERSION ? cached : own || cached || null;
  // Ohne den Stand vom Einlesen ist nicht zu erkennen, ob jemand Kästen gerichtet hat
  return { layout, stale: !!layout && layout.bars !== BARS_VERSION && (!!own || layout.source === 'berechnet') };
}

/** Wie viele Takte liegen im Bild? (Anteil 0..1) */
export function layoutCoverage(layout) {
  if (!layout?.measures?.length) return 0;
  return layout.measures.filter(Boolean).length / layout.measures.length;
}

/** Rechteck eines Takts (Seitenanteile) oder null. */
export function measureRect(layout, mi) {
  const m = layout?.measures?.[mi];
  if (!m) return null;
  const s = layout.systems[m.system];
  return { page: s.page, x0: m.x0, x1: m.x1, top: s.top, bottom: s.bottom, bandTop: s.bandTop, bandBottom: s.bandBottom, system: m.system, spacing: s.spacing };
}

/** Aus dem Speicher oder vom Laptop: nur benutzen, was zu diesem Layout passt. */
export function validSpots(layout) {
  const s = layout?.spots;
  return !!s && s.version === SPOTS_VERSION && Array.isArray(s.bars) && s.bars.length === layout.measures.length
    && s.bars.every((b) => b === null || (Array.isArray(b) && b.length > 0 && b.every((p, i) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && (!i || (p[0] > b[i - 1][0] && p[1] > b[i - 1][1])))));
}

/** Wo die Musik eines Takts beginnt: am Anfang eines Systems erst hinter Schlüssel und Vorzeichen. */
const musicStart = (sys, m) => (Math.abs(m.x0 - sys.x0) < 2 * sys.spacingX ? Math.min(m.x1, sys.headerX1) : m.x0);

/**
 * x (Seitenanteil) eines Schlags im Takt: zwischen den gedruckten Einsätzen gleichmäßig, ohne sie über den ganzen Takt.
 * @param {MeasureLayout} layout  mit geprüften `spots` (validSpots) oder ohne
 * @param {number} beats  Länge des Takts
 */
export function beatX(layout, mi, beat, beats) {
  const m = layout.measures[mi], start = musicStart(layout.systems[m.system], m), spots = layout.spots?.bars[mi] || [];
  const points = [...spots.filter(([b]) => b < beats), [beats, m.x1]];
  if (points[0][0] > 0) points.unshift([0, Math.min(start, points[0][1])]);
  if (beat <= points[0][0]) return points[0][1];
  const i = points.findIndex(([b]) => b >= beat);
  if (i < 0) return m.x1;
  const [b0, x0] = points[i - 1], [b1, x1] = points[i];
  return x0 + ((beat - b0) / (b1 - b0)) * (x1 - x0);
}

/** Der Schlag aus `list`, der am nächsten bei `x` liegt; `at` sagt zu jedem Schlag die Lage. */
export function nearestBeat(list, x, at) {
  let best = null, gap = Infinity;
  for (const beat of list) { const d = Math.abs(at(beat) - x); if (d < gap) { best = beat; gap = d; } }
  return best;
}

/** Taktindizes je System (in Lesereihenfolge). */
export function measuresBySystem(layout) {
  const out = layout.systems.map(() => []);
  layout.measures.forEach((m, mi) => { if (m) out[m.system].push(mi); });
  return out;
}

/**
 * Welcher Takt liegt unter dem Punkt (page, x, y)? Erst das System, dessen Band y enthält (sonst das
 * nächstgelegene auf der Seite), dann der Takt, dessen Kasten x enthält (sonst der nächste).
 * @returns {{measureIndex:number, frac:number, system:number, exact:boolean, dist:number}|null}
 *   frac = Lage im Takt 0..1 (nach dem Kopf, falls der Takt ein System beginnt)
 */
export function hitMeasure(layout, page, x, y) {
  if (!layout) return null;
  let best = null;
  layout.systems.forEach((s, k) => {
    if (s.page !== page) return;
    const d = y < s.bandTop ? s.bandTop - y : y > s.bandBottom ? y - s.bandBottom : 0;
    if (!best || d < best.d) best = { k, d };
  });
  if (!best || best.d > 0.08) return null;
  const sys = layout.systems[best.k];
  let hit = null;
  layout.measures.forEach((m, mi) => {
    if (!m || m.system !== best.k) return;
    const d = x < m.x0 ? m.x0 - x : x > m.x1 ? x - m.x1 : 0;
    // bei Gleichstand (Punkt genau auf dem Strich) den rechten Takt nehmen
    if (!hit || d < hit.d || (d === 0 && hit.d === 0 && x >= m.x0)) hit = { mi, d, m };
  });
  if (!hit) return null;
  const startX = musicStart(sys, hit.m);
  const frac = Math.max(0, Math.min(1, (x - startX) / Math.max(1e-6, hit.m.x1 - startX)));
  return { measureIndex: hit.mi, frac, system: best.k, exact: best.d === 0 && hit.d === 0, dist: best.d + hit.d };
}

/** Seitenzuordnung aus dem Layout: erster Takt jeder Seite (Seiten ohne Takte erben den nächsten). */
export function pageMapFromLayout(layout, pageCount) {
  const M = layout.measures.length;
  const firsts = new Array(pageCount).fill(-1);
  layout.measures.forEach((m, mi) => {
    if (!m) return;
    const p = layout.systems[m.system].page;
    if (p >= 1 && p <= pageCount && firsts[p - 1] < 0) firsts[p - 1] = mi;
  });
  const out = [];
  let next = M;
  for (let p = pageCount; p >= 1; p--) {
    if (firsts[p - 1] >= 0) next = firsts[p - 1];
    out.unshift({ page: p, firstMeasureIndex: next });
  }
  // monoton halten (falls die Zuordnung irgendwo zurückspringt)
  for (let i = 1; i < out.length; i++) if (out[i].firstMeasureIndex < out[i - 1].firstMeasureIndex) out[i].firstMeasureIndex = out[i - 1].firstMeasureIndex;
  return out;
}

const WIDEN = 1.08;    // so viel breiter als hoch darf eine Zeile höchstens gezogen werden, das fällt an den Köpfen nicht auf
const FILL = 1.3;      // bis hierhin wird eine zu kurze Zeile auf volle Breite gebracht, sonst bleibt sie kurz
const MAX_BARS = 24;   // Takte je Zeile

/**
 * Zeilenumbruch wie im Notensatz: Statt jede Zeile vollzustopfen, wird das ganze Stück betrachtet. Gesucht ist die
 * Aufteilung, bei der die Zeilen möglichst gleich viele Takte haben und fast von selbst die volle Breite füllen.
 * Dafür darf die Notengröße insgesamt um höchstens 15 % vom gewählten Zoom abweichen, den Rest gleicht jede Zeile für sich aus.
 * @param {number} n  Zahl der Takte
 * @param {(from:number, to:number)=>number} widthOf  Breite der Zeile im gewählten Maßstab
 * @param {number} full  verfügbare Breite
 * @returns {Array<{from:number, to:number, scale:number, stretch:number|null}>}  stretch null: kurze letzte Zeile, bleibt links stehen
 */
export function breakRows(n, widthOf, full) {
  // Breiten nur so weit, wie sie bei der kleinsten Notengröße noch in Frage kommen
  const widths = Array.from({ length: n }, (_, i) => {
    const list = [];
    for (let j = i + 1; j <= n && j - i <= MAX_BARS; j++) { const w = widthOf(i, j); if (list.length && w > full * 1.4) break; list.push(w); }
    return list;
  });
  const most = Math.max(...widths.map((l) => l.length));
  let best = null;
  for (let g = 0.85; g < 1.16; g += 0.05) for (let want = 1; want <= most; want++) {
    const cost = new Float64Array(n + 1).fill(Infinity), prev = new Int32Array(n + 1);
    cost[0] = 0;
    for (let i = 0; i < n; i++) {
      if (cost[i] === Infinity) continue;
      for (let c = 1; c <= widths[i].length; c++) {
        const t = Math.log(full / (widths[i][c - 1] * g)), last = i + c === n;
        if (c > 1 && t < -0.2) break;
        const fit = last && t > 0 ? (c === 1 && n > 1 ? 1 : 0) : (t / 0.1) ** 2 + (t > Math.log(FILL) ? 20 : 0);
        const uneven = last && c < want ? 0 : 0.8 * Math.abs(c - want);
        const all = cost[i] + fit + uneven;
        if (all < cost[i + c]) { cost[i + c] = all; prev[i + c] = i; }
      }
    }
    const total = cost[n] + (Math.log(g) / 0.12) ** 2 * (n / want) * 0.3;
    if (!best || total < best.total) best = { total, g, prev };
  }
  const rows = [];
  for (let to = n; to > 0; to = best.prev[to]) rows.unshift({ from: best.prev[to], to });
  return rows.map(({ from, to }) => {
    const t = full / (widths[from][to - from - 1] * best.g);
    if (t > (to === n ? 1.15 : FILL)) return { from, to, scale: best.g, stretch: null };
    const stretch = Math.max(1 / WIDEN, Math.min(WIDEN, Math.sqrt(t)));
    return { from, to, scale: (best.g * t) / stretch, stretch };
  });
}

/**
 * Takte zu Zeilen umbrechen (Ansicht „Zeilen“): so viele Takte, wie in `rowWidth` passen.
 * Eine Zeile, die mitten in einem System beginnt, bekommt dessen Kopf (Schlüssel + Tonart) vorangestellt; galt
 * dort schon ein anderer Schlüssel, die passenden Köpfe aus anderen Zeilen (`swap`). Rutscht ein alter Zeilenanfang
 * mitten in eine Zeile, fällt sein Kopf weg. Das zweite braucht `cut` (rowcut.js), ohne bleibt er stehen.
 * Breiten in Seitenbreiten-Anteilen × pageWidthPx.
 * @param {MeasureLayout} layout
 * @param {(page:number)=>{w:number,h:number}} pageSize  CSS-Größe der Seite im gewählten Maßstab
 * @param {number} rowWidth  verfügbare Breite (px)
 * @param {import('./rowcut.js').RowCut|null} [cut]
 * @returns {Array<{cells:Array<{kind:'header'|'pad'|'measure', mi?:number, system:number, page:number,
 *   sx0:number, sx1:number, sy0:number, sy1:number, w:number, h:number, x:number, y:number, swap?:Array<[number,number]>, move?:Array, gaps?:Array<{at:number,add:number}>}>,
 *   width:number, height:number, ascent:number, firstMeasureIndex:number, pad:number, scale:number, stretch:number}>}
 *   scale = Notengröße gegenüber pageSize, stretch = zusätzlich in der Breite;
 *   pad = leere Notenlinien vor dem ersten Takt, damit ein hereinkommender Bogen Platz hat
 */
export function flowRows(layout, pageSize, rowWidth, cut = null) {
  const order = [];
  layout.measures.forEach((m, mi) => { if (m) order.push(mi); });
  if (!order.length) return [];
  const bySys = measuresBySystem(layout);
  const cellFor = (k, kind, sysIdx, sx0, sx1, mi) => {
    const s = layout.systems[sysIdx];
    const { w: pw, h: ph } = pageSize(s.page);
    // Kopf nur knapp um die Notenlinien ausschneiden: darüber stünde die Taktnummer des Systemanfangs
    const band = cut?.bands[sysIdx] || { top: s.bandTop, bottom: s.bandBottom };
    const over = (cut ? 1.9 : 1.5) * s.spacing; // mit Schnitt ist die Taktnummer bekannt und wird gelöscht
    const sy0 = kind === 'measure' ? band.top : Math.max(band.top, s.top - over);
    const sy1 = kind === 'measure' ? band.bottom : Math.min(band.bottom, s.bottom + over);
    return { kind, mi, system: sysIdx, page: s.page, sx0, sx1, sy0, sy1,
      w: Math.max(1, (sx1 - sx0) * pw * k), h: Math.max(1, Math.round((sy1 - sy0) * ph * k)),
      asc: (s.top - sy0) * ph * k, x: 0, y: 0 };
  };
  /** Eine Zeile aus den Takten order[from..to-1] im Maßstab k */
  const build = (from, to, k) => {
    const row = { cells: [], width: 0, height: 0, ascent: 0, firstMeasureIndex: order[from], pad: 0, scale: k, stretch: 1 };
    for (let i = from; i < to; i++) {
      const mi = order[i], m = layout.measures[mi], s = layout.systems[m.system], head = cut?.heads[m.system];
      const cellOf = (kind, x0, x1, n) => cellFor(k, kind, m.system, x0, x1, n);
      const firstInSystem = head ? bySys[m.system][0] === mi : Math.abs(m.x0 - s.x0) < 2 * s.spacingX;
      if (i > from) {
        // Taktkästen können vor oder hinter dem Kopf der Zeile beginnen
        const drop = head && firstInSystem && !head.keep && head.x1 < m.x1;
        const cell = cellOf('measure', drop ? head.x1 : head && firstInSystem ? Math.min(m.x0, head.keep ? s.x0 : head.x1) : m.x0, m.x1, mi);
        if (drop && head.move) cell.move = head.move;
        row.cells.push(cell);
      } else if (firstInSystem) row.cells.push(cellOf('measure', head ? Math.min(m.x0, s.x0) : m.x0, m.x1, mi));
      else {
        const h = cellOf('header', s.x0, head ? head.x1 : s.headerX1), x0 = cut?.starts[mi] ?? m.x0;
        if (cut?.from[mi]) h.swap = cut.from[mi];
        row.cells.push(h);
        const lack = cut && cut.lead[mi] != null ? 2.2 * s.spacingX - cut.lead[mi] : 0;
        if (lack > 0) {
          const pad = cellOf('pad', x0, x0 + 0.06 * s.spacingX);
          row.pad = pad.w = lack * pageSize(s.page).w * k;
          row.cells.push(pad);
        }
        const cell = cellOf('measure', x0, m.x1, mi), whole = (cut?.words[mi] || []).filter((w) => w[0] < x0 && w[0] + w[2] >= 2 * m.x0);
        if (whole.length) cell.move = whole.map(([a, top, b, bottom]) => ({ x0: a, x1: b, y0: top, y1: bottom }));
        row.cells.push(cell);
      }
    }
    row.cells.forEach((c, i) => {
      if (c.kind !== 'measure') return;
      const next = row.cells[i + 1], s = layout.systems[c.system], w = pageSize(c.page).w * k;
      let extra = 0;
      // Letzter Takt einer Zeile: rechten Taktstrich mitnehmen (der Kasten endet genau auf ihm)
      if (!next) extra = Math.min(s.x1 + 0.5 * s.spacingX, c.sx1 + 0.4 * s.spacingX) - c.sx1;
      // Stoßen zwei alte Systeme aneinander, fehlt dem Taktstrich dazwischen sonst die rechte Hälfte
      else if (cut && next.system !== c.system && !cut.heads[next.system]?.keep) extra = Math.max(1 / w, 0.1 * s.spacingX);
      // Doppelstrich und dicker Strich gehören ganz dazu
      if (cut?.ends[c.mi] && (!next || next.system !== c.system)) extra = Math.max(extra, cut.ends[c.mi] - c.sx1);
      if (extra > 0) { c.sx1 += extra; c.w += extra * w; }
    });
    row.width = row.cells.reduce((a, c) => a + c.w, 0);
    return row;
  };
  const rows = breakRows(order.length, (i, j) => build(i, j, 1).width, rowWidth).map(({ from, to, scale, stretch }) => {
    const r = build(from, to, scale);
    // Ganze Pixel, und volle Zeilen enden alle an derselben Stelle
    const f = stretch === null ? 1 : rowWidth / r.width;
    let x = 0;
    for (const c of r.cells) { c.x = Math.round(x); x += c.w * f; c.w = Math.max(1, Math.round(x) - c.x); }
    r.stretch = f; r.pad = Math.round(r.pad * f); r.width = Math.round(x);
    return r;
  });
  // Vertikal: alle Zellen einer Zeile an der obersten Notenlinie ausrichten. Stehen die Notenzeilen der alten
  // Systeme verschieden weit auseinander, werden die engeren gestreckt, damit die Linien durchlaufen
  for (const r of rows) {
    const systems = [...new Set(r.cells.map((c) => c.system))];
    const staves = layout.systems[systems[0]].staves.length;
    // Der Kopf hat zwischen den Notenzeilen nichts, da passt immer die Mitte
    const splits = (c) => (c.kind === 'measure' ? cut.splits[c.mi] : layout.systems[c.system].staves.slice(1).map((st, i) => (layout.systems[c.system].staves[i].bottom + st.top) / 2));
    if (cut && systems.length > 1 && systems.every((k) => layout.systems[k].staves.length === staves)) {
      const gap = (k, i) => (layout.systems[k].staves[i + 1].top - layout.systems[k].staves[i].top) * pageSize(layout.systems[k].page).h * r.scale;
      const plan = r.cells.map((c) => {
        const more = layout.systems[c.system].staves.slice(1).map((_, i) => Math.max(...systems.map((k) => gap(k, i))) - gap(c.system, i)), at = splits(c);
        return more.every((v) => v <= 0.3) ? [] : at.length === more.length ? more.map((add, i) => ({ at: at[i], add })).filter((v) => v.add > 0.3) : null;
      });
      if (plan.every(Boolean)) r.cells.forEach((c, i) => { if (plan[i].length) { c.gaps = plan[i]; c.h += plan[i].reduce((a, v) => a + v.add, 0); } });
    }
    r.ascent = Math.max(...r.cells.map((c) => c.asc));
    const descent = Math.max(...r.cells.map((c) => c.h - c.asc));
    r.height = Math.ceil(r.ascent + descent);
    for (const c of r.cells) c.y = Math.round(r.ascent - c.asc);
  }
  return rows;
}

/** Seitenanteil y → Höhe in der Zeile (px); `gaps` einer Zelle = eingefügte Stücke zwischen den Notenzeilen. */
export function cellY(c, v) {
  const add = (c.gaps || []).reduce((a, g) => a + (v > g.at ? g.add : 0), 0), all = (c.gaps || []).reduce((a, g) => a + g.add, 0);
  return c.y + ((v - c.sy0) / (c.sy1 - c.sy0)) * (c.h - all) + add;
}
/** Umkehrung von cellY. */
export function cellV(c, y) {
  const k = (c.h - (c.gaps || []).reduce((a, g) => a + g.add, 0)) / (c.sy1 - c.sy0);
  let rest = y - c.y;
  for (const g of c.gaps || []) {
    const at = (g.at - c.sy0) * k;
    const before = (c.gaps || []).filter((o) => o.at < g.at).reduce((a, o) => a + o.add, 0);
    if (y - c.y > at + before) rest -= Math.min(g.add, y - c.y - at - before);
  }
  return c.sy0 + rest / k;
}

/** Kurzer Text für Fehlersuche/Statuszeile. */
export function describeLayout(layout) {
  if (!layout) return tr('kein Takt-Layout');
  const found = layout.measures.filter(Boolean).length;
  return tr`${found}/${layout.measures.length} Takte im Bild, ${layout.systems.length} Systeme (${layout.source})`;
}

/**
 * Die eine Lesefunktion nach außen: flache Liste der Taktkästen (Seitenanteile).
 * Andere Module sollen das Layout nur hierüber (oder über die Funktionen oben) lesen, damit sich das
 * Speicherformat ändern kann, ohne dass die Ansichten angepasst werden müssen.
 * @returns {Array<{measureIndex:number, page:number, x0:number, x1:number, top:number, bottom:number}>}
 */
export function measureBoxes(layout) {
  if (!layout?.measures) return [];
  const out = [];
  layout.measures.forEach((m, mi) => {
    if (!m) return;
    const s = layout.systems[m.system];
    out.push({ measureIndex: mi, page: s.page, x0: m.x0, x1: m.x1, top: s.top, bottom: s.bottom });
  });
  return out;
}
