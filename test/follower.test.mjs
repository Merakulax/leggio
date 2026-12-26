/**
 * Leggio – Tests für den ScoreFollower mit simulierten Aufführungen (tools/simperf.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { ScoreFollower } from '../src/follow/follower.js';
import { simulatePerformance, evaluate, scenarios, perfIndexOfMeasureOrdinal } from '../tools/simperf.mjs';

const load = (name) => parseMusicXML(readFileSync(new URL(`../samples/${name}`, import.meta.url), 'utf8'));
const minuet = load('demo-minuet.musicxml');
const rondo = load('demo-rondo.musicxml');
const pieces = [['Menuett', minuet], ['Rondo', rondo]];
const on = (pitch, time, extra = {}) => ({ type: 'on', pitch, velocity: 80, time, source: 'midi', confidence: 1, ...extra });
const pitchesAt = (score, i) => score.events[score.performance[i].eventId].pitches;
const run = (score, o, hooks) => evaluate(score, simulatePerformance(score, o), {}, hooks);
/** Play performance indices [from, to) exactly; returns the time after the last note. */
function play(f, score, from, to, t0, msPerBeat = 500) {
  let t = t0;
  for (let i = from; i < to; i++) {
    if (i > from) t += (score.performance[i].perfBeat - score.performance[i - 1].perfBeat) * msPerBeat;
    for (const p of pitchesAt(score, i)) f.onNote(on(p, t));
  }
  return t;
}

test('state has the contract shape; note-offs and empty scores are harmless', () => {
  const f = new ScoreFollower(minuet);
  assert.deepEqual(Object.keys(f.state).sort(), ['confidence', 'eventId', 'lost', 'measureIndex', 'perfBeat', 'perfIndex', 'suggestion', 'tempoBpm', 'timeMs', 'waiting']);
  assert.equal(f.state.perfIndex, 0);
  assert.equal(f.state.confidence, 0);
  assert.equal(f.state.lost, false);
  assert.equal(f.state.tempoBpm, 108);
  f.onNote({ type: 'off', pitch: 71, velocity: 0, time: 10, source: 'midi', confidence: 1 });
  assert.equal(f.state.perfIndex, 0);
  const empty = new ScoreFollower({ title: '', measures: [], events: [], performance: [], tempoBpm: 90 });
  empty.onNote(on(60, 5));
  empty.tick(100);
  assert.equal(empty.state.perfIndex, 0);
});

for (const [name, score] of pieces) {
  test(`${name}: exact MIDI playing is followed note by note at any tempo`, () => {
    for (const tempo of ['steady', 'rubato', 'accel', 'slow', 'fast']) {
      const r = run(score, { seed: 3, tempo });
      assert.equal(r.within1, 100, tempo);
      assert.equal(r.exact, 100, tempo);
      assert.equal(r.falseForward, 0, tempo);
      assert.equal(r.maxLeadBeats, 0, tempo);
      assert.ok(r.meanConf > 0.9, `${tempo}: confidence ${r.meanConf}`);
      assert.equal(r.finalState.perfIndex, score.performance.length - 1);
    }
  });

  test(`${name}: wrong, missing and extra notes`, () => {
    for (const o of [{ wrong: 0.1 }, { drop: 0.1 }, { extra: 0.1 }, { wrong: 0.1, drop: 0.1, extra: 0.1, tempo: 'rubato' }]) {
      for (let seed = 1; seed <= 4; seed++) {
        const r = run(score, { ...o, seed });
        const label = `${JSON.stringify(o)} seed ${seed}`;
        assert.ok(r.within1 >= 99, `${label}: within ±1 measure ${r.within1}`);
        assert.ok(r.exact >= 95, `${label}: within ±1 event ${r.exact}`);
        assert.equal(r.falseForward, 0, label);
        assert.ok(r.maxLagBeats <= 6, `${label}: lag ${r.maxLagBeats}`);
        assert.ok(r.meanConf > 0.8, `${label}: confidence ${r.meanConf}`);
        assert.ok(r.lostPct < 2, `${label}: lost ${r.lostPct}`);
      }
    }
  });

  test(`${name}: audio-like input (octave errors, missing chord tones, extras, low confidence)`, () => {
    for (let seed = 1; seed <= 4; seed++) {
      const r = run(score, { seed, source: 'audio', octave: 0.12, dropChordTone: 0.3, extra: 0.15, drop: 0.05, tempo: 'rubato' });
      assert.ok(r.within1 >= 98, `seed ${seed}: within ±1 measure ${r.within1}`);
      assert.ok(r.exact >= 88, `seed ${seed}: within ±1 event ${r.exact}`);
      assert.equal(r.falseForward, 0);
      assert.ok(r.meanConf > 0.75, `confidence ${r.meanConf}`);
    }
  });

  test(`${name}: standard scenarios stay within bounds`, () => {
    for (const sc of scenarios(score)) {
      const r = run(score, sc.o);
      assert.ok(r.trackWithin1 >= 96, `${sc.name}: ${r.trackWithin1}`);
      assert.equal(r.falseForward, 0, sc.name);
    }
  });
}

