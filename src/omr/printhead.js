/**
 * Leggio – Taktart, Tonart und Schlüssel am Zeilenanfang aus den Notenzeichen der PDF (siehe pdfglyphs.js).
 *
 * Liest Audiveris den Kopf einer Zeile falsch, geht danach kein Takt mehr auf und kaum eine Tonhöhe passt zum Druck:
 * Der Abgleich mit der PDF hielte die Partitur für ein anderes Stück und alles bliebe an Claude hängen. Der Kopf wird
 * deshalb zuerst berichtigt. Er hängt nur von den Taktkästen ab, nicht von den gelesenen Noten. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { replaceClefs, serializeXML } from './edit.js';
import { clefsOf } from './printcheck.js';
import { bySystem } from './printlayers.js';
import { yToPitch } from './staffdetect.js';

const FLATS = 'BEADGCF', SHARPS = 'FCGDAEB';
/** Steht hier in der Zeile ein Vorzeichen, das zu keiner Note gehört? Nur dann kann eine Tonart vorgezeichnet sein. */
const signature = (marks, st, from, to) => marks.some((g) => g.type === 'accidental' && g.x > from && g.x < to && g.y > st.top - st.spacing && g.y < st.bottom + st.spacing
  && !marks.some((h) => h.type === 'head' && h.x > g.x && h.x - g.x < 2.2 * st.spacing && Math.abs(h.y - g.y) < 0.3 * st.spacing));
const sameClef = (a, b) => a.sign === b.sign && a.line === b.line && (a.octaveChange || 0) === (b.octaveChange || 0);
const agreed = (list) => (list.length && list.every((v) => v !== null && JSON.stringify(v) === JSON.stringify(list[0])) ? list[0] : null);

/** Taktart einer Zeile aus Ziffern oder C-Zeichen zwischen zwei x-Werten: [Zähler, Nenner], bei C mit symbol. */
function timeIn(marks, st, from, to) {
  return bigTime(marks, st, from, to) || lineTime(marks, st, from, to);
}
const fraction = (beats, type) => (beats > 0 && beats <= 32 && [1, 2, 4, 8, 16, 32].includes(type) ? { beats, type } : null);

/** Übergroße Taktart, wie in Leadsheets: Die Ziffern ragen aus der Zeile, die obere steht in der oberen Hälfte, die untere tief. */
function bigTime(marks, st, from, to) {
  const s = st.spacing, mine = marks.filter((g) => g.type === 'time' && g.value !== undefined && g.size > 4.6 * s && g.x >= from && g.x < to && g.y > st.top - 2 * s && g.y < st.bottom + 2.5 * s).sort((a, b) => a.x - b.x);
  const near = mine.filter((g) => g.x - mine[0].x < 6 * s), high = Math.min(...near.map((g) => g.y)), low = Math.max(...near.map((g) => g.y));
  if (!(low - high > 2.5 * s && low - high < 5.5 * s) || Math.abs((low + high) / 2 - (st.top + st.bottom) / 2) > 1.5 * s) return null;
  const row = (y) => near.filter((g) => Math.abs(g.y - y) < 0.4 * s).map((g) => g.value).join('');
  return fraction(Number(row(high)), Number(row(low)));
}

function lineTime(marks, st, from, to) {
  const s = st.spacing, mine = marks.filter((g) => g.type === 'time' && g.x >= from && g.x < to && g.y > st.top - 0.5 * s && g.y < st.bottom + 0.5 * s).sort((a, b) => a.x - b.x);
  if (!mine.length) return null;
  if (mine[0].symbol) return { beats: mine[0].symbol === 'cut' ? 2 : 4, type: mine[0].symbol === 'cut' ? 2 : 4, symbol: mine[0].symbol };
  const near = mine.filter((g) => g.x - mine[0].x < 4 * s), row = (k) => near.filter((g) => Math.abs(g.y - (st.top + k * s)) < 0.6 * s).map((g) => g.value).join('');
  return fraction(Number(row(1)), Number(row(3)));
}

/** Vorzeichnung einer Zeile hinter ihrem Schlüssel: nur Zeichen in der Reihenfolge des Quintenzirkels zählen. */
function keyIn(marks, st, clef, to) {
  const s = st.spacing, signs = marks.filter((g) => g.type === 'accidental' && g.x > clef.x && g.x < to && g.y > st.top - 1.5 * s && g.y < st.bottom + 1.5 * s).sort((a, b) => a.x - b.x);
  const alter = signs[0]?.alter;
  if (Math.abs(alter ?? 0) !== 1) return 0;
  const order = alter < 0 ? FLATS : SHARPS;
  let n = 0;
  while (n < 7 && signs[n]?.alter === alter && yToPitch(st, signs[n].y, clef).step === order[n] && (!n || signs[n].x - signs[n - 1].x < 2 * s)) n++;
  return alter * n;
}

