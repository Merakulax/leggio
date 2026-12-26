/**
 * Leggio – Halte- und Bindebögen in der Ansicht „Zeilen“.
 *
 * Ein Bogen über einen Taktstrich wird beim Umbrechen zerschnitten oder steht, wo früher eine Zeile endete, in zwei
 * Hälften da. In PDFs aus Notensatzprogrammen ist jeder Bogen eine eigene Form: Die Seite wird dann ohne diese Bögen
 * gezeichnet und jede neue Zeile bekommt sie passend zurück: im Ganzen, zu einem verbunden oder als zwei
 * auslaufende Hälften. Ebenso Bögen, durch die in ihrem Takt die Stelle läuft, an der gestreckt wird (`cut.splits`). Scans haben keine solchen Formen, dort bleibt das Bild, wie es ist. Läuft ohne DOM.
 *
 * @typedef {{ops:number[], paths:Array<{path:Array<number[]>, stroke:number}>, x:number, y:number, x1:number, y1:number, h:number, up:boolean,
 *   sys:number, staff:number, kind:'over'|'out'|'in', into:number[], seam:number, sp:number}} Bow
 *   over = ganz im selben System, out = läuft am Zeilenende aus, in = kommt am Zeilenanfang herein;
 *   into = Takte, in die er von links hineinreicht; seam = seine Notenzeile, wenn die Naht aus `cut.splits` durch ihn läuft, sonst -1
 */

import { cellY, measuresBySystem } from './layout.js';

/** Systeme einer Seite in Pixeln: Map Systemindex → { top, bottom, bandTop, bandBottom, x0, x1, sp, staves }. */
export function sheetOf(layout, num, W, H) {
  const out = new Map();
  layout.systems.forEach((s, k) => {
    if (s.page !== num) return;
    out.set(k, { top: s.top * H, bottom: s.bottom * H, bandTop: s.bandTop * H, bandBottom: s.bandBottom * H, x0: s.x0 * W, x1: s.x1 * W, sp: s.spacing * H,
      staves: (s.staves?.length ? s.staves : [s]).map((t) => ({ top: t.top * H, bottom: t.bottom * H })) });
  });
  return out;
}

/** Zeichen der PDF (pdfglyphs.js) in einen anderen Maßstab umrechnen. */
export const scaleMarks = (marks, f) => marks.map((g) => {
  const o = { ...g };
  for (const k of ['x', 'y', 'x1', 'y1', 'w', 'h', 'size', 'stroke']) if (typeof g[k] === 'number') o[k] = g[k] * f;
  if (g.path) o.path = g.path.map(([op, ...v]) => [op, ...v.map((x) => x * f)]);
  return o;
});

