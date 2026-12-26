/**
 * Leggio – Taktart, Tonart und Schlüssel am Zeilenanfang aus den Notenzeichen der PDF (siehe pdfglyphs.js).
 *
 * Liest Audiveris den Kopf einer Zeile falsch, geht danach kein Takt mehr auf und kaum eine Tonhöhe passt zum Druck:
 * Der Abgleich mit der PDF hielte die Partitur für ein anderes Stück und alles bliebe an Claude hängen. Der Kopf wird
 * deshalb zuerst berichtigt. Er hängt nur von den Taktkästen ab, nicht von den gelesenen Noten. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { replaceClefs, serializeXML } from './edit.js';
import { extractNotes } from './notes.js';
import { clefsOf } from './printcheck.js';
import { bySystem } from './printlayers.js';
import { yToPitch } from './staffdetect.js';

const FLATS = 'BEADGCF', SHARPS = 'FCGDAEB';
/** Vorzeichen direkt vor einem Kopf auf gleicher Höhe. */
const ownedByNote = (marks, g, s) => marks.some((h) => h.type === 'head' && h.x > g.x && h.x - g.x < 2.2 * s && Math.abs(h.y - g.y) < 0.3 * s);
/** Steht hier in der Zeile ein Vorzeichen, das zu keiner Note gehört? Nur dann kann eine Tonart vorgezeichnet sein. */
const signature = (marks, st, from, to) => marks.some((g) => g.type === 'accidental' && g.x > from && g.x < to && g.y > st.top - st.spacing && g.y < st.bottom + st.spacing
  && !ownedByNote(marks, g, st.spacing));
const sameClef = (a, b) => a.sign === b.sign && a.line === b.line && (a.octaveChange || 0) === (b.octaveChange || 0);
const agreed = (list) => (list.length && list.every((v) => v !== null && JSON.stringify(v) === JSON.stringify(list[0])) ? list[0] : null);

/** Taktart einer Zeile aus Ziffern oder C-Zeichen zwischen zwei x-Werten: [Zähler, Nenner], bei C mit symbol. */
export function timeIn(marks, st, from, to) {
  return bigTime(marks, st, from, to, 4.6) || lineTime(marks, st, from, to) || bigTime(marks, st, from, to, 3.8);
}
const fraction = (beats, type) => (beats > 0 && beats <= 32 && [1, 2, 4, 8, 16, 32].includes(type) ? { beats, type } : null);

/**
 * Übergroße Taktart, wie in Leadsheets: Die Ziffern ragen aus der Zeile, die obere steht in der oberen Hälfte, die untere tief.
 * Die Schrift selbst kann dabei gewöhnlich groß sein: Petaluma hat hohe Ziffern, die weiter auseinander stehen.
 */
function bigTime(marks, st, from, to, least) {
  const s = st.spacing, mine = marks.filter((g) => g.type === 'time' && g.value !== undefined && g.size > least * s && g.x >= from && g.x < to && g.y > st.top - 2 * s && g.y < st.bottom + 2.5 * s).sort((a, b) => a.x - b.x);
  const near = mine.filter((g) => g.x - mine[0].x < 6 * s), high = Math.min(...near.map((g) => g.y)), low = Math.max(...near.map((g) => g.y));
  if (!(low - high > 2.5 * s && low - high < 5.5 * s) || Math.abs((low + high) / 2 - (st.top + st.bottom) / 2) > 1.5 * s) return null;
  const row = (y) => near.filter((g) => Math.abs(g.y - y) < 0.4 * s).map((g) => g.value).join('');
  return fraction(Number(row(high)), Number(row(low)));
}