test('tempo estimate follows the player', () => {
  for (const [tempo, factor] of [['slow', 0.5], ['steady', 1], ['fast', 1.6]]) {
    const r = run(rondo, { seed: 2, tempo });
    assert.ok(Math.abs(r.finalState.tempoBpm - 120 * factor) < 120 * factor * 0.08, `${tempo}: ${r.finalState.tempoBpm}`);
    assert.ok(r.tempoErrPct < 12, `${tempo}: mean tempo error ${r.tempoErrPct}%`);
  }
  // accelerando 0.6x → 1.6x: the estimate must have risen clearly by the end
  const acc = run(rondo, { seed: 2, tempo: 'accel' });
  assert.ok(acc.finalState.tempoBpm > 150 && acc.finalState.tempoBpm < 215, `accel end tempo ${acc.finalState.tempoBpm}`);
});

test('a pause: no advance during silence, waits however long it is, playing resumes in place', () => {
  const f = new ScoreFollower(rondo);
  const stop = perfIndexOfMeasureOrdinal(rondo, 7) + 1; // after the first note of measure 8 (a dotted half)
  const t = play(f, rondo, 0, stop, 1000);
  assert.equal(f.state.perfIndex, stop - 1);
  const nextBeat = rondo.performance[stop].perfBeat;
  const confBefore = f.state.confidence;
  let maxBeat = 0;
  for (let dt = 50; dt <= 5000; dt += 50) {
    f.tick(t + dt);
    maxBeat = Math.max(maxBeat, f.state.perfBeat);
    assert.equal(f.state.perfIndex, stop - 1);
  }
  assert.ok(maxBeat <= nextBeat + 1e-9, 'prediction never passes the next expected onset');
  assert.ok(Math.abs(maxBeat - nextBeat) < 1e-9, 'prediction runs up to the next expected onset');
  assert.equal(f.state.lost, false);
  assert.equal(f.state.waiting, true);
  assert.ok(f.state.confidence < confBefore, 'confidence fades while nothing is played');
  // resume after 5 s
  const t2 = play(f, rondo, stop, stop + 6, t + 5000);
  assert.equal(f.state.perfIndex, stop + 5);
  assert.ok(f.state.confidence > 0.8);
  assert.ok(Math.abs(f.state.tempoBpm - 120) < 10, `pause must not wreck the tempo: ${f.state.tempoBpm}`);
  // five minutes of reading: still waiting at the same place, the very next note goes on from there
  for (let dt = 0; dt <= 300000; dt += 1000) f.tick(t2 + dt);
  assert.equal(f.state.lost, false);
  assert.equal(f.state.waiting, true);
  assert.equal(f.state.perfIndex, stop + 5);
  play(f, rondo, stop + 6, stop + 7, t2 + 300500);
  assert.equal(f.state.waiting, false);
  assert.equal(f.state.perfIndex, stop + 6);
  assert.ok(f.state.confidence > 0.8);
});

