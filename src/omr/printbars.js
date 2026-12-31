/**
 * Leggio – Notenzeilen und Taktstriche nach den Linien der PDF richten.
 *
 * Die Bilderkennung (staffdetect.js) hält in Handschrift-Notensatz Hälse, Fähnchen und die Vorzeichnung mitunter für
 * Taktstriche. Eine PDF aus einem Notensatzprogramm zieht jeden Strich als Linie von genau der obersten bis zur
 * untersten Notenlinie; Hälse hören woanders auf. Läuft ohne DOM.
 */

import { measuresFromBarlines } from './staffdetect.js';
import { bySystem } from './printlayers.js';

/** Senkrechte Linien und schmale Rechtecke, die alle Zeilen des Systems überdecken: [{ x, stroke, width, ends, exact }]. */
function uprights(sys, staves, glyphs) {
  const s = sys.spacing, cols = [];
  for (const g of glyphs) {
    const line = g.type === 'line' && Math.abs(g.x1 - g.x) < 0.1 * s, bar = g.type === 'beam' && g.x1 - g.x < 0.9 * s;
    if (!line && !bar) continue;
    const x = (g.x + g.x1) / 2, y0 = line ? Math.min(g.y, g.y1) : g.y - g.h / 2, y1 = line ? Math.max(g.y, g.y1) : g.y + g.h / 2;
    const c = cols.find((o) => Math.abs(o.x - x) < 0.15 * s);
    const width = line ? g.stroke || 0 : g.x1 - g.x;
    if (c) { c.parts.push([y0, y1]); c.stroke = Math.max(c.stroke, g.stroke || 0); c.width = Math.max(c.width, width); } else cols.push({ x, parts: [[y0, y1]], stroke: g.stroke || 0, width });
  }
  const near = (a, b) => Math.abs(a - b) < 0.12 * s, edge = (y) => staves.some((st) => near(y, st.top) || near(y, st.bottom));
  return cols.filter((c) => staves.every((st) => c.parts.some(([a, b]) => a < st.top + 0.25 * s && b > st.bottom - 0.25 * s))).map((c) => {
    // In derselben Spalte kann über der Zeile noch ein Hals stehen. Ein Taktstrich reicht von Rand zu Rand einer Zeile, auch in
    // mehreren Stücken und bis in die nächste Zeile hinein (MuseScore zieht ihn von der obersten Linie zur obersten Linie darunter)
    const own = c.parts.filter(([a, b]) => edge(a) && edge(b));
    const exact = staves.every((st) => own.some(([a, b]) => a < st.top + 0.12 * s && b > st.bottom - 0.12 * s));
    return { x: c.x, stroke: c.stroke, width: c.width, ends: (exact ? own : c.parts).flat(), exact };
  });
}

/**
 * Notenzeilen auf die fünf Linien der PDF legen. Das Bild misst den Abstand über die ganze Seite und liegt bei dicken
 * Linien ein paar Prozent daneben; an der fünften Linie ist das schon ein halber Tonschritt.
 */
function stavesFromPrint(analysis, glyphs) {
  const flat = glyphs.filter((g) => g.type === 'line' && Math.abs(g.y1 - g.y) < 0.5);
  for (const st of analysis.staves) {
    const s = st.spacing, rows = [];
    for (const g of flat) {
      if (g.y < st.top - s || g.y > st.bottom + s || g.x1 < st.x0 || g.x > st.x1) continue;
      const row = rows.find((r) => Math.abs(r.y - g.y) < 0.1 * s), w = Math.min(g.x1, st.x1) - Math.max(g.x, st.x0);
      if (row) row.w += w; else rows.push({ y: g.y, w });
    }
    const lines = rows.filter((r) => r.w > 0.8 * (st.x1 - st.x0)).map((r) => r.y).sort((a, b) => a - b), gap = (lines[4] - lines[0]) / 4;
    if (lines.length !== 5 || lines.some((y, i) => Math.abs(y - lines[0] - i * gap) > 0.05 * s || Math.abs(y - st.top - i * s) > 0.35 * s)) continue;
    Object.assign(st, { lines, top: lines[0], bottom: lines[4], spacing: gap });
  }
  for (const sys of analysis.systems) {
    const own = sys.staffIdx.map((k) => analysis.staves[k]);
    Object.assign(sys, { top: Math.min(...own.map((q) => q.top)), bottom: Math.max(...own.map((q) => q.bottom)) });
  }
}

