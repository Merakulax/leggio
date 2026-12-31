/**
 * Leggio – Tests für den PageTurner (Vorlauf, nie zu früh, Wiederholungen, Sperre, Seitenpaare).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { ScoreFollower } from '../src/follow/follower.js';
import { PageTurner, pageForMeasure, lineTurnTarget } from '../src/turn/pageturner.js';
import { simulatePerformance, evaluate, perfIndexOfMeasureOrdinal } from '../tools/simperf.mjs';

const load = (name) => parseMusicXML(readFileSync(new URL(`../samples/${name}`, import.meta.url), 'utf8'));
const minuet = load('demo-minuet.musicxml');
const rondo = load('demo-rondo.musicxml');
const minuetPages = [{ page: 1, firstMeasureIndex: 0 }, { page: 2, firstMeasureIndex: 12 }, { page: 3, firstMeasureIndex: 24 }];
const rondoPages = [0, 12, 24, 36, 48, 60].map((m, i) => ({ page: i + 1, firstMeasureIndex: m }));

/** Follower-like state at a performed beat of the score. */
function stateAt(score, perfBeat, extra = {}) {
  let i = 0;
  while (i + 1 < score.performance.length && score.performance[i + 1].perfBeat <= perfBeat + 1e-9) i++;
  return {
    perfIndex: i, eventId: score.performance[i].eventId, measureIndex: score.performance[i].measureIndex,
    perfBeat, confidence: 0.9, tempoBpm: 120, lost: false, timeMs: perfBeat * 500, ...extra,
  };
}
/** Beat at which the k-th performed measure starts. */
const startOf = (score, k) => score.performanceMeasures[k].perfBeat;
/** Expected boundaries: [{ beat, page }] wherever the performed order changes page. */
function boundaries(score, pageMap) {
  const out = [];
  const pm = score.performanceMeasures;
  for (let k = 1; k < pm.length; k++) {
    const a = pageForMeasure(pageMap, pm[k - 1].measureIndex);
    const b = pageForMeasure(pageMap, pm[k].measureIndex);
    if (a !== b) out.push({ beat: pm[k].perfBeat, page: b, from: a });
  }
  return out;
}

test('pageForMeasure', () => {
  assert.equal(pageForMeasure(minuetPages, 0), 1);
  assert.equal(pageForMeasure(minuetPages, 11), 1);
  assert.equal(pageForMeasure(minuetPages, 12), 2);
  assert.equal(pageForMeasure(minuetPages, 33), 3);
  assert.equal(pageForMeasure([{ page: 3, firstMeasureIndex: 20 }, { page: 2, firstMeasureIndex: 5 }], 7), 2, 'order does not matter');
  assert.equal(pageForMeasure([{ page: 2, firstMeasureIndex: 5 }], 0), 2, 'before the first entry: first page of the map');
  assert.equal(pageForMeasure([], 4), 1);
  assert.equal(pageForMeasure(null, 4), 1);
});

test('turns inside the lead window, never early, once per boundary (ideal position sweep)', () => {
  const t = new PageTurner(rondo, rondoPages, { leadBeats: 2, minConfidence: 0.6 });
  const turns = [];
  for (let beat = 0; beat <= rondo.totalPerfBeats; beat += 0.125) {
    const r = t.update(stateAt(rondo, beat));
    if (r) turns.push({ beat, ...r });
  }
  const exp = boundaries(rondo, rondoPages);
  assert.equal(turns.length, exp.length);
  turns.forEach((turn, k) => {
    assert.equal(turn.page, exp[k].page);
    assert.equal(turn.reason, 'lead');
    assert.ok(turn.beat >= exp[k].beat - 2 - 1e-9, `turn ${k} early: ${exp[k].beat - turn.beat} beats before`);
    assert.ok(turn.beat <= exp[k].beat - 2 + 0.125 + 1e-9, `turn ${k} late`);
  });
  assert.equal(t.currentPage, 6);
});

