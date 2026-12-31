/**
 * Leggio – gedruckte Akkordsymbole („Gm/D“, „Cmaj7“) aus dem Text der PDF lesen und als <harmony> in die MusicXML schreiben.
 *
 * Audiveris und homr lassen Akkordsymbole weg. In einer PDF aus einem Notensatzprogramm stehen sie als Text mit Lage.
 * Sibelius nimmt dafür eigene Schriften, deren Zeichen erst zu übersetzen sind; bei allen anderen Schriften entscheidet
 * das ganze Stück, ob eine Textsorte Akkorde sind, denn ein einzelnes „A“ kann auch ein Abschnitt sein. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { isGerman, noteName, readChord } from '../score/chords.js';
import { isChordFont } from './pdfglyphs.js';
import { tr } from '../i18n.js';
import { serializeXML } from './edit.js';
import { extractNotes } from './notes.js';

const EPS = 1e-6;
const el = (name, text = '', children = [], attrs = {}) => ({ name, attrs, children, text: String(text) });
const kids = (n, name) => n.children.filter((c) => c.name === name);
const num = (n, name) => Number(kids(n, name)[0]?.text) || 0;

/** Belegung der Akkordschriften von Sibelius, abgelesen an Reprise Chords. */
const SIBELIUS = { '¨': 'b', '©': '#', '‹': 'm', º: '°', '°': '°', Ø: 'ø', '“': 'sus' };
/** SMuFL: Vorzeichen und Akkordzeichen */
const SMUFL = { '\uE260': 'b', '\uE262': '#', '\uED60': 'b', '\uED62': '#', '\uE870': '°', '\uE871': 'ø', '\uE872': '+', '\uE873': '^', '\uE874': 'm', '♭': 'b', '♯': '#', '△': '^', 'Δ': '^', '∆': '^' };
const major = (s) => s.replace(/\^(?=\d)/g, 'maj').replace(/\^/g, 'maj7');

/** Text eines Stücks in der Schreibweise von readChord. */
export function decodeChord(text, font = '') {
  if (isChordFont(font)) return major(text.replace(/„ˆˆ/g, 'add').replace(/./gu, (c) => SIBELIUS[c] || c));
  return major(text.replace(/./gu, (c) => SMUFL[c] || c));
}

/** Wörter einer Seite: Textstücke, die dicht aneinander stehen, gehören zusammen (Grundton, Vorzeichen und Hochzahl sind oft einzeln). */
function wordsOf(texts) {
  const bits = texts.filter((t) => !t.music && t.text.trim() && Number.isFinite(t.x0)).flatMap((t) => {
    const w = (t.x1 - t.x0) / t.text.length;
    return [...t.text.matchAll(/\S+/g)].map((m) => ({ text: decodeChord(m[0], t.font), chords: isChordFont(t.font), x0: t.x0 + m.index * w, x1: t.x0 + (m.index + m[0].length) * w, y: t.y, size: t.size || 10, font: t.font || '' }));
  });
  const out = [];
  for (const b of bits.sort((p, q) => p.x0 - q.x0)) {
    const w = out.findLast((o) => Math.abs(o.y - b.y) < 0.6 * o.size && b.x0 - o.x1 < 0.12 * o.size && b.x0 - o.x1 > -0.4 * o.size && o.chords === b.chords);
    if (w) { w.text += b.text; w.x1 = Math.max(w.x1, b.x1); } else out.push({ ...b });
  }
  return out;
}

/** Zählzeiten in Vierteln; 6/8, 9/8 und 12/8 zählen in punktierten Vierteln. */
const pulse = ([beats, unit]) => (unit === 8 && beats % 3 === 0 && beats > 3 ? 1.5 : 4 / unit);

/**
 * Stellen eines Takts, an denen ein Akkord stehen kann: jeder Einsatz, dazu Zählzeiten ohne Einsatz (dazwischen geschätzt).
 * x ist der linke Rand eines Kopfs dort: Daran richten Notensatzprogramme Akkorde aus.
 */