function lineTime(marks, st, from, to) {
  const s = st.spacing, mine = marks.filter((g) => g.type === 'time' && g.x >= from && g.x < to && g.y > st.top - 0.5 * s && g.y < st.bottom + 0.5 * s).sort((a, b) => a.x - b.x);
  if (!mine.length) return null;
  if (mine[0].symbol) return { beats: mine[0].symbol === 'cut' ? 2 : 4, type: mine[0].symbol === 'cut' ? 2 : 4, symbol: mine[0].symbol };
  const near = mine.filter((g) => g.x - mine[0].x < 6 * s);
  /** Zahlen einer Reihe; Ziffern, zwischen denen mehr als `gap` Platz ist, gehören nicht zusammen („3 + 2“) */
  const row = (k, gap) => near.filter((g) => Math.abs(g.y - (st.top + k * s)) < 0.6 * s).reduce((out, g) => {
    const last = out.at(-1);
    if (last && g.x - last.x1 < gap) { last.n = last.n * 10 + g.value; last.x1 = g.x + g.w; } else out.push({ n: g.value, x1: g.x + g.w });
    return out;
  }, []).map((o) => o.n);
  // „3 + 2 / 8“ zählt zusammen; „6/8 (3/4)“ sind zwei Schreibweisen für dieselbe Länge, es gilt die erste
  for (const gap of [0.45 * s, -Infinity]) {
    const over = row(1, gap), under = row(3, gap), parts = over.map((n, i) => fraction(n, under[under.length === 1 ? 0 : i]));
    if (!parts.length || parts.some((p) => !p) || (under.length > 1 && under.length !== over.length)) continue;
    if (parts.every((p) => p.type === parts[0].type)) return fraction(parts.reduce((sum, p) => sum + p.beats, 0), parts[0].type);
    if (parts.every((p) => p.beats / p.type === parts[0].beats / parts[0].type)) return parts[0];
  }
  return null;
}

/** Vorzeichnung einer Zeile hinter ihrem Schlüssel: nur Zeichen in der Reihenfolge des Quintenzirkels zählen. */
function keyIn(marks, st, clef, to) {
  const s = st.spacing, signs = marks.filter((g) => g.type === 'accidental' && g.x > clef.x && g.x < to && g.y > st.top - 1.5 * s && g.y < st.bottom + 1.5 * s && !ownedByNote(marks, g, s)).sort((a, b) => a.x - b.x);
  const alter = signs[0]?.alter;
  if (Math.abs(alter ?? 0) !== 1) return 0;
  const order = alter < 0 ? FLATS : SHARPS;
  let n = 0;
  while (n < 7 && signs[n]?.alter === alter && yToPitch(st, signs[n].y, clef).step === order[n] && (!n || signs[n].x - signs[n - 1].x < 2 * s)) n++;
  return alter * n;
}

/** Neue Vorzeichnung mitten in der Zeile; Auflösungszeichen davor heben nur die alte auf. null: nicht zu lesen. */
function newKey(marks, st, clef, from, to) {
  if (!clef) return null;
  const signs = marks.filter((g) => g.type !== 'accidental' || g.alter !== 0), key = keyIn(signs, st, { ...clef, x: from }, to);
  return key || (signature(signs, st, from, to) ? null : 0);
}

/**
 * Was der Druck an Taktart, Tonart und Schlüsseln anders zeigt als die Partitur.
 * @param {object} extracted  extractNotes(xml)
 * @param {Array} pages   Seiten wie für layoutNotes
 * @param {Array} placed  layoutNotes(...)
 * @param {Array<Array>} glyphs  readPageGlyphs je Seite
 * @param {{allClefs?:boolean}} [o]  allClefs: auch Zeilen, in denen kein Schlüssel falsch ist (printengine.js: Wechsel mitten im Takt)
 * @returns {null|{times:Array<{measureIndex:number, beats:number, type:number, symbol?:string}>|null, keys:Array<{measureIndex:number, fifths:number, part?:number, row?:number}>,
 *   clefs:Array<{staff:number, from:number, list:Array}>, measures:number[]}} null: nichts zu berichtigen; keys ohne part gelten für alle Stimmen, mit row nur für diese Zeile der Stimme; times ersetzt alle Taktarten; measures = Takte, an denen etwas falsch steht
 */
