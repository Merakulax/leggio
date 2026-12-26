/**
 * Leggio – eine leere Partitur aus einer exportierten PDF, mit genau den gedruckten Takten und Zeilen.
 *
 * Stehen Notenlinien und Taktstriche genau fest (printbars.js, `sys.exact`), braucht das Lesen kein Leseprogramm mehr:
 * Schlüssel, Tonart und Taktart trägt danach printhead.js ein, die Noten printread.js. Was sich nicht lesen lässt, bleibt
 * leer und steht in der Prüfliste. So hängt ein Stück nicht daran, ob Audiveris mit seinem Schriftbild zurechtkommt.
 * Läuft ohne DOM.
 */

import { barSigns } from './printbars.js';
import { bySystem } from './printlayers.js';
import { parseXML } from '../score/musicxml.js';
import { serializeXML } from './edit.js';
import { el, fullRest, kids, noteAttributes } from './printmeasures.js';

const DIVISIONS = 8; // je Viertel: So geht auch 3/8 auf

/**
 * Zeilen, die ein Instrument bilden: Zwei Zeilen, durch die der Taktstrich geht, sind ein Klavier; drei mit Pedal eine Orgel.
 * Größere Gruppen (Chor, Streicher) sind einzelne Stimmen mit gemeinsamen Strichen.
 * @returns {number[]} Zeilen je Instrument
 */
export function partsOf(page, sys, marks) {
  const staves = sys.staffIdx.map((k) => page.staves[k]), s = sys.spacing, bars = sys.barlines.filter((b) => b.x > sys.x0 + 2 * s);
  const through = (a, b) => bars.filter((bar) => {
    const y = (a.bottom + b.top) / 2;
    return marks.some((g) => (g.type === 'line' && Math.abs(g.x1 - g.x) < 0.1 * s && Math.abs(g.x - bar.x) < 0.6 * s && Math.min(g.y, g.y1) < y && Math.max(g.y, g.y1) > y)
      || (g.type === 'beam' && g.x1 - g.x < 0.9 * s && Math.abs(g.x - bar.x) < 0.8 * s && g.y - g.h / 2 < y && g.y + g.h / 2 > y));
  }).length > bars.length / 2;
  const groups = [];
  staves.forEach((st, k) => { if (k && through(staves[k - 1], st)) groups.at(-1).push(k); else groups.push([k]); });
  return groups.flatMap((g) => (g.length === 2 || g.length === 3 ? [g.length] : g.map(() => 1)));
}

/**
 * Wo beginnt ein weiterer Satz? Nach einem Schlussstrich, in einer Zeile, die eingerückt ist wie die erste eines Stücks.
 * @param {Array<{page:object, sys:object}>} systems  alle Zeilen der Reihe nach
 * @param {Array} signs  barSigns(...)
 * @returns {number[]} Taktindizes, ohne den ersten Takt
 */
function movementStarts(systems, signs) {
  const lefts = systems.map(({ sys }) => sys.x0).sort((a, b) => a - b), usual = lefts[lefts.length >> 1], out = [];
  let mi = 0;
  for (const { page, sys } of systems) {
    const beside = page.systems.length > 1 ? Math.min(...page.systems.map((o) => o.x0)) : usual;
    if (mi && (signs[mi - 1].final || signs[mi - 1].end) && sys.x0 > beside + 1.8 * sys.spacing) out.push(mi);
    mi += sys.measures.length;
  }
  return out;
}

/**
 * @param {Array} pages   Seiten wie für layoutNotes
 * @param {Array<Array>} glyphs  readPageGlyphs je Seite
 * @returns {string|null} MusicXML, in der jede Zeile jedes Takts eine Pause hat, mit Wiederholungszeichen und Doppelstrichen; null, wenn die Taktstriche nicht feststehen
 */
export function skeletonFromPrint(pages, glyphs) {
  const systems = pages.flatMap((page, pi) => page.systems.map((sys, si) => ({ page, pi, sys, si })));
  if (!systems.length || !systems.every(({ sys }) => sys.exact)) return null;
  const full = systems.reduce((a, b) => (b.sys.staffIdx.length > a.sys.staffIdx.length ? b : a));
  const parts = partsOf(full.page, full.sys, bySystem(full.page, glyphs[full.pi] || [])[full.si]);
  const bars = systems.flatMap(({ si, sys }, i) => sys.measures.map((_, k) => ({ system: i > 0 && k === 0, page: i > 0 && k === 0 && si === 0 })));
  const time = [4, 4], signs = barSigns(pages, glyphs), starts = movementStarts(systems, signs);
  const barline = (location, style, repeat) => el('barline', '', [el('bar-style', style), ...(repeat ? [el('repeat', '', [], { direction: repeat })] : [])], { location });
  const root = el('score-partwise', '', [
    el('part-list', '', parts.map((_, p) => el('score-part', '', [el('part-name')], { id: `P${p + 1}` }))),
    ...parts.map((staves, p) => el('part', '', bars.map((b, mi) => el('measure', '', [
      ...(b.system ? [el('print', '', [], b.page ? { 'new-page': 'yes' } : { 'new-system': 'yes' })] : []),
      ...(mi ? [] : [el('attributes', '', [el('divisions', DIVISIONS), el('key', '', [el('fifths', 0)]), el('time', '', [el('beats', time[0]), el('beat-type', time[1])]), ...(staves > 1 ? [el('staves', staves)] : []),
        ...Array.from({ length: staves }, (_, k) => el('clef', '', [el('sign', 'G'), el('line', 2)], staves > 1 ? { number: String(k + 1) } : {}))])]),
      ...(signs[mi].start ? [barline('left', 'heavy-light', 'forward')] : []),
      ...fullRest({ divisions: DIVISIONS, time, staves }),
      ...(signs[mi].end || signs[mi].double ? [barline('right', signs[mi].end || signs[mi].final ? 'light-heavy' : 'light-light', signs[mi].end && 'backward')] : []),
    ], { number: String(mi + 1), ...(!p && starts.includes(mi) ? { id: `satz-${starts.indexOf(mi) + 2}` } : {}) })), { id: `P${p + 1}` })), // siehe movements.js
  ], { version: '3.1' });
  return serializeXML(root);
}