/** Übliche Strichstärke der Hälse einer Seite: senkrechte Linien, an deren Ende ein Kopf sitzt. */
function stemStroke(analysis, near) {
  const all = analysis.systems.flatMap((sys, i) => {
    const s = sys.spacing, heads = near[i].filter((g) => g.type === 'head');
    return near[i].filter((g) => g.type === 'line' && g.stroke && Math.abs(g.x1 - g.x) < 0.1 * s && Math.abs(g.y1 - g.y) > 1.5 * s
      && heads.some((h) => Math.min(Math.abs(h.x - g.x), Math.abs(h.x + h.w - g.x)) < 0.3 * s && Math.min(Math.abs(g.y - h.y), Math.abs(g.y1 - h.y)) < 0.5 * s)).map((g) => g.stroke);
  }).sort((a, b) => a - b);
  return all.length ? all[all.length >> 1] : Infinity;
}

/**
 * Taktstriche und Takte einer Seitenanalyse berichtigen: Was keine Linie der PDF ist, fällt weg, was fehlt, kommt dazu.
 * Stehen die Striche nicht als Linien in der PDF (Scan, anderes Programm), bleibt alles, wie es ist.
 * @param {{systems:Array, staves:Array}} analysis  analyzePage(...), wird geändert
 * @param {Array} glyphs  readPageGlyphs(...)
 * @returns {number} geänderte Systeme; `sys.exact` = Taktstriche dieser Zeile stehen sicher fest
 */
