/**
 * Leggio – ist alles, was gedruckt ist, auch in der Partitur?
 *
 * Alle anderen Prüfungen gehen von dem aus, was gelesen wurde, und finden nur Falsches. Was niemand gelesen hat, fällt
 * dabei nicht auf: Eine ganze Stimme in kleinen Köpfen fehlte einmal, und jeder Takt galt als richtig. Hier geht es
 * umgekehrt vom Druck aus. Jedes Zeichen einer exportierten PDF muss beim Lesen gebraucht worden sein (printread.js)
 * oder einen anderen bekannten Zweck haben. Was übrig bleibt, macht seinen Takt zu einem offenen. Das gilt besonders für
 * Zeichen, die Leggio nicht kennt, und für ihre Spuren: Hälse und Hilfslinien ohne Kopf. Läuft ohne DOM.
 */

import { timeIn } from './printhead.js';
import { barRepeats, bySystem } from './printlayers.js';

/** Zeichen, von denen Töne, Dauern oder Takte abhängen. Alles andere (Akzente, Bögen, Beiwerk) prüfen andere Stellen. */
const NEEDED = new Set(['head', 'rest', 'flag', 'beam', 'dot', 'accidental', 'digit', 'ottava', 'barrepeat', 'cross', 'slash', 'unknown']);
const mid = (g) => g.x + (g.w || 0) / 2;

/**
 * @param {object} extracted  extractNotes(xml), für die Taktarten
 * @param {Array} pages    Seiten wie für layoutNotes
 * @param {Array} placed   layoutNotes(...)
 * @param {Array<Array>} glyphs  readPageGlyphs je Seite
 * @param {Array} reads    readPrint(...)
 * @returns {Array<Array<{type:string, x:number, y:number}>>} je Takt die Zeichen, für die es keine Erklärung gibt; type auch 'stem' (Hals ohne Kopf) und 'ledger' (Hilfslinie ohne Kopf)
 */
