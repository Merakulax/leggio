import test from 'node:test';
import assert from 'node:assert/strict';
import { readPrint } from '../src/omr/printread.js';
import { applyPrintReadings, comparePrintReadings } from '../src/omr/printapply.js';
import { extractNotes } from '../src/omr/notes.js';
import { currentReading } from '../src/omr/correct.js';
import { readingToText, applyReading } from '../src/score/takt.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';

// Eine Zeile, ein Takt 4/4 im Violinschlüssel. Gedruckt: Viertel C5, zwei Achtel D5 E5 am Balken, Halbe F5 unter einer 8va.
const S = 10, staff = { top: 100, bottom: 140, spacing: S };
const pages = [{ staves: [staff], systems: [{ x0: 0, x1: 500, top: 100, bottom: 140, spacing: S, staffIdx: [0] }] }];
const placed = [{ measureIndex: 0, page: 1, system: 0, box: { x0: 0, x1: 500, top: 100, bottom: 140 }, status: 'ok', staves: [staff], notes: [] }];
const line = (x, y, x1, y1, o = {}) => ({ type: 'line', x, y, x1, y1, w: Math.abs(x1 - x), h: 1, ...o });
const head = (x, y, shape = 'head') => ({ type: 'head', shape, x: x - 6, y, w: 12, size: 40 });
const down = (x, y) => line(x - 6, y, x - 6, y + 35);
const glyphs = (eighths = true) => [[
  ...[100, 110, 120, 130, 140].map((y) => line(0, y, 500, y)),
  { type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 5, y: 130, w: 20, size: 40 },
  head(100, 115), down(100, 115), head(200, 110), down(200, 110), head(260, 105), down(260, 105),
  ...(eighths ? [{ type: 'beam', x: 194, y: 143, x1: 254, y1: 143, w: 60, h: 5 }] : []),
  head(340, 100, 'half'), down(340, 100),
  { type: 'ottava', value: 1, x: 325, y: 70, w: 15, size: 40 }, line(345, 68, 420, 68, { dashed: true }),
]];
const n = (step, octave, dur, type, x) => `<note${x ? ` default-x="${x}"` : ''}><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration><voice>1</voice><type>${type}</type></note>`;
const score = (body) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1" width="500"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${body}</measure></part></score-partwise>`;
// erkannt: Achtel als Viertel, 8va übersehen
const XML = score(n('C', 5, 2, 'quarter', 94) + n('D', 5, 2, 'quarter', 194) + n('E', 5, 2, 'quarter', 254) + n('F', 5, 4, 'half', 334));
const text = (xml) => readingToText(currentReading(xml, extractNotes(xml), 0));

test('Takt aus der PDF: Notenwerte aus Balken und Hälsen, Oktave aus der 8va-Linie', () => {
  const ex = extractNotes(XML), reads = readPrint(ex, pages, placed, glyphs());
  assert.deepEqual(reads[0].problems, []);
  assert.match(readingToText(reads[0].reading), /C5\/4 D5\/8 E5\/8 F6\/2/);
  assert.equal(comparePrintReadings(XML, ex, reads, checkRhythm(XML))[0].same, false);

  const { xml, changed } = applyPrintReadings(XML, reads, [0], placed);
  assert.deepEqual([...changed.keys()], [0]);
  assert.match(text(xml), /C5\/4 D5\/8 E5\/8 F6\/2/);
  const now = extractNotes(xml);
  assert.deepEqual(now.measures[0].notes.map((o) => o.shift || 0), [0, 0, 0, 1]);
  assert.ok(now.measures[0].notes.every((o) => o.defaultX !== null), 'neue Noten haben eine Lage');
  assert.equal(comparePrintReadings(xml, now, reads, checkRhythm(xml))[0].same, true);
});

test('Geht der gedruckte Takt nicht auf, gibt es keine Änderung', () => {
  const ex = extractNotes(XML), reads = readPrint(ex, pages, placed, glyphs(false));
  assert.equal(comparePrintReadings(XML, ex, reads, checkRhythm(XML))[0], null);
  assert.equal(applyPrintReadings(XML, reads, [0], placed).changed.size, 0);
});