test('driven by the real follower: every turn lies in the lead window, backward turns at repeats', () => {
  for (const o of [{ seed: 1 }, { seed: 2, tempo: 'rubato', wrong: 0.05, drop: 0.05 }, { seed: 3, tempo: 'slow' }]) {
    const f = new ScoreFollower(minuet);
    const t = new PageTurner(minuet, minuetPages, { leadBeats: 2, minConfidence: 0.6 });
    const sim = simulatePerformance(minuet, o);
    const turns = [];
    let truthBeat = 0;
    const check = (fol, clock) => {
      const r = t.update(fol.state);
      if (r) turns.push({ ...r, truthBeat, clock });
    };
    // true beat position at any time (interpolated between the performed onsets)
    const times = [];
    for (const n of sim.notes) if (!times.length || times[times.length - 1].i !== n.truth) times.push({ i: n.truth, t: n.ev.time });
    const beatAt = (clock) => {
      let k = 0;
      while (k + 1 < times.length && times[k + 1].t <= clock) k++;
      const b0 = minuet.performance[times[k].i].perfBeat;
      if (k + 1 >= times.length) return b0;
      const b1 = minuet.performance[times[k + 1].i].perfBeat;
      return b0 + (b1 - b0) * Math.min(1, Math.max(0, (clock - times[k].t) / (times[k + 1].t - times[k].t)));
    };
    evaluate(minuet, sim, {}, {
      follower: f,
      onTick(fol, clock) { truthBeat = beatAt(clock); check(fol, clock); },
      onNote(fol, note) { truthBeat = beatAt(note.ev.time); check(fol, note.ev.time); },
    });
    const exp = boundaries(minuet, minuetPages);
    assert.deepEqual(turns.map((x) => x.page), exp.map((x) => x.page), JSON.stringify(o));
    assert.deepEqual(exp.map((x) => x.page), [2, 1, 2, 3, 2, 3], 'page sequence with both repeats');
    turns.forEach((turn, k) => {
      const ahead = exp[k].beat - turn.truthBeat;
      assert.ok(ahead <= 2.6, `${JSON.stringify(o)} turn ${k} too early: ${ahead.toFixed(2)} beats before the boundary`);
      assert.ok(ahead >= -0.25, `${JSON.stringify(o)} turn ${k} too late: ${(-ahead).toFixed(2)} beats after the boundary`);
      assert.equal(turn.reason, exp[k].page < exp[k].from ? 'repeat' : 'lead');
    });
  }
});

test('holds when the follower is unsure or lost', () => {
  const t = new PageTurner(rondo, rondoPages, { leadBeats: 2, minConfidence: 0.6 });
  const edge = startOf(rondo, 12);
  assert.equal(t.update(stateAt(rondo, edge - 1, { confidence: 0.59 })), null);
  assert.equal(t.update(stateAt(rondo, edge - 1, { lost: true })), null);
  assert.equal(t.update(stateAt(rondo, edge - 1, { confidence: NaN })), null);
  assert.equal(t.update(stateAt(rondo, edge - 2.5)), null, 'outside the lead window');
  assert.deepEqual(t.update(stateAt(rondo, edge - 1)), { page: 2, reason: 'lead', spreadStart: 2 });
  assert.equal(t.update(stateAt(rondo, edge - 0.5)), null, 'not twice');
  assert.equal(t.update(stateAt(rondo, edge + 1)), null);
  assert.equal(t.update(null), null);
});

test('never twice for the same boundary, even if the user turns back by hand', () => {
  const t = new PageTurner(rondo, rondoPages, { leadBeats: 2, lockoutMs: 3000 });
  const edge = startOf(rondo, 12);
  let ms = 100000;
  const at = (beat) => t.update(stateAt(rondo, beat, { timeMs: ms += 50 }));
  assert.equal(at(edge - 1.5).page, 2);
  t.notifyManualTurn(1, ms);           // user disagrees and turns back
  assert.equal(at(edge - 1.2), null);
  ms += 5000;                          // lockout over, still before the boundary
  assert.equal(at(edge - 0.5), null);
  assert.equal(t.currentPage, 1);
  // position wobbling around the edge of the lead window does not re-fire
  const t2 = new PageTurner(rondo, rondoPages, { leadBeats: 2 });
  let count = 0;
  for (const d of [2.1, 1.9, 2.3, 1.8, 2.6, 1.5, 3.5, 1.0, 0.2]) if (t2.update(stateAt(rondo, edge - d))) count++;
  assert.equal(count, 1);
});

