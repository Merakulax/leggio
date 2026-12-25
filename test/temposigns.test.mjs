import test from 'node:test';
import assert from 'node:assert/strict';
import { isTempoWord, readTempoSigns, writeTempoSigns } from '../src/omr/temposigns.js';
import { classifyGlyph, isMusicFont } from '../src/omr/pdfglyphs.js';
import { extractNotes } from '../src/omr/notes.js';

const note = (step, staff, extra = '') => `<note><pitch><step>${step}</step><octave>${staff === 1 ? 5 : 3}</octave></pitch><duration>1</duration><voice>${staff}</voice><type>quarter</type><staff>${staff}</staff>${extra}</note>`;
const bar = (n, { attrs = '', fermata = '', low = 'CDEF'.split('').map((s) => note(s, 2)).join('') } = {}) => `<measure number="${n}">${attrs}${note('C', 1)}${note('D', 1)}${note('E', 1, fermata)}${note('F', 1)}<backup><duration>4</duration></backup>${low}</measure>`;
const XML = (o = {}) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bar(1, { attrs: '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>', ...o })}${bar(2)}${bar(3)}</part></score-partwise>`;
const REST = '<note><rest measure="yes"/><duration>4</duration><voice>2</voice><staff>2</staff></note>';

// Drei Takte in einem System: Takt i von 100 + 200i bis 300 + 200i, Noten alle 45 px ab 20 hinter dem Taktstrich
const S = 10, staves = [{ top: 200, bottom: 240, spacing: S }, { top: 300, bottom: 340, spacing: S }];
const place = (ex) => ex.measures.map((m, i) => ({ measureIndex: i, page: 1, system: 0, box: { x0: 100 + 200 * i, x1: 300 + 200 * i, top: 180, bottom: 360 }, staves, notes: m.notes.map((n) => ({ id: n.id, staff: n.staff, rest: n.rest, x: 120 + 200 * i + 45 * n.onset, note: n })) }));
const text = (t, x0, y = 170, o = {}) => ({ text: t, x0, x1: x0 + 6 * t.length, x: x0 + 3 * t.length, y, size: 12, ...o });
const read = (xml, texts, glyphs = []) => { const ex = extractNotes(xml); return readTempoSigns(ex, [{ texts, glyphs }], place(ex)); };
const flat = (xml) => xml.replace(/>\s+</g, '><');
const head = { type: 'head', x: 0, y: 0, w: 10 };

test('Tempowörter erkennen, anderes nicht', () => {
  for (const t of ['rit.', 'poco rit.', 'molto rall.', 'a tempo', 'A tempo, rubato', 'rubato.', 'accel.', 'Tempo I', 'più mosso', 'Moderato', 'Allegro ma non troppo', 'Andante cantabile', 'poco a poco accel.', '(rit.)']) assert.ok(isTempoWord(t), t);
  for (const t of ['ritmico', 'decresc.', 'mf', 'legato', 'Violet City', 'Covered by', 'To Coda', 'simile', '']) assert.ok(!isTempoWord(t), t);
});

test('Wörter kommen vor die Note, an der sie stehen, und nur einmal', () => {
  const xml = XML(), found = read(xml, [text('rit.', 163), text('a', 312), text('tempo', 324), text('mf', 120, 260), text('Moderato', 300, 40)]);
  assert.deepEqual(found.marks.map((m) => [m.text, m.noteId]), [['rit.', '0:0:1'], ['a tempo', '1:0:0']]);
  const out = writeTempoSigns(xml, found);
  assert.match(flat(out.xml), /<step>C<\/step>[\s\S]*?<direction placement="above"><direction-type><words>rit\.<\/words><\/direction-type><staff>1<\/staff><\/direction><note>\s*<pitch>\s*<step>D/);
  assert.doesNotMatch(out.xml, /<sound/);
  assert.equal(writeTempoSigns(out.xml, found).changed, 0);
  assert.deepEqual(extractNotes(out.xml).measures.map((m) => m.notes.length), [8, 8, 8]);
});

test('Hinter dem Taktstrich zählt der neue Takt, auch wenn die letzte Note davor näher steht', () => {
  const xml = XML(), ex = extractNotes(xml), pl = place(ex);
  for (const n of pl[1].notes) n.x += 60; // weiter Weg zur ersten Note, etwa wegen eines Arpeggios
  const { marks } = readTempoSigns(ex, [{ texts: [text('q', 305), text('=86', 311)] }], pl);
  assert.deepEqual(marks, [{ kind: 'metronome', measureIndex: 1, noteId: '1:0:0', tempo: { bpm: 86, beatUnit: 'quarter', dots: 0 } }]);
  const out = writeTempoSigns(xml, { marks, fermatas: [], sure: new Set() }).xml;
  assert.match(flat(out), /<beat-unit>quarter<\/beat-unit><per-minute>86<\/per-minute>[\s\S]*<sound tempo="86"/);
});

test('„Moderato ♩ = 104“ ist Wort und Metronomangabe; Zeichen der Notenschrift sind kein Text', () => {
  const { marks } = read(XML(), [text('Moderato', 120), text('q', 172), text('= 104', 180), text('rit.', 520), text('œ', 546, 170, { music: true })]);
  assert.deepEqual(marks.map((m) => m.text || m.tempo.bpm).sort(), [104, 'Moderato', 'rit.']);
  assert.ok(isMusicFont('ABCDEF+OpusStd') && !isMusicFont('ABCDEF+OpusTextStd'));
});

test('Ist die obere Zeile leer, gehört das Wort zur unteren', () => {
  const xml = XML().replace(/(<measure number="2">)[\s\S]*?<backup>[\s\S]*?<\/backup>/, '$1');
  assert.equal(extractNotes(xml).measures[1].notes[0].staff, 1);
  const found = read(xml, [text('rit.', 318, 270)]);
  assert.match(flat(writeTempoSigns(xml, found).xml), /<words>rit\.<\/words><\/direction-type><staff>2<\/staff>/);
});

test('Gestrichelte Linie hinter dem Wort: Anfang und Ende', () => {
  const xml = XML(), line = { type: 'line', x: 190, x1: 400, y: 170, y1: 170, dashed: true };
  const found = read(xml, [text('rit.', 163)], [line]), out = writeTempoSigns(xml, found).xml;
  assert.deepEqual(found.marks[0].until, { measureIndex: 1, noteId: '1:0:2' });
  assert.match(flat(out), /<dashes type="start" number="1"\/>[\s\S]*<measure number="2">[\s\S]*<dashes type="stop" number="1"\/>/);
});

test('Fermaten: fehlende ergänzen, falsche entfernen, richtige behalten', () => {
  const FERMATA = '<notations><fermata type="inverted"/></notations>', xml = XML({ fermata: FERMATA, low: REST });
  const sign = (x, y, value = 1) => ({ type: 'fermata', value, x, y, w: 20 });
  // über der Ganztaktpause in der Taktmitte, über der letzten Note von Takt 2 und über dem Schlussstrich
  const found = read(xml, [], [head, sign(190, 292), sign(451, 190), sign(690, 190)]);
  assert.deepEqual(found.fermatas.map((f) => f.noteId || 'Taktstrich'), ['0:0:4', '1:0:3', 'Taktstrich']);
  const out = writeTempoSigns(xml, found);
  assert.equal(out.xml.match(/<fermata/g).length, 3);
  assert.match(flat(out.xml), /<rest measure="yes"\/>[\s\S]*?<fermata type="upright"\/>/);
  assert.match(flat(out.xml), /<barline location="right"><fermata type="upright"\/><\/barline>/);
  assert.equal(writeTempoSigns(out.xml, found).changed, 0);
  // Ohne lesbare Notenzeichen (Scan) bleibt alles, wie es ist
  assert.equal(writeTempoSigns(xml, read(xml, [], [])).xml, xml);
});

test('Fermate in beiden Belegungen der Notenschriften', () => {
  assert.deepEqual([classifyGlyph('OpusStd', 0x55), classifyGlyph('Maestro', 0x75), classifyGlyph('Bravura', 0xe4c0)].map((g) => [g.type, g.value]), [['fermata', 1], ['fermata', -1], ['fermata', 1]]);
});
