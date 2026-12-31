/**
 * Leggio – Tests für vorgeschlagene Fingersätze: Hände zuteilen, rechnen, vorhandene Ziffern achten, Ziffern platzieren.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractNotes } from '../src/omr/notes.js';
import { classifyGlyph } from '../src/omr/pdfglyphs.js';
import { lilyKind, lilyMarks } from '../src/omr/lilypond.js';
import { hands, strokes, suggest } from '../src/score/fingering.js';
import { spots } from '../src/score/fingerspots.js';
import { matchDigits, placeDigits } from '../src/view/fingerghosts.js';

const line = (midis, dur = 0.5) => midis.map((midi, i) => ({ id: `0:0:${i}`, mi: 0, beat: i * dur, t: i * dur, dur, midi, grace: 0, staff: 0 }));
const fingers = (midis, left, fixed) => suggest(strokes(line(midis), left), left, fixed).map((s) => s.fingers[0]).join('');
const UP = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84];

test('Tonleitern: Daumen untersetzen, wo es jeder tut', () => {
  assert.equal(fingers(UP, false), '123123412312345');
  assert.equal(fingers([...UP].reverse(), false), '543213214321321');
  assert.equal(fingers(UP.map((p) => p - 24), true), '543213214321321');
});

test('Fünf Töne in einer Lage und der C-Dur-Griff', () => {
  assert.equal(fingers([60, 62, 64, 65, 67, 65, 64, 62, 60], false), '123454321');
  assert.equal(fingers([48, 50, 52, 53, 55, 53, 52, 50, 48], true), '543212345');
  const chord = strokes([60, 64, 67, 72].map((midi, i) => ({ id: `${i}`, mi: 0, beat: 0, t: 0, dur: 4, midi, grace: 0, staff: 0 })), false);
  assert.equal(chord.length, 1);
  assert.deepEqual(suggest(chord, false)[0].fingers, [1, 2, 3, 5]);
});

test('Was schon dasteht, bleibt, und der Rest richtet sich danach', () => {
  const free = fingers(UP.slice(0, 8), false), held = fingers(UP.slice(0, 8), false, new Map([[0, [2]]]));
  assert.equal(held[0], '2');
  assert.notEqual(held.slice(1), free.slice(1));
  const chord = strokes([60, 64, 67].map((midi, i) => ({ id: `${i}`, mi: 0, beat: 0, t: 0, dur: 1, midi, grace: 0, staff: 0 })), false);
  assert.ok(suggest(chord, false, new Map([[0, [4]]]))[0].fingers.includes(4));
  // Unmögliches (Fingerwechsel, zwei Ziffern an einer Note) bringt nichts zum Absturz
  assert.ok(['4', '1'].includes(fingers([60], false, new Map([[0, [4, 1]]]))));
  assert.deepEqual(suggest([], false), []);
});

test('Sicherheit ist eine Wahrscheinlichkeit; Lagen steigen immer vom Daumen aus', () => {
  const notes = Array.from({ length: 120 }, (_, i) => ({ id: `${i}`, mi: 0, beat: 0, t: i >> 1, dur: 1 + (i % 3), midi: 48 + ((i * 7) % 24), grace: 0, staff: 0 }));
  for (const left of [false, true]) for (const s of suggest(strokes(notes, left), left)) {
    s.fingers.forEach((f, i) => { assert.ok(f >= 1 && f <= 5); assert.ok(!i || f > s.fingers[i - 1]); });
    for (const p of s.sure) assert.ok(p > 0 && p <= 1 + 1e-9, String(p));
  }
});

const note = (step, octave, dur, { staff = 1, voice = staff === 1 ? 1 : 5, extra = '', chord = false, grace = false } = {}) => `<note>${grace ? '<grace/>' : ''}${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch>${grace ? '' : `<duration>${dur}</duration>`}${/<tie /.test(extra) ? extra.match(/<tie [^>]*>/)[0] : ''}<voice>${voice}</voice><type>quarter</type><staff>${staff}</staff>${extra.replace(/<tie [^>]*>/, '')}</note>`;
const piece = (...bars) => `<score-partwise><part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'}${b}</measure>`).join('')}</part></score-partwise>`;
const back = '<backup><duration>4</duration></backup>';

test('Aus der MusicXML: Hände, gedruckte Fingersätze, Haltebögen, Vorschläge, Stimme über beide Zeilen', () => {
  const finger = (f) => `<notations><technical><fingering>${f}</fingering></technical></notations>`;
  const x = extractNotes(piece(
    note('C', 5, 1, { extra: finger(3) }) + note('D', 5, 1, { extra: finger('4-1') }) + note('E', 5, 2, { extra: '<tie type="start"/>' }) + back + note('C', 3, 4, { staff: 2 }),
    note('E', 5, 1, { extra: '<tie type="stop"/>' }) + note('F', 5, 0, { grace: true }) + note('G', 5, 3) + back + note('C', 3, 1, { staff: 2 }) + note('G', 3, 1, { staff: 2 }) + note('E', 4, 1, { staff: 1, voice: 5 }) + note('G', 3, 1, { staff: 2 }),
  ));
  const h = hands(x);
  assert.deepEqual(h.right.map((n) => [n.midi, n.finger, n.dur, n.grace]), [[72, 3, 1, 0], [74, 4, 1, 0], [76, undefined, 3, 0], [77, undefined, 0, 1], [79, undefined, 3, 0]]);
  assert.deepEqual(h.left.map((n) => n.midi), [48, 48, 55, 64, 55]);
  assert.deepEqual(strokes(h.right, false).map((s) => s.notes.map((n) => n.midi)), [[72], [74], [76], [77], [79]]);
});

test('Wichtige Stellen: Untersatz und Vorausgreifen ja, Fünftonlage und Wiederholtes nein', () => {
  const show = (midis, left = false) => { const s = strokes(line(midis), left), f = suggest(s, left); return [f, spots(s, f, left)]; };
  // Tonleiter über zwei Oktaven: jeder Daumen nach dem Untersetzen, höchstens noch der Finger davor
  const [f, on] = show(UP), told = UP.map((_, i) => i).filter((i) => on[i]);
  for (const i of [3, 7, 10]) assert.ok(on[i], `Daumen ${i}`);
  assert.ok(told.every((i) => i === 0 || f[i].fingers[0] === 1 || f[i + 1]?.fingers[0] === 1), String(told));
  // Fünf Töne in einer Lage, hin und her: höchstens der Anfang
  assert.ok(show([60, 62, 64, 65, 67, 65, 64, 62, 60])[1].slice(1).every((v) => !v));
  // Dieselbe Figur zum zweiten Mal: Die Ziffern stehen schon beim ersten Mal da
  const fig = [48, 55, 64, 72, 76, 72, 64, 55], twice = show([...fig, ...fig, ...fig], true)[1];
  assert.ok(twice.slice(0, 8).some(Boolean));
  assert.ok(twice.slice(10, 20).every((v) => !v));
});

test('Naheliegend und richtig sind zweierlei: Der Griff richtet sich nach der Note danach', () => {
  // e f g a h c: Mit 3 auf dem f ginge der Hand der Platz aus
  const s = strokes(line([64, 65, 67, 69, 71, 72]), false), f = suggest(s, false);
  assert.deepEqual(f.map((x) => x.fingers[0]), [2, 1, 2, 3, 4, 5]);
  assert.deepEqual(f[1].obvious, [3]);
  assert.ok(f[1].loss > 1);
  assert.ok(spots(s, f, false)[1]);
});

const space = { sp: 10, hit: (x0, y0, x1, y1) => y1 > 100 && y0 < 140 }; // fünf Linien von 100 bis 140
test('Ziffern stehen über der rechten und unter der linken Hand, frei von Druck und voneinander', () => {
  const taken = [], spot = { x: 50, top: 120, bottom: 130 };
  const up = placeDigits(space, spot, false, 3, taken), down = placeDigits(space, spot, true, 2, taken);
  assert.ok(up.every((p, i) => p.y < 100 && (!i || p.y <= up[i - 1].y - 14 + 1e-9)));
  assert.ok(down.every((p) => p.y > 140));
  assert.equal(taken.length, 5);
  assert.deepEqual(placeDigits({ sp: 10, hit: () => true }, spot, false, 1, taken), []);
  assert.equal(taken.length, 5);
  const spots = [{ ...spot, below: false }, { x: 50, top: 220, bottom: 230, below: true }, { x: 70, top: 120, bottom: 120, below: false }];
  assert.deepEqual(matchDigits(10, [{ x: 51, y: 90 }, { x: 49, y: 245 }, { x: 69, y: 88 }, { x: 300, y: 90 }], spots), [spots[0], spots[1], spots[2], null]);
});

test('Gedruckte Fingersätze in der PDF: SMuFL und LilyPond', () => {
  assert.deepEqual(classifyGlyph('Bravura', 0xed13), { type: 'finger', value: 3 });
  assert.equal(lilyKind('fattened.four.alt'), 'finger:4');
  assert.equal(lilyKind('fattened.seven'), null);
  const mark = (type, size, more) => ({ type, x: 10, y: 10, w: 5, size, ...more });
  const out = lilyMarks([mark('head', 20, { shape: 'head' }), mark('time', 11, { value: 2 }), mark('time', 20, { value: 3, x: 80 })]);
  assert.deepEqual(out.map((m) => [m.type, m.value]), [['head', undefined], ['finger', 2], ['time', 3]]);
});
