/**
 * Was zwischen zwei Notensystemen steht, gehört zu genau einem von beiden: „Ped.“ und tiefe Noten zum oberen,
 * Tempo, Fingersätze und hohe Noten zum unteren. Für die Ansicht „Zeilen“ wird das je Zeichen entschieden, statt
 * auf halber Höhe zu schneiden: So steht nichts halb da und nichts in der falschen Zeile. Titel und Fußzeile
 * fallen weg. Läuft ohne DOM; alle Längen in Bildpunkten der Seite.
 */

const CELL = 0.25; // Rasterfeld in Linienabständen

/** Zusammenhängende Zeichen zwischen y0 und y1, als Streifen je Rasterzeile. */
function pieces(dark, width, sp, y0, y1) {
  const q = Math.max(1, CELL * sp), W = Math.ceil(width / q), H = Math.max(0, Math.ceil((y1 - y0) / q)), grid = new Uint8Array(W * H);
  for (let y = Math.max(0, Math.floor(y0)); y < y1; y++) {
    const j = Math.floor((y - y0) / q);
    if (j < 0 || j >= H) continue;
    for (let x = 0; x < width; x++) if (dark(x, y)) grid[j * W + Math.min(W - 1, Math.floor(x / q))] = 1;
  }
  const out = [];
  for (let start = 0; start < grid.length; start++) {
    if (grid[start] !== 1) continue;
    const todo = [start], rows = new Map();
    let i0 = W, i1 = 0, j0 = H, j1 = 0;
    grid[start] = 2;
    while (todo.length) {
      const c = todo.pop(), i = c % W, j = (c / W) | 0;
      i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
      if (!rows.has(j)) rows.set(j, []);
      rows.get(j).push(i);
      for (let dj = -1; dj <= 1; dj++) for (let di = -2; di <= 2; di++) {
        const a = i + di, d = j + dj;
        if (a >= 0 && d >= 0 && a < W && d < H && grid[d * W + a] === 1) { grid[d * W + a] = 2; todo.push(d * W + a); }
      }
    }
    const runs = [];
    for (const [j, list] of rows) {
      list.sort((a, b) => a - b);
      let from = list[0], last = from;
      for (const i of [...list.slice(1), Infinity]) {
        if (i - last > 2) { runs.push([from * q, y0 + j * q, (last + 1) * q, y0 + (j + 1) * q]); from = i; }
        last = i;
      }
    }
    out.push({ x0: i0 * q, x1: (i1 + 1) * q, y0: y0 + j0 * q, y1: y0 + (j1 + 1) * q, high: j0 === 0, low: j1 === H - 1, runs });
  }
  return out;
}

/** Zeichen auf gleicher Höhe (eine Zeile „Ped. * Ped.“, „rit. - - -“) gehören zusammen. */
function lines(list, sp) {
  const out = [];
  for (const p of [...list].sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1)) {
    const mid = (p.y0 + p.y1) / 2, l = out.at(-1);
    if (l && mid - l.mid < 0.7 * sp) l.list.push(p); else out.push({ mid, list: [p] });
  }
  return out.map((l) => l.list);
}

/** Zeichen einer Zeile, zwischen denen höchstens `gap` liegt, zu Wörtern zusammenfassen. */
function words(line, gap) {
  const out = [];
  for (const p of [...line].sort((a, b) => a.x0 - b.x0)) {
    const w = out.at(-1), cells = p.runs.reduce((n, r) => n + r[2] - r[0], 0);
    if (w && p.x0 - w.x1 < gap) { w.x1 = Math.max(w.x1, p.x1); w.y0 = Math.min(w.y0, p.y0); w.y1 = Math.max(w.y1, p.y1); w.cells += cells; } else out.push({ x0: p.x0, x1: p.x1, y0: p.y0, y1: p.y1, cells });
  }
  return out;
}

/** Schrift und Zeichen, die ganz bleiben sollen; Gabeln und Striche (wenig Tinte in ihrem Kasten) lassen sich teilen. */
const signs = (line, sp) => words(line, 0.9 * sp).flatMap((w) => (w.x1 - w.x0 < 16 * sp ? [w] : words(line.filter((p) => p.x0 >= w.x0 && p.x1 <= w.x1), 0.3 * sp))).filter((w) => w.y1 - w.y0 > 0.7 * sp && w.y1 - w.y0 < 4 * sp && w.x1 - w.x0 < 16 * sp && w.cells * CELL * sp > 0.35 * (w.x1 - w.x0) * (w.y1 - w.y0))
  .map((w) => [w.x0, w.y0, w.x1, w.y1]);

/**
 * @param {(x:number, y:number)=>boolean} dark
 * @param {Array<{top:number, bottom:number, sp:number, bandTop:number, bandBottom:number, high?:number, deep?:number}>} systems
 *   einer Seite, von oben nach unten; high und deep = so weit reichen die Bögen, die im Bild fehlen
 * @returns {Array<{top:number, bottom:number, wipe:Array<number[]>, words:Array<number[]>}>}  je System die Höhe des
 *   Ausschnitts, was darin anderen gehört, und die Wörter und Zeichen, die frei über oder unter den Notenlinien stehen ([x0, y0, x1, y1])
 */
