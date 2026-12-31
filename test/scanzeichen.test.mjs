/** Scans am Bild berichtigen (scanmarks.js): Haltebögen am Taktstrich, erfundene 8va, Vorzeichen; dazu die Zeichensuche in printmarks.js. */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/omr/readingedit.js';
import { dashChains, longArc, signAt } from '../src/omr/printmarks.js';
import { falseOctaves, marksAtImage, missingTies, wrongSigns } from '../src/omr/scanmarks.js';

const S = 14, TOP = 200, W = 700, H = 420;
/** Weiße Seite mit einer Notenzeile (oberste Linie bei TOP, Abstand S). */
function page() {
  const img = { data: new Uint8Array(W * H).fill(255), width: W, height: H };
  const dot = (x, y) => { if (x >= 0 && y >= 0 && x < W && y < H) img.data[Math.round(y) * W + Math.round(x)] = 0; };
  const box = (x0, x1, y0, y1) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) dot(x, y); };
  for (let i = 0; i < 5; i++) box(0, W - 1, TOP + i * S, TOP + i * S + 1);
  return { img, dot, box };
}
const STAFF = { top: TOP, bottom: TOP + 4 * S, spacing: S, lineThickness: 2, lines: [0, 1, 2, 3, 4].map((i) => TOP + i * S) };