test('Füllpausen bleiben beim Schreiben und Lesen unsichtbar', () => {
  const rest = { pitch: 'rest', duration: 'half', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' };
  const xml = applyReading(XML, 0, { staves: [{ staff: 1, voices: [[{ ...rest, hidden: true }, rest]] }] });
  assert.equal((xml.match(/print-object="no"/g) || []).length, 1);
  assert.deepEqual(currentReading(xml, extractNotes(xml), 0).staves[0].voices[0].map((o) => !!o.hidden), [true, false]);
});

// Zwei Zeilen mit je einem Takt: C5 D5 E5 F5 (Viertel), dann F5 G5 A5 B5
const row = (top) => ({ top, bottom: top + 40, spacing: S });
const twoPages = [{ staves: [row(100), row(300)], systems: [100, 300].map((top, i) => ({ x0: 0, x1: 500, top, bottom: top + 40, spacing: S, staffIdx: [i] })) }];
const twoPlaced = [100, 300].map((top, i) => ({ measureIndex: i, page: 1, system: i, box: { x0: 0, x1: 500, top, bottom: top + 40 }, status: 'ok', staves: [row(top)], notes: [] }));
const bar = (top, ys) => [...[0, 10, 20, 30, 40].map((d) => line(0, top + d, 500, top + d)), { type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 5, y: top + 30, w: 20, size: 40 }, ...ys.flatMap((d, i) => [head(100 + 100 * i, top + d), down(100 + 100 * i, top + d)])];
const curve = (x, y, x1, y1, up = true) => ({ type: 'curve', x, y, x1, y1, up });
const twoBars = (...curves) => [[...bar(100, [15, 10, 5, 0]), ...bar(300, [0, -5, -10, -15]), ...curves]];
const q = (step, extra = '') => n(step, 5, 2, 'quarter').replace('</note>', `${extra}</note>`);
const TWO = score(q('C', '<notations><slur type="start"/></notations>') + q('D', '<notations><slur type="stop"/></notations>') + q('E') + q('F')).replace('</part>', `<measure number="2" width="500">${q('F') + q('G') + q('A') + q('B')}</measure></part>`);
const bowsIn = (xml) => extractNotes(xml).measures.flatMap((m) => m.notes.flatMap((o) => [o.tieStart && `${o.id}~${o.tieTo}`, ...(o.slurs || []).filter((s) => s.type === 'start').map((s) => `${o.id}(${s.other}`)].filter(Boolean)));

test('Haltebogen über den Zeilenwechsel, auch wenn nur die Hälfte am Zeilenende gedruckt ist; doppelt gezeichnet zählt einmal', () => {
  const ex = extractNotes(TWO), half = curve(410, 94, 480, 94), slur = curve(200, 303 - 15, 400, 300 - 25);
  const reads = readPrint(ex, twoPages, twoPlaced, twoBars(half, { ...half }, slur, { ...slur }));
  assert.deepEqual(reads.map((r) => r.problems), [[], []]);
  assert.match(readingToText(reads[0].reading), /F5\/4~/);
  assert.match(readingToText(reads[1].reading), /~F5\/4/);
  assert.deepEqual(reads.map((r) => r.slurs.length), [0, 1]);
  // Der gelesene Bindebogen C–D ist nicht gedruckt, der von G nach B fehlt
  const { xml } = applyPrintReadings(TWO, reads, [0, 1], twoPlaced);
  assert.deepEqual(bowsIn(xml), ['0:0:3~1:0:0', '1:0:1(1:0:3']);
  assert.ok(comparePrintReadings(xml, extractNotes(xml), reads, checkRhythm(xml)).every((r) => r.same));
});

test('Ohne lesbare Bögen in der PDF bleiben die Bindebögen der Partitur', () => {
  const reads = readPrint(extractNotes(TWO), twoPages, twoPlaced, twoBars());
  assert.deepEqual(bowsIn(applyPrintReadings(TWO, reads, [0, 1], twoPlaced).xml), ['0:0:0(0:0:1']);
});