test('prediction between notes advances with the estimated tempo', () => {
  const f = new ScoreFollower(rondo);
  const i = perfIndexOfMeasureOrdinal(rondo, 24); // a3 half note, next onset two beats later
  f.jumpTo(i);
  const t = play(f, rondo, i - 0, i + 1, 1000);
  assert.equal(f.state.perfIndex, i);
  const b0 = rondo.performance[i].perfBeat;
  f.tick(t + 250);
  assert.ok(Math.abs(f.state.perfBeat - (b0 + 0.5)) < 0.05, `after 250 ms at 120 bpm: ${f.state.perfBeat - b0}`);
  f.tick(t + 5000);
  assert.equal(f.state.perfBeat, rondo.performance[i + 1].perfBeat);
});

test('single ambiguous notes never move the position; garbage does not advance and ends in lost', () => {
  const f = new ScoreFollower(rondo);
  const at = perfIndexOfMeasureOrdinal(rondo, 4);
  let t = play(f, rondo, 0, at, 1000);
  assert.equal(f.state.perfIndex, at - 1);
  // one note that only fits far ahead (g#5 occurs in the C section only)
  f.onNote(on(80, t += 250));
  assert.equal(f.state.perfIndex, at - 1);
  // a note that only fits three or four groups ahead: no move on that note alone either
  const soon = new Set([...pitchesAt(rondo, at), ...pitchesAt(rondo, at + 1)]);
  const ahead = [...pitchesAt(rondo, at + 2), ...pitchesAt(rondo, at + 3)].find((p) => !soon.has(p));
  assert.ok(ahead !== undefined, 'test needs a distinguishing pitch');
  f.onNote(on(ahead, t += 250));
  assert.equal(f.state.perfIndex, at - 1);
  // back on track
  t = play(f, rondo, at, at + 8, t + 250);
  assert.equal(f.state.perfIndex, at + 7);
  const before = f.state.perfIndex;
  const confBefore = f.state.confidence;
  // sustained nonsense (cluster in the low bass, outside the piece)
  for (let k = 0; k < 14; k++) {
    f.onNote(on(22 + (k * 5) % 9, t += 180));
    assert.equal(f.state.perfIndex, before, 'position holds during mismatch');
    if (k === 3) assert.ok(f.state.confidence < confBefore * 0.7, 'confidence drops quickly');
  }
  assert.equal(f.state.lost, true);
  assert.ok(f.state.confidence < 0.2);
  // playing on from the same place recovers
  play(f, rondo, before + 1, before + 9, t + 400);
  assert.equal(f.state.perfIndex, before + 8);
  assert.equal(f.state.lost, false);
  assert.ok(f.state.confidence > 0.6);
});

test('starting somewhere else and jumping around (practising)', () => {
  // start at measure 25 (C section of the rondo): found within a few notes
  const r1 = run(rondo, { seed: 4, segments: [[perfIndexOfMeasureOrdinal(rondo, 24), rondo.performance.length]] });
  assert.ok(r1.recoveryNotes <= 4, `recovery ${r1.recoveryNotes}`);
  assert.equal(r1.trackWithin1, 100);
  // jump back 8 measures inside the C section, twice
  const a = perfIndexOfMeasureOrdinal(rondo, 30);
  const b = perfIndexOfMeasureOrdinal(rondo, 38);
  const r2 = run(rondo, { seed: 5, segments: [[0, b], [a, b], [a, rondo.performance.length]] });
  assert.ok(r2.recoveryNotes <= 6, `recovery ${r2.recoveryNotes}`);
  assert.equal(r2.trackWithin1, 100);
  assert.equal(r2.falseForward, 0);
  // the same with wrong notes
  const r3 = run(rondo, { seed: 6, wrong: 0.1, drop: 0.05, segments: [[0, b], [a, rondo.performance.length]] });
  assert.ok(r3.recoveryNotes <= 10, `recovery ${r3.recoveryNotes}`);
  assert.ok(r3.trackWithin1 >= 99);
});