const n = (pitch, duration = 'whole', o = {}) => ({ pitch, duration, dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none', ...o });
const reading = (notes) => E.tag({ staves: [{ staff: 1, voices: [notes] }] }, [E.TREBLE]);
/** Angaben zu einem Takt, wie gatherFacts sie liefert: alle Köpfe sitzen, Bögen und Vorzeichen nach Vorgabe. */
function facts(notes, o = {}) {
  const r = reading(notes), all = E.allNotes(r);
  return { reading: r, timeSig: [4, 4], fifths: 0, s: S, printed: [], hollow: [], signs: new Map((o.signs || []).map((g, i) => [all[i].n.u, g])), arc: () => false,
    pos: new Map(all.map((x, i) => [x.n.u, { x: (o.x0 || 100) + 100 * i, y: TOP, staff: 1, check: 'ok' }])), ...o.more };
}
const pitches = (r) => E.allNotes(r).map((x) => x.n.pitch), tiesOf = (r) => E.allNotes(r).map((x) => x.n.tie);
const twoBars = (system = 0) => ({ extracted: { staffCount: 1, measures: [{}, {}] }, placed: [{ page: 1, system: 0, box: { x0: 50, x1: 300 } }, { page: 1, system, box: { x0: 300, x1: 600 } }] });

test('Strichlinie auf einem schiefen Scan: Kette vom ersten bis zum letzten Strich, Wörter und Bögen nicht', () => {
  const { img, box } = page();
  for (let i = 0; i < 12; i++) box(100 + i * 20, 109 + i * 20, 120 + Math.floor(i / 3), 121 + Math.floor(i / 3));
  const [c, ...more] = dashChains(img, 50, 600, 90, 180, S);
  assert.deepEqual([c.x0, c.x1, c.n, more.length], [100, 329, 12, 0]);
  const other = page();
  other.box(100, 400, 120, 121); // durchgezogen
  for (let i = 0; i < 5; i++) other.box(420 + i * 20, 428 + i * 20, 110, 124); // Buchstaben
  assert.deepEqual(dashChains(other.img, 50, 600, 90, 180, S), []);
});

test('Ein langer Haltebogen zählt auch, wo er auf einer Notenlinie läuft', () => {
  const y = TOP + 2 * S + S / 2, arc = (img) => longArc(img, STAFF, 100, 340, y);
  const { img, dot } = page();
  assert.equal(arc(img), false);
  for (let x = 114; x <= 326; x += 0.25) { const t = (x - 100) / 240, yy = y + S * (0.35 + 2.3 * 4 * t * (1 - t)); dot(x, yy); dot(x, yy + 1); }
  assert.equal(arc(img), true);
});

test('Doppelkreuz: nur auf Nachfrage und nur, wenn darüber und darunter frei ist', () => {
  const x = 300, y = TOP + 2 * S, cx = x - Math.round(1.7 * S);
  const cross = (o) => { for (let d = -6; d <= 6; d++) for (const w of [-1, 0, 1, 2]) { o.dot(cx + d + w, y + d); o.dot(cx - d + w, y + d); } };
  const a = page();
  cross(a);
  assert.deepEqual(signAt(a.img, STAFF, x, y, [], true), { alter: 2, p: 1 });
  assert.notEqual(signAt(a.img, STAFF, x, y, []).alter, 2);
  const b = page();
  cross(b);
  b.box(cx - 5, cx - 3, y - 24, y + 24); b.box(cx + 3, cx + 5, y - 24, y + 24); // ein hohes Zeichen
  assert.notEqual(signAt(b.img, STAFF, x, y, [], true).alter, 2);
});

test('Ein deutlich anderes Vorzeichen gilt bis zum nächsten auf der Stufe; undeutlich bleibt die Lesung', () => {
  const q = (...p) => p.map((x) => n(x, 'quarter')), none = { alter: null, p: 1 };
  const f = facts(q('F4', 'F4', 'G4', 'F5'), { signs: [{ alter: 1, p: 0.999 }, none, none, none] });
  assert.deepEqual(pitches(wrongSigns(f, f.reading)), ['F#4', 'F#4', 'G4', 'F5']);
  const back = facts(q('F4', 'F4', 'F4', 'F4'), { signs: [{ alter: 1, p: 0.999 }, none, { alter: 0, p: 0.8 }, none] });
  assert.deepEqual(pitches(wrongSigns(back, back.reading)), ['F#4', 'F#4', 'F4', 'F4']);
  const weak = facts(q('F4', 'F4'), { signs: [{ alter: 1, p: 0.95 }, none] });
  assert.equal(wrongSigns(weak, weak.reading), null);
});

test('Ein Bogen über den Taktstrich zwischen gleichen Tönen wird ein Haltebogen, auch über das Zeilenende', () => {
  const yes = { arc: () => true };
  const pair = (a, b, more = yes) => [facts([].concat(a), { more }), facts([].concat(b), { x0: 400, more })];
  const run = (fs, system) => marksAtImage(twoBars(system), (mi) => fs[mi]);
  const out = run(pair(n('C5'), n('C5')));
  assert.deepEqual([tiesOf(out.get(0)), tiesOf(out.get(1))], [['start'], ['stop']]);
  assert.equal(run(pair(n('C5'), n('C5'), {})).size, 0, 'kein Bogen im Bild');
  assert.equal(run(pair(n('C5'), n('D5'))).size, 0, 'andere Stufe: Bindebogen');
  assert.equal(run(pair([n('C5'), n('D5', '16th', { grace: true })], n('C5'))).size, 0, 'dazwischen ein Nachschlag');
  // Über das Zeilenende trägt die zweite Note kein neues Vorzeichen, sie klingt trotzdem wie die erste
  assert.deepEqual(pitches(run(pair(n('C#5'), n('C5')), 1).get(1)), ['C#5']);
  assert.equal(missingTies(twoBars(0), (mi) => pair(n('C#5'), n('C5'))[mi]).length, 0, 'in derselben Zeile stünde das Vorzeichen neu da');
});

test('8va ohne Strichlinie fällt weg, eine zu lange endet am letzten Strich', () => {
  const up = { ...E.TREBLE, octaveChange: 1 }, notes = ['C6', 'D6', 'E6', 'F6'].map((p) => n(p, 'quarter'));
  const lifted = () => { const f = facts(notes); for (const x of E.allNotes(f.reading)) x.n.clef = { ...up }; return f; };
  const look = (img, f) => falseOctaves({ extracted: { staffCount: 1, measures: [{}] }, placed: [{ page: 1, system: 0, box: { x0: 60, x1: 500 } }], pages: [{ staves: [STAFF], systems: [{ staffIdx: [0], spacing: S, top: TOP, bottom: TOP + 4 * S }] }], images: [img] }, () => f);
  assert.deepEqual(pitches(look(page().img, lifted()).get(0)), ['C5', 'D5', 'E5', 'F5']);
  const { img, box } = page();
  for (let i = 0; i < 8; i++) box(90 + i * 16, 97 + i * 16, 150, 151);
  assert.deepEqual(pitches(look(img, lifted()).get(0)), ['C6', 'D6', 'E5', 'F5']);
  for (let i = 8; i < 22; i++) box(90 + i * 16, 97 + i * 16, 150, 151);
  assert.equal(look(img, lifted()).size, 0);
});

test('8va: Eine Wellenlinie erst im letzten Takt ist ein Triller, kein Beleg für die Takte davor', () => {
  const { img, box } = page();
  for (let i = 0; i < 10; i++) box(440 + i * 16, 447 + i * 16, 150, 151);
  const up = (x0) => { const f = facts(['C6', 'D6'].map((p) => n(p, 'half')), { x0 }); for (const x of E.allNotes(f.reading)) x.n.clef = { ...E.TREBLE, octaveChange: 1 }; return f; };
  const boxes = [[60, 240], [240, 420], [420, 620]], fs = [up(100), up(280), up(460)];
  const got = falseOctaves({ extracted: { staffCount: 1, measures: [{}, {}, {}] }, placed: boxes.map(([x0, x1]) => ({ page: 1, system: 0, box: { x0, x1 } })), pages: [{ staves: [STAFF], systems: [{ staffIdx: [0], spacing: S, top: TOP, bottom: TOP + 4 * S }] }], images: [img] }, (mi) => fs[mi]);
  assert.deepEqual([0, 1, 2].map((mi) => pitches(got.get(mi)).join()), ['C5,D5', 'C5,D5', 'C5,D5']);
});
