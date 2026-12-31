/**
 * Leggio – Tests fürs Mitverfolgen, wenn nur ein Teil der Noten gespielt wird (src/follow/hands.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ScoreFollower } from '../src/follow/follower.js';
import { HandFollower, choices } from '../src/follow/hands.js';
import { BROKE, PracticeLog } from '../src/follow/practice.js';
import { PageTurner } from '../src/turn/pageturner.js';
import { ScoreSimulator } from '../src/input/simulator.js';
import { loadScoreFile, parseMusicXML } from '../src/score/musicxml.js';
import { simulatePerformance } from '../tools/simperf.mjs';

const load = (name) => parseMusicXML(readFileSync(new URL(`../samples/${name}`, import.meta.url), 'utf8'));
const minuet = load('demo-minuet.musicxml'), rondo = load('demo-rondo.musicxml');
const RIGHT = ['0/1'], LEFT = ['0/2'];
const evOf = (score, i) => score.events[score.performance[i].eventId];
/** Spielt die Stellen [from, to) des Ablaufs, aber nur diese Zeilen; `each` nach jedem Anschlag. */
function play(f, score, lines, from, to, t = 1000, each = null) {
  const perf = score.performance;
  for (let i = from; i < to; i++) {
    if (i > from) t += (perf[i].perfBeat - perf[i - 1].perfBeat) * 500;
    const e = evOf(score, i), ps = e.pitches.filter((_, k) => !lines || lines.includes(e.lines[k]));
    for (const pitch of ps) f.onNote({ type: 'on', pitch, velocity: 80, time: t, source: 'midi', confidence: 1 });
    if (ps.length) each?.(i, t);
  }
  return t;
}
const firstOf = (score, bar) => score.performance.findIndex((p) => p.measureIndex === bar);

test('Hände: wer allein spielen kann', () => {
  assert.deepEqual(choices(rondo), [RIGHT, LEFT]);
  const of = (...lines) => choices({ events: [{ lines }] });
  assert.deepEqual(of('0/1'), []);
  assert.deepEqual(of('0/1', '1/1', '1/2'), [['1/1', '1/2'], ['1/1'], ['1/2'], ['0/1']], 'Lied: Klavier, seine Hände, Gesang');
  assert.deepEqual(of('0/1', '1/1', '2/1'), [['1/1', '2/1'], ['0/1'], ['1/1'], ['2/1']], 'Trio: Begleitung, jede Stimme');
  const orchestra = of(...Array.from({ length: 20 }, (_, k) => `${k}/1`), '20/1', '20/2');
  assert.equal(orchestra.length, 7);
  assert.deepEqual(orchestra[0], ['20/1', '20/2'], 'das Klavier zuerst');
});

test('Hände: nur links, nur rechts, dann beide: die Stelle stimmt, und wer spielt, auch', () => {
  for (const [score, name] of [[minuet, 'Menuett'], [rondo, 'Rondo']]) {
    const f = new HandFollower(score), n = score.performance.length, a = Math.floor(n / 3), b = Math.floor(2 * n / 3);
    let heard = 0;
    // nach jedem Wechsel ein Dutzend Anschläge, bis es klar ist
    const check = (i) => { if (++heard > 12) assert.ok(Math.abs(f.state.perfIndex - i) <= 2, `${name}: ${f.state.perfIndex} statt ${i}`); };
    let t = play(f, score, LEFT, 0, a, 1000, check);
    assert.deepEqual(f.state.lines, LEFT, name);
    heard = 0;
    t = play(f, score, RIGHT, a, b, t + 400, check);
    assert.deepEqual(f.state.lines, RIGHT, name);
    heard = 0;
    play(f, score, null, b, n, t + 400, check);
    assert.equal(f.state.lines, null, name);
  }
});

test('Hände: spielt jemand alles, ist es genau die Verfolgung wie ohne', () => {
  for (const source of ['midi', 'audio']) {
    const { notes } = simulatePerformance(rondo, { seed: 3, source, wrong: 0.03, drop: 0.05, extra: 0.03 });
    const f = new HandFollower(rondo), s = new ScoreFollower(rondo);
    let same = 0;
    for (const { ev } of notes) { f.onNote(ev); s.onNote(ev); if (f.state.perfIndex === s.state.perfIndex) same++; }
    assert.ok(same / notes.length > 0.99, `${source}: ${same} von ${notes.length}`);
  }
});

