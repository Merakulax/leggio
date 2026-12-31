import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/omr/readingedit.js';
import { makeContext } from '../src/omr/repairs.js';
import { quarters } from '../src/omr/correct.js';
import { trueTimes } from '../src/omr/scanfix.js';
import { solveRhythm } from '../src/omr/scanrhythm.js';
import { toGray, withoutColor } from '../src/omr/staffdetect.js';

const n = (pitch, duration = 'eighth', o = {}) => ({ pitch, duration, dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none', ...o });
const rest = (duration) => n('rest', duration);
const head = (staff, x, pitch) => { const k = E.stepOf(pitch, staff ? E.BASS : E.TREBLE); return { staff, x, y: staff * 200 + k * 5, k, score: 1, clear: true }; };
/** Takt lösen: tops und lows = Stimmen der beiden Zeilen, heads = gedruckte Köpfe; rests = Zahl der Pausenzeichen im Bild. */
function solve(tops, lows, heads, { timeSig = [2, 4], rests = 0 } = {}) {
  const reading = E.tag({ staves: [{ staff: 1, voices: tops }, { staff: 2, voices: lows }] }, [E.TREBLE, E.BASS]);
  return solveRhythm(makeContext({ reading, timeSig, fifths: 0, s: 10, pos: new Map(), signs: new Map(), printed: heads, hollow: [], signsIn: () => rests }));
}
const run = (staff, x0, step, pitches) => pitches.map((p, i) => head(staff, x0 + i * step, p));
const tuplets = (r, staff = 0) => r.reading.staves[staff].voices.map((v) => v.map((m) => m.tuplet));
const length = (v) => v.filter((m) => !m.chord).reduce((a, m) => a + quarters(m), 0);

const TOP = ['C5', 'D5', 'E5', 'F5', 'G5', 'A5'], LOW = ['C3', 'E3', 'G3', 'E3'];
const HEADS = [...run(0, 100, 40, TOP), ...run(1, 100, 60, LOW)];

test('Zwei Triolen ohne 3 über vier Achteln', () => {
  const r = solve([TOP.map((p) => n(p))], [LOW.map((p) => n(p))], HEADS);
  assert.deepEqual(tuplets(r), [[3, 3, 3, 3, 3, 3]]);
  assert.deepEqual(tuplets(r, 1), [[0, 0, 0, 0]]);
  assert.equal(r.clashes, 0);
  assert.equal(r.triplets, 6);
});

test('Eine Pause, die nicht gedruckt ist, fällt weg; dann sind es wieder zwei Triolen', () => {
  const low = [n('C3'), n('E3'), rest('quarter'), n('G3'), n('E3')];
  const r = solve([TOP.map((p) => n(p))], [low], HEADS);
  assert.deepEqual(r.reading.staves[1].voices[0].map((m) => m.pitch), LOW);
  assert.deepEqual(tuplets(r), [[3, 3, 3, 3, 3, 3]]);
});

test('Eine auf zwei Stimmen zerlegte Zeile kommt wieder zusammen', () => {
  const first = TOP.slice(0, 3).map((p) => n(p)), second = [rest('quarter'), ...TOP.slice(3).map((p) => n(p))];
  const r = solve([first, second], [LOW.map((p) => n(p))], HEADS);
  const sounding = r.reading.staves[0].voices.flat().filter((m) => m.pitch !== 'rest');
  assert.deepEqual(sounding.map((m) => m.pitch), TOP);
  assert.ok(sounding.every((m) => m.tuplet === 3));
  assert.equal(r.clashes, 0);
});

test('Eine Figur, die zwischen den Zeilen wechselt, wird eine Folge von Triolen unter der gehaltenen Note', () => {
  const low = ['F1', 'F2', 'C3', 'E3', 'F3', 'A3'], high = ['E4', 'F4', 'A4', 'G4', 'F4'], heads = [...run(1, 100, 30, [...low, 'C4']), ...run(0, 310, 30, high)];
  const r = solve([[n('C6', 'whole')], [rest('half'), ...high.map((p) => n(p))]], [[...low.map((p) => n(p))], [rest('half'), n('C4')]], heads, { timeSig: [4, 4] });
  assert.equal(r.clashes, 0);
  assert.equal(r.triplets, 12);
  assert.deepEqual(r.reading.staves[1].voices[0].map((m) => m.pitch), [...low, 'C4', ...Array(5).fill('rest')]);
  assert.deepEqual(r.reading.staves[0].voices[0].map((m) => m.pitch), [...Array(7).fill('rest'), ...high]);
  assert.deepEqual(r.reading.staves[0].voices[1].map((m) => [m.pitch, m.duration]), [['C6', 'whole']]);
  for (const v of r.reading.staves.flatMap((s) => s.voices)) assert.ok(Math.abs(length(v) - 4) < 1e-9);
});

test('Ein Takt, der stimmt, kostet nichts und bleibt', () => {
  const top = ['C5', 'D5', 'E5', 'F5'], r = solve([top.map((p) => n(p))], [LOW.map((p) => n(p))], [...run(0, 100, 60, top), ...run(1, 100, 60, LOW)]);
  assert.equal(r.cost, 0);
  assert.equal(r.triplets, 0);
});

test('Jede Stimme der Lösung füllt den Takt genau', () => {
  const r = solve([[n('C5', 'quarter'), ...TOP.slice(1, 4).map((p) => n(p))]], [LOW.map((p) => n(p))], [head(0, 100, 'C5'), ...run(0, 220, 40, TOP.slice(1, 4)), ...run(1, 100, 60, LOW)]);
  for (const v of r.reading.staves.flatMap((s) => s.voices)) assert.ok(Math.abs(length(v) - 2) < 1e-9);
  assert.deepEqual(tuplets(r), [[0, 3, 3, 3]]);
});

/** Stück aus Taktlängen in Vierteln: gelesene Taktart je Takt und Länge beider Zeilen. */
const piece = (list) => [list.map(([sig]) => ({ timeSig: sig })), { measures: list.map(([, end]) => ({ voices: [{ staff: 0, end }, { staff: 1, end }] })) }];

test('Eine nur aus zu langen Takten geschlossene Taktart verschwindet, eine echte bleibt', () => {
  const c = [4, 4], five = [5, 4], two = [2, 4];
  const [m, rh] = piece([[c, 4], [c, 4], [five, 5], [five, 4], [five, 4], [two, 2], [c, 4]]);
  assert.deepEqual(trueTimes(m, rh, () => null).map((t) => [t.measureIndex, t.beats, t.type]), [[0, 4, 4], [5, 2, 4], [6, 4, 4]]);
  assert.equal(trueTimes(...piece([[c, 4], [two, 2], [two, 2], [c, 4]]), () => null), null);
});

test('Schon bekannte Längen aus einer anderen Lesung entscheiden über die Taktart mit', () => {
  const list = piece([[[4, 4], 4], [[11, 8], 5.5], [[11, 8], 5.5]]);
  assert.equal(trueTimes(...list, () => null), null);
  assert.deepEqual(trueTimes(...list, () => null, new Map([[1, 4], [2, 4]])).map((x) => x.beats), [4]);
});

test('Farbige Eintragungen verschwinden aus dem Lesebild, Druck und Bleistift bleiben', () => {
  const colors = [[0, 0, 0], [0, 0, 0], [255, 255, 255], [20, 60, 230], [120, 118, 110], [245, 238, 215]], rgba = new Uint8ClampedArray(colors.flatMap((c) => [...c, 255])), gray = toGray(rgba, 6, 1);
  const g = withoutColor(rgba, gray);
  assert.deepEqual([...g].map((v, i) => (i === 3 ? v : v === gray[i])), [true, true, true, 255, true, true]);
  assert.ok(gray[3] < 100, 'das volle Bild bleibt für die Anzeige');
});

test('Farbig gedruckte Noten bleiben lesbar', () => {
  const rgba = new Uint8ClampedArray([110, 50, 30, 255, 110, 50, 30, 255, 250, 240, 220, 255]), gray = toGray(rgba, 3, 1);
  assert.equal(withoutColor(rgba, gray), gray);
});
