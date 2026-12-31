import test from 'node:test';
import assert from 'node:assert/strict';
import { chordMarks, chordsIn, decodeChord, describeChords, readChordSigns, writeChords } from '../src/omr/chordsigns.js';
import { barsFromPrint, dropPictures } from '../src/omr/printbars.js';
import { classifyGlyph, isChordFont, isMusicFont } from '../src/omr/pdfglyphs.js';
import { extractNotes } from '../src/omr/notes.js';
import { printedChords } from '../src/score/harmony.js';
import { readChord } from '../src/score/chords.js';

const note = (step, dur, type) => `<note><pitch><step>${step}</step><octave>5</octave></pitch><duration>${dur}</duration><voice>1</voice><type>${type}</type></note>`;
const bar = (n, inner, attrs = '') => `<measure number="${n}">${attrs}${inner}</measure>`;
const quarters = 'CDEF'.split('').map((s) => note(s, 2, 'quarter')).join('');
const XML = `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bar(1, quarters, '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>')}${bar(2, note('G', 8, 'whole'))}${bar(3, '<note><rest measure="yes"/><duration>8</duration><voice>1</voice></note>')}</part></score-partwise>`;

// Drei Takte zu 200 px, Noten alle 45 px ab 20 hinter dem Taktstrich; der linke Rand eines Kopfs liegt 6 px vor seiner Mitte
const S = 10, staves = [{ top: 200, bottom: 240, spacing: S }];
const place = (ex) => ex.measures.map((m, i) => ({ measureIndex: i, page: 1, system: 0, box: { x0: 100 + 200 * i, x1: 300 + 200 * i }, staves, notes: m.notes.map((n) => ({ id: n.id, staff: 0, rest: n.rest, x: n.measureRest ? 200 + 200 * i : 120 + 200 * i + 45 * n.onset, note: n })) }));
const text = (t, x0, o = {}) => ({ text: t, x0, x1: x0 + 7 * t.length, y: 170, size: 12, font: 'RepriseChordsStd', ...o });
const read = (texts, xml = XML) => { const ex = extractNotes(xml); return readChordSigns(ex, [{ texts }], place(ex)); };
const short = (r) => r.chords.map((c) => `${c.measureIndex + 1}:${c.beat} ${c.name}`);

test('Akkordschrift von Sibelius übersetzen; jedes Ergebnis ist ein bekannter Akkord', () => {
  const want = { 'A¨': 'Ab', 'C‹': 'Cm', 'G‹/D': 'Gm/D', 'C©‹7': 'C#m7', 'C^7': 'Cmaj7', Bº: 'B°', 'F©Ø7': 'F#ø7', 'E‹(„ˆˆ9)': 'Em(add9)', 'D(“4)': 'D(sus4)', 'E7(b9)': 'E7(b9)', 'B¨^7/A': 'Bbmaj7/A' };
  for (const [raw, name] of Object.entries(want)) { assert.equal(decodeChord(raw, 'RepriseChordsStd'), name); assert.ok(readChord(name), name); }
  assert.equal(decodeChord('B♭△', 'Edwin'), 'Bbmaj7');
});

test('Reprise ist belegt wie Opus, die Akkordschrift ist keine Notenschrift', () => {
  assert.deepEqual(classifyGlyph('PZQWEO+RepriseStd', 0x153), { type: 'head', shape: 'head' });
  assert.deepEqual(classifyGlyph('RepriseSpecialStd', 0x2122), { type: 'dot' });
  assert.ok(isMusicFont('RepriseStd') && !isMusicFont('RepriseChordsStd') && isChordFont('ABCDEF+OpusChordsStd') && !isChordFont('OpusStd'));
});

