/**
 * Leggio – sauber schneiden für die Ansicht „Zeilen“.
 *
 * Die Zeilen entstehen aus Ausschnitten der gedruckten Seite. An den alten Zeilenanfängen steht aber ein Kopf
 * (Schlüssel, Vorzeichen), der mitten in einer neuen Zeile nichts zu suchen hat. Hier wird je System bestimmt, wo
 * dieser Kopf endet, ob er wegfallen darf (gleiche Schlüssel und Tonart wie davor), welcher Text darüber mitwandern
 * muss und welche Schlüssel vor einem Takt gelten, der eine Zeile beginnt. Bögen über einen Taktstrich: rowbows.js.
 *
 * Quelle sind das Seitenbild und, wenn die PDF aus einem Notensatzprogramm kommt, ihre Zeichen (pdfglyphs.js).
 * Ergebnis in Seitenanteilen 0..1, gehört als `cut` zum Takt-Layout. Läuft ohne DOM.
 *
 * @typedef {{x1:number, keep?:true, move?:Array<{x0:number,x1:number,y0:number,y1:number}>}} HeadCut
 *   x1 = Ende von Schlüssel und Vorzeichen; keep = Kopf muss stehen bleiben; move = Text, der mit an den Taktanfang rückt
 * @typedef {{version:number, heads:Array<HeadCut|null>, bands:Array<{top:number, bottom:number, wipe:Array<number[]>}|null>, splits:Array<number[]>, starts:Array<number|null>, lead:Array<number|null>, nums:Array<number[]|null>, words:Array<Array<number[]>|null>,
 *   from:Object<string, Array<[number, number]>>}} RowCut
 *   bands = Höhe des Ausschnitts und was darin zu anderen Zeilen gehört (rowink.js), splits = wo sich die Notenzeilen eines Takts auseinanderziehen lassen;
 *   starts = Taktanfang hinter dem Taktstrich; lead = Platz bis zum Ende eines Bogens aus dem Takt davor;
 *   nums = gedruckte Taktnummer [x0, y0, x1, y1], die beim Schneiden sonst zur Hälfte stehen bliebe;
 *   words = Schrift [x0, y0, x1, y1], die über den Taktstrich vor dem Takt hinausreicht; beim Umbruch bleibt sie ganz
 *   from = Takt → je Zeile [System, Zeile], deren Kopf statt des eigenen davor gehört
 */

import { headerSpaces, measuresBySystem } from './layout.js';
import { pageBows, sheetOf } from './rowbows.js';
import { ownInk } from './rowink.js';

export const CUT_VERSION = 3;
const DARK = 150;
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const clefName = (c) => `${c.sign}${c.line}${c.octaveChange || ''}`;

/** Notenbild einer Seite, abgefragt in Pixeln. */
class Sheet {
  constructor(gray, staves, sp) { Object.assign(this, gray, { staves, sp }); }
  dark(x, y) { return x >= 0 && y >= 0 && x < this.width && y < this.height && this.data[(y | 0) * this.width + (x | 0)] < DARK; }
  /** Steht in dieser Spalte etwas außer den Notenlinien? Geprüft wird mitten in den Zwischenräumen. */
  ink(x) {
    for (const st of this.staves) {
      const s = (st.bottom - st.top) / 4;
      for (let k = -1; k <= 4; k++) {
        const y = st.top + (k + 0.5) * s;
        for (let d = Math.floor(-0.18 * s); d <= 0.18 * s; d++) if (this.dark(x, y + d)) return true;
      }
    }
    return false;
  }
  /** Wie hoch reicht der Strich, der durch (x|y) geht? */
  tall(x, y) {
    const on = (v) => this.dark(x, v) || this.dark(x - 1, v) || this.dark(x + 1, v);
    let a = y, b = y;
    while (a > 0 && y - a < 4 * this.sp && on(a - 1)) a--;
    while (b < this.height - 1 && b - y < 4 * this.sp && on(b + 1)) b++;
    return b - a + 1;
  }
  /** Zwischen den Linien ganz hell? */
  pale(x) {
    return this.staves.every((st) => [0.5, 1.5, 2.5, 3.5].every((k) => this.data[Math.round(st.top + (k * (st.bottom - st.top)) / 4) * this.width + x] > 235));
  }
  /** Taktstrich: in allen Zeilen von der obersten bis zur untersten Linie schwarz. */
  bar(x) {
    return this.staves.every((st) => {
      let n = 0;
      for (let y = Math.ceil(st.top); y <= st.bottom; y++) if (this.dark(x, y)) n++;
      return n >= 0.93 * (st.bottom - st.top);
    });
  }
  runs(xa, xb, test) {
    const out = [];
    for (let x = Math.round(xa); x <= xb; x++) if (test(x)) { if (out.at(-1)?.[1] === x - 1) out.at(-1)[1] = x; else out.push([x, x]); }
    return out;
  }
}

