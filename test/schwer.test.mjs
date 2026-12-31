/**
 * Leggio – Tests für „Schwere Stellen“: mitzählen, was hakt, Stellen daraus finden, eine Stelle wiederholen.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { normalizeDoc } from '../src/annot/storage.js';
import { BROKE, CLEAN, Drill, KEPT, PracticeLog, SLOW, WRONG, hardPlaces, placesToShow, remember, stillNew } from '../src/follow/practice.js';

const score = parseMusicXML(readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8'));
const perf = score.performance;
const pitch = (i) => score.events.find((e) => e.id === perf[i].eventId).pitches[0];
/** Erste Stelle im Ablauf, an der dieser notierte Takt gespielt wird, und die erste danach */
const first = (mi) => perf.findIndex((p) => p.measureIndex === mi);
const after = (mi) => perf.findIndex((p, i) => i > first(mi) && p.measureIndex !== mi);

/** Spieler, dem der Follower fehlerfrei folgt; `bars` sammelt, was der Log meldet. */
function player(opts) {
  const bars = [], log = new PracticeLog(score, (mi, what) => bars.push([mi, what]), opts);
  let time = 1000, at = -1;
  const p = {
    log, bars,
    hit(i, { late = 0, source = 'midi', wrong = [] } = {}) {
      time += (at >= 0 && i > at ? (perf[i].perfBeat - perf[at].perfBeat) * 500 : 500) + late;
      at = i;
      log.note({ type: 'on', pitch: pitch(i), velocity: 80, time, source }, { perfIndex: i, lost: false });
      for (const w of wrong) log.note({ type: 'on', pitch: w, velocity: 80, time: time + 60, source }, { perfIndex: i, lost: false });
    },
    play(from, to, how) { for (let i = from; i < to; i++) p.hit(i, how?.(i)); },
    wait(ms) { time += ms; log.tick(time); },
    of: (mi) => bars.filter(([m]) => m === mi).map(([, what]) => what),
  };
  return p;
}

test('Schwer: ohne Stocken gespielt meldet jeden Takt einmal und nichts Auffälliges', () => {
  const p = player();
  p.play(0, first(8));
  assert.deepEqual(p.bars, [0, 1, 2, 3, 4, 5, 6, 7].slice(0, p.bars.length).map((m) => [m, 0]));
  assert.ok(p.bars.length >= 7);
});

test('Schwer: im Takt abgebrochen und weiter vorn neu angesetzt zählt für diesen Takt', () => {
  const p = player();
  p.play(0, first(4) + 2);
  p.play(first(3), first(6));
  assert.deepEqual(p.of(4), [BROKE, 0]);
  assert.deepEqual(p.of(3), [0, 0], 'der Anlauf ist kein Fehler');
});

test('Schwer: springt die Verfolgung kurz weg und zurück, hat niemand neu angesetzt', () => {
  const p = player();
  p.play(0, first(4) + 2);
  p.hit(1);
  p.play(first(4) + 2, first(7));
  assert.ok(p.bars.every(([, what]) => what === 0), JSON.stringify(p.bars));
});

test('Schwer: gezögert wird dem Takt angerechnet, vor dem man stockt; eine lange Pause zählt nicht', () => {
  const p = player();
  p.play(0, first(8), (i) => ({ late: i === first(4) ? 2500 : i === first(6) ? 60000 : 0 }));
  assert.deepEqual(p.bars.filter(([, what]) => what), [[4, SLOW]]);
});

test('Schwer: falsche Töne zählen bei MIDI, nicht übers Mikrofon, und dieselben nicht jedes Mal', () => {
  const near = first(4) + 1, free = [61, 63, 66, 68, 70].filter((w) => !perf.slice(near - 2, near + 3).some((e) => score.events.find((x) => x.id === e.eventId).pitches.some((q) => (q - w) % 12 === 0))).slice(0, 3);
  assert.ok(free.length >= 2);
  const slip = (source) => (i) => ({ source, wrong: i === near ? free : [] });
  const midi = player(), mic = player();
  midi.play(0, first(6), slip('midi'));
  mic.play(0, first(6), slip('audio'));
  assert.deepEqual(midi.of(4), [WRONG]);
  assert.deepEqual(mic.of(4), [0]);
  midi.play(first(3), first(6), slip('midi'));
  assert.equal(midi.of(4)[1] & WRONG, 0, 'zweimal dieselben: eher falsch gelesen als falsch gespielt');
});

test('Schwer: im Übebereich ist der Weg vom Ende an den Anfang kein Abbruch, von Hand gesetzt auch nicht', () => {
  const p = player();
  p.log.setRange(2, 4);
  for (let k = 0; k < 3; k++) p.play(first(2), after(4));
  p.wait(2000);
  assert.deepEqual(p.of(4), [0, 0, 0], 'der letzte Takt zählt auch ohne einen Ton danach');
  assert.ok(p.bars.every(([, what]) => what === 0), JSON.stringify(p.bars));
  p.play(first(2), first(3) + 2);
  p.log.cut();
  p.play(first(2), after(4));
  assert.ok(p.bars.every(([, what]) => what === 0), JSON.stringify(p.bars));
});