function spotsOf(m, measure, s) {
  const at = new Map();
  for (const n of m.notes) {
    if (n.note.grace || n.note.measureRest) continue;
    const x = n.x - 0.6 * s, key = Math.round(n.note.onset * 960) / 960;
    at.set(key, Math.min(at.get(key) ?? Infinity, x));
  }
  const known = [...at].map(([onset, x]) => ({ onset, x })).sort((a, b) => a.onset - b.onset);
  const len = measure.lenBeats, ends = [...known];
  // Ganztaktpause: Der Akkord der Eins steht am Taktanfang, nicht über der Pause
  if (!(ends[0]?.onset < EPS)) ends.unshift({ onset: 0, x: Math.min(m.box.x0 + 1.5 * s, (ends[0]?.x ?? Infinity) - s) });
  ends.push({ onset: len, x: m.box.x1 });
  const out = known.map((k) => ({ ...k, note: true }));
  for (let b = 0; b < len - EPS; b += pulse(measure.timeSig)) {
    if (known.some((k) => Math.abs(k.onset - b) < 1e-3)) continue;
    const i = ends.findIndex((e) => e.onset > b + EPS), p = ends[i - 1], q = ends[i];
    out.push({ onset: b, x: p.x + ((b - p.onset) / (q.onset - p.onset)) * (q.x - p.x) });
  }
  return out;
}

/**
 * Wie schlecht passt ein Akkord mit dem linken Rand x an diese Stelle, in Linienabständen: Entfernung plus Aufschlag, denn Akkorde
 * wechseln auf der Eins, in der Taktmitte und auf Zählzeiten, selten dazwischen. Breite Namen rücken im Druck oft nach rechts
 * neben ihre Note; sitzt einer aber genau an einer Note, zählt das mehr als die Zählzeit.
 */
function misfit({ onset, note, x: spot }, x, s, { timeSig, lenBeats }) {
  const on = (step) => Math.abs(onset / step - Math.round(onset / step)) < 1e-3, d = Math.abs(spot - x) / s;
  const rare = onset < EPS ? 0 : on(pulse(timeSig)) || on(lenBeats / 2) ? 0.3 : on(0.5) ? 1.2 : 2.4;
  return d + (note && d < 0.6 ? Math.min(rare, 0.8) : rare) + (note ? 0 : 0.8);
}

/**
 * Akkordsymbole aus der PDF, jeweils mit Takt und Zählzeit.
 * @param {object} extracted  extractNotes(xml)
 * @param {Array<{texts?:Array}>} pages  je Seite die Textstücke (pageTexts)
 * @param {Array} placed  layoutNotes(...)
 * @returns {{chords:Array<{measureIndex:number, beat:number, name:string, page:number, x0:number, x1:number, y:number}>, sure:Set<number>}}
 *   sure = Takte, deren Akkorde damit vollständig bekannt sind; leer, wenn die PDF keine lesbaren Akkorde enthält
 */