/** Bögen einer Seite, die beim Umbrechen Ärger machen. @returns {Bow[]} in den Einheiten von W und H */
export function pageBows(layout, num, marks, W, H) {
  const curves = new Map();
  for (const c of marks) {
    if (c.type !== 'curve' || !c.path) continue;
    // Sibelius zeichnet jeden Bogen zweimal übereinander
    const key = [c.x, c.y, c.x1, c.y1].map((v) => v.toFixed(1)).join('|'), same = curves.get(key);
    if (same) { same.ops.push(c.op); same.paths.push({ path: c.path, stroke: c.stroke }); } else curves.set(key, { ...c, ops: [c.op], paths: [{ path: c.path, stroke: c.stroke }] });
  }
  const at = sheetOf(layout, num, W, H), bySys = measuresBySystem(layout), out = [];
  const near = (y, list) => list.reduce((b, st, i) => (Math.abs(y - (st.top + st.bottom) / 2) < Math.abs(y - (list[b].top + list[b].bottom) / 2) ? i : b), 0);
  const heads = new Map([...at.keys()].map((k) => [k, []]));
  const sysAt = (y) => [...at].reduce((b, [k, s]) => { const d = Math.max(s.top - y, y - s.bottom, 0); return d < b.d ? { k, d, s } : b; }, { d: Infinity });
  for (const g of marks) if (g.type === 'head') { const o = sysAt(g.y); if (o.s) heads.get(o.k).push({ ...g, staff: near(g.y, o.s.staves) }); }
  for (const c of curves.values()) {
    const o = sysAt((c.y + c.y1) / 2);
    if (!o.s || o.d > 9 * o.s.sp || !bySys[o.k].length) continue;
    const { sp, staves } = o.s, mis = bySys[o.k], xs = mis.map((mi) => layout.measures[mi].x1 * W), staff = near((c.y + c.y1) / 2, staves);
    const hs = heads.get(o.k).filter((g) => g.staff === staff), hx = layout.systems[o.k].headerX1 * W;
    const ends = xs[xs.length - 1], known = heads.get(o.k).length > 0;
    const steep = c.x1 - c.x < Math.abs(c.y1 - c.y); // Klammern stehen senkrecht
    const comes = !steep && c.x < hx + 8 * sp && (known ? !hs.some((g) => g.x < c.x + 0.6 * sp) : c.x < hx + 0.8 * sp);
    const goes = !steep && c.x1 > ends - 6 * sp && (known ? !hs.some((g) => g.x + g.w > c.x1 - 0.6 * sp) : c.x1 > ends - 0.8 * sp);
    const into = mis.filter((mi, i) => i > 0 && c.x < xs[i - 1] - 0.2 * sp && c.x1 > xs[i - 1] + 0.2 * sp);
    const ys = c.path.flatMap((p) => p.slice(1).filter((_, i) => i % 2)), low = Math.min(...ys), deep = Math.max(...ys);
    const seam = mis.some((mi) => c.x < layout.measures[mi].x1 * W && c.x1 > layout.measures[mi].x0 * W && layout.cut?.splits?.[mi]?.some((v) => v * H > low - 0.1 * sp && v * H < deep + 0.1 * sp));
    if (steep ? !seam || into.length || c.x < o.s.x0 + sp : !comes && !goes && !into.length && !seam) continue;
    const h = c.up ? Math.min(c.y, c.y1) - low : deep - Math.max(c.y, c.y1);
    out.push({ ops: c.ops, paths: c.paths, x: c.x, y: c.y, x1: c.x1, y1: c.y1, h: 0.75 * h, up: c.up, sys: o.k, staff, sp, kind: comes ? 'in' : goes ? 'out' : 'over', into, seam: seam ? staves.findIndex((st, i) => (c.up ? st.bottom > (c.y + c.y1) / 2 : !staves[i + 1] || staves[i + 1].top > (c.y + c.y1) / 2)) : -1, off: c[goes ? 'y1' : 'y'] - staves[staff].top });
  }
  return out;
}

/**
 * Bögen für eine neue Zeile.
 * @param {{cells:Array}} row  aus flowRows
 * @param {Map<number, Bow[]>} pages  Bögen je Seite, in Seitenanteilen × `size(page)`
 * @param {(page:number)=>{w:number,h:number}} size  Seitengröße in Zeilen-Pixeln
 * @returns {Array<{paths:Array, dx:number, dy:number, wide:number}|{arc:{x:number,y:number,x1:number,y1:number,h:number,up:boolean,sp:number}}>}
 *   Originalform in der Breite × wide, dann um (dx|dy) verschoben oder neu gezogener Bogen
 */
