/** Freies Metronom: Takt halten, im Lauf umstellen, Tempo tippen, und der Klick darf für die Tonerkennung nicht da sein. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClickFilter, CLICKS, clickSamples, Metronome, pieceBeat, TapTempo } from '../src/input/metronome.js';
import { synthesizeNotes, makeRng } from '../src/input/simulator.js';
import { runDetector, scoreDetection, SCENARIOS } from '../tools/eval-detector.mjs';

/** Metronom mit gestellter Uhr; heard: was wirklich erklungen ist */
function rig(t) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0, all = [], kind = 'wood';
  const m = new Metronome({ now: () => now, kind: () => kind, click(strong, at, name) { const c = { at, strong, name }; all.push(c); return () => { all = all.filter((x) => x !== c); }; } });
  const run = (s, step = 0.025) => { for (let i = Math.round(s / step); i > 0; i--) { now += step; t.mock.timers.tick(step * 1000); } };
  return { m, run, heard: () => all.filter((c) => c.at <= now), sound: (k) => { kind = k; }, skip: (s) => { now += s; }, get planned() { return all.length; } };
}
const gaps = (list) => list.slice(1).map((c, i) => +(c.at - list[i].at).toFixed(3));

test('hält den Takt und betont die Eins', (t) => {
  const r = rig(t);
  r.m.set({ bpm: 120, beats: 3 }); r.m.start(); r.run(3.2);
  assert.deepEqual(gaps(r.heard()), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(r.heard().map((c) => c.strong), [true, false, false, true, false, false, true]);
  r.m.stop();
  assert.equal(r.planned, 7, 'nach dem Stopp klingt nichts nach');
});

test('Klang wechselt im Lauf: ab dem nächsten Schlag, Takt und Eins bleiben', (t) => {
  const r = rig(t);
  r.m.set({ bpm: 120, beats: 3 }); r.m.start(); r.run(1.2);
  r.sound('hihat'); r.run(1);
  r.sound('wood'); r.run(1);
  assert.deepEqual(gaps(r.heard()), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(r.heard().map((c) => c.strong), [true, false, false, true, false, false, true]);
  assert.deepEqual(r.heard().map((c) => c.name), ['wood', 'wood', 'wood', 'hihat', 'hihat', 'wood', 'wood']);
  r.m.stop();
});

test('Alle Klänge: hörbar, nicht übersteuert, enden still', () => {
  for (const kind of CLICKS) for (const strong of [false, true]) {
    const x = clickSamples(44100, strong, kind), top = x.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    assert.ok(top > 0.3 && top <= 1.0001, `${kind}: ${top}`);
    assert.ok(Math.abs(x[0]) < 0.01 && Math.abs(x.at(-1)) < 0.01, kind);
  }
});

test('ein verdecktes Fenster (ein Aufruf je Sekunde) lässt keinen Schlag aus', (t) => {
  const r = rig(t);
  r.m.set({ bpm: 90, beats: 4 }); r.m.start(); r.run(10, 1);
  assert.ok(gaps(r.heard()).every((g) => Math.abs(g - 0.667) < 0.002));
  r.m.stop();
});

test('schneller und langsamer im Lauf: Abstand zum letzten Schlag, die Eins bleibt an ihrem Platz', (t) => {
  const r = rig(t);
  r.m.set({ bpm: 60, beats: 4 }); r.m.start(); r.run(1.3); // Schläge bei 0,08 und 1,08
  r.m.set({ bpm: 120 }); r.run(1.6);
  r.m.set({ bpm: 40 }); r.run(3);
  assert.deepEqual(gaps(r.heard()), [1, 0.5, 0.5, 0.5, 1.5, 1.5]);
  assert.deepEqual(r.heard().map((c) => c.strong), [true, false, false, false, true, false, false]);
  r.m.stop();
});

test('nach einem Stillstand geht es im Takt weiter, ohne etwas nachzuholen', (t) => {
  const r = rig(t);
  r.m.set({ bpm: 60, beats: 1 }); r.m.start(); r.run(1);
  const before = r.planned;
  r.skip(60); r.run(1);
  assert.ok(r.planned - before <= 4);
  assert.ok(r.heard().every((c) => !c.strong && Math.abs((c.at - 0.08) % 1) < 1e-6 || Math.abs((c.at - 0.08) % 1 - 1) < 1e-6));
  r.m.stop();
});

test('Tempo tippen: Mittel der letzten Schläge, nach einer Pause von vorn', () => {
  const tap = new TapTempo();
  assert.equal(tap.tap(1000), null);
  assert.equal(tap.tap(1500), 120);
  assert.equal(tap.tap(2020), 118);
  assert.equal(tap.tap(9000), null);
  assert.equal(tap.tap(10000), 60);
});

test('Tempo und Takt des Stücks', () => {
  const at = (quarterBpm, unitQuarters, beats, pulse) => { const { bpm, beats: n } = pieceBeat({ quarterBpm, unitQuarters, measure: { beats }, pulse }); return [bpm, n]; };
  assert.deepEqual(at(120, 1, 4, 1), [120, 4]);
  assert.deepEqual(at(90, 1.5, 3, 1.5), [60, 2], '6/8 mit punktierter Viertel');
  assert.deepEqual(at(90, 1, 3, 1.5), [60, 2], '6/8 mit Viertel angegeben');
  assert.deepEqual(at(90, 0.5, 3, 1.5), [180, 6], '6/8 in Achteln');
  assert.deepEqual(at(120, 2, 3, 1), [120, 3], 'Halbe gehen im 3/4 nicht auf');
  assert.deepEqual(at(100, 1, 0.7, 1), [100, 1], 'freie Länge: keine Eins');
});

test('Der Klick ist für die Tonerkennung nicht da, auch wenn er lauter ist als das Klavier', () => {
  const SR = 44100, clicks = [false, true].map((s) => clickSamples(SR, s));
  const withClicks = (audio, gain) => {
    const x = Float32Array.from(audio);
    for (let b = 0; ; b++) {
      const at = Math.round((0.3 + b * 60 / 97) * SR), c = clicks[b % 4 ? 0 : 1];
      if (at + c.length > x.length) return x;
      c.forEach((v, i) => { x[at + i] += gain * v; });
    }
  };
  const filtered = (audio, block = 1024) => {
    const f = new ClickFilter(SR), out = new Float32Array(audio.length);
    f.on = f.was = true;
    for (let i = 0; i < audio.length; i += block) out.set(f.process(audio.subarray(i, i + block)), i);
    return { audio: out, delay: f.delayMs };
  };
  const hear = (audio) => { const f = filtered(audio); return runDetector(f.audio, SR).events.map((e) => ({ ...e, time: e.time - f.delay })); };
  const rnd = makeRng(5);
  const quiet = Float32Array.from({ length: SR * 8 }, () => rnd.normal() * 0.0005);
  for (const gain of [0.02, 0.5]) assert.equal(hear(withClicks(quiet, gain)).length, 0, `allein, ${gain}`);
  for (const name of ['score: melody+chords', 'triads mid-range']) {
    const { audio, truth } = SCENARIOS[name]({ sr: SR });
    const before = scoreDetection(truth, runDetector(audio, SR).events), after = scoreDetection(truth, hear(withClicks(audio, 0.5)));
    assert.ok(after.precision > before.precision - 0.05 && after.recall > before.recall - 0.05, `${name}: ${after.precision} ${after.recall} statt ${before.precision} ${before.recall}`);
  }
});

test('Filter ein- und ausschalten knackt nicht und erfindet keinen Ton', () => {
  const SR = 44100, f = new ClickFilter(SR), notes = [{ pitch: 48, start: 0, dur: 4, vel: 90 }, { pitch: 67, start: 0, dur: 4, vel: 90 }];
  const audio = synthesizeNotes(notes, { sampleRate: SR, lead: 0.5 }), out = new Float32Array(audio.length);
  for (let i = 0, b = 0; i < audio.length; i += 1024, b++) { f.on = b % 60 > 40; out.set(f.process(audio.subarray(i, i + 1024)), i); }
  assert.deepEqual(runDetector(out, SR).events.filter((e) => e.type === 'on').map((e) => e.pitch).sort(), [48, 67]);
});