test('manual turns lock automatic turning for a while and are respected afterwards', () => {
  const t = new PageTurner(rondo, rondoPages, { leadBeats: 2, lockoutMs: 4000 });
  const edge = startOf(rondo, 12);
  let ms = 50000;
  t.update(stateAt(rondo, edge - 8, { timeMs: ms }));
  t.notifyManualTurn(3, ms);           // user looks ahead to page 3
  assert.equal(t.currentPage, 3);
  assert.equal(t.update(stateAt(rondo, edge - 1, { timeMs: ms + 1000 })), null, 'locked');
  assert.equal(t.update(stateAt(rondo, edge - 0.5, { timeMs: ms + 3999 })), null, 'still locked');
  const r = t.update(stateAt(rondo, edge - 0.25, { timeMs: ms + 4100 }));
  assert.deepEqual(r, { page: 2, reason: 'lead', spreadStart: 2 }, 'after the lockout the pending turn happens');

  // user turns ahead early to the right page: nothing more to do at the boundary
  const t2 = new PageTurner(rondo, rondoPages, { leadBeats: 2, lockoutMs: 1000 });
  ms = 0;
  t2.update(stateAt(rondo, edge - 10, { timeMs: ms }));
  t2.notifyManualTurn(2, ms);
  for (let d = 9; d >= -6; d -= 0.5) assert.equal(t2.update(stateAt(rondo, edge - d, { timeMs: ms += 250 })), null);
  assert.equal(t2.currentPage, 2);

  // user turns back to look something up: no automatic "correction" while playing stays on that page …
  const t3 = new PageTurner(rondo, rondoPages, { leadBeats: 2, lockoutMs: 1000, currentPage: 2 });
  ms = 0;
  t3.update(stateAt(rondo, edge + 4, { timeMs: ms }));
  t3.notifyManualTurn(1, ms);
  for (let d = 5; d < 40; d += 1) assert.equal(t3.update(stateAt(rondo, edge + d, { timeMs: ms += 500 })), null);
  // … but the next page turn happens as usual
  const next = startOf(rondo, 24);
  assert.deepEqual(t3.update(stateAt(rondo, next - 1, { timeMs: ms += 500 })), { page: 3, reason: 'lead', spreadStart: 3 });
});

test('syncs the shown page when playing starts or continues elsewhere', () => {
  const t = new PageTurner(rondo, rondoPages, { leadBeats: 2 });
  const there = startOf(rondo, 40) + 1;
  assert.equal(t.update(stateAt(rondo, there, { confidence: 0.3 })), null, 'not while unsure');
  assert.deepEqual(t.update(stateAt(rondo, there)), { page: 4, reason: 'sync', spreadStart: 4 });
  assert.equal(t.update(stateAt(rondo, there + 1)), null);
  // practising: after the turn to page 5 the player goes back a few measures → page 4 again, then turn again
  const edge = startOf(rondo, 48);
  assert.equal(t.update(stateAt(rondo, edge - 1)).page, 5);
  assert.deepEqual(t.update(stateAt(rondo, edge - 12)), { page: 4, reason: 'sync', spreadStart: 4 });
  assert.equal(t.update(stateAt(rondo, edge - 1.5)).page, 5);
});