test('identical passages: the continuation of the current place wins', () => {
  // the rondo theme occurs four times; playing straight through must never hop between them
  let hops = 0;
  let last = 0;
  const r = run(rondo, { seed: 7, wrong: 0.05, drop: 0.05 }, { onNote(f) {
    const i = f.state.perfIndex;
    if (Math.abs(i - last) > 8) hops++;
    last = i;
  } });
  assert.equal(hops, 0);
  assert.equal(r.within1, 100);
  // minuet: second pass of the repeat and the second ending are entered correctly
  const seen = [];
  run(minuet, { seed: 8 }, { onNote(f, note) { if (f.state.perfIndex !== note.truth) seen.push([note.truth, f.state.perfIndex]); } });
  assert.deepEqual(seen, []);
});

test('assuming the wrong pass of a repeat is corrected at the volta', () => {
  // start with the second pass of the minuet: indistinguishable from the first until the 2nd ending
  const start = perfIndexOfMeasureOrdinal(minuet, 16);
  const volta2 = perfIndexOfMeasureOrdinal(minuet, 30);
  const f = new ScoreFollower(minuet);
  let t = play(f, minuet, start, volta2, 1000);
  assert.equal(minuet.performance[f.state.perfIndex].measureIndex, 13, 'same written measure');
  t = play(f, minuet, volta2, volta2 + 4, t + 500);
  assert.equal(f.state.perfIndex, volta2 + 3);
});

test('reset, jumpTo and onPosition', () => {
  const f = new ScoreFollower(minuet);
  const states = [];
  const off = f.onPosition((s) => states.push(s));
  let t = play(f, minuet, 0, 10, 1000);
  assert.ok(states.length >= 10);
  assert.equal(states[states.length - 1], f.state);
  assert.equal(f.state.perfIndex, 9);
  const target = perfIndexOfMeasureOrdinal(minuet, 40);
  f.jumpTo(target);
  assert.equal(f.state.perfIndex, target);
  assert.ok(f.state.confidence >= 0.6, 'a manual position is trusted');
  assert.equal(f.state.measureIndex, minuet.performance[target].measureIndex);
  t = play(f, minuet, target, target + 5, t + 2000);
  assert.equal(f.state.perfIndex, target + 4);
  f.reset();
  assert.equal(f.state.perfIndex, 0);
  assert.equal(f.state.confidence, 0);
  off();
  const n = states.length;
  play(f, minuet, 0, 3, t + 3000);
  assert.equal(states.length, n);
  assert.equal(f.state.perfIndex, 2);
  assert.deepEqual(f.expectedPitches(0), pitchesAt(minuet, 2));
});

test('mode "hier": a far place out of sight is suggested, not taken; yes and no work', () => {
  const at = perfIndexOfMeasureOrdinal(rondo, 6);
  const goal = perfIndexOfMeasureOrdinal(rondo, 26); // C section, occurs once
  const mi = (i) => rondo.performance[i].measureIndex;
  const start = (mode) => {
    const f = new ScoreFollower(rondo);
    f.setMode(mode);
    f.setView(0, mi(perfIndexOfMeasureOrdinal(rondo, 15)));
    const t = play(f, rondo, 0, at, 1000);
    return [f, play(f, rondo, goal, goal + 14, t + 1500)];
  };
  assert.equal(start('ueben')[0].state.perfIndex, goal + 13, 'goes there by itself');
  const [f] = start('hier');
  assert.ok(f.state.measureIndex <= mi(at) + 1, `stays: ${f.state.measureIndex}`);
  assert.ok(Math.abs(mi(f.suggestion) - mi(goal + 13)) <= 1, `suggests ${f.suggestion}`);
  f.jumpTo(f.suggestion);
  assert.equal(f.suggestion, -1);
  const [g, t] = start('hier');
  g.refuseSuggestion();
  play(g, rondo, goal + 14, goal + 20, t + 500);
  assert.equal(g.suggestion, -1, 'not asked again about the same place');
  // the player turns the page: now the place is in sight
  const [h, t2] = start('hier');
  h.setView(mi(perfIndexOfMeasureOrdinal(rondo, 16)), mi(perfIndexOfMeasureOrdinal(rondo, 35)), true);
  play(h, rondo, goal + 14, goal + 20, t2 + 500);
  assert.equal(h.state.perfIndex, goal + 19);
});