test('Akkorde kommen auf ihre Zählzeit, auch ohne Note darunter und über einer Ganztaktpause', () => {
  // Takt 1: genau an der Eins und etwas rechts der Drei; Takt 2: Eins und mitten unter der Ganzen; Takt 3: Pause
  assert.deepEqual(short(read([text('C‹', 114), text('F‹', 212), text('G', 314), text('A¨', 412), text('B¨', 515)])), ['1:0 Cm', '1:2 Fm', '2:0 G', '2:2 Ab', '3:0 Bb']);
  // Knapp vor dem Taktstrich angefangen gehört er schon zum nächsten Takt
  assert.deepEqual(short(read([text('B¨', 292)])), ['2:0 Bb']);
});

test('Andere Programme: Eine Textsorte gilt nur, wenn sie fast nur aus Akkorden besteht', () => {
  const o = { font: 'Edwin-Roman' };
  assert.deepEqual(short(read([text('F', 114, o), text('♯', 121, { ...o, font: 'Leland Text' }), text('m7', 128, o), text('C', 204, o), text('G/B', 314, o)])), ['1:0 F#m7', '1:2 C', '2:0 G/B']);
  assert.equal(read([text('A', 114, o), text('B', 314, o), text('C', 514, o)]).chords.length, 0, 'Abschnitte');
  assert.equal(read([text('Am Ende', 114, o), text('langsam', 314, o), text('Dm', 514, o), text('E7', 560, o)]).sure.size, 0, 'Text');
});

test('Schreiben: Zählzeit, Bass und Zusatz bleiben erhalten, ein zweiter Lauf ändert nichts', () => {
  const bars = new Map([[0, [{ beat: 0, name: 'Abm(add9)/Eb' }, { beat: 2.5, name: 'F#m7b5' }]], [1, [{ beat: 0, name: 'N.C.' }, { beat: 2, name: 'Bb' }]], [2, []]]);
  const out = writeChords(XML, bars), ex = extractNotes(out.xml);
  assert.deepEqual(out.changed, [0, 1]);
  assert.deepEqual(ex.measures.map(chordsIn), [...bars.values()]);
  assert.match(out.xml, /<degree print-object="no">/);
  assert.deepEqual(ex.measures.map((m) => m.notes.map((n) => [n.id, n.onset])), extractNotes(XML).measures.map((m) => m.notes.map((n) => [n.id, n.onset])));
  assert.equal(writeChords(out.xml, bars).xml, out.xml);
  assert.equal(printedChords(ex).length, 3);
  // Ein Takt neu gesetzt: Die anderen bleiben
  assert.deepEqual(extractNotes(writeChords(out.xml, new Map([[0, [{ beat: 1, name: 'C' }]]])).xml).measures.map((m) => chordsIn(m).length), [1, 2, 0]);
});

test('Anzeige am gedruckten Symbol, von Hand gesetzte über ihrer Zählzeit; Änderungen in Worten', () => {
  const signs = read([text('C‹', 114)]).chords, ex = extractNotes(writeChords(XML, new Map([[0, [{ beat: 0, name: 'Cm' }, { beat: 2, name: 'G7' }]]])).xml);
  assert.deepEqual(chordMarks(ex, place(ex), signs).map((m) => [m.name, m.x0, m.x1]), [['Cm', 114, 128], ['G7', 204, null]]);
  assert.deepEqual(describeChords([{ beat: 0, name: 'C' }, { beat: 1, name: 'D' }], [{ beat: 0, name: 'Cm' }, { beat: 2, name: 'E' }]), ['Akkord Cm statt C', 'Akkord E dazu', 'Akkord D entfernt']);
});

test('Taktstriche nach den Linien der PDF: Hälse und Vorzeichnung fallen weg, Fehlendes kommt dazu', () => {
  const line = (x, y = 200, y1 = 240) => ({ type: 'line', x, x1: x, y, y1 }), head = (x, y) => ({ type: 'head', x, y, w: 12, size: 40 });
  const page = () => { const xs = [160, 400, 520, 900], sys = { staffIdx: [0], x0: 100, x1: 900, top: 200, bottom: 240, spacing: S, barlines: xs.map((x) => ({ x, width: 2 })) }; return { staves, systems: [sys] }; };
  const a = page();
  // 520 ist ein Hals, zufällig so hoch wie die Zeile; der Strich bei 700 wurde übersehen
  assert.equal(barsFromPrint(a, [line(400), line(520), line(700), line(900), head(508, 240), head(300, 220)]), 1);
  assert.deepEqual(a.systems[0].barlines.map((b) => b.x), [400, 700, 900]);
  assert.deepEqual(a.systems[0].measures.map((m) => [m.x0, m.x1]), [[100, 400], [400, 700], [700, 900]]);
  // Ohne Linien (Scan, anderes Programm) bleibt alles
  const b = page();
  assert.equal(barsFromPrint(b, [head(300, 220)]), 0);
  assert.equal(b.systems[0].barlines.length, 4);
});

