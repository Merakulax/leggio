/**
 * Tests für MIDI-Eingang (mit gefälschtem Web-MIDI-Zugang) und ScoreSimulator / Synthese.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMidiMessage, startMidi, listMidiInputs, isMidiSupported } from '../src/input/midi.js';
import { ScoreSimulator, synthesizeScoreAudio, makeRng } from '../src/input/simulator.js';
import { runDetector, scoreDetection, demoScore } from '../tools/eval-detector.mjs';

/** Minimaler Bus nach Vertrag (emit/subscribe/on/fire). */
function makeBus() {
  const subs = new Set(), chans = new Map();
  const bus = {
    events: [], fired: [],
    emit(ev) { bus.events.push(ev); for (const f of subs) f(ev); },
    subscribe(f) { subs.add(f); return () => subs.delete(f); },
    on(name, f) { if (!chans.has(name)) chans.set(name, new Set()); chans.get(name).add(f); return () => chans.get(name).delete(f); },
    fire(name, payload) { bus.fired.push([name, payload]); for (const f of chans.get(name) || []) f(payload); },
  };
  return bus;
}

/** Gefälschter MIDIAccess mit steckbaren Eingängen. */
function fakeAccess() {
  const inputs = new Map();
  const access = {
    inputs,
    onstatechange: null,
    plug(id, name) {
      const port = { id, name, manufacturer: 'Test', type: 'input', state: 'connected', onmidimessage: null };
      inputs.set(id, port);
      access.onstatechange?.({ port });
      return port;
    },
    unplug(id) {
      const port = inputs.get(id);
      port.state = 'disconnected';
      access.onstatechange?.({ port });
    },
  };
  return access;
}
const send = (port, data, timeStamp = 0) => port.onmidimessage?.({ data: Uint8Array.from(data), timeStamp });

test('parseMidiMessage: Note-on/off, Velocity 0, Pedal, All-Notes-Off', () => {
  assert.deepEqual(parseMidiMessage([0x90, 60, 100], 5).ev, { type: 'on', pitch: 60, velocity: 100, time: 5, source: 'midi', confidence: 1 });
  assert.equal(parseMidiMessage([0x93, 60, 0], 5).ev.type, 'off');
  assert.equal(parseMidiMessage([0x93, 60, 0], 5).channel, 3);
  assert.equal(parseMidiMessage([0x80, 61, 40], 5).ev.type, 'off');
  assert.deepEqual(parseMidiMessage([0xb0, 64, 127], 7), { kind: 'pedal', down: true, value: 127, channel: 0, time: 7 });
  assert.equal(parseMidiMessage([0xb0, 64, 10], 7).down, false);
  assert.equal(parseMidiMessage([0xb0, 123, 0], 7).kind, 'allOff');
  assert.equal(parseMidiMessage([0xb0, 7, 100], 7), null);
  assert.equal(parseMidiMessage([0xf8], 7), null);
  assert.equal(typeof isMidiSupported(), 'boolean');
});