export function barsFromPrint(analysis, glyphs) {
  if (!glyphs.some((g) => g.type === 'head' || g.type === 'rest')) return 0;
  stavesFromPrint(analysis, glyphs);
  const near = bySystem(analysis, glyphs), thin = stemStroke(analysis, near);
  const drawn = analysis.systems.map((sys, i) => uprights(sys, sys.staffIdx.map((k) => analysis.staves[k]), near[i]));
  // Sibelius zieht Taktstriche dicker als Hälse; sind sie in dieser PDF gleich dick, entscheidet die Lage
  const strokes = drawn.flat().filter((l) => l.exact).map((l) => l.stroke).sort((a, b) => a - b), telling = strokes[strokes.length >> 1] > 1.1 * thin;
  const rows = analysis.systems.map((sys, i) => {
    const s = sys.spacing, marks = near[i], lines = drawn[i];
    const heads = glyphs.filter((g) => g.type === 'head' && g.y > sys.top - 4 * s && g.y < sys.bottom + 4 * s);
    const stems = marks.filter((g) => g.type === 'line' && Math.abs(g.x1 - g.x) < 0.1 * s && Math.abs(g.y1 - g.y) > 1.5 * s);
    // Ein Hals kann zufällig genau so lang sein wie die Notenzeile hoch ist; dann sitzt an einem Ende ein Kopf.
    // Steht ein Kopf dicht am Taktstrich, hat er daneben seinen eigenen Hals, näher als der Strich
    // Dicke Striche sind nie ein Hals: Ältere LilyPond-Ausgaben setzen „:||:“ aus zwei dicken ohne dünnen
    const isStem = (l) => l.width < 0.3 * s && l.stroke <= 1.1 * thin && (telling || heads.some((h) => {
      const side = (x) => Math.min(Math.abs(h.x - x), Math.abs(h.x + h.w - x));
      return side(l.x) < 0.2 * s && l.ends.some((y) => Math.abs(y - h.y) < 0.6 * s)
        && !stems.some((g) => Math.abs(g.x - l.x) > 0.02 * s && side(g.x) < side(l.x) && Math.min(Math.abs(g.y - h.y), Math.abs(g.y1 - h.y)) < 0.5 * s);
    }));
    const bars = lines.filter((l) => l.exact && !isStem(l)).sort((a, b) => a.x - b.x), end = bars.at(-1)?.x ?? -Infinity;
    // Hinter dem letzten Strich steht höchstens eine Ankündigung für die nächste Zeile
    const closed = Math.abs(end - sys.x1) < 1.2 * s || (end > sys.x0 + 2 * s && !marks.some((g) => MUSIC.has(g.type) && g.x > end));
    return { sys, marks, bars, end, closed };
  });
  // Der Schluss der meisten Zeilen muss passen, sonst sind die Linien in dieser PDF etwas anderes
  if (!rows.length || rows.filter((r) => r.closed).length < 0.6 * rows.length) return 0;
  let changed = 0;
  for (const { sys, marks, bars, end, closed } of rows) {
    if (!closed) continue;
    sys.exact = true;
    const s = sys.spacing, before = JSON.stringify(sys.measures);
    // Dünne Notenlinien verliert das Bild mitunter vor dem Zeilenende; der letzte Strich der PDF sagt, wo es ist
    if (end > sys.x1 + 1.2 * s) for (const o of [sys, ...sys.staffIdx.map((k) => analysis.staves[k])]) o.x1 = Math.max(o.x1, Math.round(end));
    // Doppelstriche und Wiederholungszeichen sind ein Strich; was das Bild über ihn weiß (Dicke, doppelt), bleibt
    const single = bars.filter((l) => l.x > sys.x0 + 2 * s).filter((l, i, list) => !list.slice(0, i).some((o) => Math.abs(o.x - l.x) < 1.5 * s));
    const found = (l) => sys.barlines.filter((b) => b.x > sys.x0 + s && Math.abs(b.x - l.x) < 0.6 * s).sort((a, b) => Math.abs(a.x - l.x) - Math.abs(b.x - l.x))[0];
    sys.barlines = [...sys.barlines.filter((b) => b.x <= sys.x0 + s), ...single.map((l) => found(l) || { x: Math.round(l.x), width: 0.15 * s })].sort((a, b) => a.x - b.x);
    sys.measures = measuresFromBarlines(sys);
    dropHead(sys, marks);
    // Vorzeichen und Schlüssel für die nächste Zeile hinter dem letzten Strich sind kein Takt
    if (sys.measures.length > 1 && sys.measures.at(-1).x0 >= Math.round(end) - 1.5 * s) sys.measures = sys.measures.slice(0, -1);
    if (JSON.stringify(sys.measures) !== before) changed++;
  }
  return changed;
}

/**
 * Was an den Taktstrichen steht: Wiederholungspunkte, Doppelstrich, Schlussstrich. Nur für Zeilen mit sicheren Strichen.
 * @param {Array} pages  Seitenanalysen nach barsFromPrint
 * @param {Array<Array>} glyphs  readPageGlyphs(...) je Seite
 * @returns {Array<{start:boolean, end:boolean, double:boolean, final:boolean}>} je gedrucktem Takt: Wiederholung beginnt, Wiederholung
 *   endet, Doppelstrich dahinter, Schlussstrich dahinter
 */
