/** Leggio – Tests für den Ton aus dem Tablet: src/remote/sound.js, ScoreSimulator.ahead, src/core/lowest.js. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Lowest } from '../src/core/lowest.js';
import { ScoreSimulator } from '../src/input/simulator.js';
import { AHEAD_MS, SHOW_MS, SoundFeed, SoundPlayer } from '../src/remote/sound.js';

/** Synth, der mitschreibt; seine Uhr ist die der Seite in Sekunden */
function recorder() {
  const log = [];
  return { log, timeOf: (ms) => ms / 1000, canSound: () => true, setSound() {}, setVolume() {},
    noteOn: (p, v, at) => log.push(['on', p, v, at * 1000]), noteOff: (p, at) => log.push(['off', p, at * 1000]),
    click: (strong, at) => log.push(['click', strong, at * 1000]), allOff: () => log.push(['still']) };
}

test('Lowest: kleinster Wert im Fenster, alte Werte verfallen', () => {
  const l = new Lowest(100);
  assert.equal(l.value, null);
  assert.deepEqual([[5, 0], [3, 10], [9, 50], [7, 90], [8, 111]].map(([v, t]) => l.add(v, t)), [5, 3, 3, 3, 7]);
});

test('Tablet: schwankende Laufzeiten verschieben keinen Ton, die Uhren dürfen beliebig auseinanderliegen', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  const synth = recorder(), player = new SoundPlayer(synth, () => now), skew = 50000, notes = [];
  // Nachrichten alle 250 ms, 4 bis 150 ms unterwegs; jede enthält die Töne, die gut 2 s später dran sind
  const mails = Array.from({ length: 40 }, (_, i) => ({ sent: i * 250, travel: i ? 4 + (i * 37) % 146 : 4, ev: [[i * 250 + 2100, 60 + i, 80]] }));
  for (; now < 13000; now += 1) {
    for (const m of mails) if (Math.round(m.sent + m.travel) === now) player.take({ run: 'a', at: m.sent + skew, ev: m.ev.map(([x, ...r]) => [x + skew, ...r]) });
    if (now % 50 === 0) t.mock.timers.tick(50);
  }
  for (const e of synth.log) if (e[0] === 'on') notes.push(e[3]);
  assert.equal(notes.length, 40);
  notes.forEach((at, i) => assert.ok(Math.abs(at - (i * 250 + 2100 + 4 + SHOW_MS)) < 0.01, `${i}: ${at}`));
});

test('Tablet: neuer Durchlauf verwirft alles Alte, Verspätetes fällt weg', () => {
  let now = 1000;
  const synth = recorder(), player = new SoundPlayer(synth, () => now);
  player.take({ run: 'a', at: 1000, ev: [[1100, 60, 80], [3000, 62, 80]] });
  assert.deepEqual(synth.log.filter((e) => e[0] === 'on').map((e) => e[1]), [60]);
  player.take({ run: 'b', at: 1000, ev: [[100, 50, 80], [1050, 64, 80], [1060, 'click', 1]] });
  now = 9000; player.pump();
  assert.deepEqual(synth.log.filter((e) => e[0] !== 'still').map((e) => e.slice(0, 2)), [['on', 60], ['on', 64], ['click', true]]);
  assert.equal(synth.log[2][0], 'still');
  player.silence();
});

test('Laptop: jeder Ton geht genau einmal hinaus, rechtzeitig, und nach Tempowechsel mit neuer Kennung', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let now = 0;
  const events = Array.from({ length: 12 }, (_, i) => ({ id: i, pitches: [60 + i], writtenBeat: i }));
  const score = { events, tempoBpm: 60, performance: events.map((e) => ({ eventId: e.id, perfBeat: e.id })), measures: [], totalPerfBeats: 12 };
  const mails = [], live = [];
  let feed = null;
  const sim = new ScoreSimulator(score, { emit: (e) => { if (e.type === 'on') live.push(e.pitch); } }, { now: () => now, onPlan: () => feed.begin() });
  feed = new SoundFeed(sim, { send: (m) => mails.push({ ...m, now }), velocity: (e) => e.velocity, voice: () => ({ tone: 'grand', volume: 0.6 }), now: () => now });
  const run = (ms) => { for (let i = 0; i < ms; i += 5) { now += 5; t.mock.timers.tick(5); } };
  sim.start(400);
  run(3000);
  const first = mails.at(-1).run;
  sim.setTempo(120);
  assert.notEqual(mails.at(-1).run, first);
  const second = mails.at(-1).run;
  run(9000);
  const on = (r) => mails.filter((m) => m.run === r).flatMap((m) => m.ev.filter((e) => e[2]).map((e) => [e[1], e[0] - m.now]));
  assert.deepEqual(live, events.map((e) => e.pitches[0]));
  assert.deepEqual(on(second).map((e) => e[0]), live.slice(3), 'nach dem Wechsel nur, was noch nicht klang');
  for (const [, lead] of [...on(first), ...on(second)]) assert.ok(lead > 0 && lead <= AHEAD_MS);
  for (const [, lead] of on(second).slice(5)) assert.ok(lead > 1900, `Vorrat ${lead} ms`);
  feed.join();
  feed.stop();
  assert.deepEqual(mails.at(-1).ev, []);
});
