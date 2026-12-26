/** Leggio – Tests für die Begleitung aus Akkordnamen: Töne (backing.js) und Abspielen (simulator.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ScoreSimulator } from '../src/input/simulator.js';
import { extractNotes } from '../src/omr/notes.js';
import { backingOf } from '../src/score/backing.js';
import { printedChords } from '../src/score/harmony.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { neutralToMusicXML } from '../src/score/writer.js';
import { songToMusicXML } from '../src/chords/piano.js';
import { readSong } from '../src/chords/sheet.js';

const tune = (text, dur = 1) => text.split(' ').flatMap((n, i) => (n === '-' ? [] : n.split('+').map((p) => ({ onset: i * dur, dur, midi: +p }))));
const names = (list) => Object.entries(list).map(([beat, symbol]) => ({ beat: +beat, symbol }));
function sheet(notes, chords, { num = 4, den = 4, left = null } = {}) {
  const bar = (num * 4) / den, end = Math.max(...notes.map((n) => n.onset + n.dur));
  const xml = neutralToMusicXML({ title: 'x', timeSigs: [{ beat: 0, num, den }], keyFifths: 0, tempoBpm: 60, staves: [{ clef: 'G', notes }, ...(left ? [{ clef: 'F', notes: left }] : [])], harmonies: names(chords), totalBeats: Math.ceil(end / bar) * bar });
  return { xml, score: parseMusicXML(xml), chords: printedChords(extractNotes(xml)) };
}
const backing = (s, pattern) => backingOf(s.score, s.chords, pattern);
const play = (s, o = {}) => new ScoreSimulator(s.score, null, { tempoBpm: 60, seed: 3, backing: backing(s), ...o }).generate(0);
const ons = (evs) => evs.filter((e) => e.type === 'on' && e.backing);
const plain = tune('72 74 76 77 79 77 76 74');

test('Griff liegt: ein Anschlag je Akkord und Takt, Bass unten, der Griff wandert kaum', () => {
  const b = backing(sheet(plain, { 0: 'C', 2: 'Am/E', 4: 'F' }));
  assert.deepEqual(b.map((s) => [s.beat, s.end]), [[0, 2], [2, 4], [4, 8]]);
  assert.deepEqual(b.map((s) => s.pitches[0]), [48, 40, 41]);
  assert.deepEqual(b.map((s) => [...new Set(s.pitches.slice(1).map((p) => p % 12))].sort((x, y) => x - y)), [[0, 4, 7], [0, 4, 9], [0, 5, 9]]);
  for (const s of b) assert.ok(s.pitches.slice(1).every((p) => p >= 48 && p < 72));
  const move = b[0].pitches.slice(1).reduce((n, p, i) => n + Math.abs(p - b[1].pitches[i + 1]), 0);
  assert.ok(move <= 2, String(move));
});

test('Auf jede Zählzeit und gebrochen; der 6/8-Takt zählt in punktierten Vierteln', () => {
  const s = sheet(tune('72 74 76 77 79 77', 0.5), { 0: 'C', 1.5: 'F' }, { num: 6, den: 8 });
  assert.deepEqual(backing(s, 'beats').map((x) => [x.beat, x.pitches.length]), [[0, 1], [0, 3], [1.5, 1], [1.5, 3]]);
  assert.deepEqual(backing(s, 'broken').map((x) => x.beat), [0, 0, 0.5, 1, 1.5, 1.5, 2, 2.5]);
});

test('N.C. ist eine Pause, vor dem ersten Akkord klingt nichts', () => {
  const b = backing(sheet(plain, { 2: 'C', 4: 'N.C.', 6: 'G' }));
  assert.deepEqual(b.map((s) => [s.beat, s.end]), [[2, 4], [6, 8]]);
});

test('Ausgeschriebene Begleitung bleibt allein: zwei Zeilen, eingefügte Lieder, Noten ohne Namen', () => {
  assert.equal(backing(sheet(plain, { 0: 'C', 4: 'F' }, { left: tune('48 52 55 52 53 57 60 57') })), null);
  assert.equal(backing(sheet(plain, {})), null);
  assert.equal(backing(sheet(tune('60+64+67 60+64+67 60+64+67 60+64+67 60+65+69 60+65+69 60+65+69 60+65+69'), { 0: 'C', 4: 'F' })), null);
  const xml = songToMusicXML({ title: 'x', song: readSong('C  G\nla la\nAm  F\nla la').song, semitones: 0 });
  const chords = printedChords(extractNotes(xml));
  assert.ok(chords.length);
  assert.equal(backingOf(parseMusicXML(xml), chords), null);
});

test('Ein einzelner ausgeschriebener Akkord im Leadsheet wird nicht verdoppelt', () => {
  const notes = [...tune('72 74 76 77 79 77 76 74 72 74 76 77 79 77 76 74'), ...tune('60+64+67+72', 4).map((n) => ({ ...n, onset: 16 }))];
  const b = backing(sheet(notes, { 0: 'C', 4: 'F', 8: 'G', 16: 'C' }));
  assert.ok(b.length && b.every((s) => s.beat < 16));
});

test('Die Melodie bleibt Ton für Ton dieselbe, mit Spielfehlern und lebendig', () => {
  const s = sheet(plain, { 0: 'C', 4: 'F' });
  for (const o of [{}, { lively: true, wrongNoteRate: 0.3, tempoDrift: 0.02 }]) assert.deepEqual(play(s, o).filter((e) => !e.backing), play(s, { ...o, backing: null }));
});

test('Jede Taste ist nur einmal unten, auch wenn Melodie und Griff denselben Ton wollen', () => {
  for (const pattern of ['held', 'beats', 'broken']) {
    const s = sheet(tune('60 55 64 60 57 60 53 60'), { 0: 'C', 4: 'F' }), down = new Set();
    const evs = play(s, { backing: backing(s, pattern) });
    assert.ok(ons(evs).length);
    for (const e of evs) {
      if (e.type === 'on') { assert.ok(!down.has(e.pitch), `${pattern} ${e.pitch}`); down.add(e.pitch); } else down.delete(e.pitch);
    }
    assert.equal(down.size, 0);
  }
});

test('Mitten im Akkord eingestiegen, klingt er gleich mit; am Ende der Stelle ist Schluss', () => {
  const evs = play(sheet(plain, { 0: 'C', 4: 'F' }), { startPerfIndex: 2, endPerfIndex: 4 });
  assert.equal(Math.min(...ons(evs).map((e) => e.time)), evs.find((e) => !e.backing).time);
  assert.deepEqual([...new Set(ons(evs).map((e) => e.pitch % 12))].sort((a, b) => a - b), [0, 4, 7]);
});

test('Beim Abspielen erreicht die Begleitung den Bus nicht, und Anhalten lässt nichts hängen', () => {
  const s = sheet(plain, { 0: 'C', 4: 'F' }), bus = [], heard = [];
  let now = 0;
  const sim = new ScoreSimulator(s.score, { emit: (e) => bus.push(e) }, { tempoBpm: 60, seed: 3, backing: backing(s), onBacking: (e) => heard.push(e), now: () => now });
  sim.start(0);
  clearTimeout(sim._timer);
  now = 1500;
  sim._tick();
  assert.ok(bus.length && bus.every((e) => !e.backing));
  assert.ok(heard.length >= 4);
  const at = sim.perfIndex;
  sim.setBacking(null);
  assert.equal(sim.opts.startPerfIndex, at + 1);
  sim.stop();
  for (const list of [bus, heard]) assert.equal(list.filter((e) => e.type === 'on').length, list.filter((e) => e.type === 'off').length);
});