/** Die ganzen Pausen des Gerüsts so lang machen wie die Taktart, die inzwischen eingetragen ist: Was sich nicht lesen lässt, soll wenigstens aufgehen. */
export function fitRests(xmlText) {
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  for (const part of kids(root, 'part')) {
    const state = { divisions: DIVISIONS, time: [4, 4], staves: 1 };
    for (const m of kids(part, 'measure')) {
      for (const a of kids(m, 'attributes')) noteAttributes(state, a);
      const rests = kids(m, 'note'), from = m.children.indexOf(rests[0]);
      if (rests.length && rests.every((n) => kids(n, 'rest')[0]?.attrs.measure === 'yes')) m.children.splice(from, m.children.indexOf(rests.at(-1)) - from + 1, ...fullRest(state));
    }
  }
  return serializeXML(root);
}

const EPS = 1e-6;
/**
 * Taktnummern wie im Druck: Der Auftakt ist 0, die beiden Hälften eines geteilten Takts (1 + 2 Viertel am Wiederholungszeichen, zwei
 * kurze Klammern) zählen einmal. Die Zahlen am Zeilenanfang haben das letzte Wort. Weitere Sätze zählen weiter wie in movements.js.
 * @param {Array<{measureIndex:number, printed:number}>} [printed]  printedNumbers(...)
 */
export function numberBars(xmlText, extracted, printed = []) {
  const bars = extracted.measures, end = bars.findIndex((m, i) => i && m.movement), last = end < 0 ? bars.length : end;
  const full = (m) => (m.timeSig[0] * 4) / m.timeSig[1], short = (i) => !!bars[i] && !bars[i].free && bars[i].lenBeats < full(bars[i]) - EPS;
  const steps = bars.map((_, i) => (i ? 1 : short(0) ? 0 : 1));
  for (let i = 1; i < last - 1; i++) if (steps[i] && steps[i - 1] && short(i - 1) && short(i) && Math.abs(bars[i - 1].lenBeats + bars[i].lenBeats - full(bars[i])) < EPS) steps[i] = 0;
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  const again = kids(kids(root, 'part')[0], 'measure').map((m) => kids(m, 'barline').some((b) => kids(b, 'repeat').some((r) => r.attrs.direction === 'backward')));
  const labels = printed.filter((f) => f.measureIndex < last), at = (i) => steps.slice(0, i + 1).reduce((a, b) => a + b, 0);
  // Andere Zahlen über den Zeilen (Übungsnummern) steigen nicht oder passen fast nirgends
  if (labels.length > 1 && labels.every((f, i) => !i || f.printed > labels[i - 1].printed)) {
    const mine = [...steps];
    let fixed = 0, from = 0, sure = true;
    for (const { measureIndex: mi, printed: n } of labels) {
      const between = Array.from({ length: mi - from }, (_, k) => from + k + 1);
      let off = n - at(mi);
      if (off) fixed++;
      // Manche Ausgaben zählen die Hälften eines geteilten Takts einzeln
      for (const i of between) if (off > 0 && !steps[i]) { steps[i] = 1; off--; }
      if (off) {
        // Zu viel gezählt: Die zweite Klammer trägt dieselben Nummern wie die erste, oder der Takt hinter einem kurzen zählt nicht noch einmal
        const back = off < 0 ? between.find((i) => steps[i] === 1 && again[i - 1]) ?? (off === -1 ? between.find((i) => steps[i] && i > 1 && short(i - 1)) : undefined) : undefined;
        if (back === undefined && from && steps[mi] + off < 0) sure = false;
        steps[back ?? (from ? mi : 0)] += off;
      }
      from = mi;
    }
    if (!sure || steps[0] < 0 || (fixed > 1 && fixed > labels.length / 2)) steps.splice(0, steps.length, ...mine);
  }
  for (const part of kids(root, 'part')) kids(part, 'measure').forEach((m, i) => {
    m.attrs.number = String(i < last ? at(i) : i + 1);
    if (!i && !at(0)) m.attrs.implicit = 'yes';
  });
  return serializeXML(root);
}