const FIFTHS = { 1: 'FCGDAEB', '-1': 'BEADGCF' };
/** Stufe (C = 0) eines Zeichens auf Höhe y unter diesem Schlüssel. */
const stepAt = (st, y, c) => (((({ G: 4, F: 3, C: 0 })[c.sign] + Math.round((8 * (st.bottom - y)) / (st.bottom - st.top)) - 2 * (Math.round(1 + (4 * (st.bottom - c.y)) / (st.bottom - st.top)) - 1)) % 7) + 7) % 7;

/**
 * Schlüssel und Vorzeichen am Zeilenanfang aus den Zeichen der PDF; null, wenn sie dort nicht stehen.
 * @returns {{right:number, fifths:number}|null} right = Ende des letzten Zeichens
 */
function headFromMarks(marks, staves, x0, sp) {
  const ends = [];
  let fifths = null;
  for (const st of staves) {
    const mine = marks.filter((g) => g.y > st.top - 2 * sp && g.y < st.bottom + 2 * sp && g.x > x0 - 2 * sp);
    const clef = mine.filter((g) => g.type === 'clef' && g.x < x0 + 6 * sp).sort((a, b) => a.x - b.x)[0];
    if (!clef) return null;
    const signs = mine.filter((o) => o.type === 'accidental' && o.x > clef.x).sort((a, b) => a.x - b.x), order = FIFTHS[signs[0]?.alter];
    let n = 0;
    while (order && n < 7 && signs[n]?.alter === signs[0].alter && 'CDEFGAB'[stepAt(st, signs[n].y, clef)] === order[n] && signs[n].x - (n ? signs[n - 1].x : clef.x + 3 * sp) < 1.7 * sp) n++;
    // Ein Vorzeichen der ersten Note sieht aus wie eine Tonart: Es zählt nur, was in allen Zeilen steht
    if (fifths === null || n < Math.abs(fifths)) fifths = n ? n * signs[0].alter : 0;
    ends.push([clef.x + clef.w, ...signs.map((g) => g.x + g.w)]);
  }
  return { right: Math.max(...ends.map((e) => e[Math.abs(fifths)])), fifths };
}

/** Dasselbe aus dem Bild: erst der Schlüssel, dann die Lücke, die am besten zu `n` Vorzeichen passt. */
function headFromInk(sheet, x0, sp, n) {
  const want = x0 + headerSpaces(n) * sp;
  const blobs = sheet.runs(x0 + 0.3 * sp, want + 4 * sp, (x) => sheet.ink(x)).reduce((a, b) => {
    if (a.length && b[0] - a.at(-1)[1] <= 0.12 * sp) a.at(-1)[1] = b[1]; else a.push([...b]);
    return a;
  }, []).filter((b) => b[1] - b[0] > 0.1 * sp);
  const clef = blobs.findIndex((b) => b[1] - x0 > 2.2 * sp);
  if (clef < 0 || blobs[clef][1] - x0 > 5 * sp) return n ? null : blobs[clef] ? null : want;
  if (!n) return blobs[clef][1];
  const goal = blobs[clef][1] + 0.4 * sp + n * sp;
  const best = blobs.slice(clef).sort((a, b) => Math.abs(a[1] - goal) - Math.abs(b[1] - goal))[0];
  return Math.abs(best[1] - goal) < 1.6 * sp ? best[1] : null;
}