test('Hände: von Hand gesetzt heißt genau dort, auch wenn diese Hand erst später einsetzt', () => {
  const f = new HandFollower(rondo);
  play(f, rondo, LEFT, 0, 60);
  assert.deepEqual(f.state.lines, LEFT);
  const at = rondo.performance.findIndex((_, i) => i > 100 && !evOf(rondo, i).lines.includes('0/2'));
  assert.ok(at > 0);
  let told = null;
  f.onPosition((st) => { told = st.perfIndex; });
  f.jumpTo(at);
  assert.equal(f.state.perfIndex, at);
  assert.equal(told, at);
  f.tick(50000);
  assert.equal(f.state.perfIndex, at);
  let last = 0;
  play(f, rondo, LEFT, at, at + 30, 60000, (i) => { last = i; assert.ok(Math.abs(f.state.perfIndex - i) <= 2); });
  assert.equal(f.state.perfIndex, last);
  f.reset();
  assert.equal(f.state.perfIndex, 0);
});

test('Hände: ein Übebereich, in dem eine Hand pausiert, wird nie verlassen', () => {
  // links spielt nur in den Takten 1 und 4
  const bar = (n, left) => `<measure number="${n}">${n === 1 ? '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>' : ''}`
    + ['C', 'D', 'E', 'F'].map((s) => `<note><pitch><step>${s}</step><octave>${4 + (n % 2)}</octave></pitch><duration>1</duration><staff>1</staff></note>`).join('')
    + `<backup><duration>4</duration></backup>${left ? ['G', 'A'].map((s) => `<note><pitch><step>${s}</step><octave>2</octave></pitch><duration>2</duration><staff>2</staff></note>`).join('') : '<note><rest/><duration>4</duration><staff>2</staff></note>'}</measure>`;
  const score = parseMusicXML(`<score-partwise><part id="P1">${[1, 2, 3, 4].map((n) => bar(n, n === 1 || n === 4)).join('')}</part></score-partwise>`);
  const f = new HandFollower(score);
  play(f, score, LEFT, 0, score.performance.length);
  assert.deepEqual(f.state.lines, LEFT);
  f.setRange(1, 2);
  assert.equal(f.state.measureIndex, 1);
  play(f, score, LEFT, 0, score.performance.length, 20000, () => assert.ok([1, 2].includes(f.state.measureIndex)));
  play(f, score, RIGHT, firstOf(score, 1), firstOf(score, 3), 40000, (i) => assert.equal(f.state.perfIndex, i));
  f.setRange(null, null);
  play(f, score, null, 0, score.performance.length, 60000);
  assert.equal(f.state.measureIndex, 3);
});

test('Hände: beim Vorspielen springt es auch dann nicht ungefragt weit weg, wenn eine andere Hand übernimmt', () => {
  const f = new HandFollower(rondo), perf = rondo.performance;
  f.setMode('hier');
  f.setView(0, 12);
  let t = play(f, rondo, null, 0, firstOf(rondo, 6));
  const goal = firstOf(rondo, 26);
  let asked = -1;
  play(f, rondo, RIGHT, goal, goal + 40, t + 3000, () => {
    assert.ok(f.state.measureIndex <= 16, `ungefragt in Takt ${f.state.measureIndex + 1}`);
    assert.equal(f.suggestion, f.state.suggestion);
    if (f.suggestion >= 0) asked = f.suggestion;
  });
  assert.ok(asked >= 0 && perf[asked].measureIndex >= 24, `gefragt nach ${asked}`);
  if (f.suggestion < 0) return;
  f.refuseSuggestion();
  assert.equal(f.suggestion, -1);
});

test('Hände: Tempo, Verteilung und erwartete Töne gelten fürs ganze Stück', () => {
  const f = new HandFollower(rondo);
  f.tempo = 77;
  assert.equal(f.tempo, 77);
  play(f, rondo, RIGHT, 0, 80);
  assert.equal(f.distribution().length, rondo.measures.length);
  assert.ok(Math.abs(f.distribution().reduce((a, b) => a + b, 0) - 1) < 1e-9);
  const i = f.state.perfIndex, soon = f.expectedPitches(2);
  for (let k = i; k <= i + 2; k++) for (const p of evOf(rondo, k).pitches) assert.ok(soon.includes(p));
  const empty = new HandFollower({ events: [], performance: [], measures: [] });
  empty.onNote({ type: 'on', pitch: 60, time: 1 });
  assert.equal(empty.state.eventId, -1);
});

