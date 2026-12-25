/** Leggio – Tests für gebrochene Akkorde: MusicXML lesen, Wellenlinien aus der PDF (arpsigns.js), Abspielen (simulator.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ScoreSimulator } from '../src/input/simulator.js';
import { readArpeggios, writeArpeggios } from '../src/omr/arpsigns.js';
import { extractNotes } from '../src/omr/notes.js';
import { classifyGlyph } from '../src/omr/pdfglyphs.js';
import { parseMusicXML } from '../src/score/musicxml.js';

/** „C4~ E4 G4“: ein Akkord aus Vierteln, ~ trägt eine Wellenlinie, ~1 mit Nummer, ~v abwärts */
const chord = (text, staff) => text.split(' ').map((n, i) => {
  const [p, w] = n.split('~');
  const wave = w === undefined ? '' : `<notations><arpeggiate${/\d/.test(w) ? ` number="${w}"` : ''}${w === 'v' ? ' direction="down"' : ''}/></notations>`;
  return `<note>${i ? '<chord/>' : ''}<pitch><step>${p[0]}</step><octave>${p[1]}</octave></pitch><duration>1</duration><voice>${staff}</voice><type>quarter</type><staff>${staff}</staff>${wave}</note>`;
}).join('');
const piece = (top, bass) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>${top.map((c) => chord(c, 1)).join('')}<backup><duration>2</duration></backup>${bass.map((c) => chord(c, 2)).join('')}</measure></part></score-partwise>`;
const rolls = (xml) => parseMusicXML(xml).events.map((e) => (e.rolls || []).map((r) => r.pitches.join(' ')));
const BASS = ['C3 G3', 'C3 G3'];

test('Wellenlinie an einem Ton gilt dem ganzen Akkord, an mehreren nur diesen', () => {
  assert.deepEqual(rolls(piece(['C4 E4 G4', 'C4~ E4 G4'], BASS)), [[], ['60 64 67']]);
  assert.deepEqual(rolls(piece(['C4 E4~ G4~', 'C4~v E4 G4'], BASS)), [['64 67'], ['67 64 60']]);
});

test('Gleiche Nummer bricht durch beide Zeilen, sonst jede Hand für sich', () => {
  assert.deepEqual(rolls(piece(['C4~1 E4~1', 'C4~ E4~'], ['C3~1 G3~1', 'C3~ G3~'])), [['48 55 60 64'], ['60 64', '48 55']]);
});

test('Gebrochen gespielt: von unten nach oben, der oberste Ton auf dem Schlag, Ende wie notiert', () => {
  const on = (xml, type = 'on') => new ScoreSimulator(parseMusicXML(xml), null, { tempoBpm: 60 }).generate(0).filter((e) => e.type === type && e.perfIndex === 1).map((e) => [e.pitch, Math.round(e.time)]);
  assert.deepEqual(on(piece(['A4', 'C4~ E4 G4'], BASS)), [[60, 870], [64, 935], [48, 1000], [55, 1000], [67, 1000]]);
  const plain = on(piece(['A4', 'C4 E4 G4'], BASS), 'off'), rolled = on(piece(['A4', 'C4~ E4 G4'], BASS), 'off');
  assert.deepEqual(rolled, plain);
});

test('Bei schnellen Noten rückt der Akkord zusammen; am Anfang des Stücks fehlt nichts', () => {
  const sc = parseMusicXML(piece(['A4', 'C4~ E4 G4 B4'], BASS));
  const fast = new ScoreSimulator(sc, null, { tempoBpm: 400 }).generate(0).filter((e) => e.type === 'on' && e.perfIndex === 1);
  assert.ok(fast[0].time >= 75 - 1e-6 && fast[0].time < 150);
  const sim = new ScoreSimulator(parseMusicXML(piece(['C4~ E4 G4', 'A4'], BASS)), null, { tempoBpm: 60, now: () => 0 });
  sim.start(50);
  assert.equal(sim._queue[0].time, 50);
  assert.equal(sim._queue.filter((e) => e.type === 'on' && e.perfIndex === 0).at(-1).time, 180);
  sim.stop();
});

const s = 10;
/** Seite mit einem Takt: obere Zeile 100–140, untere 200–240; Einsätze bei x = 100 und 200 */
function setting(xml) {
  const ex = extractNotes(xml);
  const y = (n) => (n.staff ? 220 : 120) - ((n.octave - (n.staff ? 3 : 4)) * 7 + 'CDEFGAB'.indexOf(n.step) - (n.staff ? 1 : 6)) * 5;
  const notes = ex.measures[0].notes.map((n) => ({ id: n.id, staff: n.staff, x: 100 + n.onset * 100, y: y(n), rest: n.rest, note: n }));
  return { ex, placed: [{ measureIndex: 0, page: 1, box: { x0: 50, x1: 300 }, staves: [{ top: 100, bottom: 140, spacing: s }, { top: 200, bottom: 240, spacing: s }], notes }], notes };
}
const wave = (x, from, to) => Array.from({ length: Math.round((to - from) / 8) }, (_, i) => ({ type: 'arpeggio', value: 1, x, y: from + 8 * i + 8, y1: from + 8 * i }));
const HEAD = { type: 'head', shape: 'head', x: 0, y: 0 };

test('Wellenlinien aus der PDF kommen an ihren Akkord, falsche fallen weg, ein zweiter Lauf ändert nichts', () => {
  const xml = piece(['C4~ E4 G4', 'C4 E4 G4'], BASS), { ex, placed, notes } = setting(xml);
  const ys = notes.filter((n) => n.staff === 0 && n.note.onset === 1).map((n) => n.y);
  const found = readArpeggios(ex, [{ glyphs: [HEAD, ...wave(180, Math.min(...ys) - 4, Math.max(...ys) + 4)] }], placed);
  assert.equal(found.rolls.length, 1);
  const out = writeArpeggios(xml, found);
  assert.deepEqual(rolls(out.xml), [[], ['60 64 67']]);
  assert.equal(writeArpeggios(out.xml, found).changed, 0);
});

test('Eine Linie durch beide Zeilen bricht beide Hände zusammen; ohne Wellenzeichen bleibt alles', () => {
  const xml = piece(['C4 E4 G4', 'C4~ E4 G4'], BASS), { ex, placed, notes } = setting(xml);
  const ys = notes.filter((n) => n.note.onset === 0).map((n) => n.y);
  const found = readArpeggios(ex, [{ glyphs: [HEAD, ...wave(80, Math.min(...ys) - 4, Math.max(...ys) + 4)] }], placed);
  assert.deepEqual(rolls(writeArpeggios(xml, found).xml), [['48 55 60 64 67'], []]);
  assert.equal(writeArpeggios(xml, readArpeggios(ex, [{ glyphs: [HEAD] }], placed)).xml, xml);
});

test('Wellenzeichen in Sibelius- und SMuFL-Schriften', () => {
  assert.deepEqual(classifyGlyph('ABCDEF+OpusSpecialStd', 0x220f), { type: 'arpeggio', value: 1 });
  assert.deepEqual(classifyGlyph('Bravura', 0xeaaa), { type: 'arpeggio', value: -1 });
});
