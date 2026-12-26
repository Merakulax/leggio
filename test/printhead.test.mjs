import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGlyph } from '../src/omr/pdfglyphs.js';
import { readHeads, writeHeads } from '../src/omr/printhead.js';
import { extractNotes } from '../src/omr/notes.js';

// Zwei Zeilen, ein System mit zwei Takten. Gedruckt: 12/8, ein ♭, oben Violin-, unten Bassschlüssel.
const S = 10, up = { top: 100, bottom: 140, spacing: S }, low = { top: 200, bottom: 240, spacing: S };
const pages = [{ staves: [up, low], systems: [{ x0: 0, x1: 600, top: 100, bottom: 240, spacing: S, staffIdx: [0, 1] }] }];
const box = (x0, x1) => ({ x0, x1, top: 100, bottom: 240 });
const placed = [[0, 300], [300, 600]].map(([a, b], measureIndex) => ({ measureIndex, page: 1, system: 0, box: box(a, b), status: 'ok', staves: [up, low], notes: [] }));
const clef = (sign, line, x, y) => ({ type: 'clef', sign, line, octaveChange: 0, x, y, w: 20, size: 40 });
const digits = (st, x, top, bottom) => [[top, 10], [bottom, 30]].flatMap(([t, dy]) => [...t].map((d, i) => ({ type: 'time', value: +d, x: x + 8 * i, y: st.top + dy, w: 8, size: 40 })));
const head = (x, y) => ({ type: 'head', shape: 'head', x, y, w: 12, size: 40 });
const flat = (x, y) => ({ type: 'accidental', alter: -1, x, y, w: 8, size: 40 });
const print = ({ time = ['12', '8'], extra = [] } = {}) => [[
  clef('G', 2, 5, 130), clef('F', 4, 5, 210), flat(30, 120), flat(30, 230), ...digits(up, 45, ...time), ...digits(low, 45, ...time),
  head(100, 115), head(100, 215), head(400, 115), head(400, 215), ...extra,
]];
const note = (step, octave, staff) => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>4</duration><voice>${staff}</voice><type>whole</type><staff>${staff}</staff></note>`;
const bar = (number, attributes = '') => `<measure number="${number}">${attributes}${note('C', 5, 1)}<backup><duration>4</duration></backup>${note('C', 3, 2)}</measure>`;
const score = ({ fifths = -1, time = [4, 4], top = ['F', 4] } = {}) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${
  bar(1, `<attributes><divisions>1</divisions><key><fifths>${fifths}</fifths></key><time><beats>${time[0]}</beats><beat-type>${time[1]}</beat-type></time><staves>2</staves><clef number="1"><sign>${top[0]}</sign><line>${top[1]}</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>`)}${bar(2)}</part></score-partwise>`;
const heads = (xml, glyphs) => readHeads(extractNotes(xml), pages, placed, glyphs);

test('Taktart-Ziffern sind Notenzeichen, in Textschriften nicht', () => {
  assert.deepEqual(classifyGlyph('ABCDEF+OpusStd', 0x31), { type: 'time', value: 1 });
  assert.deepEqual(classifyGlyph('Bravura', 0xe08b), { type: 'time', symbol: 'cut' });
  assert.equal(classifyGlyph('TimesNewRoman', 0x31), null);
});

test('Falsche Taktart, Tonart und falscher Schlüssel werden nach dem Druck berichtigt, Töne bleiben', () => {
  const xml = score({ fifths: 0 }), before = extractNotes(xml), h = heads(xml, print());
  assert.deepEqual(h.times.map((t) => [t.measureIndex, t.beats, t.type]), [[0, 12, 8]]);
  assert.deepEqual(h.keys, [{ measureIndex: 0, fifths: -1 }]);
  assert.deepEqual(h.clefs.map((c) => c.staff), [0]);
  const out = writeHeads(xml, before, h), now = extractNotes(out);
  assert.deepEqual(now.measures.map((m) => [m.timeSig, m.keyFifths, m.clefs.map((c) => c.sign).join('')]), [[[12, 8], -1, 'GF'], [[12, 8], -1, 'GF']]);
  const pitches = (ex) => ex.measures.flatMap((m) => m.notes.map((n) => [n.id, n.step, n.octave]));
  assert.deepEqual(pitches(now), pitches(before));
  assert.equal(heads(out, print()), null, 'danach ist nichts mehr zu berichtigen');
});

test('Stimmt der Kopf der Zeile, bleibt die Partitur, wie sie ist', () => {
  assert.equal(heads(score({ time: [12, 8], top: ['G', 2] }), print()), null);
});

test('Ankündigung am Zeilenende gilt nicht für den Takt, in dem sie steht', () => {
  const extra = [...digits(up, 580, '3', '4'), ...digits(low, 580, '3', '4')];
  assert.equal(heads(score({ time: [12, 8], top: ['G', 2] }), print({ extra })), null);
});

test('Taktwechsel gilt ab seinem Takt; ist einer nicht lesbar, bleiben alle Taktarten', () => {
  const xml = score({ top: ['G', 2] });
  const change = heads(xml, print({ extra: [...digits(up, 310, '9', '8'), ...digits(low, 310, '9', '8')] }));
  assert.deepEqual(extractNotes(writeHeads(xml, extractNotes(xml), change)).measures.map((m) => m.timeSig), [[12, 8], [9, 8]]);
  assert.equal(heads(xml, print({ extra: digits(up, 310, '5', '8') })), null);
});

test('Scan oder Takte ohne Platz auf der Seite: keine Aussage', () => {
  assert.equal(heads(score(), [[]]), null);
  assert.equal(readHeads(extractNotes(score()), pages, [placed[0], { ...placed[1], box: null }], print()), null);
});

test('Übergroße Taktart, die unten aus der Zeile hängt, wird gelesen', () => {
  const big = (st, x, top, bottom) => [[top, 10], [bottom, 51]].map(([value, dy]) => ({ type: 'time', value, x, y: st.top + dy, w: 20, size: 50 }));
  const glyphs = print()[0].filter((g) => g.type !== 'time');
  const h = heads(score({ fifths: -1, top: ['G', 2] }), [[...glyphs, ...big(up, 45, 6, 8), ...big(low, 45, 6, 8)]]);
  assert.deepEqual(h.times.map((t) => [t.measureIndex, t.beats, t.type]), [[0, 6, 8]]);
});

test('Tonartwechsel mitten in der Zeile gilt nur, wenn er gedruckt ist', () => {
  const xml = score({ time: [12, 8], top: ['G', 2] }).replace('<measure number="2">', '<measure number="2"><attributes><key><fifths>1</fifths></key></attributes>');
  const sharp = (x, y) => ({ type: 'accidental', alter: 1, x, y, w: 8, size: 40 });
  const keys = (extra) => heads(xml, print({ extra }))?.keys;
  assert.deepEqual(keys([]), [{ measureIndex: 1, fifths: -1 }], 'nichts gedruckt');
  assert.deepEqual(keys([sharp(388, 115)]), [{ measureIndex: 1, fifths: -1 }], 'das Kreuz gehört zur ersten Note');
  assert.equal(keys([sharp(320, 100), sharp(320, 210)]), undefined, 'Kreuz in beiden Zeilen: ein Wechsel');
  assert.deepEqual(extractNotes(writeHeads(xml, extractNotes(xml), heads(xml, print()))).measures.map((m) => m.keyFifths), [-1, -1]);
});
