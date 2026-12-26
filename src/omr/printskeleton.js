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
import { serializeXML } from './edit.js';
import { el, fullRest } from './printmeasures.js';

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
  const time = [4, 4], signs = barSigns(pages, glyphs);
  const barline = (location, style, repeat) => el('barline', '', [el('bar-style', style), ...(repeat ? [el('repeat', '', [], { direction: repeat })] : [])], { location });
  const root = el('score-partwise', '', [
    el('part-list', '', parts.map((_, p) => el('score-part', '', [el('part-name')], { id: `P${p + 1}` }))),
    ...parts.map((staves, p) => el('part', '', bars.map((b, mi) => el('measure', '', [
      ...(b.system ? [el('print', '', [], b.page ? { 'new-page': 'yes' } : { 'new-system': 'yes' })] : []),
      ...(mi ? [] : [el('attributes', '', [el('divisions', 1), el('key', '', [el('fifths', 0)]), el('time', '', [el('beats', time[0]), el('beat-type', time[1])]), ...(staves > 1 ? [el('staves', staves)] : []),
        ...Array.from({ length: staves }, (_, k) => el('clef', '', [el('sign', 'G'), el('line', 2)], staves > 1 ? { number: String(k + 1) } : {}))])]),
      ...(signs[mi].start ? [barline('left', 'heavy-light', 'forward')] : []),
      ...fullRest({ divisions: 1, time, staves }),
      ...(signs[mi].end || signs[mi].double ? [barline('right', signs[mi].end || signs[mi].final ? 'light-heavy' : 'light-light', signs[mi].end && 'backward')] : []),
    ], { number: String(mi + 1) })), { id: `P${p + 1}` })),
  ], { version: '3.1' });
  return serializeXML(root);
}