export function readHeads(extracted, pages, placed, glyphs, { allClefs = false } = {}) {
  if (glyphs.flatMap((g) => g || []).filter((g) => g.type === 'head').length < 4) return null;
  const boxes = placed.filter((m) => m.box && m.status !== 'staves');
  if (!boxes.length || boxes.length < placed.length) return null; // ohne feste Zuordnung wäre der Takt geraten
  const sorted = pages.map((p, i) => bySystem(p, glyphs[i] || []));
  const times = [], keys = [], printed = Array.from({ length: extracted.staffCount }, () => []), at = Array.from({ length: extracted.staffCount }, () => null);
  const wrong = new Set(), wrongFrom = printed.map(() => null);
  let complete = true, timesClear = true, last = null, tail = 0, lineKeys = [];

  const blank = !extracted.measures.some((m) => m.notes.some((n) => !n.rest)); // leere Partitur (printskeleton.js): Ihre Tonart sagt nichts
  const rowsOf = (list, part) => list.slice(part.firstStaff, part.firstStaff + part.staves);
  const readKey = (mi, k) => extracted.measures[mi].staffFifths[k];
  /** Tonart, die nach den Einträgen bis hierher in der Datei gilt, je Zeile. Eine Berichtigung wirkt weiter, bis die nächste kommt. */
  const inForce = [];
  const setKeys = (mi, printedKeys) => {
    for (let k = 0; k < extracted.staffCount; k++) if (!mi || readKey(mi, k) !== readKey(mi - 1, k)) inForce[k] = readKey(mi, k);
    // Was sich nicht lesen lässt, gilt weiter wie bisher
    const want = inForce.map((key, k) => printedKeys[k] ?? key);
    if (want.some((key, k) => key !== readKey(mi, k))) wrong.add(mi);
    if (want.some((key, k) => key !== inForce[k])) {
      if (agreed(want) !== null) keys.push({ measureIndex: mi, fifths: want[0] });
      else extracted.parts.forEach((part, p) => {
        const mine = rowsOf(want, part), was = rowsOf(inForce, part);
        if (mine.every((key, row) => key === was[row])) return;
        if (agreed(mine) !== null) keys.push({ measureIndex: mi, fifths: mine[0], part: p });
        else mine.forEach((key, row) => keys.push({ measureIndex: mi, fifths: key, part: p, row }));
      });
    }
    want.forEach((key, k) => { inForce[k] = key; });
  };
  /**
   * Die Zeilen eines Instruments haben dieselbe Vorzeichnung; sonst ist eine verlesen und die bisherige gilt weiter. Steht aber
   * in mehreren Systemen derselbe Unterschied, ist er gemeint: Bartók gibt den Händen verschiedene Vorzeichen.
   */
  const settled = (signed) => extracted.parts.flatMap((part) => {
    const mine = rowsOf(signed, part), key = agreed(mine);
    return key !== null || meant.has(`${part.firstStaff}:${mine}`) ? mine : mine.map(() => null);
  });
  /** Schlüssel und Vorzeichnung am Zeilenanfang; der erste Kasten kann hinter ihnen beginnen. */
  const headOf = (m) => {
    const sys = pages[m.page - 1].systems[m.system], marks = sorted[m.page - 1][m.system], s = sys.spacing, music = musicOf(m, marks, s);
    const clefs = clefsOf(pages[m.page - 1], sys, marks), heads = m.staves.map((_, k) => clefs[k]?.find((c) => c.x < sys.x0 + 6 * s && c.x < music));
    const end = Math.min(music, ...marks.filter((g) => g.type === 'time' && g.x > sys.x0 && g.x < music).map((g) => g.x));
    return { heads, signed: heads.some((c) => !c) ? null : m.staves.map((st, k) => keyIn(marks, st, heads[k], end)) };
  };
  const musicOf = (m, marks, s) => Math.min(m.box.x1, ...marks.filter((g) => ['head', 'rest'].includes(g.type) && g.x > m.box.x0 - 0.5 * s && g.x < m.box.x1).map((g) => g.x));
  const starts = boxes.filter((m, i) => !i || boxes[i - 1].page !== m.page || boxes[i - 1].system !== m.system), said = new Map(), meant = new Set();
  for (const { signed } of starts.map(headOf)) if (signed) for (const part of extracted.parts) {
    const mine = rowsOf(signed, part), id = `${part.firstStaff}:${mine}`;
    if (agreed(mine) === null) said.set(id, (said.get(id) || 0) + 1);
  }
  for (const [id, n] of said) if (n > 1 && n > starts.length / 4) meant.add(id);

  for (const m of boxes) {
    const sys = pages[m.page - 1].systems[m.system], marks = sorted[m.page - 1][m.system], s = sys.spacing, mi = m.measureIndex;
    const first = !last || last.page !== m.page || last.system !== m.system;
    last = m;
    const start = m.box.x0 - 0.5 * s;
    const music = musicOf(m, marks, s);
    // Hinter der letzten Note steht nur eine Ankündigung für die nächste Zeile
    const time = agreed(m.staves.map((st) => timeIn(marks, st, start, music)));
    if (time) times.push({ measureIndex: mi, ...time });
    else if (marks.some((g) => g.type === 'time' && g.x >= start && g.x < music && m.staves.some((st) => g.y > st.top - 0.5 * s && g.y < st.bottom + 0.5 * s))) timesClear = false; // etwa 3+2/8
    const clefs = clefsOf(pages[m.page - 1], sys, marks);
    if (first) lineKeys = [];
    // Der Wechsel kann schon vor dem Taktstrich stehen, hinter der letzten Note des Takts davor
    const from = first ? start : Math.min(start - 3 * s, tail);
    tail = Math.max(start, ...marks.filter((g) => ['head', 'rest'].includes(g.type) && g.x > start && g.x < m.box.x1).map((g) => g.x + g.w));
    // Tonartwechsel mitten in der Zeile. Oft steht vor der ersten Note nur ihr Vorzeichen; darum müssen ihn alle Zeilen zeigen
    if (!first) {
      const to = music + 0.5 * s, other = !blank && lineKeys.some((key, k) => key !== null && key !== readKey(mi, k)), all = m.staves.every((st) => signature(marks, st, from, to));
      if (other || all) for (const part of extracted.parts) {
        const rows = rowsOf(m.staves, part);
        if (!rows.every((st) => signature(marks, st, from, to))) continue;
        const read = rows.map((st, k) => newKey(marks, st, at[part.firstStaff + k], from, to)), key = agreed(read);
        if (other || key !== null) read.forEach((_, k) => { lineKeys[part.firstStaff + k] = key; });
      }
    }
    if (!first) setKeys(mi, lineKeys);
    if (first) {
      const { heads, signed } = headOf(m);
      if (!signed) { complete = false; setKeys(mi, []); continue; }
      const headTime = time || agreed(m.staves.map((st) => timeIn(marks, st, sys.x0 - s, music)));
      if (headTime && !time) times.push({ measureIndex: mi, ...headTime });
      // Steht vor der ersten Note gleich noch ein Wechsel, gilt er ab dem Taktanfang; ebenso in einem Takt, der leer geblieben ist
      const until = m.notes.some((n) => !n.rest) ? music : m.box.x1;
      heads.forEach((c, k) => { if (wrongFrom[k] !== undefined && ![c, clefs[k].findLast((o) => o.x < until)].some((o) => sameClef(o, extracted.measures[mi].clefs[k]))) { wrongFrom[k] ??= mi; wrong.add(mi); } });
      lineKeys = settled(signed); // je Stimme: Klarinetten und Hörner haben eine andere Vorzeichnung als die Streicher
      setKeys(mi, lineKeys);
    }
    for (let k = 0; k < Math.min(m.staves.length, printed.length); k++) {
      const notes = m.notes.filter((n) => n.staff === k && !n.rest).sort((a, b) => a.x - b.x);
      for (const c of clefs[k]) {
        const mine = c.x >= start && c.x < m.box.x1, head = first && c.x < music && c.x < sys.x0 + 6 * s;
        if (!(mine || head) || (at[k] && sameClef(at[k], c))) continue;
        at[k] = c;
        const put = (o) => { const had = printed[k].at(-1); if (had && !had.noteId && !o.noteId && had.measureIndex === o.measureIndex) printed[k].pop(); printed[k].push(o); };
        const st = m.staves[k], rests = [...marks.filter((g) => g.type === 'rest' && g.x >= start && g.x < m.box.x1 && g.y > st.top - s && g.y < st.bottom + s), ...(blank ? [] : m.notes.filter((n) => n.staff === k && n.rest))];
        const next = notes.find((n) => n.x > c.x), before = notes.some((n) => n.x < c.x) || rests.some((g) => g.x < c.x);
        // Ohne Noten in der Zeile: Hinter der letzten Pause gilt der Schlüssel erst ab dem nächsten Takt
        if (head || next || (!notes.length && !(rests.length && rests.every((g) => g.x < c.x)))) put({ measureIndex: mi, noteId: next && before ? next.id : null, ...c });
        else if (mi + 1 < extracted.measures.length) put({ measureIndex: mi + 1, noteId: null, ...c });
      }
    }
  }

  // Taktarten gelten nur, wenn die erste und alle weiteren lesbar sind; dann ersetzen sie alles, was in der Partitur steht. Eine
  // leere Partitur hat nichts Besseres: Wo dort eine Angabe unlesbar ist, geht der Takt nicht auf und bleibt offen
  let now = (timesClear || blank) && times[0]?.measureIndex === 0 ? times[0] : null, k = 0;
  const off = now ? extracted.measures.filter((m, mi) => { while (times[k + 1]?.measureIndex <= mi) k++; now = times[k]; return now.beats !== m.timeSig[0] || now.type !== m.timeSig[1]; }).map((m) => m.index) : [];
  off.forEach((mi) => wrong.add(mi));
  const clefs = complete ? wrongFrom.flatMap((from, staff) => (from === null && !allClefs ? [] : [{ staff, from: 0, list: printed[staff] }])) : [];
  return off.length || keys.length || clefs.length ? { times: off.length ? times : null, keys, clefs, measures: [...wrong].sort((a, b) => a - b) } : null;
}

