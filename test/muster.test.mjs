/** Leggio – Tests für die Begleitmuster eingefügter Lieder (grooves.js), ihre Stärken und die Zählzeit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PATTERNS, countsIn, patternOf, strikesOf } from '../src/chords/grooves.js';
import { handsOf, songToMusicXML } from '../src/chords/piano.js';
import { readSong } from '../src/chords/sheet.js';
import { newEntry, setBeats, steps } from '../src/chords/song.js';
import { ScoreSimulator } from '../src/input/simulator.js';
import { chordNotes, readChord } from '../src/score/chords.js';
import { parseMusicXML } from '../src/score/musicxml.js';

const ROOTS = ['C', 'C#', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const KINDS = ['', 'm', '5', '7', 'maj7', 'm7', 'mmaj7', 'dim', 'dim7', 'm7b5', 'aug', '7#5', '7b5', 'sus2', 'sus4', '7sus4', '6', 'm6', '6/9', 'add9', 'madd9', '9', 'maj9', 'm9', '11', 'm11', '13', '7b9', '7#9', '7alt', '/E', 'm/G', '7/Bb', 'maj7/D'];
const mod12 = (n) => ((n % 12) + 12) % 12;

test('Jedes Muster spielt zu jedem Akkord nur Akkordtöne, und jeder Wechsel ist zu hören', () => {
  for (const name of ROOTS.flatMap((r) => KINDS.map((k) => r + k))) {
    const chord = readChord(name), hands = handsOf(chord), allowed = new Set(chordNotes(chord).map((n) => n.pc)), bass = hands[0].midi;
    for (const pattern of PATTERNS) for (const start of [0, 1, 2, 3, 4, 5, 6, 7]) for (const beats of [1, 2, 3, 4, 6, 8]) {
      const at = `${name} ${pattern} ${start}+${beats}`, out = strikesOf(chord, hands, start, beats, pattern);
      for (const s of out) {
        assert.ok(s.notes.length && s.notes.every((n) => allowed.has(mod12(n.midi)) && mod12(n.midi) === mod12({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[n.step] + n.alter)), at);
        assert.ok(s.dur > 0 && s.onset >= start && s.onset + s.dur <= start + beats + 1e-6, at);
      }
      for (const hand of ['L', 'R']) {
        const mine = out.filter((s) => s.hand === hand);
        mine.forEach((s, i) => assert.ok(!i || mine[i - 1].onset + mine[i - 1].dur <= s.onset + 1e-6, `${at} ${hand} überlappt`));
      }
      const first = out.filter((s) => s.onset === start);
      assert.equal(first.find((s) => s.hand === 'L')?.notes[0].midi, bass, at);
      // Nur an der Eins eines ganzen Takts darf der Griff nach dem Bass kommen
      assert.ok((start % 4 === 0 && beats >= 4) || first.some((s) => s.hand === 'R'), at);
    }
  }
});

const TEXT = `[Strophe]
C          G
Leise geht der Tag
Am     F
in das Tal hinab
N.C.       Cadd9
bis er       schläft`;
const entry = (more = {}) => ({ ...newEntry({ ...readSong(TEXT), text: TEXT }), title: 'Tal', bpm: 90, ...more });

test('Kein Wort geht verloren, egal wie das Muster schlägt und wie lang die Akkorde sind', () => {
  const words = (xml) => [...xml.matchAll(/<text xml:space="preserve">([^<]*)</g)].map((m) => m[1]).join(' ').replace(/- ?/g, '').replace(/\s+/g, ' ');
  for (const lengths of [[4], [2], [1, 3], [3, 1, 4], [6, 2]]) {
    const want = new Set();
    for (const pattern of PATTERNS) {
      const e = entry({ pattern });
      steps(e.song).forEach((s, i) => setBeats(e.song, s.line, s.chord, lengths[i % lengths.length]));
      want.add(words(songToMusicXML(e)));
    }
    assert.equal(want.size, 1, `${lengths}: ${[...want].join(' / ')}`);
  }
});

test('Ohne Wahl klingt jeder Akkord einmal und die Zählzeit dazu; beides lässt sich einzeln ändern', () => {
  assert.equal(patternOf(entry()), 'held');
  assert.deepEqual([entry(), entry({ pattern: 'bossa' }), entry({ count: false }), entry({ pattern: 'bossa', count: true })].map(countsIn), [true, false, false, true]);
  assert.equal(newEntry({ ...readSong(TEXT), text: TEXT }, entry({ count: false })).count, false);
});

test('Die Stärken des Musters kommen beim Abspielen an, die Klicks nur bei onBacking', () => {
  const score = parseMusicXML(songToMusicXML(entry({ pattern: 'alternate' })));
  const sim = new ScoreSimulator(score, null, { tempoBpm: 60, seed: 2, ownVelocity: true, lively: true, count: true });
  const evs = sim.generate(0), near = (beat, hand) => evs.filter((e) => e.type === 'on' && Math.abs(e.time - beat * 1000) < 30 && (hand === 'L') === (e.pitch < 52)).map((e) => e.velocity);
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  assert.ok(mean(near(0, 'L')) > mean(near(1, 'R')) + 15);
  const clicks = evs.filter((e) => e.type === 'click');
  assert.equal(clicks.length, score.totalPerfBeats);
  assert.deepEqual(clicks.slice(0, 5).map((e) => [Math.round(e.time), e.strong]), [[0, true], [1000, false], [2000, false], [3000, false], [4000, true]]);
  const bus = [];
  let now = 0;
  const heard = [], live = new ScoreSimulator(score, { emit: (e) => bus.push(e) }, { tempoBpm: 60, count: true, onBacking: (e) => heard.push(e), now: () => now });
  live.start(0); clearTimeout(live._timer); now = 2500; live._tick(); live.stop();
  assert.ok(heard.length === 3 && heard.every((e) => e.type === 'click'));
  assert.ok(bus.length && bus.every((e) => e.type !== 'click'));
});