export function readChordSigns(extracted, pages, placed) {
  const found = [];
  pages.forEach((pg, pi) => {
    const mine = placed.filter((m) => m.page === pi + 1 && m.box && m.staves?.length);
    const systems = [...new Set(mine.map((m) => m.system))].map((k) => {
      const ms = mine.filter((m) => m.system === k), { staves } = ms[0];
      return { ms, s: staves[0].spacing, top: staves[0].top, bottom: staves.at(-1).bottom };
    }).sort((a, b) => a.top - b.top);
    for (const w of wordsOf(pg.texts || [])) {
      // Akkorde stehen über ihrem System, auch wenn das vorige näher ist
      const i = systems.findIndex((o) => w.y < o.top), sys = systems[i];
      if (!sys || sys.top - w.y > 12 * sys.s || (i && w.y < systems[i - 1].bottom)) continue;
      found.push({ w, sys, page: pi + 1 });
    }
  });
  const german = isGerman(found.map((f) => f.w.text));
  for (const f of found) f.chord = readChord(f.w.text, { german });
  // Außerhalb der Akkordschriften: Eine Textsorte (Schrift und Größe) sind Akkorde, wenn sie fast nur aus welchen besteht
  const sorts = Map.groupBy(found, ({ w }) => (w.chords ? 'chords' : `${w.font}|${Math.round(w.size)}`));
  const real = [...sorts].filter(([key, list]) => {
    const good = list.filter((f) => f.chord);
    return key === 'chords' || (good.length >= 3 && good.length >= 0.7 * list.length && good.some((f) => f.w.text.length > 1) && new Set(good.map((f) => f.w.text)).size > 1);
  }).flatMap(([, list]) => list.filter((f) => f.chord));
  const chords = [];
  for (const { w, sys, page, chord } of real) {
    // Vor einem Taktstrich kann schon der Akkord des nächsten Takts anfangen
    const i = sys.ms.findIndex((o) => w.x0 < o.box.x1), near = i < 0 ? [sys.ms.at(-1)] : sys.ms.slice(i, i + (sys.ms[i].box.x1 - w.x0 < 1.5 * sys.s ? 2 : 1));
    const [at] = near.flatMap((m) => spotsOf(m, extracted.measures[m.measureIndex], sys.s).map((o) => ({ m, onset: o.onset, d: misfit(o, w.x0, sys.s, extracted.measures[m.measureIndex]) }))).sort((a, b) => a.d - b.d);
    if (!at) continue;
    const { measureIndex } = at.m, beat = at.onset, name = nameOf(chord);
    if (!chords.some((c) => c.measureIndex === measureIndex && Math.abs(c.beat - beat) < EPS)) chords.push({ measureIndex, beat, name, page, x0: w.x0, x1: w.x1, y: w.y });
  }
  chords.sort((a, b) => a.measureIndex - b.measureIndex || a.beat - b.beat);
  return { chords, sure: new Set(chords.length ? placed.filter((m) => m.box).map((m) => m.measureIndex) : []) };
}

const SIGN = { '♯': '#', '♭': 'b', '𝄪': '##', '𝄫': 'bb' };
const plainNote = (n) => noteName(n).replace(/[♯♭𝄪𝄫]/gu, (c) => SIGN[c]);
/** Akkord in internationaler Schreibweise ohne Sonderzeichen, wie ihn extractNotes aus <harmony> liest: „F#m7b5/C“. */
export const nameOf = (c) => (c.root ? plainNote(c.root) + c.text + (c.bass ? `/${plainNote(c.bass)}` : '') : 'N.C.');

/** <harmony> zu einem Akkord; offset in divisions ab der Note dahinter. */
function harmonyNode(chord, offset) {
  const note = (n, what) => [el(`${what}-step`, n.step), ...(n.alter ? [el(`${what}-alter`, n.alter)] : [])];
  return el('harmony', '', [
    // MusicXML verlangt auch bei N.C. einen Grundton; text="" blendet ihn aus
    el('root', '', chord.root ? note(chord.root, 'root') : [el('root-step', 'C', [], { text: '' })]),
    el('kind', chord.kind, [], { text: chord.text }),
    ...(chord.bass ? [el('bass', '', note(chord.bass, 'bass'))] : []),
    // Der Zusatz steht schon im Text von <kind>
    ...(chord.degrees || []).map((d) => el('degree', '', [el('degree-value', d.value), el('degree-alter', d.alter), el('degree-type', d.type)], { 'print-object': 'no' })),
    ...(offset ? [el('offset', offset)] : []),
  ], { 'print-frame': 'no' });
}

/** So viele Akkorde stehen in der Partitur. */
export const countChords = (extracted) => extracted.measures.reduce((n, m) => n + (m.harmonies?.length || 0), 0);

/** Was sich zwischen zwei Fassungen eines Takts an den Akkorden ändert, als Sätze fürs Protokoll. */
export function describeChords(before, after) {
  const at = (list, c) => list.find((o) => Math.abs(o.beat - c.beat) < 1e-3), out = [];
  for (const c of after) { const o = at(before, c); if (!o) out.push(tr`Akkord ${c.name} dazu`); else if (o.name !== c.name) out.push(tr`Akkord ${c.name} statt ${o.name}`); }
  for (const c of before) if (!at(after, c)) out.push(tr`Akkord ${c.name} entfernt`);
  return out;
}