test('Schwer: im Übebereich mittendrin abgebrochen zählt jedes Mal', () => {
  const p = player();
  p.log.setRange(2, 4);
  for (let k = 0; k < 3; k++) p.play(first(2), first(3) + 2);
  p.play(first(2), after(4));
  assert.deepEqual(p.of(3), [BROKE, BROKE, BROKE, 0]);
});

test('Schwer: gemerkt wird nur das Neueste', () => {
  const bars = {};
  for (let k = 0; k < KEPT + 5; k++) remember(bars, 7, k < 5 ? BROKE : 0);
  assert.equal(bars[7], '0'.repeat(KEPT));
});

test('Schwer: eine Stelle wird, wo es öfter hakt als sonst; sitzt sie, fällt sie heraus', () => {
  const easy = Object.fromEntries(Array.from({ length: 20 }, (_, m) => [m, '000000']));
  assert.deepEqual(hardPlaces({}), []);
  assert.deepEqual(hardPlaces({ ...easy, 5: '000001' }), [], 'einmal hängen geblieben');
  const [p, ...rest] = hardPlaces({ ...easy, 5: '011021', 6: '110101', 12: '020202' });
  assert.deepEqual([p.from, p.to, p.broke, p.slow], [5, 6, 7, 1], 'Nachbarn sind eine Stelle');
  assert.deepEqual(rest, []);
  assert.deepEqual(hardPlaces({ ...easy, 5: '111111000' }), [], 'dreimal ohne Stocken');
  assert.ok(hardPlaces(Object.fromEntries(Array.from({ length: 40 }, (_, m) => [m * 2, '1111']))).length <= 5);
});

test('Schwer: in einem neuen Stück wird nichts gezeigt, erst wenn die Hälfte flüssig geht', () => {
  const bars = (easy, rest) => Object.fromEntries(Array.from({ length: 20 }, (_, m) => [m, m < easy ? '000' : rest]));
  const spot = { 15: '011011' };
  assert.equal(stillNew({ n: 20, bars: {} }), true, 'nie gespielt');
  assert.equal(stillNew({ n: 20, bars: Object.fromEntries(Array.from({ length: 20 }, (_, m) => [m, '00'])) }), true, 'erst zweimal gespielt');
  assert.deepEqual(placesToShow({ n: 20, bars: { ...bars(4, '1101'), ...spot } }), [], 'fast überall hakt es');
  assert.deepEqual(placesToShow({ n: 20, bars: { 0: '000', 1: '000', 2: '000', 3: '000000', 4: '011011' } }), [], 'nur der Anfang geübt');
  assert.deepEqual(placesToShow({ n: 20, bars: { ...bars(20, ''), ...spot } }).map((p) => p.from), [15]);
  assert.equal(stillNew({ n: 20, bars: bars(10, '1') }), false, 'die Hälfte reicht');
  assert.equal(stillNew({ n: 20, bars: { ...bars(20, ''), 3: '111000', 4: '000100' } }), false, 'frühere Fehler zählen nicht mehr');
});

test('Schwer: wiederholen, bis es dreimal hintereinander ohne Stocken ging', () => {
  const d = new Drill([2, 3, 4]);
  const pass = (...what) => [2, 3, 4].map((m, i) => d.bar(m, what[i] || 0));
  pass(); pass();
  assert.equal(d.clean, 2);
  assert.equal(d.bar(9, BROKE), false, 'gehört nicht dazu');
  assert.equal(pass(0, SLOW)[1], true);
  assert.equal(d.clean, 0);
  d.bar(3, 0); d.bar(4, 0);
  assert.equal(d.clean, 0, 'nur halb gespielt');
  for (let k = 0; k < CLEAN; k++) { assert.equal(d.done, false); pass(); }
  assert.equal(d.done, true);
});

test('Schwer: Gezähltes bleibt im Dokument des Stücks, Unsinn nicht', () => {
  const file = { name: 'a.pdf', hash: 'h' };
  const doc = normalizeDoc({ practice: { n: 10, bars: { 3: '0121', 12: '1', 4: 'x', 5: 7000, '-1': '1' } } }, file);
  assert.equal(doc.practice.bars[3], '0121');
  assert.deepEqual(Object.keys(doc.practice.bars), ['3']);
  assert.deepEqual(normalizeDoc({ practice: { n: 10, bars: { 3: '1' }, names: { 3: '2a', 4: '5' } } }, file).practice.names, { 3: '2a' });
  assert.equal(normalizeDoc({ practice: { n: 'x', bars: { 1: '1' } } }, file).practice, undefined);
  assert.equal(normalizeDoc({}, file).practice, undefined);
});