/**
 * Was der Druck an Taktart, Tonart und Schlüsseln anders zeigt als die Partitur.
 * @param {object} extracted  extractNotes(xml)
 * @param {Array} pages   Seiten wie für layoutNotes
 * @param {Array} placed  layoutNotes(...)
 * @param {Array<Array>} glyphs  readPageGlyphs je Seite
 * @returns {null|{times:Array<{measureIndex:number, beats:number, type:number, symbol?:string}>|null, keys:Array<{measureIndex:number, fifths:number}>,
 *   clefs:Array<{staff:number, from:number, list:Array}>, measures:number[]}} null: nichts zu berichtigen; times ersetzt alle Taktarten; measures = Takte, an denen etwas falsch steht
 */
export function readHeads(extracted, pages, placed, glyphs) {
  if (glyphs.flatMap((g) => g || []).filter((g) => g.type === 'head').length < 4) return null;
  const boxes = placed.filter((m) => m.box && m.status !== 'staves');
  if (!boxes.length || boxes.length < placed.length) return null; // ohne feste Zuordnung wäre der Takt geraten
  const sorted = pages.map((p, i) => bySystem(p, glyphs[i] || []));
  const times = [], keys = [], printed = Array.from({ length: extracted.staffCount }, () => []), at = Array.from({ length: extracted.staffCount }, () => null);
  const wrong = new Set(), wrongFrom = printed.map(() => null);
  let complete = true, timesClear = true, last = null, lineKey = null;

  for (const m of boxes) {
    const sys = pages[m.page - 1].systems[m.system], marks = sorted[m.page - 1][m.system], s = sys.spacing, mi = m.measureIndex;
    const first = !last || last.page !== m.page || last.system !== m.system;
    last = m;
    const start = m.box.x0 - 0.5 * s;
    const music = Math.min(m.box.x1, ...marks.filter((g) => ['head', 'rest'].includes(g.type) && g.x > start && g.x < m.box.x1).map((g) => g.x));
    // Hinter der letzten Note steht nur eine Ankündigung für die nächste Zeile
    const time = agreed(m.staves.map((st) => timeIn(marks, st, start, music)));
    if (time) times.push({ measureIndex: mi, ...time });
    else if (marks.some((g) => g.type === 'time' && g.x >= start && g.x < music && m.staves.some((st) => g.y > st.top - 0.5 * s && g.y < st.bottom + 0.5 * s))) timesClear = false; // etwa 3+2/8
    const clefs = clefsOf(pages[m.page - 1], sys, marks);
    if (first) lineKey = null;
    // Tonartwechsel mitten in der Zeile, den der Druck nicht zeigt: oft ein Vorzeichen vor der ersten Note
    if (!first && lineKey !== null && extracted.measures[mi].keyFifths !== lineKey) {
      if (m.staves.every((st) => signature(marks, st, start - 3 * s, music + 0.5 * s))) lineKey = null;
      else {
        // Einmal am Anfang genügt, danach gilt die Tonart weiter
        const same = keys.at(-1)?.fifths === lineKey && wrong.has(mi - 1) && extracted.measures[mi - 1].keyFifths === extracted.measures[mi].keyFifths;
        if (!same) keys.push({ measureIndex: mi, fifths: lineKey });
        wrong.add(mi);
      }
    }
    if (first) {
      // Der erste Kasten kann hinter dem Kopf der Zeile beginnen
      const heads = m.staves.map((_, k) => clefs[k]?.find((c) => c.x < sys.x0 + 6 * s && c.x < music));
      if (heads.some((c) => !c)) { complete = false; continue; }
      const headTime = time || agreed(m.staves.map((st) => timeIn(marks, st, sys.x0 - s, music)));
      if (headTime && !time) times.push({ measureIndex: mi, ...headTime });
      const end = Math.min(music, ...marks.filter((g) => g.type === 'time' && g.x > sys.x0 && g.x < music).map((g) => g.x));
      heads.forEach((c, k) => { if (wrongFrom[k] !== undefined && !sameClef(c, extracted.measures[mi].clefs[k])) { wrongFrom[k] ??= mi; wrong.add(mi); } });
      const key = agreed(m.staves.map((st, k) => keyIn(marks, st, heads[k], end)));
      lineKey = key;
      if (key !== null && key !== extracted.measures[mi].keyFifths) { keys.push({ measureIndex: mi, fifths: key }); wrong.add(mi); }
    }
    for (let k = 0; k < Math.min(m.staves.length, printed.length); k++) {
      const notes = m.notes.filter((n) => n.staff === k && !n.rest).sort((a, b) => a.x - b.x);
      for (const c of clefs[k]) {
        const mine = c.x >= start && c.x < m.box.x1, head = first && c.x < music && c.x < sys.x0 + 6 * s;
        if (!(mine || head) || (at[k] && sameClef(at[k], c))) continue;
        at[k] = c;
        const next = notes.find((n) => n.x > c.x), before = notes.some((n) => n.x < c.x);
        if (head || next || !notes.length) printed[k].push({ measureIndex: mi, noteId: next && before ? next.id : null, ...c });
        else if (mi + 1 < extracted.measures.length) printed[k].push({ measureIndex: mi + 1, noteId: null, ...c });
      }
    }
  }

  // Taktarten gelten nur, wenn die erste und alle weiteren lesbar sind; dann ersetzen sie alles, was in der Partitur steht
  let now = timesClear && times[0]?.measureIndex === 0 ? times[0] : null, k = 0;
  const off = now ? extracted.measures.filter((m, mi) => { while (times[k + 1]?.measureIndex <= mi) k++; now = times[k]; return now.beats !== m.timeSig[0] || now.type !== m.timeSig[1]; }).map((m) => m.index) : [];
  off.forEach((mi) => wrong.add(mi));
  const clefs = complete ? wrongFrom.flatMap((from, staff) => (from === null ? [] : [{ staff, from: 0, list: printed[staff] }])) : [];
  return off.length || keys.length || clefs.length ? { times: off.length ? times : null, keys, clefs, measures: [...wrong].sort((a, b) => a - b) } : null;
}