const el = (name, text = '', children = [], attrs = {}) => ({ name, attrs, children, text: String(text) });
const ORDER = ['footnote', 'level', 'divisions', 'key', 'time', 'staves', 'part-symbol', 'instruments', 'clef', 'staff-details', 'transpose', 'for-part', 'directive', 'measure-style'];

/** <key> oder <time> am Taktanfang setzen, eine vorhandene Angabe wird ersetzt. */
function setAttribute(m, node) {
  const first = m.children.findIndex((c) => ['note', 'backup', 'forward'].includes(c.name));
  let a = m.children.slice(0, first < 0 ? m.children.length : first).find((c) => c.name === 'attributes');
  if (!a) { a = el('attributes'); m.children.splice(m.children.findIndex((c) => c.name === 'print') + 1, 0, a); }
  // Eine Tonart nur für eine Zeile lässt die der anderen stehen
  a.children = a.children.filter((c) => c.name !== node.name || (node.attrs.number && c.attrs.number && c.attrs.number !== node.attrs.number));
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
  for (const [pi, p] of root.children.filter((c) => c.name === 'part').entries()) {
    const measures = p.children.filter((c) => c.name === 'measure');
    if (times) for (const m of measures) {
      for (const a of m.children.filter((c) => c.name === 'attributes')) a.children = a.children.filter((c) => c.name !== 'time');
      m.children = m.children.filter((c) => c.name !== 'attributes' || c.children.length);
    }
    for (const t of times || []) if (measures[t.measureIndex]) setAttribute(measures[t.measureIndex], el('time', '', [el('beats', t.beats), el('beat-type', t.type)], t.symbol ? { symbol: t.symbol } : {}));
    for (const k of keys) if ((k.part ?? pi) === pi && measures[k.measureIndex]) setAttribute(measures[k.measureIndex], el('key', '', [el('fifths', k.fifths)], k.row === undefined ? {} : { number: String(k.row + 1) }));
  }
  return serializeXML(root);
}

/**
 * Jeden Schlüsselwechsel dort eintragen, wo er zwischen den gelesenen Noten gedruckt ist. Zweimal: Unter dem falschen Schlüssel
 * liegt eine Note im Bild daneben, und der Wechsel geriete hinter sie.
 * @param {(extracted) => Array} layout  legt die Noten auf die Seiten (layoutNotes)
 */
export function placeClefs(xml, pages, glyphs, layout) {
  for (let i = 0; i < 2; i++) {
    const extracted = extractNotes(xml), heads = readHeads(extracted, pages, layout(extracted), glyphs, { allClefs: true });
    if (heads) xml = writeHeads(xml, extracted, heads);
  }
  return xml;
}