test('startMidi: Ereignisse, Pedal, Hot-Plug, Eingangswahl, stop', async () => {
  const bus = makeBus();
  const acc = fakeAccess();
  const a = acc.plug('a', 'E-Piano');
  const h = await startMidi(bus, { requestMIDIAccess: async () => acc });
  assert.deepEqual(h.inputs.map((i) => [i.id, i.active]), [['a', true]]);

  send(a, [0x90, 60, 90], 1000);
  send(a, [0x90, 64, 80], 1001);
  send(a, [0x90, 60, 0], 1200);
  send(a, [0xb0, 64, 127], 1300);
  send(a, [0xb0, 64, 120], 1301); // bleibt unten: kein zweites Ereignis
  send(a, [0xb0, 64, 0], 1400);
  assert.deepEqual(bus.events.map((e) => `${e.type}${e.pitch}@${e.time}`), ['on60@1000', 'on64@1001', 'off60@1200']);
  assert.ok(bus.events.every((e) => e.source === 'midi' && e.confidence === 1));
  const pedals = bus.fired.filter(([n]) => n === 'pedal').map(([, p]) => p.down);
  assert.deepEqual(pedals, [true, false]);

  // Zweites Gerät anstecken
  const b = acc.plug('b', 'Controller');
  assert.equal(h.inputs.length, 2);
  send(b, [0x91, 50, 70], 1500);
  assert.equal(bus.events.at(-1).pitch, 50);
  // Abstecken von a: hängende 64 wird beendet
  acc.unplug('a');
  const last = bus.events.at(-1);
  assert.equal(last.type, 'off'); assert.equal(last.pitch, 64);
  assert.ok(bus.fired.some(([n, l]) => n === 'midi-devices' && l.length === 2));

  // nur Eingang b
  h.selectInput('b');
  const n0 = bus.events.length;
  send(b, [0x90, 70, 70], 1600);
  assert.equal(bus.events.length, n0 + 1);

  h.stop();
  // stop beendet hängende Töne (50, 70) und ignoriert weitere Nachrichten
  const offs = bus.events.slice(n0 + 1).filter((e) => e.type === 'off').map((e) => e.pitch).sort();
  assert.deepEqual(offs, [50, 70]);
  const n1 = bus.events.length;
  send(b, [0x90, 72, 70]);
  assert.equal(bus.events.length, n1);
  assert.deepEqual((await listMidiInputs({ requestMIDIAccess: async () => acc })).map((i) => i.id), ['a', 'b']);
});

test('startMidi: bestimmter Eingang und Kanalfilter; ohne Web MIDI klare Fehlermeldung', async () => {
  const bus = makeBus();
  const acc = fakeAccess();
  const a = acc.plug('a', 'A');
  const b = acc.plug('b', 'B');
  const h = await startMidi(bus, { requestMIDIAccess: async () => acc, inputId: 'b', channel: 0 });
  send(a, [0x90, 60, 90]);
  send(b, [0x91, 61, 90]);
  send(b, [0x90, 62, 90]);
  assert.deepEqual(bus.events.map((e) => e.pitch), [62]);
  assert.ok(bus.events[0].time > 0, 'fehlender timeStamp → performance.now()');
  h.stop();
  if (!isMidiSupported()) await assert.rejects(() => startMidi(bus), /MIDI/);
});

// ------------------------------------------------------------------ Simulator

/** Partitur mit Wiederholung (performance springt zurück) und Akkorden. */
function repeatScore() {
  const events = [
    { id: 'a', measureIndex: 0, beatInMeasure: 0, writtenBeat: 0, pitches: [60] },
    { id: 'b', measureIndex: 0, beatInMeasure: 1, writtenBeat: 1, pitches: [64, 67] },
    { id: 'c', measureIndex: 1, beatInMeasure: 0, writtenBeat: 2, pitches: [48, 55, 64, 72] },
    { id: 'd', measureIndex: 1, beatInMeasure: 1, writtenBeat: 3, pitches: [71] },
  ];
  const performance = [
    { eventId: 'a', perfBeat: 0, measureIndex: 0 }, { eventId: 'b', perfBeat: 1, measureIndex: 0 },
    { eventId: 'a', perfBeat: 2, measureIndex: 0 }, { eventId: 'b', perfBeat: 3, measureIndex: 0 },
    { eventId: 'c', perfBeat: 4, measureIndex: 1 }, { eventId: 'd', perfBeat: 5.5, measureIndex: 1 },
  ];
  return {
    title: 'Rep', divisionsNote: 'beats are quarter notes',
    measures: [{ index: 0, number: '1', startBeat: 0, beats: 2, timeSig: [2, 4] }, { index: 1, number: '2', startBeat: 2, beats: 2, timeSig: [2, 4] }],
    events, performance, tempoBpm: 120,
  };
}