export function uncovered(extracted, pages, placed, glyphs, reads) {
  const out = placed.map(() => []), sorted = pages.map((p, i) => bySystem(p, glyphs[i] || []));
  const repeats = barRepeats(placed, sorted), used = new Set(reads.flatMap((r) => (r?.used ? [...r.used] : [])));
  pages.forEach((page, pi) => page.systems.forEach((sys, si) => {
    const bars = placed.filter((p) => p.box && p.page === pi + 1 && p.system === si).sort((a, b) => a.box.x0 - b.box.x0);
    if (!bars.length) return;
    const s = sys.spacing, marks = sorted[pi][si], staves = sys.staffIdx.map((k) => page.staves[k]);
    const barOf = (x) => bars.find((b) => x >= b.box.x0 - 0.3 * s && x < b.box.x1 - 0.3 * s) || (x < bars[0].box.x0 ? bars[0] : bars.at(-1));
    const heads = marks.filter((g) => ['head', 'cross', 'slash', 'unknown'].includes(g.type)), rests = marks.filter((g) => g.type === 'rest');
    const music = [...heads, ...rests];
    const report = (g, type = g.type) => out[barOf(mid(g)).measureIndex]?.push({ type, x: mid(g), y: g.y });
    const inStaff = (y, by = 0) => staves.some((st) => y > st.top - by * s && y < st.bottom + by * s);
    for (const bar of bars) {
      const first = Math.min(...music.map(mid).filter((x) => x > bar.box.x0 && x < bar.box.x1), bar.box.x1), sig = extracted.measures[bar.measureIndex].timeSig;
      const time = marks.filter((g) => g.type === 'time' && g.x > bar.box.x0 - 0.5 * s && g.x < first && inStaff(g.y, 2.5)
        && !marks.some((o) => o.type === 'barrepeat' && Math.abs(mid(o) - mid(g)) < 1.5 * s)).sort((a, b) => a.x - b.x);
      const said = time.some((g) => g.symbol) ? time.filter((g) => g.symbol).map((g) => (g.symbol === 'cut' ? '2/2' : '4/4')) : staves.map((st) => {
        const mine = time.filter((g) => g.y > st.top - 2.5 * s && g.y < st.bottom + 2.5 * s), half = mine.length && (Math.min(...mine.map((g) => g.y)) + Math.max(...mine.map((g) => g.y))) / 2;
        const row = (up) => mine.filter((g) => (g.y < half) === up).map((g) => g.value).join('');
        const read = mine.length ? timeIn(marks, st, bar.box.x0 - 0.5 * s, first) : null; // „6/8 (3/4)“, „3 + 2 / 8“
        return read ? `${read.beats}/${read.type}` : mine.length ? `${row(true)}/${row(false)}` : null;
      });
      if (time.length && said.some((t) => t && t !== sig.join('/'))) report(time[0]);
    }
    for (const g of marks) {
      if (used.has(g)) continue;
      if (g.type === 'line') { const type = trace(g); if (type) report(g, type); continue; }
      if (!NEEDED.has(g.type) || explained(g)) continue;
      report(g);
    }

    function explained(g) {
      const bar = barOf(mid(g));
      if (g.type === 'accidental') {
        // Vorzeichnung am Anfang eines Takts oder als Ankündigung hinter der letzten Note der Zeile
        const own = music.filter((o) => mid(o) > bar.box.x0 && mid(o) < bar.box.x1).map((o) => o.x);
        return inStaff(g.y, 1) && ((g.x < Math.min(...own) && asKey(bar, g)) || (bar === bars.at(-1) && g.x > Math.max(...own)) || !own.length);
      }
      // Wiederholungszeichen über der Zeile gelten der Begleitung; in der Zeile müssen sie gelesen sein
      if (g.type === 'barrepeat') return !inStaff(g.y, 0.5) || (repeats.has(bar.measureIndex) && !reads[bar.measureIndex]?.problems.includes('repeat'));
      // „(8)“ am Zeilenanfang über einem Wiederholungszeichen: Die Oktave steckt schon in den Tönen, die es holt
      if (g.type === 'ottava') return repeats.has(bar.measureIndex) && !reads[bar.measureIndex]?.problems.includes('repeat');
      if (g.type === 'beam') return !(g.h < 1.2 * s) || beyond(g);
      if (g.type === 'dot') return beyond(g);
      if (g.type === 'digit') return g.maybe || beyond(g) || g.value < 3; // Nummern der Klammern und Fingersätze weit weg von den Noten
      return false;
    }
    /** Zeigt die Vorzeichnung, zu der g gehört, dieselbe Tonart wie die Partitur? */
    function asKey(bar, g) {
      const k = staves.findIndex((st) => g.y > st.top - s && g.y < st.bottom + s), st = staves[k], first = Math.min(...music.map((o) => o.x).filter((x) => x > bar.box.x0), bar.box.x1);
      const mine = marks.filter((o) => o.type === 'accidental' && !used.has(o) && barOf(mid(o)) === bar && o.x < first && o.y > st.top - s && o.y < st.bottom + s && o.alter !== 0);
      const m = extracted.measures[bar.measureIndex], fifths = m.staffFifths?.[k] ?? m.keyFifths ?? 0;
      return mine.every((o) => o.alter === Math.sign(fifths)) && mine.length === Math.abs(fifths);
    }
    /** So weit weg von Zeile und Noten, dass es zu keiner gehören kann (etwa das Tempo „♩ = 120“). */
    function beyond(g) { return !inStaff(g.y, 3) && !music.some((o) => Math.abs(mid(o) - mid(g)) < 4 * s && Math.abs(o.y - g.y) < 4 * s); }
    /** Spuren eines Zeichens, das niemand kennt: Hals oder Hilfslinie, an denen nichts sitzt. */
    function trace(g) {
      const high = Math.abs(g.y - g.y1), wide = Math.abs(g.x - g.x1);
      if (wide < 0.05 * s && high > 2.3 * s && high < 7 * s) {
        const y0 = Math.min(g.y, g.y1), y1 = Math.max(g.y, g.y1);
        if (!inStaff(y0, 2.5) || !inStaff(y1, 2.5) || staves.some((st) => y0 < st.top + 0.3 * s && y1 > st.bottom - 0.3 * s)) return null; // Klammern und Taktstriche
        if (bars.some((b) => Math.abs(g.x - b.box.x0) < s || Math.abs(g.x - b.box.x1) < s)) return null;
        const joined = marks.some((o) => o.type === 'line' && o !== g && Math.abs(o.y - o.y1) < 0.1 * s && Math.abs(o.x1 - o.x) > 2 * s && [o.x, o.x1].some((x) => Math.abs(x - g.x) < 0.2 * s) && [y0, y1].some((y) => Math.abs(y - o.y) < 0.2 * s));
        return joined || heads.some((h) => h.x < g.x + 0.6 * s && h.x + h.w > g.x - 0.6 * s && h.y > y0 - 1.2 * s && h.y < y1 + 2.6 * s) ? null : 'stem';
      }
      if (high < 0.05 * s && wide > 1.2 * s && wide < 2.6 * s && !g.dashed) {
        const near = staves.some((st) => [1, 2, 3, 4, 5].some((n) => Math.abs(st.top - n * s - g.y) < 0.12 * n * s + 0.05 * s || Math.abs(g.y - st.bottom - n * s) < 0.12 * n * s + 0.05 * s));
        return !near || music.some((h) => h.x < Math.max(g.x, g.x1) && h.x + h.w > Math.min(g.x, g.x1)) ? null : 'ledger';
      }
      return null;
    }
  }));
  return out;
}

