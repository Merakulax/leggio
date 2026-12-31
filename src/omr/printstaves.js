/**
 * Leggio – Notenzeilen und Systeme einer exportierten PDF aus ihren Linien, ohne das Seitenbild.
 *
 * Ein Notensatzprogramm zieht fünf Linien in gleichem Abstand und einen Strich am linken Rand durch alle Zeilen, die
 * zusammengehören. Beides steht in der PDF auf Bruchteile eines Pixels genau. Die Bilderkennung (staffdetect.js) muss es aus
 * Schwärzungen erschließen und hält dabei Tabulaturen für Notenzeilen, reißt Systeme auseinander oder verbindet sie.
 * Das Ergebnis hat dieselbe Form wie analyzePage; die Taktstriche setzt danach barsFromPrint. Läuft ohne DOM.
 */

const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];
const LONG = 45; // kürzere Striche sind Hilfslinien, Klammern oder Balken (Pixel der Seitenanalyse, rund drei Linienabstände)
const JOIN = 6; // so weit dürfen Teilstücke einer Linie auseinanderstehen; manche Programme ziehen sie Takt für Takt

/** Waagerechte Linien, aus ihren Teilstücken zusammengesetzt: [{ y, x0, x1 }], von oben nach unten. */
function longLines(marks) {
  const parts = [];
  for (const g of marks) {
    const w = Math.abs(g.x1 - g.x), level = Math.abs(g.y1 - g.y) < Math.max(0.3, 0.002 * w);
    if (level && (g.type === 'line' ? !g.dashed : g.type === 'beam' && g.h < 3.2 && g.h < 0.1 * w)) parts.push({ y: (g.y + g.y1) / 2, x0: Math.min(g.x, g.x1), x1: Math.max(g.x, g.x1) });
  }
  const rows = [];
  for (const p of parts.sort((a, b) => a.y - b.y)) { const r = rows.at(-1); if (r && p.y - r.y < 0.6) r.parts.push(p); else rows.push({ y: p.y, parts: [p] }); }
  return rows.flatMap((r) => {
    const out = [];
    for (const p of r.parts.sort((a, b) => a.x0 - b.x0)) { const l = out.at(-1); if (l && p.x0 - l.x1 < JOIN) l.x1 = Math.max(l.x1, p.x1); else out.push({ y: r.y, x0: p.x0, x1: p.x1 }); }
    return out.filter((l) => l.x1 - l.x0 > LONG);
  });
}

/** Folgen gleich langer Linien in gleichem Abstand; fünf sind eine Notenzeile, sechs oder vier eine Tabulatur. */
function stacks(lines) {
  const used = new Set(), out = [];
  const below = (l, d) => lines.find((o) => !used.has(o) && Math.abs(o.y - l.y - d) < 0.06 * d + 0.3 && Math.abs(o.x0 - l.x0) < 0.7 * d && Math.abs(o.x1 - l.x1) < 0.7 * d);
  for (const l of lines) {
    if (used.has(l)) continue;
    let best = [];
    for (const o of lines) {
      const d = o.y - l.y;
      if (d < 4 || used.has(o)) continue;
      if (d > 60) break;
      const run = [l];
      for (let next = below(l, d); next; next = below(next, d)) run.push(next);
      // Der engste Abstand gilt: Weiter auseinander ergeben auch die Ränder gleichmäßig verteilter Zeilen eine Folge
      if (run.length > 3) { best = run; break; }
    }
    if (best.length < 4) continue;
    best.forEach((o) => used.add(o));
    out.push(best);
  }
  return out.filter((run) => run.length === 5);
}

/**
 * @param {Array} marks  readPageGlyphs(...)
 * @returns {null|{width:number, height:number, staves:Array, systems:Array}} wie analyzePage, Systeme noch ohne Takte;
 *   null: keine Notenzeilen aus Linien (Scan, oder ein Programm zeichnet sie anders)
 */
export function pageFromPrint(marks, width, height) {
  const found = stacks(longLines(marks)).map((run) => {
    const top = run[0].y, bottom = run[4].y, x0 = Math.min(...run.map((l) => l.x0)), x1 = Math.max(...run.map((l) => l.x1));
    return { spacing: (bottom - top) / 4, curve: { x: [x0, x1], y: [top, top] }, x0, x1, top, bottom, lines: run.map((l) => l.y), lineThickness: 2 };
  });
  if (!found.length) return null;
  const s = median(found.map((st) => st.spacing)), uprights = verticals(marks, s);
  const linked = (a, b) => uprights.some((l) => Math.abs(l.x - a.x0) < 1.2 * s && Math.abs(l.x - b.x0) < 1.2 * s && l.top < a.bottom + 0.3 * s && l.bottom > b.top - 0.3 * s);
  // Kleine kurze Zeilen über dem System zeigen eine andere Fassung (Ossia) und sind kein eigenes Stück Musik
  const wide = median(found.map((st) => st.x1 - st.x0));
  const staves = found.filter((st) => !(st.spacing < 0.85 * s && st.x1 - st.x0 < 0.6 * wide && !found.some((o) => o !== st && (linked(o, st) || linked(st, o))))).sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const systems = [];
  staves.forEach((st, k) => {
    const open = systems.find((sys) => linked(staves[sys.staffIdx.at(-1)], st));
    if (open) open.staffIdx.push(k); else systems.push({ staffIdx: [k] });
  });
  for (const sys of systems) {
    const own = sys.staffIdx.map((k) => staves[k]);
    Object.assign(sys, { top: own[0].top, bottom: own.at(-1).bottom, spacing: median(own.map((o) => o.spacing)), x0: Math.min(...own.map((o) => o.x0)), x1: Math.max(...own.map((o) => o.x1)), barlines: [], measures: [], drawn: true });
  }
  return { width, height, staves, systems };
}

/** Senkrechte Striche, zusammengesetzt aus Stücken, die sich berühren: [{ x, top, bottom }]. */
function verticals(marks, s) {
  const cols = [];
  for (const g of marks) {
    const line = g.type === 'line' && Math.abs(g.x1 - g.x) < 0.1 * s, bar = g.type === 'beam' && g.x1 - g.x < 0.9 * s && g.h > 2 * (g.x1 - g.x);
    if (!line && !bar) continue;
    const top = line ? Math.min(g.y, g.y1) : (g.y + g.y1 - g.h) / 2, bottom = line ? Math.max(g.y, g.y1) : (g.y + g.y1 + g.h) / 2;
    if (bottom - top > 2 * s) cols.push({ x: (g.x + g.x1) / 2, top, bottom });
  }
  cols.sort((a, b) => a.x - b.x || a.top - b.top);
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length && cols[j].x - cols[i].x < 0.15 * s; j++) {
      if (cols[j].top > cols[i].bottom + 0.2 * s || cols[i].top > cols[j].bottom + 0.2 * s) continue;
      cols[i].top = Math.min(cols[i].top, cols[j].top); cols[i].bottom = Math.max(cols[i].bottom, cols[j].bottom); cols.splice(j--, 1); merged = true;
    }
  }
  return cols;
}