const el = (name, text = '', children = [], attrs = {}) => ({ name, attrs, children, text: String(text) });
const ORDER = ['footnote', 'level', 'divisions', 'key', 'time', 'staves', 'part-symbol', 'instruments', 'clef', 'staff-details', 'transpose', 'for-part', 'directive', 'measure-style'];

/** <key> oder <time> am Taktanfang setzen, eine vorhandene Angabe wird ersetzt. */
function setAttribute(m, node) {
  const first = m.children.findIndex((c) => ['note', 'backup', 'forward'].includes(c.name));
  let a = m.children.slice(0, first < 0 ? m.children.length : first).find((c) => c.name === 'attributes');
  if (!a) { a = el('attributes'); m.children.splice(m.children.findIndex((c) => c.name === 'print') + 1, 0, a); }
  a.children = a.children.filter((c) => c.name !== node.name);
  const at = a.children.findIndex((c) => ORDER.indexOf(c.name) > ORDER.indexOf(node.name));
  a.children.splice(at < 0 ? a.children.length : at, 0, node);
}

/** Taktart, Tonart und Schlüssel aus readHeads in die MusicXML schreiben. Tonhöhen und Notenwerte bleiben, wie sie sind. */
export function writeHeads(xmlText, extracted, { times, keys, clefs }) {
  let xml = xmlText;
  for (const { staff, from, list } of clefs) {
    const part = extracted.parts.findIndex((p) => staff >= p.firstStaff && staff < p.firstStaff + p.staves);
    xml = replaceClefs(xml, { part, staff: staff - extracted.parts[part].firstStaff + 1, from, clefs: list });
  }
  if (!times && !keys.length) return xml;
  const doc = parseXML(xml), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  for (const p of root.children.filter((c) => c.name === 'part')) {
    const measures = p.children.filter((c) => c.name === 'measure');
    if (times) for (const m of measures) {
      for (const a of m.children.filter((c) => c.name === 'attributes')) a.children = a.children.filter((c) => c.name !== 'time');
      m.children = m.children.filter((c) => c.name !== 'attributes' || c.children.length);
    }
    for (const t of times || []) if (measures[t.measureIndex]) setAttribute(measures[t.measureIndex], el('time', '', [el('beats', t.beats), el('beat-type', t.type)], t.symbol ? { symbol: t.symbol } : {}));
    for (const k of keys) if (measures[k.measureIndex]) setAttribute(measures[k.measureIndex], el('key', '', [el('fifths', k.fifths)]));
  }
  return serializeXML(root);
}
