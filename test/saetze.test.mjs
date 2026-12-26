import test from 'node:test';
import assert from 'node:assert/strict';
import { joinMovements, matchParts } from '../src/omr/movements.js';
import { extractNotes } from '../src/omr/notes.js';
import { alignMeasures } from '../src/omr/printmeasures.js';
import { countGaps } from '../src/omr/printcover.js';
import { parseMusicXML, unfoldMeasureOrder } from '../src/score/musicxml.js';

const note = (step, dur = 4) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${dur}</duration><voice>1</voice></note>`;
const attrs = ({ div = 1, key, time = [4, 4], sign = 'G' } = {}) => `<attributes><divisions>${div}</divisions>${key === undefined ? '' : `<key><fifths>${key}</fifths></key>`}<time><beats>${time[0]}</beats><beat-type>${time[1]}</beat-type></time><clef><sign>${sign}</sign><line>${sign === 'G' ? 2 : 4}</line></clef></attributes>`;
/** Satz aus Stimmen: { Name: [Inhalt je Takt] } */
const score = (parts) => `<score-partwise><part-list>${Object.keys(parts).map((n, i) => `<score-part id="P${i + 1}"><part-name>${n}</part-name></score-part>`).join('')}</part-list>${Object.values(parts).map((bars, i) => `<part id="P${i + 1}">${bars.map((b, k) => `<measure number="${k + 1}">${b}</measure>`).join('')}</part>`).join('')}</score-partwise>`;
const rows = (xml) => { const ex = extractNotes(xml); return ex.measures.map((m) => Array.from({ length: ex.staffCount }, (_, k) => m.notes.filter((n) => n.staff === k).map((n) => (n.rest ? '-' : n.step)).join('')).join('|')); };
const repeat = (way) => `<barline location="${way === 'forward' ? 'left' : 'right'}"><repeat direction="${way}"/></barline>`, dacapo = '<direction><sound dacapo="yes"/></direction>', fine = '<direction><sound fine="yes"/></direction>';

test('Sätze stehen hintereinander, jeder mit eigener Teilung, Tonart und Taktart; ein einzelner bleibt unverändert', () => {
  const one = score({ Geige: [attrs({ key: 2 }) + note('C'), note('D')], Cello: [attrs({ key: 2, sign: 'F' }) + note('E'), note('F')] });
  const two = score({ Geige: [attrs({ div: 2, time: [3, 4] }) + note('G', 6)], Cello: [attrs({ div: 2, time: [3, 4], sign: 'F' }) + note('A', 6)] });
  assert.equal(joinMovements([one]), one);
  const xml = joinMovements([one, two]), ex = extractNotes(xml);
  assert.deepEqual(rows(xml), ['C|E', 'D|F', 'G|A']);
  assert.deepEqual(ex.measures.map((m) => [m.number, m.keyFifths, m.timeSig.join('/'), m.lenBeats, !!m.movement, m.newSystem]), [['1', 2, '4/4', 4, false, true], ['2', 2, '4/4', 4, false, false], ['3', 0, '3/4', 3, true, true]]);
});

test('Schweigt in einem Satz eine Stimme oder kommt eine dazu, bleiben die übrigen in ihrer Zeile', () => {
  const full = score({ Flöte: [attrs() + note('C')], Geige: [attrs() + note('D')], Cello: [attrs() + note('E')] });
  const strings = score({ Geige: [attrs({ time: [3, 4] }) + note('F', 3)], Cello: [attrs({ time: [3, 4] }) + note('G', 3)] });
  assert.deepEqual(rows(joinMovements([full, strings])), ['C|D|E', '-|F|G']);
  assert.deepEqual(rows(joinMovements([strings, full])), ['-|F|G', 'C|D|E']);
  assert.equal(extractNotes(joinMovements([strings, full])).measures[0].lenBeats, 3);
  const at = (all, mine) => matchParts(all.map((name) => ({ name, staves: 1 })), mine.map((name) => ({ name, staves: 1 })));
  assert.deepEqual(at(['Fl', 'Hn', 'Vl', 'Vc'], ['Fl', 'Vc']), [0, 3]);
  assert.deepEqual(at(['Fl', 'Hn', 'Vl', 'Vc'], ['', '']), [2, 3], 'ohne Namen von unten');
});

test('Wiederholung und Da capo bleiben in ihrem Satz, auch nach dem Richten der Takte', () => {
  const first = score({ '': [attrs() + note('C'), note('D')] });
  const menuet = score({ '': [attrs() + note('E'), note('F') + fine + repeat('backward'), note('G') + dacapo] });
  const last = score({ '': [attrs() + note('A') + repeat('backward')] });
  const xml = joinMovements([first, menuet, last]), order = (text) => unfoldMeasureOrder(parseMusicXML(text).measures);
  assert.deepEqual(order(xml), [0, 1, 2, 3, 2, 3, 4, 2, 3, 5, 5]);
  // Der erste Takt des zweiten Satzes war erfunden: Der Satzanfang wandert zum nächsten
  const steps = [0, 1, 2, 3, 4, 5].map((from) => ({ op: from === 2 ? 'drop' : 'keep', from }));
  assert.deepEqual(order(alignMeasures(xml, steps)), [0, 1, 2, 2, 3, 2, 4, 4]);
});

test('Gedruckte Taktzahlen: jeder Satz zählt für sich, durchgezählte Partituren gehen auch', () => {
  const staves = [100, 300, 500, 700].map((top) => ({ top, bottom: top + 40, spacing: 10, x0: 0, x1: 500 })), analysis = { staves, systems: staves.map((st, i) => ({ ...st, staffIdx: [i] })) };
  const gaps = (numbers, first, starts) => countGaps([{ analysis, texts: numbers.map((n, i) => ({ text: String(n), x0: 2, x1: 12, y: staves[i].top - 15 })) }], first.map((measureIndex, i) => ({ measureIndex, page: 1, system: i, box: { x0: 0 } })), null, starts).map((g) => [g.printed, g.off]);
  assert.deepEqual(gaps([1, 5, 1, 6], [0, 4, 8, 13], [8]), []);
  assert.deepEqual(gaps([1, 5, 9, 14], [0, 4, 8, 13], [8]), []);
  assert.deepEqual(gaps([1, 5, 1, 6], [0, 4, 8, 12], [8]), [[6, -1]]);
  assert.deepEqual(gaps([1, 5, 1, 6], [0, 4, 8, 13]), [], 'ohne Satzanfang keine Aussage');
});