test('backward turn for a repeat and a D.C.', () => {
  const t = new PageTurner(minuet, minuetPages, { leadBeats: 2 });
  const repeatAt = startOf(minuet, 16); // second pass starts (measure 1 again), coming from page 2
  assert.equal(t.update(stateAt(minuet, startOf(minuet, 12) - 1)).page, 2);
  assert.equal(t.update(stateAt(minuet, repeatAt - 2.5)), null);
  assert.deepEqual(t.update(stateAt(minuet, repeatAt - 1.5)), { page: 1, reason: 'repeat', spreadStart: 1 });
  assert.equal(t.update(stateAt(minuet, repeatAt + 3)), null);

  const lull = load('demo-wiegenlied.musicxml');
  const pages = [{ page: 1, firstMeasureIndex: 0 }, { page: 2, firstMeasureIndex: 7 }];
  const tl = new PageTurner(lull, pages, { leadBeats: 1 });
  const turns = [];
  for (let beat = 0; beat <= lull.totalPerfBeats; beat += 0.25) {
    const r = tl.update(stateAt(lull, beat));
    if (r) turns.push([r.page, r.reason]);
  }
  assert.deepEqual(turns, [[2, 'lead'], [1, 'repeat'], [2, 'lead']]);
});

test('two-page spreads: only the pair counts', () => {
  const t = new PageTurner(rondo, rondoPages, { leadBeats: 2, spread: 2 });
  const turns = [];
  for (let beat = 0; beat <= rondo.totalPerfBeats; beat += 0.25) {
    const r = t.update(stateAt(rondo, beat));
    if (r) turns.push([r.page, r.spreadStart, beat]);
  }
  assert.deepEqual(turns.map((x) => x.slice(0, 2)), [[3, 3], [5, 5]]);
  assert.equal(turns[0][2], startOf(rondo, 24) - 2);

  // cover layout: page 1 alone, then 2-3, 4-5, 6
  const c = new PageTurner(rondo, rondoPages, { leadBeats: 2, spread: 2, firstSpreadSingle: true });
  const pages = [];
  for (let beat = 0; beat <= rondo.totalPerfBeats; beat += 0.25) {
    const r = c.update(stateAt(rondo, beat));
    if (r) pages.push([r.page, r.spreadStart]);
  }
  assert.deepEqual(pages, [[2, 2], [4, 4], [6, 6]]);

  // switching the layout at run time
  const s = new PageTurner(rondo, rondoPages, { leadBeats: 2 });
  s.setSpread(2);
  assert.equal(s.update(stateAt(rondo, startOf(rondo, 12) - 1)), null, 'pages 1 and 2 are both visible');
  s.setPageMap([{ page: 1, firstMeasureIndex: 0 }, { page: 3, firstMeasureIndex: 12 }]);
  assert.equal(s.update(stateAt(rondo, startOf(rondo, 12) - 1)).page, 3);
});

test('works with a score that only has the contract fields; lineTurnTarget', () => {
  const bare = { title: rondo.title, measures: rondo.measures, events: rondo.events, performance: rondo.performance, tempoBpm: 120 };
  const t = new PageTurner(bare, rondoPages, { leadBeats: 2 });
  const turns = [];
  for (let beat = 0; beat <= rondo.totalPerfBeats; beat += 0.25) {
    const r = t.update(stateAt(rondo, beat));
    if (r) turns.push(r.page);
  }
  assert.deepEqual(turns, [2, 3, 4, 5, 6]);
  const lines = [0, 4, 8, 12].map((m, i) => ({ line: i, firstMeasureIndex: m }));
  assert.equal(lineTurnTarget(rondo, lines, stateAt(rondo, 14), 1).line, 0);
  assert.equal(lineTurnTarget(rondo, lines, stateAt(rondo, 15), 1).line, 1);
  assert.equal(lineTurnTarget(rondo, lines, stateAt(rondo, 200), 1).line, 3);
  assert.equal(lineTurnTarget(rondo, [], stateAt(rondo, 0)), null);
});

test('practice range: no turning beyond it, turning inside it still works', () => {
  const first = startOf(rondo, 12); // page 2 starts here
  const t = new PageTurner(rondo, rondoPages, { range: [6, 11] });
  assert.equal(t.update(stateAt(rondo, first - 1)), null, 'the passage ends with the page');
  t.setRange([6, 14]);
  assert.equal(t.update(stateAt(rondo, first - 1))?.page, 2);
  const u = new PageTurner(rondo, rondoPages, { range: [6, 11] });
  u.setRange(null);
  assert.equal(u.update(stateAt(rondo, first - 1))?.page, 2);
});