/** Zusammenhängende Schrift über oder unter den Zeilen (Tempo, Vortrag), als Kästen; was die Noten berührt, zählt nicht. */
function texts(sheet, x0, x1, y0, y1, touchLow) {
  const q = 0.25 * sheet.sp, W = Math.floor((x1 - x0) / q), H = Math.floor((y1 - y0) / q);
  if (W < 2 || H < 2) return [];
  const grid = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    for (let y = Math.floor(y0 + j * q); y < y0 + (j + 1) * q && !grid[j * W + i]; y++) for (let x = Math.floor(x0 + i * q); x < x0 + (i + 1) * q; x++) if (sheet.dark(x, y)) { grid[j * W + i] = 1; break; }
  }
  const out = [];
  for (let start = 0; start < grid.length; start++) {
    if (grid[start] !== 1) continue;
    const todo = [start], b = { i0: W, i1: 0, j0: H, j1: 0, cells: [] };
    grid[start] = 2;
    while (todo.length) {
      const c = todo.pop(), i = c % W, j = (c / W) | 0;
      b.i0 = Math.min(b.i0, i); b.i1 = Math.max(b.i1, i); b.j0 = Math.min(b.j0, j); b.j1 = Math.max(b.j1, j); b.cells.push([i, j]);
      for (let dj = -1; dj <= 1; dj++) for (let di = -3; di <= 3; di++) {
        const a = i + di, d = j + dj;
        if (a >= 0 && d >= 0 && a < W && d < H && grid[d * W + a] === 1) { grid[d * W + a] = 2; todo.push(d * W + a); }
      }
    }
    if (touchLow ? b.j1 === H - 1 : b.j0 === 0) continue;
    out.push({ x0: x0 + b.i0 * q, x1: x0 + (b.i1 + 1) * q, y0: y0 + b.j0 * q, y1: y0 + (b.j1 + 1) * q,
      /** Höhe der Schrift rechts von x: gestrichelte Linien sind flach */
      heightFrom: (x) => { const js = b.cells.filter(([i]) => x0 + i * q >= x).map(([, j]) => j); return js.length ? (Math.max(...js) - Math.min(...js) + 1) * q : 0; } });
  }
  return out;
}

/** Ein Wort mit denen, die es beim Rücken um `shift` nach rechts sonst überdecken würde („et animé“). */
export function withNext(word, words, shift) {
  let [x0, y0, x1, y1] = word;
  for (const w of [...words].sort((a, b) => a[0] - b[0])) {
    if (w[0] < x1 || w[0] > x1 + shift || w[1] >= y1 || w[3] <= y0) continue;
    y0 = Math.min(y0, w[1]); x1 = w[2]; y1 = Math.max(y1, w[3]);
  }
  return [x0, y0, x1, y1];
}

/** Text über und unter dem wegfallenden Kopf: null, wenn er sich nicht verschieben lässt. */
function movedTexts(sheet, s, box, hx) {
  const { sp } = sheet, move = [];
  const far = Math.min(box.x1, hx + 40 * sp), from = box.x0 - sp;
  for (const [y0, y1, low] of [[box.bandTop, box.top - 1.2 * sp, true], [box.bottom + 1.2 * sp, box.bandBottom, false]]) {
    const all = texts(sheet, from, far, y0, y1, low);
    for (const t of all) {
      if (t.x0 >= hx - 0.2 * sp) continue;
      if (t.x1 <= hx + 0.5 * sp && t.x1 - t.x0 < 3.8 * sp && t.y1 - t.y0 < 2.6 * sp) continue; // Taktnummer, „(8)“
      if (t.x1 > hx && t.heightFrom(hx) < 0.6 * sp) continue; // Linie, die im Takt davor schon läuft
      const shift = hx - t.x0, end = t.x1 + shift + 0.4 * sp;
      if (all.some((o) => o !== t && o.x0 >= t.x1 && o.x0 < end && o.y0 < t.y1 && o.y1 > t.y0)) return null;
      move.push({ x0: r5(t.x0 / sheet.width), x1: r5(t.x1 / sheet.width), y0: r5(t.y0 / sheet.height), y1: r5(t.y1 / sheet.height) });
    }
  }
  return move;
}

/** Rechter Rand eines Taktendes, an dem mehr als ein einfacher Strich steht (Wiederholung, Schluss, Doppelstrich), sonst null. */
function endOf(sheet, x) {
  const { sp } = sheet;
  let end = null, n = 0;
  for (const [a, b] of sheet.runs(x - 0.6 * sp, x + 2 * sp, (c) => sheet.bar(c))) {
    if (end !== null && a - end > 0.8 * sp) break;
    end = b; n += b - a > 0.33 * sp ? 2 : 1;
  }
  return n > 1 ? end + 1 + 0.12 * sp : null;
}