/**
 * Wo die Akkorde einer Seite stehen, zum Anzeigen: am gedruckten Symbol, von Hand eingetragene über ihrer Zählzeit.
 * @returns {Array<{name:string, x0:number, x1:number|null, y:number, s:number}>}  x1 null = nicht im Druck gefunden
 */
export function chordMarks(extracted, placed, signs) {
  return placed.filter((m) => m.box && m.staves?.length).flatMap((m) => {
    const measure = extracted.measures[m.measureIndex], s = m.staves[0].spacing;
    if (!measure?.harmonies?.length) return [];
    const spots = spotsOf(m, measure, s).sort((a, b) => a.onset - b.onset);
    return chordsIn(measure).map(({ beat, name }) => {
      const p = signs.find((c) => c.measureIndex === m.measureIndex && c.name === name && Math.abs(c.beat - beat) < 1e-3);
      return p ? { name, x0: p.x0, x1: p.x1, y: p.y, s } : { name, x0: (spots.findLast((o) => o.onset <= beat + 1e-3) || spots[0])?.x ?? m.box.x0 + s, x1: null, y: m.staves[0].top - 3.5 * s, s };
    });
  });
}

/** Akkorde eines Takts, wie sie in der Partitur stehen: [{ beat, name }]. */
export const chordsIn = (measure) => (measure.harmonies || []).map((h) => ({ beat: Math.max(0, h.onset), name: h.text })).sort((a, b) => a.beat - b.beat);
const same = (a, b) => a.length === b.length && a.every((c, i) => Math.abs(c.beat - b[i].beat) < 1e-3 && c.name === b[i].name);

/**
 * Akkorde ganzer Takte setzen. Was in diesen Takten schon steht, wird ersetzt; andere Takte bleiben, wie sie sind.
 * @param {string} xmlText
 * @param {Map<number, Array<{beat:number, name:string}>>} bars  Takt → seine Akkorde, [] = keine
 * @returns {{xml:string, changed:number[]}}  dieselbe Zeichenkette, wenn alles schon so dasteht
 */
export function writeChords(xmlText, bars, extracted = extractNotes(xmlText)) {
  const todo = [...bars].filter(([mi, list]) => extracted.measures[mi] && !same(chordsIn(extracted.measures[mi]), list));
  if (!todo.length) return { xml: xmlText, changed: [] };
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') return { xml: xmlText, changed: [] };
  const parts = kids(root, 'part').map((p) => kids(p, 'measure'));
  // divisions gilt weiter, bis eine neue Angabe kommt
  const divisions = [];
  let div = 1;
  for (const m of parts[0]) { for (const a of kids(m, 'attributes')) div = num(a, 'divisions') || div; divisions.push(div); }
  for (const [mi, list] of todo) {
    for (const p of parts) if (p[mi]) p[mi].children = p[mi].children.filter((c) => c.name !== 'harmony');
    const measure = parts[0][mi], all = measure.children;
    // Einsätze der ersten Stimme bis zum ersten Zurückspulen; ein Akkord hängt an der letzten Note, die bis dahin anfängt
    const starts = [];
    let now = 0;
    for (const c of all) {
      if (c.name === 'backup') break;
      if (c.name === 'note' && !kids(c, 'chord').length) { if (!kids(c, 'grace').length) starts.push({ node: c, at: now / divisions[mi] }); }
      if ((c.name === 'note' && !kids(c, 'chord').length) || c.name === 'forward') now += num(c, 'duration');
    }
    for (const { beat, name } of list) {
      const chord = readChord(name);
      if (!chord) continue;
      const s = starts.findLast((o) => o.at <= beat + 1e-3) || starts[0];
      const node = harmonyNode(chord, Math.round((beat - (s?.at || 0)) * divisions[mi]));
      // Vorschlagsnoten gehören zur Note dahinter: Der Akkord steht vor ihnen
      let i = s ? all.indexOf(s.node) : all.length;
      while (i > 0 && all[i - 1].name === 'note' && kids(all[i - 1], 'grace').length) i--;
      all.splice(i, 0, node);
    }
  }
  return { xml: serializeXML(root), changed: todo.map(([mi]) => mi) };
}
