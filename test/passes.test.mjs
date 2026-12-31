/** Leggio – Tests für Durchgänge (src/score/passes.js) und das Springen des Simulators. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { applyPlayOrder, hasRepeats, passesOf, nearestPass, placeAt } from '../src/score/passes.js';
import { ScoreSimulator } from '../src/input/simulator.js';

const load = (name) => parseMusicXML(readFileSync(new URL(`../samples/${name}`, import.meta.url), 'utf8'));
const order = (sc) => sc.performanceMeasures.map((m) => m.measureIndex);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const note = (step, dur = 1) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${dur}</duration><type>quarter</type></note>`;
const piece = (...ms) => parseMusicXML(`<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${
  ms.map((m, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}${m}</measure>`).join('')}</part></score-partwise>`);
const bar = 'CDEF'.split('').map((s) => note(s)).join('');
const back = '<barline location="right"><repeat direction="backward"/></barline>';

test('Durchgänge im Menuett: Wiederholung, Klammern, Schlag im Takt', () => {
  const sc = load('demo-minuet.musicxml');
  const p = passesOf(sc, 5);
  assert.deepEqual(p.map((x) => x.label), ['1. Durchgang', '2. Durchgang']);
  for (const x of p) assert.equal(sc.performance[x.perfIndex].measureIndex, 5);
  assert.ok(p[0].perfIndex < p[1].perfIndex);
  assert.equal(passesOf(sc, 15).length, 1, 'Klammer 1');
  assert.equal(passesOf(sc, 16).length, 1, 'Klammer 2');
  const late = passesOf(sc, 5, 2);
  assert.equal(sc.performance[late[1].perfIndex].measureIndex, 5);
  assert.ok(late[1].perfIndex > p[1].perfIndex);
  assert.equal(nearestPass(p, 0), p[0]);
  assert.equal(nearestPass(p, sc.performance.length - 1), p[1]);
  assert.equal(nearestPass([], 0), null);
});

test('Nach D.C. ist ein eigener Durchgang', () => {
  assert.deepEqual(passesOf(load('demo-wiegenlied.musicxml'), 3).map((x) => x.label), ['1. Durchgang', 'Nach D.C.']);
});

test('ein einzelner wiederholter Takt und ein Pausentakt', () => {
  const sc = piece(bar + back, '<note><rest measure="yes"/><duration>4</duration></note>', bar);
  assert.deepEqual(passesOf(sc, 0).map((x) => x.perfIndex), [0, 4]);
  assert.deepEqual(passesOf(sc, 0, 3).map((x) => x.perfIndex), [3, 7]);
  assert.deepEqual(passesOf(sc, 1).map((x) => x.perfIndex), [8], 'Pause: nächster Anschlag');
});

test('ohne Wiederholungen: jeder Takt einmal, letzte Klammer, D.C. bleibt; zurück wie vorher', () => {
  const sc = load('demo-minuet.musicxml');
  const full = structuredClone({ performance: sc.performance, pm: sc.performanceMeasures, total: sc.totalPerfBeats });
  assert.equal(applyPlayOrder(sc, { skipRepeats: false }), false);
  assert.equal(applyPlayOrder(sc, { skipRepeats: true }), true);
  assert.deepEqual(order(sc), [...range(0, 13), ...range(16, 33)]);
  assert.ok(sc.totalPerfBeats < full.total);
  assert.equal(passesOf(sc, 5).length, 1);
  assert.equal(passesOf(sc, 15).length, 0);
  applyPlayOrder(sc, { skipRepeats: false });
  assert.deepEqual({ performance: sc.performance, pm: sc.performanceMeasures, total: sc.totalPerfBeats }, full);

  const dc = load('demo-wiegenlied.musicxml');
  const before = order(dc);
  assert.equal(hasRepeats(dc), false);
  applyPlayOrder(dc, { skipRepeats: true });
  assert.deepEqual(order(dc), before);
  assert.equal(hasRepeats(sc), true);
  assert.equal(hasRepeats(null), false);
});

test('laufender Simulator springt mit und lässt keinen Ton hängen', () => {
  const sc = load('demo-minuet.musicxml');
  const out = [];
  let now = 0;
  const sim = new ScoreSimulator(sc, { emit: (e) => out.push(e) }, { now: () => now });
  sim.start();
  now = 60; clearTimeout(sim._timer); sim._tick();
  const target = passesOf(sc, 5)[1].perfIndex;
  sim.jumpTo(target);
  const on = new Map();
  for (const e of out) on.set(e.pitch, (on.get(e.pitch) || 0) + (e.type === 'on' ? 1 : -1));
  assert.ok(out.length > 0 && [...on.values()].every((n) => n <= 0));
  now = 120; clearTimeout(sim._timer); sim._tick();
  assert.equal(out.findLast((e) => e.type === 'on').perfIndex, target);
  sim.stop();
  sim.jumpTo(0);
  assert.equal(sim.playing, false);
});

test('Stelle der Markierung: Pause nach dem Taktstrich gehört schon zum neuen Takt', () => {
  const rest = (d) => `<note><rest/><duration>${d}</duration></note>`;
  const sc = piece(bar, rest(1) + note('D') + note('E', 2), rest(4), bar);
  const at = (perfIndex, perfBeat) => { const p = placeAt(sc, { perfIndex, perfBeat }); return [p.measureIndex, p.beat]; };
  assert.deepEqual(at(3, 3.5), [0, 3.5]);
  assert.deepEqual(at(3, 4), [0, 4]);
  assert.deepEqual(at(3, 4.5), [1, 0.5]);
  assert.deepEqual(at(5, 9), [2, 1], 'ganzer Pausentakt');
  assert.deepEqual(at(5, 12), [2, 4], 'vor dem nächsten Anschlag stehen bleiben');
  assert.deepEqual(at(6, 12), [3, 0]);
  assert.equal(placeAt(sc, { perfIndex: 99 }), null);
});