test('practice range: nothing outside is reported, restarts inside are found, null lifts it', () => {
  const a = perfIndexOfMeasureOrdinal(rondo, 24);
  const b = perfIndexOfMeasureOrdinal(rondo, 32);
  const mi = (i) => rondo.performance[i].measureIndex;
  const f = new ScoreFollower(rondo);
  f.setRange(mi(a), mi(b - 1));
  assert.equal(f.state.perfIndex, a, 'moves to the beginning of the range');
  f.onPosition((s) => assert.ok(s.measureIndex >= mi(a) && s.measureIndex <= mi(b - 1), `outside: ${s.measureIndex}`));
  let t = 1000;
  for (let k = 0; k < 4; k++) t = play(f, rondo, a, b, t) + 1200;
  assert.equal(f.state.perfIndex, b - 1);
  t = play(f, rondo, a, a + 4, t);
  assert.equal(f.state.perfIndex, a + 3, 'back at the beginning within four groups');
  play(f, rondo, 0, 30, t + 1000); // something from elsewhere: the listener above checks
  const g = new ScoreFollower(rondo);
  g.setRange(mi(a), mi(b - 1));
  g.setRange(null);
  t = play(g, rondo, a, b + 4, 1000);
  assert.equal(g.state.perfIndex, b + 3);
  assert.ok(Math.abs(g.distribution().reduce((x, y) => x + y, 0) - 1) < 0.01);
});

test('efficient enough for long scores', () => {
  // 10× the rondo back to back: 4050 groups with 40 identical themes
  const big = { title: 'big', measures: [], events: [], performance: [], performanceMeasures: [], tempoBpm: 120 };
  let beat = 0;
  for (let k = 0; k < 10; k++) {
    const mOff = big.measures.length;
    const eOff = big.events.length;
    for (const m of rondo.measures) { big.measures.push({ ...m, index: m.index + mOff, startBeat: m.startBeat + beat }); big.performanceMeasures.push({ measureIndex: m.index + mOff, perfBeat: m.startBeat + beat }); }
    for (const e of rondo.events) { big.events.push({ ...e, id: e.id + eOff, measureIndex: e.measureIndex + mOff, writtenBeat: e.writtenBeat + beat }); big.performance.push({ eventId: e.id + eOff, perfBeat: e.writtenBeat + beat, measureIndex: e.measureIndex + mOff }); }
    beat += rondo.totalPerfBeats;
  }
  big.totalPerfBeats = beat;
  const sim = simulatePerformance(big, { seed: 9, wrong: 0.05, drop: 0.05, extra: 0.05 });
  const t0 = performance.now();
  const r = evaluate(big, sim);
  const perNote = (performance.now() - t0) / r.notes;
  assert.ok(r.within1 >= 99.5, `within ±1 measure ${r.within1}`);
  assert.equal(r.falseForward, 0);
  assert.ok(perNote < 10, `${perNote.toFixed(2)} ms per note`);
});