/** Taktanfang hinter dem Taktstrich; Wiederholungszeichen und dicke Striche bleiben stehen. */
function startOf(sheet, x) {
  const { sp } = sheet, bars = sheet.runs(x - 0.5 * sp, x + 1.4 * sp, (c) => sheet.bar(c));
  if (!bars.length) return x;
  const last = bars.at(-1), thick = bars.some(([a, b]) => b - a + 1 > 0.33 * sp);
  let dots = false;
  for (let c = last[1] + Math.ceil(0.12 * sp); c < last[1] + 0.9 * sp; c++) if (sheet.ink(c)) dots = true;
  if (thick || (dots && bars.length > 1)) return bars[0][0] - 0.15 * sp;
  let c = last[1] + 1;
  while (c < last[1] + 0.4 * sp && !sheet.pale(c)) c++; // der Strich franst grau aus
  return c + 1;
}

/**
 * Wo sich ein System oder Takt (x0 bis x1) zwischen zwei Notenzeilen auseinanderziehen lässt: die Bildzeile mit den wenigsten Zeichen,
 * auch knapp darüber und darunter. Geht überall ein Balken oder Text durch, bleibt er, wie er ist ([]).
 */
function splitsOf(sheet, x0, x1) {
  const { sp, staves } = sheet, out = [], near = Math.max(1, Math.round(0.3 * sp));
  for (let i = 0; i + 1 < staves.length; i++) {
    const a = Math.ceil(staves[i].bottom + 0.8 * sp), b = Math.floor(staves[i + 1].top - 0.8 * sp), mid = (a + b) / 2;
    const ink = [];
    for (let y = a - near; y <= b + near; y++) {
      let n = 0, run = 0;
      for (let x = Math.round(x0); x <= x1 + 1; x++) {
        if (x <= x1 && sheet.dark(x, y)) { run++; continue; }
        // nur Hälse und Taktstriche dürfen länger werden, Kreuze und Arpeggien nicht
        if (run > 0.25 * sp) n += run; else if (run && sheet.tall(x - 1 - (run >> 1), y) < 3.1 * sp) n += 0.6 * sp;
        run = 0;
      }
      ink.push(n);
    }
    let best = null;
    for (let y = a; y <= b; y++) {
      const n = Math.max(...ink.slice(y - a, y - a + 2 * near + 1)), cost = n + Math.abs(y - mid) / sp;
      if (!best || cost < best.cost) best = { y, n, cost };
    }
    if (!best || best.n > sp) return [];
    out.push(best.y);
  }
  return out;
}