export function barSigns(pages, glyphs) {
  return pages.flatMap((page, pi) => {
    const near = bySystem(page, glyphs[pi] || []);
    return page.systems.flatMap((sys, si) => {
      const s = sys.spacing, staves = sys.staffIdx.map((k) => page.staves[k]), lines = uprights(sys, staves, near[si]).filter((l) => l.exact).sort((a, b) => a.x - b.x);
      const dots = near[si].filter((g) => g.type === 'dot').map((g) => ({ x: g.x + g.w / 2, y: g.y })), colons = [];
      for (const st of staves) for (const a of dots) for (const b of dots) {
        if (Math.abs(a.x - b.x) < 0.1 * s && Math.abs(b.y - a.y - s) < 0.2 * s && Math.abs((a.y + b.y) / 2 - (st.top + st.bottom) / 2) < 0.35 * s) colons.push(a.x);
      }
      // Die Punkte stehen neben dem Strich, an dem die Wiederholung endet (davor) oder beginnt (dahinter)
      const beside = colons.map((x) => ({ x, line: lines.filter((l) => Math.abs(l.x - x) < 1.8 * s).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0] })).filter((c) => c.line);
      return sys.measures.map((m) => {
        const last = lines.filter((l) => l.x > m.x1 - 1.2 * s && l.x < m.x1 + 1.5 * s);
        return {
          start: beside.some((c) => c.x > c.line.x && Math.abs(c.line.x - m.x0) < 2 * s), end: beside.some((c) => c.x < c.line.x && Math.abs(c.line.x - m.x1) < 2 * s),
          double: last.length > 1, final: last.length > 1 && last.at(-1).width > 0.3 * s && last.at(-1).width > 1.8 * last[0].width,
        };
      });
    });
  });
}

/** Zeichen, die einen Takt ausmachen, im Unterschied zu Schlüssel, Vorzeichnung und Taktart. */
const MUSIC = new Set(['head', 'rest', 'slash', 'cross', 'barrepeat', 'unknown']);
/** Schlüssel, Vorzeichnung und Taktart vor einem Wiederholungszeichen sind kein Takt, auch wenn dahinter ein Strich steht. */
function dropHead(sys, marks) {
  const [first, next] = sys.measures, s = sys.spacing;
  if (!next) return 0;
  const inside = marks.filter((g) => g.x > first.x0 - s && g.x < first.x1 - 0.3 * s && g.y > sys.top - 8 * s && g.y < sys.bottom + 8 * s);
  const head = inside.filter((g) => ['clef', 'accidental', 'time'].includes(g.type) && g.y > sys.top - 2 * s && g.y < sys.bottom + 2 * s);
  // Ein leerer Takt hätte hinter der Vorzeichnung noch Platz
  if (!head.length || inside.some((g) => MUSIC.has(g.type)) || first.x1 - Math.max(...head.map((g) => g.x + (g.w || 0))) > 3 * s) return 0;
  sys.measures = sys.measures.slice(1);
  return 1;
}

/**
 * Zeichnungen und Titelbilder zwischen exportierten Notenseiten: Schraffuren sehen im Bild wie kurze Notenzeilen aus.
 * Ihre „Takte“ gibt es im Druck nicht, und solange sie mitzählen, lässt sich keine Seite sicher abzählen.
 * Eine eingelegte gescannte Notenseite hat auch keine Zeichen, aber Taktstriche oder Zeilen in üblicher Breite; sie bleibt.
 * @param {Array<{systems:Array, staves:Array}>} analyses  analyzePage(...) je Seite, wird geändert
 * @param {Array<Array>} glyphs  readPageGlyphs(...) je Seite
 * @returns {number} Seiten, auf denen vermeintliche Notenzeilen wegfielen
 */
export function dropPictures(analyses, glyphs) {
  const wide = (st) => st.x1 - st.x0;
  const printed = analyses.filter((_, i) => glyphs[i]?.some((g) => g.type === 'head')).flatMap((a) => a.staves).map(wide).sort((a, b) => a - b);
  if (!printed.length) return 0;
  const usual = printed[printed.length >> 1];
  let dropped = 0;
  analyses.forEach((a, i) => {
    if (glyphs[i]?.length || !a.systems.length) return;
    if (a.systems.some((sys) => sys.barlines.length) || a.staves.some((st) => wide(st) > 0.5 * usual)) return;
    a.staves = []; a.systems = [];
    dropped++;
  });
  return dropped;
}