test('mode "hier": listeners hear about a suggestion with the note that causes it', () => {
  const at = perfIndexOfMeasureOrdinal(rondo, 6);
  const goal = perfIndexOfMeasureOrdinal(rondo, 26);
  const f = new ScoreFollower(rondo);
  f.setMode('hier');
  f.setView(0, rondo.performance[perfIndexOfMeasureOrdinal(rondo, 15)].measureIndex);
  let heard = -1;
  f.onPosition((s) => { heard = s.suggestion; });
  let t = play(f, rondo, 0, at, 1000) + 1500;
  let changes = 0;
  for (let i = goal; i < goal + 14; i++, t += 500) {
    for (const p of pitchesAt(rondo, i)) {
      const before = f.suggestion;
      f.onNote(on(p, t));
      if (f.suggestion !== before) changes++;
      assert.equal(heard, f.suggestion);
    }
  }
  assert.ok(changes > 0 && heard >= 0);
  // nothing but the suggestion changes: still reported
  f._ask = -1;
  f._publish(f.lastTime);
  assert.equal(heard, -1);
});

test('pruning keeps places that tie at the limit and leaves a distribution that sums to 1', () => {
  const f = new ScoreFollower(rondo, { maxActive: 12 });
  let t = 1000;
  let full = 0;
  for (let i = 0; i < 60; i++, t += 400) {
    for (const p of pitchesAt(rondo, i)) {
      f.onNote(on(p, t));
      assert.ok(f.active.length <= 12);
      if (f.active.length === 12) full++;
      const sum = f.active.reduce((s, j) => s + f.cur.a[j] + f.cur.u[j], 0);
      assert.ok(Math.abs(sum - 1) < 1e-9, `sum ${sum}`);
    }
  }
  assert.ok(full > 30, `limit used fully (${full})`);
});

test('another pass of a repeat has to outweigh the current one', () => {
  const r = minuet.performance.findIndex((p, i) => i > 8 && minuet.performance.some((q, j) => j > i + 30 && q.eventId === p.eventId));
  const far = minuet.performance.findIndex((q, j) => j > r + 30 && q.eventId === minuet.performance[r].eventId);
  const decide = (here, there) => {
    const f = new ScoreFollower(minuet);
    f.jumpTo(r);
    f.cur.a[r] = here; f.cur.a[far] = there;
    f.cur.run[far] = 5; f.cur.lm[r] = f.cur.lm[far] = 1; f.cur.onset[r] = f.cur.onset[far] = 1000;
    f.active = [r, far];
    f.setView(minuet.performance[r].measureIndex, minuet.performance[r].measureIndex + 3);
    f._decide(far, 1000, f.pm);
    return f.r;
  };
  assert.equal(decide(0.45, 0.55), r, 'nearly even: stays');
  assert.equal(decide(0.02, 0.98), far, 'clear: goes there');
});

test('back from nonsense: the note that is played again is what is remembered, not the old one', () => {
  const f = new ScoreFollower(rondo);
  f.jumpTo(10);
  f.cur.a[10] = 0; f.cur.u[10] = 1; f.cur.onset[10] = 500; f.cur.mask[10] = 0;
  f.onNote(on(pitchesAt(rondo, 10)[0], 4000, { source: 'audio', confidence: 0.5 }));
  assert.equal(f.cur.onset[10], 4000);
  assert.equal(f.cur.run[10], 1);
  assert.equal(f.cur.mask[10], 1);
});

test('setRange around the current place: sums to 1, an open suggestion is gone', () => {
  const at = perfIndexOfMeasureOrdinal(rondo, 6);
  const goal = perfIndexOfMeasureOrdinal(rondo, 26);
  const mi = (i) => rondo.performance[i].measureIndex;
  const f = new ScoreFollower(rondo);
  f.setMode('hier');
  f.setView(0, mi(perfIndexOfMeasureOrdinal(rondo, 15)));
  play(f, rondo, goal, goal + 14, play(f, rondo, 0, at, 1000) + 1500);
  assert.ok(f.suggestion >= 0);
  f.setRange(0, mi(perfIndexOfMeasureOrdinal(rondo, 10)));
  assert.equal(f.suggestion, -1);
  assert.ok(Math.abs(f.distribution().reduce((x, y) => x + y, 0) - 1) < 1e-9);
});