export function ownInk(dark, width, height, systems) {
  const own = systems.map((s) => ({ top: Math.min(s.top - 2 * s.sp, s.high ?? Infinity), bottom: Math.max(s.bottom + 2 * s.sp, s.deep ?? 0), foreign: [], words: [] }));
  const give = (i, p) => { const o = own[i]; if (o) { o.top = Math.min(o.top, p.y0 - 0.7 * systems[i].sp); o.bottom = Math.max(o.bottom, p.y1 + 0.7 * systems[i].sp); } };
  const keepOut = (i, p) => own[i]?.foreign.push(p);
  for (let i = 0; i <= systems.length; i++) {
    const up = systems[i - 1], low = systems[i], sp = (low || up).sp;
    const y0 = up ? up.bottom + 0.3 * sp : 0, y1 = low ? low.top - 0.3 * sp : height;
    if (y1 - y0 < sp) continue;
    const all = pieces(dark, width, sp, y0, y1), loose = [], fixed = { up: [], low: [] };
    for (const p of all) {
      const a = up && p.high, b = low && p.low;
      if (a && b) { // geht durch (Klammer, sehr enger Satz): beide behalten ihre Hälfte
        const mid = (y0 + y1) / 2;
        give(i - 1, { y0: p.y0, y1: mid }); give(i, { y0: mid, y1: p.y1 });
      } else if (a) { fixed.up.push(p); give(i - 1, p); keepOut(i, p); }
      else if (b) { fixed.low.push(p); give(i, p); keepOut(i - 1, p); }
      else loose.push(p);
    }
    /** Abstand zu dem, was an der Notenzeile hängt */
    const gapUp = (p) => p.y0 - Math.max(up.bottom, ...fixed.up.filter((f) => f.x1 > p.x0 - sp && f.x0 < p.x1 + sp && f.y1 < p.y1).map((f) => f.y1));
    const gapLow = (p) => Math.min(low.top, ...fixed.low.filter((f) => f.x1 > p.x0 - sp && f.x0 < p.x1 + sp && f.y0 > p.y0).map((f) => f.y0)) - p.y1;
    let footer = Infinity;
    if (!low) for (const l of lines(loose, sp)) for (const p of words(l, 1.5 * sp)) if (p.x1 - p.x0 > 20 * sp && p.y1 - p.y0 < 2.2 * sp && p.y0 > up.bottom + 2.4 * sp) footer = Math.min(footer, p.y0 - 0.5 * sp);
    for (const line of lines(loose, sp)) {
      if (up && low) {
        const vote = line.reduce((n, p) => n + gapUp(p) - gapLow(p), 0);
        for (const p of line) { give(vote <= 0 ? i - 1 : i, p); keepOut(vote <= 0 ? i : i - 1, p); }
        own[vote <= 0 ? i - 1 : i].words.push(...signs(line, sp));
        continue;
      }
      // Über dem ersten und unter dem letzten System: Tempo und Pedal bleiben, Titel und Fußzeile nicht
      // (je Wort entschieden: In „♩. = 46“ ragt die Note höher als das Gleichheitszeichen)
      const mine = [];
      const y0 = Math.min(...line.map((p) => p.y0)), y1 = Math.max(...line.map((p) => p.y1));
      const beside = low ? loose.filter((p) => line.includes(p) || (p.y0 < y1 && p.y1 > y0 && p.y1 - p.y0 < 4 * sp && p.x1 - p.x0 < 16 * sp)) : [];
      const high = words(beside, 1.5 * sp).filter((w) => (w.y0 + w.y1) / 2 >= low.bandTop && w.y0 >= low.bandTop - 2 * sp && beside.some((p) => p.y0 >= low.bandTop && p.x0 >= w.x0 && p.x1 <= w.x1));
      for (const p of line) {
        if (low ? high.some((w) => p.x0 >= w.x0 && p.x1 <= w.x1) && gapLow(p) < 7 * sp : p.y1 <= up.bandBottom && p.y1 < footer && gapUp(p) < 7 * sp) { give(low ? i : i - 1, p); mine.push(p); }
        else keepOut(low ? i : i - 1, p);
      }
      own[low ? i : i - 1].words.push(...signs(mine, sp));
    }
  }
  return own.map((o, i) => {
    const top = Math.max(0, i ? systems[i - 1].bottom + 0.3 * systems[i].sp : 0, o.top), bottom = Math.min(height, i + 1 < systems.length ? systems[i + 1].top - 0.3 * systems[i].sp : height, o.bottom);
    return { top, bottom, words: o.words, wipe: o.foreign.flatMap((p) => (p.y1 > top && p.y0 < bottom ? p.runs.filter((r) => r[3] > top && r[1] < bottom) : [])) };
  });
}
