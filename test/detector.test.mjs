/**
 * Tests für den AudioNoteDetector auf synthetischem Klavierklang (node --test).
 * Schwellen bewusst mit Abstand zu den aktuellen Messwerten (tools/eval-detector.mjs),
 * damit kleine Änderungen nicht sofort rot werden – Regressionen aber schon.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioNoteDetector, RealFFT, midiToHz } from '../src/input/detector.js';
import { synthesizeNotes, makeRng } from '../src/input/simulator.js';
import { runDetector, scoreDetection, SCENARIOS } from '../tools/eval-detector.mjs';

const SR = 44100;
const truthOf = (notes, lead) => notes.map((n) => ({ pitch: n.pitch, timeMs: (n.start + lead) * 1000 }));

test('RealFFT stimmt mit naiver DFT überein', () => {
  for (const n of [8, 64, 1024]) {
    const fft = new RealFFT(n);
    const rnd = makeRng(n);
    const x = Float64Array.from({ length: n }, () => rnd() * 2 - 1);
    const re = new Float64Array(n / 2 + 1), im = new Float64Array(n / 2 + 1);
    fft.transform(x, re, im);
    let err = 0;
    for (const k of [0, 1, 3, n / 4, n / 2]) {
      let r = 0, i = 0;
      for (let j = 0; j < n; j++) { r += x[j] * Math.cos((2 * Math.PI * k * j) / n); i -= x[j] * Math.sin((2 * Math.PI * k * j) / n); }
      err = Math.max(err, Math.abs(r - re[k]), Math.abs(i - im[k]));
    }
    assert.ok(err < 1e-9, `FFT-Fehler ${err} bei n=${n}`);
  }
  assert.throws(() => new RealFFT(1000));
});

test('Einzeltöne über die ganze Klaviatur (A0–C8)', () => {
  const { audio, truth } = SCENARIOS['single notes A0-C8 (clean)']({ sr: SR });
  const r = runDetector(audio, SR);
  const m = scoreDetection(truth, r.events);
  assert.ok(m.recall >= 0.9, `Recall ${m.recall}`);
  assert.ok(m.onsetRecall >= 0.95, `Onset-Recall ${m.onsetRecall}`);
  // ab C2 (Bassbereich darunter ist mit ~190-ms-Fenstern grenzwertig) hohe Präzision
  const mid = truth.filter((t) => t.pitch >= 36);
  const evMid = r.events.filter((e) => e.time > mid[0].timeMs - 100);
  const mm = scoreDetection(mid, evMid);
  assert.ok(mm.precision >= 0.85 && mm.recall >= 0.95, `C2–C8: P=${mm.precision} R=${mm.recall}`);
  assert.ok(Math.abs(m.meanOffsetMs) < 25, `Zeitversatz ${m.meanOffsetMs} ms`);
});

test('Einzeltöne mit Rauschen (−45 dB) und Hall', () => {
  const { audio, truth } = SCENARIOS['single notes A0-C8 (noise -45dB, reverb)']({ sr: SR });
  const m = scoreDetection(truth, runDetector(audio, SR).events);
  assert.ok(m.recall >= 0.75, `Recall ${m.recall}`);
  assert.ok(m.pcPrecision >= 0.5, `PC-Präzision ${m.pcPrecision}`);
});

test('Intervalle: Quinten fast vollständig, Oktaven überwiegend', () => {
  const f = scoreDetection(...(({ audio, truth }) => [truth, runDetector(audio, SR).events])(SCENARIOS['fifths C2-C6']({ sr: SR })));
  assert.ok(f.recall >= 0.9 && f.precision >= 0.8, `Quinten P=${f.precision} R=${f.recall}`);
  const o = scoreDetection(...(({ audio, truth }) => [truth, runDetector(audio, SR).events])(SCENARIOS['octaves C2-C6']({ sr: SR })));
  assert.ok(o.recall >= 0.6 && o.precision >= 0.8, `Oktaven P=${o.precision} R=${o.recall}`);
  assert.ok(o.octaveErrRate <= 0.1, `Oktavfehler ${o.octaveErrRate}`);
});

test('Dreiklänge: die meisten Akkordtöne, wenig Obertonfehler', () => {
  const { audio, truth } = SCENARIOS['triads mid-range']({ sr: SR });
  const m = scoreDetection(truth, runDetector(audio, SR).events);
  assert.ok(m.recall >= 0.9, `Recall ${m.recall}`);
  assert.ok(m.precision >= 0.8, `Präzision ${m.precision}`);
  assert.ok(m.octaveErrRate <= 0.08, `Oktav/Oberton ${m.octaveErrRate}`);
});

test('Schnelle Passage (8 Töne/s) wird vollständig erkannt', () => {
  const { audio, truth } = SCENARIOS['fast scale 8 n/s']({ sr: SR });
  const m = scoreDetection(truth, runDetector(audio, SR).events);
  assert.ok(m.recall >= 0.92 && m.precision >= 0.9, `P=${m.precision} R=${m.recall}`);
});

test('setExpected (informierte Transkription) verbessert Oktaven/Bassakkorde', () => {
  for (const name of ['octaves C2-C6', 'triads + bass']) {
    const { audio, truth } = SCENARIOS[name]({ sr: SR });
    const plain = scoreDetection(truth, runDetector(audio, SR).events);
    const inf = scoreDetection(truth, runDetector(audio, SR, { oracleTruth: truth }).events);
    assert.ok(inf.f1 >= plain.f1, `${name}: F1 ${inf.f1} < ${plain.f1}`);
  }
});

test('Keine Töne bei Stille, Rauschen und Klopfgeräuschen', () => {
  assert.equal(runDetector(new Float32Array(SR * 3), SR).events.length, 0);
  const rnd = makeRng(5);
  const noise = Float32Array.from({ length: SR * 3 }, () => rnd.normal() * 0.003);
  assert.equal(runDetector(noise, SR).events.length, 0);
  const clicks = new Float32Array(SR * 3);
  for (let k = 0; k < 4; k++) {
    const s0 = Math.round((0.5 + k * 0.6) * SR);
    for (let i = 0; i < 800; i++) clicks[s0 + i] += rnd.normal() * 0.3 * Math.exp(-i / 150);
  }
  for (let i = 0; i < clicks.length; i++) clicks[i] += rnd.normal() * 0.0005;
  const r = runDetector(clicks, SR);
  assert.ok(r.events.filter((e) => e.type === 'on').length <= 1, 'Klicks erzeugen Töne');
});

test('Pegelanpassung: leise Aufnahme (−20 dB) funktioniert ebenso', () => {
  const notes = Array.from({ length: 16 }, (_, i) => ({ pitch: 55 + i, start: i * 0.4, dur: 0.35, vel: 70 }));
  for (const gain of [1, 0.1]) {
    const audio = synthesizeNotes(notes, { sampleRate: SR, gain, noiseDb: -80, lead: 0.5 });
    const m = scoreDetection(truthOf(notes, 0.5), runDetector(audio, SR).events);
    assert.ok(m.recall >= 0.9 && m.precision >= 0.85, `gain ${gain}: P=${m.precision} R=${m.recall}`);
  }
});

test('Blockgröße ändert das Ergebnis nicht; 48 kHz funktioniert', () => {
  const notes = [60, 64, 67, 72, 71, 67].map((p, i) => ({ pitch: p, start: i * 0.3, dur: 0.3, vel: 80 }));
  const audio = synthesizeNotes(notes, { sampleRate: SR, lead: 0.5 });
  const a = runDetector(audio, SR, { blockSize: 128 }).events;
  const b = runDetector(audio, SR, { blockSize: 1000 }).events;
  assert.deepEqual(a, b);
  const a48 = synthesizeNotes(notes, { sampleRate: 48000, lead: 0.5 });
  const m = scoreDetection(truthOf(notes, 0.5), runDetector(a48, 48000).events);
  assert.ok(m.recall >= 0.95 && m.precision >= 0.9, `48k P=${m.precision} R=${m.recall}`);
});

test('Event-Format, note-off, Pegel-Callback, clock, Empfindlichkeit', () => {
  const notes = [{ pitch: 69, start: 0, dur: 0.4, vel: 90 }, { pitch: 72, start: 1.2, dur: 0.4, vel: 90 }];
  const audio = synthesizeNotes(notes, { sampleRate: SR, lead: 0.5, tail: 2 });
  const events = [], levels = [];
  const d = new AudioNoteDetector({ sampleRate: SR, onEvent: (e) => events.push(e), onLevel: (l) => levels.push(l), clock: (ms) => ms + 1000 });
  d.process(audio);
  d.flush();
  const ons = events.filter((e) => e.type === 'on');
  assert.deepEqual(ons.map((e) => e.pitch), [69, 72]);
  for (const e of events) {
    assert.equal(e.source, 'audio');
    assert.ok(e.confidence >= 0 && e.confidence <= 1);
    assert.ok(Number.isInteger(e.velocity) && e.velocity >= 0 && e.velocity <= 127);
  }
  assert.ok(Math.abs(ons[0].time - 1500) < 30, `Zeit ${ons[0].time}`);
  const off69 = events.find((e) => e.type === 'off' && e.pitch === 69);
  assert.ok(off69 && off69.time > ons[0].time + 300 && off69.time < ons[1].time + 200, 'note-off 69');
  assert.ok(levels.length > 20 && levels.every((l) => l.rms >= 0 && l.peak >= l.rms * 0.99));
  assert.ok(Math.max(...levels.map((l) => l.peak)) > 0.01);
  assert.ok(d.latencyMs.treble < 150 && d.latencyMs.bass < 250);
  // Empfindlichkeit: niedrig → nicht mehr Töne als hoch
  const { audio: a2, truth } = SCENARIOS['score: noisy room -40dB']({ sr: SR });
  const lo = runDetector(a2, SR, { sensitivity: 0.1 }).events.filter((e) => e.type === 'on').length;
  const hi = runDetector(a2, SR, { sensitivity: 0.9 }).events.filter((e) => e.type === 'on').length;
  assert.ok(lo <= hi && lo > truth.length * 0.4, `lo=${lo} hi=${hi}`);
  assert.ok(Math.abs(midiToHz(69) - 440) < 1e-9);
});

test('Rechenaufwand: deutlich schneller als Echtzeit', () => {
  const { audio } = SCENARIOS['score: melody+chords']({ sr: SR });
  const r = runDetector(audio, SR);
  assert.ok(r.cpuMs / r.durMs < 0.15, `CPU-Anteil ${(r.cpuMs / r.durMs).toFixed(3)}`);
});

test('Leisefilter: nichts weit unter der letzten Lautstärke, leises Spiel bleibt', () => {
  const seq = (from, n, vel, t0) => Array.from({ length: n }, (_, i) => ({ pitch: from + i, start: t0 + i * 0.4, dur: 0.35, vel }));
  const laut = synthesizeNotes(seq(55, 8, 110, 0), { sampleRate: SR, noiseDb: -90, lead: 0.5, tail: 5 });
  const nach = (db) => { // dieselben Töne, um db leiser, direkt nach der lauten Stelle
    const leise = synthesizeNotes(seq(60, 8, 110, 4), { sampleRate: SR, noiseDb: -200, lead: 0.5 });
    const audio = Float32Array.from(laut, (v, i) => v + (leise[i] || 0) * 10 ** (db / 20));
    return runDetector(audio, SR).events;
  };
  const wahr = truthOf(seq(60, 8, 0, 4), 0.5);
  assert.ok(scoreDetection(wahr, nach(-30)).recall >= 0.85, '30 dB leiser ist noch gespielt');
  assert.ok(scoreDetection(wahr, nach(-60)).recall === 0, '60 dB leiser spielt niemand');
});