test('Schlüssel und Taktart vor einem Wiederholungszeichen sind kein eigener Takt', () => {
  const line = (x) => ({ type: 'line', x, x1: x, y: 200, y1: 240 }), head = (x, y) => ({ type: 'head', x, y, w: 12, size: 40 });
  const a = { staves, systems: [{ staffIdx: [0], x0: 100, x1: 900, top: 200, bottom: 240, spacing: S, barlines: [180, 500, 900].map((x) => ({ x, width: 2 })) }] };
  barsFromPrint(a, [line(180), line(500), line(900), { type: 'clef', sign: 'G', line: 2, x: 110, y: 230, w: 20, size: 40 }, { type: 'time', value: 3, x: 150, y: 210, w: 12, size: 40 }, { type: 'time', value: 4, x: 150, y: 230, w: 12, size: 40 }, head(300, 220), head(700, 220)]);
  assert.deepEqual(a.systems[0].measures.map((m) => m.x1), [500, 900]);
});

test('Notenzeile und Zeilenende kommen aus der PDF, wenn das Bild danebenliegt', () => {
  const line = (x, y0 = 200, y1 = 242) => ({ type: 'line', x, x1: x, y: y0, y1 }), flat = (y) => ({ type: 'line', x: 100, x1: 900, y, y1: y });
  const st = { x0: 100, x1: 600, top: 200, bottom: 240, spacing: S }, bars = [400, 600].map((x) => ({ x, width: 2 }));
  const a = { staves: [st], systems: [{ staffIdx: [0], x0: 100, x1: 600, top: 200, bottom: 240, spacing: S, barlines: bars }] };
  barsFromPrint(a, [...[0, 1, 2, 3, 4].map((i) => flat(200 + 10.5 * i)), line(400), line(600), line(900), { type: 'head', x: 300, y: 221, w: 12, size: 42 }]);
  assert.deepEqual([st.bottom, st.spacing, a.systems[0].bottom, a.systems[0].x1], [242, 10.5, 242, 900]);
  assert.deepEqual(a.systems[0].measures.map((m) => m.x1), [400, 600, 900]);
});

test('Zeichnung hinter exportierten Notenseiten zählt nicht als Notenzeilen, eine gescannte Seite schon', () => {
  const page = (staves, barlines) => ({ staves: staves.map(([x0, x1]) => ({ x0, x1 })), systems: staves.map((_, k) => ({ staffIdx: [k], barlines, measures: [{}] })) });
  const bar = [{ x: 500 }], music = () => page([[140, 1690], [140, 1690]], bar), glyphs = [[{ type: 'head' }], []];
  const drawing = [music(), page([[1016, 1246], [586, 933]], [])];
  assert.equal(dropPictures(drawing, glyphs), 1);
  assert.deepEqual(drawing.map((a) => a.systems.length), [2, 0]);
  assert.equal(drawing[1].staves.length, 0);
  // Gescannte Seite dazwischen: Zeilen so breit wie sonst oder mit Taktstrichen
  assert.equal(dropPictures([music(), page([[140, 1690]], [])], glyphs), 0);
  assert.equal(dropPictures([music(), page([[140, 700]], bar)], glyphs), 0);
  // Reiner Scan: nirgends Zeichen, also nichts zu entscheiden
  assert.equal(dropPictures([music(), page([[1016, 1246]], [])], [[], []]), 0);
});
