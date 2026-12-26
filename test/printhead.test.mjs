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

test('Hohe Ziffern wie in Petaluma stehen weiter auseinander, bei gewöhnlicher Schrifthöhe', () => {
  const tall = (st) => [[2, 4], [4, 39]].map(([value, dy]) => ({ type: 'time', value, x: 45, y: st.top + dy, w: 20, size: 40 }));
  const h = heads(score({ fifths: -1, top: ['G', 2] }), [[...print()[0].filter((g) => g.type !== 'time'), ...tall(up), ...tall(low)]]);
  assert.deepEqual(h.times.map((t) => [t.measureIndex, t.beats, t.type]), [[0, 2, 4]]);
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

test('Steht der Tonartwechsel vor dem Taktstrich, gilt er ab dem nächsten Takt', () => {
  const sharp = (x, y) => ({ type: 'accidental', alter: 1, x, y, w: 8, size: 40 });
  // Audiveris setzt den Wechsel einen Takt zu früh
  const three = [[0, 200], [200, 400], [400, 600]].map(([a, b], measureIndex) => ({ ...placed[0], measureIndex, box: box(a, b) }));
  const xml = score({ time: [12, 8], top: ['G', 2] }).replace('<measure number="2">', '<measure number="2"><attributes><key><fifths>1</fifths></key></attributes>').replace('</part>', `${bar(3)}</part>`);
  const glyphs = [[...print()[0].filter((g) => g.x < 400), head(300, 115), head(300, 215), sharp(370, 100), sharp(370, 210), head(500, 115), head(500, 215)]];
  const h = readHeads(extractNotes(xml), pages, three, glyphs);
  assert.deepEqual(extractNotes(writeHeads(xml, extractNotes(xml), h)).measures.map((m) => m.keyFifths), [-1, -1, 1]);
});

test('Liest Audiveris beim Tonartwechsel die falsche Tonart, gilt die gedruckte; nur Auflösungszeichen heißt keine Vorzeichen', () => {
  const sign = (alter, x, y) => ({ type: 'accidental', alter, x, y, w: 8, size: 40 }), natural = [sign(0, 310, 120), sign(0, 310, 230)];
  const xml = score({ time: [12, 8], top: ['G', 2] }).replace('<measure number="2">', '<measure number="2"><attributes><key><fifths>3</fifths></key></attributes>');
  const fifths = (extra) => extractNotes(writeHeads(xml, extractNotes(xml), heads(xml, print({ extra })))).measures.map((m) => m.keyFifths);
  assert.deepEqual(fifths([...natural, sign(1, 325, 100), sign(1, 325, 210)]), [-1, 1]);
  assert.deepEqual(fifths(natural), [-1, 0]);
});

/** Zwei Stimmen zu je einer Zeile, Klarinette mit eigener Vorzeichnung. */
const duo = (a, b, second = [a, b]) => { const part = (id, fifths, next) => `<part id="${id}">${[fifths, next].map((f, i) => `<measure number="${i + 1}">${!i || f !== fifths ? `<attributes><divisions>1</divisions><key><fifths>${f}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>` : ''}${note('C', 5, 1).replace('<staff>1</staff>', '')}</measure>`).join('')}</part>`; return `<score-partwise><part-list><score-part id="P1"><part-name/></score-part><score-part id="P2"><part-name/></score-part></part-list>${part('P1', a, second[0])}${part('P2', b, second[1])}</score-partwise>`; };
const duoPrint = (...extra) => [[clef('G', 2, 5, 130), clef('G', 2, 5, 230), head(100, 115), head(100, 215), head(400, 115), head(400, 215), ...extra]];

test('Jede Stimme bekommt ihre eigene Vorzeichnung (transponierende Instrumente)', () => {
  const sharp = (x, y) => ({ type: 'accidental', alter: 1, x, y, w: 8, size: 40 }), glyphs = duoPrint(flat(30, 120), sharp(30, 200));
  const keys = (xml) => extractNotes(xml).measures.map((m) => m.staffFifths);
  assert.equal(heads(duo(-1, 1), glyphs), null, 'verschieden und richtig');
  const xml = duo(-1, -1), h = heads(xml, glyphs), out = writeHeads(xml, extractNotes(xml), h);
  assert.deepEqual(h.keys, [{ measureIndex: 0, fifths: 1, part: 1 }]);
  assert.deepEqual(keys(out), [[-1, 1], [-1, 1]]);
  assert.equal(heads(out, glyphs), null);
});

test('Ohne Vorzeichnung ist ein Vorzeichen vor der ersten Note keine Tonart', () => {
  const sharp = { type: 'accidental', alter: 1, x: 85, y: 200, w: 8, size: 40 };
  const glyphs = [[...duoPrint()[0].filter((g) => g.x !== 100), head(100, 115), head(100, 200), sharp]];
  assert.equal(heads(duo(0, 0), glyphs), null);
});
