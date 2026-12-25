/**
 * Leggio – Notenzeilen und Taktstriche nach den Linien der PDF richten.
 *
 * Die Bilderkennung (staffdetect.js) hält in Handschrift-Notensatz Hälse, Fähnchen und die Vorzeichnung mitunter für
 * Taktstriche. Eine PDF aus einem Notensatzprogramm zieht jeden Strich als Linie von genau der obersten bis zur
 * untersten Notenlinie; Hälse hören woanders auf. Läuft ohne DOM.
 */

import { measuresFromBarlines } from './staffdetect.js';
import { bySystem } from './printcheck.js';

/** Senkrechte Linien und schmale Rechtecke, die alle Zeilen des Systems überdecken: [{ x, ends, exact }]. */
function uprights(sys, staves, glyphs) {
  const s = sys.spacing, cols = [];
  for (const g of glyphs) {
    const line = g.type === 'line' && Math.abs(g.x1 - g.x) < 0.1 * s, bar = g.type === 'beam' && g.x1 - g.x < 0.9 * s;
    if (!line && !bar) continue;
    const x = (g.x + g.x1) / 2, y0 = line ? Math.min(g.y, g.y1) : g.y - g.h / 2, y1 = line ? Math.max(g.y, g.y1) : g.y + g.h / 2;
    const c = cols.find((o) => Math.abs(o.x - x) < 0.15 * s);
    if (c) c.parts.push([y0, y1]); else cols.push({ x, parts: [[y0, y1]] });
  }
  const near = (a, b) => Math.abs(a - b) < 0.25 * s;
  return cols.filter((c) => staves.every((st) => c.parts.some(([a, b]) => a < st.top + 0.25 * s && b > st.bottom - 0.25 * s)))
    .map((c) => ({ x: c.x, ends: c.parts.flat(), exact: c.parts.every(([a, b]) => staves.some((st) => near(a, st.top)) && staves.some((st) => near(b, st.bottom))) }));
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

/**
 * Taktstriche und Takte einer Seitenanalyse berichtigen: Was keine Linie der PDF ist, fällt weg, was fehlt, kommt dazu.
 * Stehen die Striche nicht als Linien in der PDF (Scan, anderes Programm), bleibt alles, wie es ist.
 * @param {{systems:Array, staves:Array}} analysis  analyzePage(...), wird geändert
 * @param {Array} glyphs  readPageGlyphs(...)
 * @returns {number} geänderte Systeme
 */
export function barsFromPrint(analysis, glyphs) {
  if (!glyphs.some((g) => g.type === 'head')) return 0;
  stavesFromPrint(analysis, glyphs);
  const near = bySystem(analysis, glyphs);
  const rows = analysis.systems.map((sys, i) => {
    const s = sys.spacing, lines = uprights(sys, sys.staffIdx.map((k) => analysis.staves[k]), near[i]);
    const drawn = (b) => lines.some((l) => Math.abs(l.x - b.x) < 0.6 * s);
    return { sys, lines, drawn, all: sys.barlines.filter((b) => b.x > sys.x0 + s) };
  });
  // Schlüssel und Vorzeichnung am Zeilenanfang täuschen am häufigsten Striche vor und sagen nichts über die Linien
  const bars = rows.flatMap((r) => r.all.filter((b) => b.x > r.sys.x0 + 9 * r.sys.spacing).map(r.drawn));
  if (!bars.length || bars.filter(Boolean).length < 0.6 * bars.length) return 0;
  let changed = 0;
  for (const { sys, lines, drawn, all } of rows) {
    const s = sys.spacing;
    const heads = glyphs.filter((g) => g.type === 'head' && g.y > sys.top - 4 * s && g.y < sys.bottom + 4 * s);
    // Ein Hals kann zufällig genau so lang sein wie die Notenzeile hoch ist; dann sitzt an einem Ende ein Kopf
    const isStem = (l) => heads.some((h) => Math.min(Math.abs(h.x - l.x), Math.abs(h.x + h.w - l.x)) < 0.2 * s && l.ends.some((y) => Math.abs(y - h.y) < 0.6 * s));
    // Dünne Notenlinien verliert das Bild mitunter vor dem Zeilenende; der letzte Strich der PDF sagt, wo es ist
    const end = Math.max(...lines.filter((l) => l.exact && !isStem(l)).map((l) => l.x)), short = end > sys.x1 + 1.2 * s;
    if (short) for (const o of [sys, ...sys.staffIdx.map((k) => analysis.staves[k])]) o.x1 = Math.max(o.x1, Math.round(end));
    // Der Schluss jeder Zeile muss passen, sonst sind die Linien hier etwas anderes
    if (!(Math.abs(end - sys.x1) < 1.2 * s)) continue;
    const kept = all.filter((b) => drawn(b) && !lines.filter((l) => Math.abs(l.x - b.x) < 0.6 * s).every(isStem));
    const fresh = lines.filter((l) => l.exact && l.x > sys.x0 + 2 * s && l.x < sys.x1 - 1.5 * s && !isStem(l) && !kept.some((b) => Math.abs(b.x - l.x) < 1.5 * s))
      .filter((l, i, list) => !list.slice(0, i).some((o) => Math.abs(o.x - l.x) < 1.5 * s));
    if (kept.length === all.length && !fresh.length && !short) continue;
    sys.barlines = [...sys.barlines.filter((b) => b.x <= sys.x0 + s), ...kept, ...fresh.map((l) => ({ x: Math.round(l.x), width: 0.15 * s }))].sort((a, b) => a.x - b.x);
    sys.measures = measuresFromBarlines(sys);
    changed++;
  }
  return changed;
}