test('ScoreSimulator.generate: fehlerfrei, Tempo, Wiederholungen, Startindex', () => {
  const sc = repeatScore();
  const evs = new ScoreSimulator(sc, null).generate(1000);
  const ons = evs.filter((e) => e.type === 'on');
  assert.equal(ons.length, 1 + 2 + 1 + 2 + 4 + 1);
  assert.equal(evs.filter((e) => e.type === 'off').length, ons.length);
  assert.ok(ons.every((e) => e.source === 'sim' && e.confidence === 1));
  // 120 bpm → 500 ms pro Schlag; Akkord c bei Schlag 4, d bei 5,5
  const tC = ons.filter((e) => e.perfIndex === 4).map((e) => e.time);
  assert.deepEqual(tC, [3000, 3000, 3000, 3000]);
  assert.equal(ons.find((e) => e.perfIndex === 5).time, 3750);
  assert.deepEqual(ons.map((e) => e.perfIndex), [0, 1, 1, 2, 3, 3, 4, 4, 4, 4, 5]);
  for (let i = 1; i < evs.length; i++) assert.ok(evs[i].time >= evs[i - 1].time, 'sortiert');
  // Startindex
  const late = new ScoreSimulator(sc, null, { startPerfIndex: 4, tempoBpm: 60 }).generate(0).filter((e) => e.type === 'on');
  assert.deepEqual(late.map((e) => e.pitch), [48, 55, 64, 72, 71]);
  assert.equal(late.at(-1).time, 1500);
});

test('ScoreSimulator: Fehlerraten, Akkordstreuung, Audio-Modus, Determinismus', () => {
  const sc = demoScore();
  // lange Partitur durch Wiederholen
  const perf = [];
  for (let r = 0; r < 20; r++) for (const p of sc.performance) perf.push({ ...p, perfBeat: p.perfBeat + r * 16 });
  const big = { ...sc, performance: perf };
  const base = new ScoreSimulator(big, null).generate().filter((e) => e.type === 'on').length;
  const err = new ScoreSimulator(big, null, { dropRate: 0.2, wrongNoteRate: 0.1, extraNoteRate: 0.1, seed: 3 }).generate().filter((e) => e.type === 'on');
  const dropped = 1 - err.filter((e) => e.sim !== 'extra').length / base;
  assert.ok(dropped > 0.12 && dropped < 0.28, `drop ${dropped}`);
  const wrong = err.filter((e) => e.sim === 'wrong').length / base;
  assert.ok(wrong > 0.05 && wrong < 0.15, `wrong ${wrong}`);
  const extra = err.filter((e) => e.sim === 'extra').length / perf.length;
  assert.ok(extra > 0.05 && extra < 0.16, `extra ${extra}`);

  const spread = new ScoreSimulator(sc, null, { chordSpreadMs: 40 }).generate().filter((e) => e.type === 'on' && e.perfIndex === 0);
  const ts = spread.map((e) => e.time);
  assert.ok(Math.max(...ts) - Math.min(...ts) > 15 && Math.max(...ts) - Math.min(...ts) <= 40);

  const au = new ScoreSimulator(big, null, { mode: 'audio', seed: 9 }).generate().filter((e) => e.type === 'on');
  assert.ok(au.some((e) => e.confidence < 1) && au.every((e) => e.confidence > 0 && e.confidence <= 1));
  assert.ok(au.some((e) => e.sim === 'octave'), 'Oktavfehler');
  assert.ok(au.filter((e) => e.sim !== 'extra').length < base, 'verlorene Akkordtöne');

  const x = JSON.stringify(new ScoreSimulator(big, null, { tempoDrift: 0.05, rubato: 0.2, seed: 4 }).generate());
  const y = JSON.stringify(new ScoreSimulator(big, null, { tempoDrift: 0.05, rubato: 0.2, seed: 4 }).generate());
  assert.equal(x, y);
  const drift = JSON.parse(x).filter((e) => e.type === 'on');
  assert.ok(drift.at(-1).time !== new ScoreSimulator(big, null).generate().filter((e) => e.type === 'on').at(-1).time);
});

