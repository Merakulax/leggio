// Lage der Noten im Bild: Köpfe aus den Zeichen der PDF (geometry.js) und von Hand verschobene Noten (places.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutNotes } from '../src/omr/geometry.js';
import { applyCorrection, currentReading } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';
import { allNotes, tag } from '../src/omr/readingedit.js';
import { placesDiffer, readPlaces, writePlaces } from '../src/omr/places.js';

const S = 14, W = 900, H = 300, TOP = 100;
const staff = { top: TOP, bottom: TOP + 4 * S, lines: [0, 1, 2, 3, 4].map((i) => TOP + i * S), spacing: S, x0: 50, x1: 850 };
const page = { width: W, height: H, staves: [staff], systems: [{ staffIdx: [0], top: staff.top, bottom: staff.bottom, spacing: S, x0: 50, x1: 850, barlines: [], measures: [] }] };
const box = { page: 1, system: 0, x0: 50, x1: 450 }, asg = { boxes: [box] };
const y = (k) => TOP + (k * S) / 2;
const paper = (...blots) => {
  const img = { width: W, height: H, data: new Uint8Array(W * H).fill(255) };
  for (const l of staff.lines) img.data.fill(0, l * W + 50, l * W + 850);
  for (const [cx, cy] of blots) for (let j = -6; j <= 6; j++) for (let i = -9; i <= 9; i++) if ((i / 9) ** 2 + (j / 6) ** 2 <= 1) img.data[Math.round(cy + j) * W + cx + i] = 0;
  return img;
};
const glyph = (shape, x, k) => ({ type: 'head', shape, x: x - 8, w: 16, y: y(k), size: 50 });
const note = (step, octave, type, dur, voice, attrs = '') => `<note ${attrs}><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration><voice>${voice}</voice><type>${type}</type>${dur === 3 ? '<dot/>' : ''}</note>`;
const score = (body, attrs = 'width="200"') => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1" ${attrs}><attributes><divisions>1</divisions><key><fifths>1</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${body}</measure></part></score-partwise>`;
const at = (placed) => Object.fromEntries(placed[0].notes.map((n) => [`${n.note.step}${n.note.octave}`, [Math.round(n.x), n.check]]));

test('Exportierte PDF: Köpfe liegen, wo sie gedruckt sind, auch wenn die Quelle sie woanders vermutet', () => {
  // Wie „Biking Is Better“, Takt 129: gefüllte Viertel über punktierter Halben; ein Kreuz der Vorzeichnung sieht wie ein Kopf aus
  const xml = extractNotes(score(`${note('F', 5, 'quarter', 1, 1, 'default-x="60"')}${note('A', 5, 'quarter', 1, 1, 'default-x="110"')}${note('D', 5, 'quarter', 1, 1, 'default-x="150"')}<backup><duration>3</duration></backup>${note('B', 4, 'half', 3, 2, 'default-x="60"')}`));
  const img = paper([150, y(0)], [230, y(0)], [300, y(-2)], [370, y(2)]);
  const marks = [glyph('head', 230, 0), glyph('half', 230, 4), glyph('head', 300, -2), glyph('head', 370, 2)];
  assert.deepEqual(at(layoutNotes(xml, [page], [img], asg, [marks])), { F5: [230, 'ok'], B4: [230, 'ok'], A5: [300, 'ok'], D5: [370, 'ok'] });
});

test('Exportierte PDF: eine einzelne Halbe hinter dem Wiederholungszeichen', () => {
  const xml = extractNotes(score(note('G', 4, 'half', 3, 1, 'default-x="139"')));
  assert.deepEqual(at(layoutNotes(xml, [page], [paper()], asg, [[glyph('half', 180, 6)]])), { G4: [180, 'ok'] });
  assert.notEqual(at(layoutNotes(xml, [page], [paper()], asg)).G4[1], 'ok', 'ohne Zeichen und ohne Kopf im Bild bleibt sie offen');
});

test('Exportierte PDF: Steht auf der Höhe kein Kopf, gilt die Note nicht als gefunden', () => {
  const xml = extractNotes(score(note('G', 4, 'half', 3, 1)));
  assert.notEqual(at(layoutNotes(xml, [page], [paper()], asg, [[glyph('half', 180, 3)]])).G4[1], 'ok');
});

test('Exportierte PDF: Vorschlagsnoten liegen auf ihren kleinen Köpfen', () => {
  const grace = (step, octave) => `<note><grace/><pitch><step>${step}</step><octave>${octave}</octave></pitch><voice>1</voice><type>16th</type></note>`;
  const xml = extractNotes(score(`${grace('E', 4)}${grace('C', 5)}${note('G', 5, 'half', 3, 1)}`)), small = (x, k) => ({ ...glyph('head', x, k), size: 32 });
  const marks = [small(150, 8), small(172, 3), glyph('half', 210, -1), glyph('head', 600, 0), glyph('head', 650, 0)];
  assert.deepEqual(at(layoutNotes(xml, [page], [paper()], asg, [marks])), { G5: [210, 'ok'], E4: [150, 'ok'], C5: [172, 'ok'] });
});

test('Zwei Stimmen auf demselben Ton: jede bekommt ihren eigenen Kopf', () => {
  const xml = extractNotes(score(`${note('B', 4, 'quarter', 1, 1)}<backup><duration>1</duration></backup>${note('B', 4, 'half', 3, 2)}`));
  const xs = layoutNotes(xml, [page], [paper()], asg, [[glyph('head', 200, 4), glyph('half', 213, 4)]])[0].notes.map((n) => Math.round(n.x)).sort();
  assert.deepEqual(xs, [200, 213]);
});

for (const [name, attrs, own] of [['mit Taktbreite', 'width="200"', 'default-x="20"'], ['ohne Taktbreite', '', '']]) test(`Von Hand verschoben (${name}): Lage bleibt gespeichert, Ton und Zählzeit unverändert`, () => {
  const before = score(note('G', 4, 'half', 2, 1, own) + note('A', 4, 'quarter', 1, 1), attrs), ex = extractNotes(before), r = tag(currentReading(before, ex, 0));
  allNotes(r)[0].n.x = 222;
  const xml = writePlaces(applyCorrection(before, ex, 0, r).xml, 0, r, box, S), after = extractNotes(xml);
  const music = (e) => e.measures[0].notes.map((n) => [n.step, n.octave, n.onset, n.dur, n.type]);
  assert.deepEqual(music(after), music(ex));
  for (const marks of [null, [[glyph('half', 120, 6)]]]) assert.deepEqual(at(layoutNotes(after, [page], [paper()], asg, marks)).G4, [222, 'ok']);
  // wieder geöffnet: dieselbe Lage; ein anderer Ton nimmt sie mit
  const again = readPlaces(tag(currentReading(xml, after, 0)), after.measures[0], box, S);
  assert.ok(Math.abs(allNotes(again)[0].n.x - 222) < 0.1 && !placesDiffer(again, r));
  const higher = structuredClone(again); allNotes(higher)[0].n.pitch = 'B4';
  const third = extractNotes(writePlaces(applyCorrection(xml, after, 0, higher).xml, 0, higher, box, S));
  assert.deepEqual(at(layoutNotes(third, [page], [paper()], asg)).B4, [222, 'ok']);
});

test('Ohne verschobene Note bleibt die Datei, wie sie ist', () => {
  const xml = score(note('G', 4, 'half', 3, 1, 'default-x="20"')), ex = extractNotes(xml);
  assert.equal(writePlaces(xml, 0, readPlaces(tag(currentReading(xml, ex, 0)), ex.measures[0], box, S), box, S), xml);
});