export function rowBows(layout, row, pages, size) {
  const cells = row.cells.filter((c) => c.kind === 'measure'), out = [], bySys = measuresBySystem(layout);
  if (!cells.length) return out;
  const cellOf = new Map(cells.map((c) => [c.mi, c]));
  const wide = row.stretch || 1, px = (c, x) => c.x + (x - c.sx0 * size(c.page).w) * wide, py = (c, y) => cellY(c, y / size(c.page).h);
  const bows = [...new Set(cells.map((c) => c.system))].map((k) => (pages.get(layout.systems[k].page) || []).filter((b) => b.sys === k));
  const measureAt = (k, x) => { const w = size(layout.systems[k].page).w; return bySys[k].find((mi) => x < layout.measures[mi].x1 * w) ?? bySys[k].at(-1); };
  const used = new Set();
  const arc = (b, x, y, x1, y1, h = b.h) => out.push({ arc: { x, y, x1, y1, h: Math.min(h, 0.3 * (x1 - x) + 0.15 * b.sp), up: b.up, sp: b.sp } });

  bows.forEach((list, i) => {
    for (const b of list) {
      if (used.has(b)) continue;
      const a = measureAt(b.sys, b.kind === 'in' ? -1 : b.x), z = b.kind === 'out' ? bySys[b.sys].at(-1) : measureAt(b.sys, b.x1);
      const mine = cells.filter((c) => c.system === b.sys && c.mi >= a && c.mi <= z);
      if (!mine.length) continue;
      const first = mine[0], last = mine[mine.length - 1], left = first.mi === a, right = last.mi === z;
      if (b.kind === 'out' && right) {
        // die andere Hälfte steht jetzt in derselben Zeile: ein Bogen
        const next = bows[i + 1]?.filter((o) => o.kind === 'in' && !used.has(o) && o.staff === b.staff && o.up === b.up && Math.abs(o.off - b.off) < 1.3 * b.sp)
          .sort((p, q) => Math.abs(p.off - b.off) - Math.abs(q.off - b.off))[0];
        const to = next && cellOf.get(measureAt(next.sys, next.x1));
        if (to && cellOf.has(bySys[next.sys][0])) {
          used.add(next);
          const x = left ? px(first, b.x) : first.x + 0.3 * b.sp;
          arc(b, x, py(first, b.y), px(to, next.x1), py(to, next.y1), Math.max(b.h, next.h, 0.7 * b.sp));
          continue;
        }
      }
      const cutLeft = !left || (b.kind === 'in' && first.sx0 * size(first.page).w > b.x);
      if (!cutLeft && right) {
        // Läuft die Naht durch den Bogen, richtet er sich nach seiner Notenzeile
        const line = b.seam < 0 ? b.y : layout.systems[b.sys].staves[b.seam].top * size(first.page).h;
        out.push({ paths: b.paths, dx: first.x - first.sx0 * size(first.page).w * wide, wide, dy: py(first, line) - line });
        continue;
      }
      // Reicht der Bogen in die Nachbarzeile, läuft er hier flach aus
      const lean = Math.abs(b.y1 - b.y) < 0.6 * b.sp ? 0 : (b.up ? -0.5 : 0.5) * b.h, mid = (b.y + b.y1) / 2 + lean;
      const x = cutLeft ? first.x + (first === cells[0] ? -(row.pad || 0) : 0) + 0.25 * b.sp : px(first, b.x), x1 = right ? px(last, b.x1) : last.x + last.w - 0.5 * b.sp;
      const y = cutLeft ? (right ? b.y1 : mid) + (right ? lean : 0) : b.y, y1 = right ? b.y1 : cutLeft ? mid : b.y + lean;
      if (x1 - x > 0.4 * b.sp) arc(b, x, py(first, y), x1, py(last, y1));
    }
  });
  return out;
}

/** Sichel als Pfadbefehle [Befehl, …Werte] wie in pdfglyphs.js (0 = Anfang, 2 = Kurve). */
export function arcPath({ x, y, x1, y1, h, up, sp }) {
  const s = up ? -1 : 1, w = x1 - x, dy = y1 - y, at = (t, d) => [x + t * w, y + t * dy + s * d];
  const outer = (4 / 3) * h + 0.1 * sp, inner = Math.max(0, (4 / 3) * h - 0.14 * sp), a = Math.min(0.28, (1.6 * sp) / w);
  return [[0, x, y], [2, ...at(a, outer), ...at(1 - a, outer), x1, y1], [2, ...at(1 - a, inner), ...at(a, inner), x, y], [4]];
}