/**
 * Taktzahlen am Zeilenanfang, wie sie gedruckt sind.
 * @param {Array<{analysis:object, texts:Array}>} pages
 * @returns {Array<{measureIndex:number, printed:number}>} in Reihenfolge der Takte
 */
export function printedNumbers(pages, placed) {
  const found = [];
  pages.forEach(({ analysis, texts = [] }, pi) => analysis.systems.forEach((sys, si) => {
    const s = sys.spacing, st = analysis.staves[sys.staffIdx[0]];
    const first = placed.filter((p) => p.box && p.page === pi + 1 && p.system === si).sort((a, b) => a.box.x0 - b.box.x0)[0];
    const label = texts.filter((t) => /^\s*\d{1,4}\s*$/.test(t.text) && t.y < st.top && t.y > st.top - 6 * s && t.x0 < st.x0 + 4 * s && t.x0 > st.x0 - 6 * s);
    if (first && label.length === 1) found.push({ measureIndex: first.measureIndex, printed: Number(label[0].text) });
  }));
  return found;
}

/**
 * Stimmt die Taktzählung? An jedem Zeilenanfang steht die Nummer des Takts im Druck, ganz unabhängig von allem, was gelesen wurde.
 * Ein Auftakt zählt nicht mit: Gemeldet wird nur, wo sich der Abstand zwischen Druck und Partitur ändert.
 * Auch ein Takt, den ein Wiederholungszeichen oder Doppelstrich teilt (2 + 1 Viertel), zählt im Druck nur einmal.
 * @param {Array<{analysis:object, texts:Array}>} pages
 * @param {{measures:Array}|null} [rhythm]  checkRhythm(xml), für geteilte Takte
 * @param {number[]} [starts]  Takte, mit denen ein weiterer Satz beginnt
 * @returns {Array<{measureIndex:number, printed:number, off:number}>} off = so viele Takte hat die Partitur seit der letzten stimmigen Zeile zu viel
 */
export function countGaps(pages, placed, rhythm = null, starts = []) {
  const found = printedNumbers(pages, placed), bars = rhythm?.measures || [], part = (m) => m?.capacity > 0 && m.filled > 1e-6 && m.filled < m.capacity - 1e-6;
  const split = [];
  bars.forEach((b, i) => {
    const a = bars[i - 1], line = a && (a.boundary.rightRepeat || a.boundary.rightDouble || b.boundary.leftRepeat || b.boundary.leftDouble);
    if (line && !split.includes(i - 1) && part(a) && part(b) && a.capacity === b.capacity && Math.abs(a.filled + b.filled - a.capacity) < 1e-6) split.push(i);
  });
  const count = (mi) => mi + 1 - split.filter((i) => i <= mi).length;
  // Jeder Satz zählt für sich, meist fängt er wieder bei 1 an
  return [0, ...starts].flatMap((from, k, all) => {
    const mine = found.filter((f) => f.measureIndex >= from && !(f.measureIndex >= all[k + 1]));
    const rising = mine.every((f, i) => !i || f.printed > mine[i - 1].printed);
    if (mine.length < 2 || !rising) return []; // keine Taktzahlen, etwa Übungsnummern
    const leads = [0, from].map((before) => count(mine[0].measureIndex) - (before && count(before - 1)) - mine[0].printed), own = leads[0] === 0 || leads[0] === 1 || !from ? 0 : 1;
    const base = own ? count(from - 1) : 0;
    let shift = [0, 1].includes(leads[own]) ? leads[own] : 0;
    return mine.flatMap((f) => {
      const now = count(f.measureIndex) - base - f.printed, off = now - shift;
      shift = now;
      return off ? [{ ...f, off }] : [];
    });
  });
}