/** Schneidet Seite für Seite; `finish` setzt zusammen, was nur über Zeilen hinweg zu entscheiden ist. */
export function createCutter(layout, extracted) {
  const S = layout.systems, M = layout.measures, bySys = measuresBySystem(layout);
  const cut = { version: CUT_VERSION, heads: S.map(() => null), bands: S.map(() => null), splits: M.map(() => []), starts: M.map(() => null), ends: M.map(() => null), lead: M.map(() => null), nums: M.map(() => null), words: M.map(() => null), from: {} };
  const printed = S.map(() => null); // je Zeile die gedruckten Schlüssel [{x, name}]
  const keys = S.map(() => null);    // gedruckte Tonart am Anfang des Systems
  const inScore = (mi) => extracted?.measures?.[mi]?.keyFifths || 0;
  /** Tonart am Taktanfang. Gelesene Partituren irren sich hier: Der Druck geht vor, ein Wechsel mitten in der Zeile muss sich in der nächsten zeigen. */
  const fifths = (mi) => {
    const k = M[mi].system, own = keys[k], now = inScore(mi);
    if (own === null) return now;
    return now !== inScore(bySys[k][0]) && now === keys.slice(k + 1).find((v) => v !== null) ? now : own;
  };

  return {
    /** @param {{data:Uint8Array,width:number,height:number}} gray  Seite ohne Bögen  @param {Array} marks  Zeichen in denselben Pixeln */
    page(num, gray, marks) {
      const at = sheetOf(layout, num, gray.width, gray.height), list = [...at].sort((a, b) => a[1].top - b[1].top);
      const bows = pageBows(layout, num, marks, gray.width, gray.height);
      // Bögen fehlen im Bild und werden später gezogen: Platz bis zum Scheitel
      for (const b of bows) {
        const box = at.get(b.sys), ys = b.paths.flatMap(({ path }) => path.flatMap((p) => p.slice(1).filter((_, i) => i % 2))), pad = 0.4 * box.sp;
        if (b.up) box.high = Math.min(box.high ?? Infinity, Math.min(...ys) - pad); else box.deep = Math.max(box.deep ?? 0, Math.max(...ys) + pad);
      }
      const owned = new Map(ownInk((x, y) => gray.data[y * gray.width + x] < DARK, gray.width, gray.height, list.map((e) => e[1])).map((o, i) => [list[i][0], o]));
      for (const [k, box] of at) {
        const mis = bySys[k], sp = box.sp;
        if (!mis.length) continue;
        const o = owned.get(k), data = gray.data.slice();
        for (const [x0, y0, x1, y1] of o.wipe) for (let y = Math.floor(y0); y < Math.min(gray.height, y1); y++) data.fill(255, y * gray.width + Math.floor(x0), y * gray.width + Math.min(gray.width, Math.ceil(x1)));
        const sheet = new Sheet({ ...gray, data }, box.staves, sp), mine = marks.filter((g) => g.y > box.top - 8 * sp && g.y < box.bottom + 8 * sp);
        cut.bands[k] = {
          top: r5(Math.max(0, o.top) / gray.height), bottom: r5(Math.min(gray.height, o.bottom) / gray.height),
          wipe: o.wipe.map(([x0, y0, x1, y1]) => [x0 / gray.width, y0 / gray.height, x1 / gray.width, y1 / gray.height].map(r5)),
        };
        // möglichst im ganzen System dieselbe Stelle, sonst jeder Takt für sich
        const whole = splitsOf(sheet, box.x0, box.x1);
        for (const mi of mis) cut.splits[mi] = (whole.length ? whole : splitsOf(sheet, M[mi].x0 * gray.width, M[mi].x1 * gray.width)).map((y) => r5(y / gray.height));
        box.bandTop = cut.bands[k].top * gray.height; box.bandBottom = cut.bands[k].bottom * gray.height;
        const clefs = box.staves.map((st) => mine.filter((g) => g.type === 'clef' && g.y > st.top - sp && g.y < st.bottom + sp)
          .map((g) => ({ x: g.x, name: clefName({ ...g, line: Math.round(1 + (4 * (st.bottom - g.y)) / (st.bottom - st.top)) }) })).sort((a, b) => a.x - b.x));
        if (clefs.every((c) => c.length)) printed[k] = clefs.map((c) => c.map((g) => ({ x: g.x / gray.width, name: g.name })));
        const head = headFromMarks(mine, box.staves, box.x0, sp);
        if (head) keys[k] = head.fifths;
        const end = head ? head.right : headFromInk(sheet, box.x0, sp, Math.abs(inScore(mis[0])));
        if (end !== null) {
          // vor dem nächsten Zeichen bleiben
          let next = Math.ceil(end + 0.1 * sp);
          while (next < end + sp && !sheet.ink(next)) next++;
          const hx = Math.min(end + 0.5 * sp, (end + next) / 2), move = movedTexts(sheet, S[k], box, hx);
          cut.heads[k] = { x1: r5(hx / gray.width) };
          if (move === null) cut.heads[k].keep = true; else if (move.length) cut.heads[k].move = move;
        }
        for (const mi of mis) {
          const x = mi === mis[0] ? box.x0 : M[mi].x0 * gray.width, first = mi === mis[0], q = 0.15 * sp;
          const n = mine.find((g) => g.type === 'number' && g.h < 3 * sp && g.y < box.top && g.y > box.top - 6 * sp
            && (first ? g.x > x - 2 * sp && g.x + g.w < x + 3 * sp : g.x < x + 0.8 * sp && g.x + g.w > x - 0.8 * sp));
          if (n) cut.nums[mi] = [(n.x - q) / gray.width, (n.y - q) / gray.height, (n.x + n.w + q) / gray.width, (n.y + n.h + q) / gray.height].map(r5);
        }
        for (const mi of mis.slice(1)) {
          const x = M[mi].x0 * gray.width, over = o.words.filter((w) => w[0] < x + 0.5 * sp && w[2] > x + 0.1 * sp).map((w) => withNext(w, o.words, x - w[0] + sp));
          if (over.length) cut.words[mi] = over.map(([x0, y0, x1, y1]) => [(x0 - 0.1 * sp) / gray.width, (y0 - 0.15 * sp) / gray.height, (x1 + 0.1 * sp) / gray.width, (y1 + 0.25 * sp) / gray.height].map(r5));
        }
        for (const mi of mis) { const end = endOf(sheet, M[mi].x1 * gray.width); if (end !== null) cut.ends[mi] = r5(end / gray.width); }
        for (const mi of mis.slice(1)) cut.starts[mi] = r5(startOf(sheet, M[mi].x0 * gray.width) / gray.width);
      }
      for (const b of bows) {
        for (const mi of b.into) {
          const room = b.x1 / gray.width - (cut.starts[mi] ?? M[mi].x0);
          cut.lead[mi] = r5(Math.min(cut.lead[mi] ?? 1, Math.max(0, room)));
        }
      }
    },
    /** @returns {RowCut} */
    finish() {
      // Was gilt am Anfang jedes Takts? Gedruckte Schlüssel gehen vor, sonst die der Partitur
      const state = (mi) => {
        const k = M[mi].system, x = (cut.starts[mi] ?? M[mi].x0) - (bySys[k][0] === mi ? 0 : 0.2 * (S[k].spacingX || 0));
        const clefs = printed[k] ? printed[k].map((list) => (bySys[k][0] === mi ? list[0] : list.findLast((c) => c.x < x) || list[0]).name)
          : (extracted?.measures?.[mi]?.clefs || []).map(clefName);
        return clefs.map((c) => `${c}|${fifths(mi)}`);
      };
      const heads = S.map((s, k) => (bySys[k].length && cut.heads[k] ? state(bySys[k][0]) : null));
      let before = null;
      S.forEach((s, k) => {
        if (!bySys[k].length) return;
        const first = bySys[k][0], h = cut.heads[k];
        if (h && before) {
          const last = printed[before.k] && printed[k] ? printed[before.k].map((l) => l.at(-1).name).join() !== printed[k].map((l) => l[0].name).join() : false;
          if (last || fifths(first) !== fifths(before.mi) || s.staves.length !== S[before.k].staves.length) h.keep = true;
        }
        for (const mi of bySys[k].slice(1)) {
          const want = state(mi);
          if (!heads[k] || want.join() === heads[k].join()) continue;
          const pick = want.map((w, j) => {
            const all = heads.flatMap((h2, k2) => (h2 || []).flatMap((v, j2) => (v === w && S[k2].staves[j2] ? [[k2, j2]] : [])));
            return all.sort((a, b) => (a[1] !== j) - (b[1] !== j) || Math.abs(a[0] - k) - Math.abs(b[0] - k))[0];
          });
          if (pick.length === s.staves.length && pick.every(Boolean)) cut.from[mi] = pick;
        }
        before = { k, mi: bySys[k].at(-1) };
      });
      return cut;
    },
  };
}