test('Hände: geblättert wird mit einer Hand an derselben Stelle wie mit beiden', () => {
  const pageMap = [{ page: 1, firstMeasureIndex: 0 }, { page: 2, firstMeasureIndex: 20 }, { page: 3, firstMeasureIndex: 44 }];
  const turns = (lines) => {
    const f = new HandFollower(rondo), turner = new PageTurner(rondo, pageMap, {}), out = [];
    play(f, rondo, lines, 0, rondo.performance.length, 1000, (i, t) => { f.tick(t + 100); const x = turner.update(f.state); if (x) out.push([x.page, rondo.performance[i].measureIndex]); });
    return out;
  };
  const both = turns(null);
  assert.ok(both.length >= 2);
  for (const lines of [LEFT, RIGHT]) {
    const one = turns(lines);
    assert.deepEqual(one.map(([p]) => p), both.map(([p]) => p));
    one.forEach(([, m], k) => assert.ok(Math.abs(m - both[k][1]) <= 1, `Seite ${both[k][0]}: Takt ${m} statt ${both[k][1]}`));
  }
});

test('Hände: Wer nur eine Hand übt, hakt nicht, weil die andere fehlt', () => {
  for (const lines of [LEFT, RIGHT]) {
    const f = new HandFollower(rondo), bars = [], log = new PracticeLog(rondo, (mi, what) => bars.push([mi, what]));
    const hear = { onNote(ev) { f.onNote(ev); log.note(ev, f.state); } };
    const t = play(hear, rondo, lines, 0, firstOf(rondo, 39) + 3);
    assert.deepEqual(bars.filter(([, what]) => what), [], String(lines));
    play(hear, rondo, lines, firstOf(rondo, 36), firstOf(rondo, 44), t + 900);
    assert.equal(bars.filter(([, what]) => what & BROKE).length, 1, String(lines));
  }
});

test('Vorschläge und Triller: Die Stelle bleibt ruhig, auch wenn der nächste Anschlag denselben Ton hat', async () => {
  for (const name of ['mozart-rondo-alla-turca', 'rameau-tambourin', 'bach-invention-2']) {
    const score = await loadScoreFile(readFileSync(new URL(`../samples/frei/${name}.mxl`, import.meta.url)), `${name}.mxl`);
    const f = new HandFollower(score), at = score.performance.map((p) => p.measureIndex);
    let truth = 0, before = 0, small = 0;
    for (const e of new ScoreSimulator(score, null, { tempoDrift: 0.01, lively: true, seed: 5 }).generate(0)) {
      if (e.type !== 'on') continue;
      if (e.perfIndex === undefined) small++; else truth = Math.max(truth, e.perfIndex);
      f.onNote(e);
      const now = f.state.perfIndex;
      assert.ok(now >= before, `${name}: zurück von Takt ${at[before] + 1} nach ${at[now] + 1}`);
      assert.ok(Math.abs(now - truth) <= 1, `${name}: gespielt wird Takt ${at[truth] + 1}, gemeldet ${at[now] + 1}`);
      before = now;
    }
    assert.ok(small > 50, `${name} hat Verzierungen`);
  }
});

test('Vorspielen: Die Stelle ist die gespielte, danach hört Leggio dort weiter zu', () => {
  const f = new HandFollower(rondo), perf = rondo.performance, from = 40;
  for (let i = from; i < from + 12; i++) {
    f.playAt(i, 1000 + (perf[i].perfBeat - perf[from].perfBeat) * 500);
    assert.equal(f.state.perfIndex, i);
    assert.equal(f.state.confidence, 1);
  }
  assert.ok(Math.abs(f.state.tempoBpm - 120) < 5);
  f.tick(60_000);
  assert.deepEqual([f.state.perfIndex, f.state.waiting, f.state.confidence], [from + 11, false, 1], 'ein langer Ton ist keine Pause');
  let right = 0;
  play(f, rondo, LEFT, from + 12, from + 40, 61_000, (i) => { right += Math.abs(f.state.perfIndex - i) <= 1; });
  assert.ok(right > 10, 'auch wenn dann nur die linke Hand spielt');
});
