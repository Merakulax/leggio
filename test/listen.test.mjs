import test from 'node:test';
import assert from 'node:assert/strict';
import { createListener, midiOf, planOf, tonesOf } from '../src/omr/listen.js';
import { describeChanges, describeDiff, diffReadings } from '../src/omr/correct.js';

let u = 0;
const n = (pitch, duration = 'quarter', o = {}) => ({ u: `n${u++}`, pitch, duration, dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none', ...o });
const reading = (...staves) => ({ staves: staves.map((voices, i) => ({ staff: i + 1, voices })) });
const short = (r) => tonesOf(r).map((t) => [t.midi, t.at, t.len]);

test('Tonhöhen als MIDI-Nummern, auch mit Vorzeichen', () => {
  assert.deepEqual(['C4', 'F#4', 'Bb3', 'Cb4', 'B##3', 'rest'].map(midiOf), [60, 66, 58, 59, 61, null]);
});

test('Jede Stimme klingt für sich, so lang wie notiert', () => {
  const r = reading([[n('C5', 'half'), n('E5', 'half', { chord: true }), n('rest'), n('D5')], [n('C4', 'whole')]]);
  assert.deepEqual(short(r), [[60, 0, 4], [72, 0, 2], [76, 0, 2], [74, 3, 1]]);
});

test('Haltebogen verlängert, ohne passenden Vorgänger wird angeschlagen', () => {
  const held = reading([[n('C5', 'quarter', { tie: 'start' }), n('C5', 'quarter', { tie: 'both' }), n('C5', 'half', { tie: 'stop' })]]);
  assert.deepEqual(short(held), [[72, 0, 4]]);
  assert.equal(tonesOf(held)[0].us.length, 3, 'alle drei Noten leuchten auf');
  assert.deepEqual(short(reading([[n('C5', 'half', { tie: 'stop' }), n('C5', 'half')]])), [[72, 0, 2], [72, 2, 2]]);
});

test('Vorschlagsnoten kommen vor ihrer Note, auch am Taktanfang', () => {
  const r = reading([[n('B4', 'eighth', { grace: true }), n('C#5', 'eighth', { grace: true }), n('D5', 'whole')]]);
  const on = planOf(tonesOf(r), 60).filter((e) => e.type === 'on');
  assert.deepEqual(on.map((e) => e.midi), [71, 73, 74]);
  assert.ok(on[0].time >= 0 && on[0].time < on[1].time && on[1].time < on[2].time);
});

test('Tempo: Viertel dauern bei 120 eine halbe Sekunde', () => {
  const on = planOf(tonesOf(reading([[n('C4'), n('D4'), n('E4'), n('F4')]])), 120).filter((e) => e.type === 'on').map((e) => e.time - 0.06);
  assert.deepEqual(on.map((t) => Math.round(t * 100) / 100), [0, 0.5, 1, 1.5]);
});

test('Abspieler: jeder Ton geht an und aus, derselbe Knopf hält an, ein anderer löst ab', async () => {
  let t = 0; const jobs = [], log = [], ends = [];
  const synth = { resumeSynth: async () => {}, noteOn: (p) => log.push(`+${p}`), noteOff: (p) => log.push(`-${p}`), allOff: () => log.push('still') };
  const l = createListener(synth, { now: () => t, later: (f, ms) => { jobs.push({ f, ms }); return jobs.length; }, cancel: () => { jobs.length = 0; } });
  const run = () => { while (jobs.length) { const { f, ms } = jobs.shift(); t += ms / 1000; f(); } };
  const r = reading([[n('C4'), n('D4')]]);
  await l.play('a', r, { onEnd: () => ends.push('a') });
  assert.equal(l.key, 'a');
  run();
  assert.deepEqual(log, ['+60', '-60', '+62', '-62', 'still']);
  assert.deepEqual([l.key, ends], [null, ['a']]);
  await l.play('a', r, { onEnd: () => ends.push('b') });
  await l.play('c', r);
  assert.equal(l.key, 'c');
  await l.play('c', r);
  assert.equal(l.key, null);
  assert.deepEqual(ends, ['a', 'b']);
});

test('Änderungszeilen kennen ihre Noten, der Wortlaut bleibt', () => {
  const diff = diffReadings(reading([[n('C#5'), n('D5'), n('E5'), n('F5')]]), reading([[n('C5'), n('D5'), n('E5', 'half')]]));
  const lines = describeChanges(diff, { staffCount: 1 });
  assert.deepEqual(lines.map((l) => l.text), describeDiff(diff, { staffCount: 1 }));
  assert.equal(lines[0].of[0].to.pitch, 'C5');
  assert.equal(lines.flatMap((l) => l.of).length, diff.length);
});