/** Aus dem Speicher oder vom Laptop: nur benutzen, was zu diesem Layout passt. */
export function validCut(layout) {
  const c = layout?.cut, num = (v) => v === null || Number.isFinite(v);
  return !!c && c.version === CUT_VERSION && Array.isArray(c.heads) && c.heads.length === layout.systems.length && c.heads.every((h) => h === null || Number.isFinite(h?.x1))
    && Array.isArray(c.bands) && c.bands.length === c.heads.length && c.bands.every((b) => b === null || (Number.isFinite(b?.top) && Number.isFinite(b.bottom) && Array.isArray(b.wipe) && b.wipe.every((r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite))))
    && Array.isArray(c.splits) && c.splits.length === c.starts?.length && c.splits.every((a) => Array.isArray(a) && a.every(Number.isFinite))
    && Array.isArray(c.nums) && c.nums.length === c.starts.length && c.nums.every((n) => n === null || (Array.isArray(n) && n.length === 4 && n.every(Number.isFinite)))
    && Array.isArray(c.words) && c.words.length === c.starts.length && c.words.every((l) => l === null || (Array.isArray(l) && l.every((n) => Array.isArray(n) && n.length === 4 && n.every(Number.isFinite))))
    && [c.starts, c.ends, c.lead].every((l) => Array.isArray(l) && l.length === layout.measures.length && l.every(num)) && !!c.from && typeof c.from === 'object';
}