test('ScoreSimulator: Rhythmusfehler und Lesepausen lassen Töne und Reihenfolge, wie sie sind', () => {
  const sc = demoScore();
  const performance = [], performanceMeasures = [];
  for (let r = 0; r < 20; r++) {
    for (const p of sc.performance) performance.push({ ...p, perfBeat: p.perfBeat + r * 16 });
    for (const m of new Set(sc.performance.map((p) => p.measureIndex))) performanceMeasures.push({ measureIndex: m, perfBeat: r * 16 + sc.measures[m].startBeat });
  }
  const big = { ...sc, performance, performanceMeasures };
  const gen = (o) => new ScoreSimulator(big, null, { wrongNoteRate: 0.1, seed: 3, ...o }).generate();
  const ons = (evs) => evs.filter((e) => e.type === 'on');
  const starts = (evs) => { const t = []; for (const e of ons(evs)) t[e.perfIndex] ??= e.time; return t; };
  const seq = (evs) => ons(evs).map((e) => `${e.perfIndex}:${e.pitch}`).sort().join(' ');
  const plain = gen({}), uneven = gen({ rhythmErrorRate: 0.42 }), wild = gen({ rhythmErrorRate: 1 }), reading = gen({ readPauseRate: 0.2 });
  for (const evs of [uneven, wild, reading]) {
    assert.equal(seq(evs), seq(plain), 'dieselben Töne');
    const t = starts(evs);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1], `Reihenfolge bei ${i}`);
  }
  const gaps = (evs) => starts(evs).slice(1).map((x, i, a) => x - (i ? a[i - 1] : starts(evs)[0]));
  const ref = gaps(plain), off = (evs) => gaps(evs).filter((g, i) => Math.abs(g / ref[i] - 1) > 0.1).length / ref.length;
  assert.ok(off(uneven) > 0.4 && off(uneven) < off(wild), `${off(uneven)} ${off(wild)}`);
  const waits = gaps(reading).map((g, i) => g - ref[i]).filter((d) => d > 1);
  const bars = performanceMeasures.length;
  assert.ok(waits.length > 0.08 * bars && waits.length < 0.35 * bars, `${waits.length} Pausen in ${bars} Takten`);
  assert.ok(waits.every((d) => d >= 4999 && d <= 25001));
  // Töne enden vor der Pause, nicht erst danach
  let down = null, longest = 0;
  for (const e of reading) { if (e.type === 'on') down = e.time; else longest = Math.max(longest, e.time - down); }
  assert.ok(longest < 5000, `${longest}`);
});

test('ScoreSimulator.start: Echtzeit-Wiedergabe auf den Bus', async () => {
  const bus = makeBus();
  const sc = repeatScore();
  await new Promise((resolve) => {
    const sim = new ScoreSimulator(sc, bus, { tempoBpm: 1200, onEnd: resolve }); // 50 ms pro Schlag
    sim.start();
  });
  const ons = bus.events.filter((e) => e.type === 'on');
  assert.equal(ons.length, 11);
  const now = performance.now();
  assert.ok(ons.every((e) => e.time <= now + 5 && e.time > now - 2000));
  // Stoppen mitten im Stück beendet klingende Töne
  const bus2 = makeBus();
  const sim2 = new ScoreSimulator(sc, bus2, { tempoBpm: 120 });
  sim2.start();
  await new Promise((r) => setTimeout(r, 120));
  sim2.stop();
  const on2 = bus2.events.filter((e) => e.type === 'on').length;
  const off2 = bus2.events.filter((e) => e.type === 'off').length;
  assert.ok(on2 >= 1 && off2 === on2, `on ${on2} off ${off2}`);
});

test('synthesizeScoreAudio → Detektor findet die Partitur wieder', () => {
  const sr = 44100;
  const audio = synthesizeScoreAudio(demoScore(), { sampleRate: sr, lead: 0.5, noiseDb: -60, reverb: 0.2, seed: 2 });
  assert.ok(audio instanceof Float32Array);
  assert.equal(audio.notes.length, 40);
  let peak = 0;
  for (const v of audio) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 0.05 && peak <= 1);
  const m = scoreDetection(audio.notes, runDetector(audio, sr).events);
  assert.ok(m.recall >= 0.65 && m.precision >= 0.8, `P=${m.precision} R=${m.recall}`);
  assert.ok(m.pcRecall >= 0.7);
  assert.equal(typeof makeRng(1)(), 'number');
});
