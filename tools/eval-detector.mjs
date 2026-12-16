#!/usr/bin/env node
/**
 * @file eval-detector.mjs – Bewertung des AudioNoteDetector auf synthetischem Klavierklang.
 *
 * Aufruf: `node tools/eval-detector.mjs [--sens 0.5] [--sr 44100] [--expected] [--only <text>] [--verbose]`
 * `--expected`: simuliert einen Follower, der dem Detektor die kommenden Tonhöhen nennt (setExpected).
 * Gibt eine Tabelle aus: Onset-Precision/Recall (±50 ms, Tonhöhe exakt), dieselben Werte nur
 * nach Tonklasse (Oktavfehler zählen als Treffer), Anteil Oktav-/Obertonfehler, mittlere
 * Zeitabweichung und Rechenzeit (Anteil Echtzeit).
 *
 * ACHTUNG: rein synthetisch (additive Synthese mit Inharmonizität, Hall, Rauschen). Echte
 * Klaviere über ein Laptop-Mikrofon im Raum sind deutlich schwieriger – siehe Bericht.
 *
 * Exportiert `runDetector`, `scoreDetection`, `SCENARIOS` für die Tests.
 */
import { AudioNoteDetector } from '../src/input/detector.js';
import { synthesizeNotes, synthesizeScoreAudio, makeRng } from '../src/input/simulator.js';

/** Detektor über ein Signal laufen lassen (Blöcke à 128 wie im AudioWorklet). */
export function runDetector(audio, sampleRate, opts = {}) {
  const events = [];
  const d = new AudioNoteDetector({ sampleRate, onEvent: (e) => events.push(e), ...opts });
  if (opts.expected) d.setExpected(opts.expected);
  const t0 = process.hrtime.bigint();
  const block = opts.blockSize || 128;
  const oracle = opts.oracleTruth; // simuliert einen Follower, der die nächsten Töne kennt
  for (let i = 0; i < audio.length; i += block) {
    if (oracle && (i / block) % 16 === 0) {
      const now = (i / sampleRate) * 1000;
      d.setExpected([...new Set(oracle.filter((t) => t.timeMs > now - 250 && t.timeMs < now + 150).map((t) => t.pitch))]);
    }
    d.process(audio.subarray(i, Math.min(audio.length, i + block)));
  }
  d.flush();
  const cpuMs = Number(process.hrtime.bigint() - t0) / 1e6;
  return { events, cpuMs, durMs: (audio.length / sampleRate) * 1000, detector: d };
}

/**
 * Vergleich Erkennung ↔ Wahrheit.
 * @param {{pitch:number,timeMs:number}[]} truth
 * @param {Object[]} events  NoteEvents
 */
export function scoreDetection(truth, events, tolMs = 50) {
  const det = events.filter((e) => e.type === 'on');
  const match = (key) => {
    const usedD = new Uint8Array(det.length);
    let tp = 0;
    const offs = [];
    for (const t of truth) {
      let best = -1, bestErr = Infinity;
      for (let i = 0; i < det.length; i++) {
        if (usedD[i] || key(det[i].pitch) !== key(t.pitch)) continue;
        const err = Math.abs(det[i].time - t.timeMs);
        if (err <= tolMs && err < bestErr) { bestErr = err; best = i; }
      }
      if (best >= 0) { usedD[best] = 1; tp++; offs.push(det[best].time - t.timeMs); }
    }
    return { tp, offs, usedD };
  };
  const ex = match((p) => p);
  const pc = match((p) => ((p % 12) + 12) % 12);
  // Oktav-/Obertonfehler: falsch-positive, die +12/+19/+24 bzw. -12 eines wahren Tons sind
  let octErr = 0;
  det.forEach((e, i) => {
    if (ex.usedD[i]) return;
    const near = truth.filter((t) => Math.abs(e.time - t.timeMs) <= tolMs);
    if (near.some((t) => [12, -12, 19, 24].includes(e.pitch - t.pitch))) octErr++;
  });
  // reine Onset-Erkennung (ohne Tonhöhe), Anschläge zu Gruppen zusammengefasst
  const groups = (list, get) => {
    const ts = list.map(get).sort((a, b) => a - b);
    const g = [];
    for (const t of ts) if (!g.length || t - g[g.length - 1] > 30) g.push(t);
    return g;
  };
  const tg = groups(truth, (t) => t.timeMs), dg = groups(det, (e) => e.time);
  const used = new Uint8Array(dg.length);
  let otp = 0;
  for (const t of tg) {
    const i = dg.findIndex((d, j) => !used[j] && Math.abs(d - t) <= tolMs);
    if (i >= 0) { used[i] = 1; otp++; }
  }
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
  const P = (tp, n) => (n ? tp / n : 1);
  const meanConf = (sel) => mean(det.filter(sel).map((e) => e.confidence));
  return {
    nTruth: truth.length,
    nDet: det.length,
    precision: P(ex.tp, det.length),
    recall: P(ex.tp, truth.length),
    f1: ex.tp ? (2 * ex.tp) / (det.length + truth.length) : 0,
    pcPrecision: P(pc.tp, det.length),
    pcRecall: P(pc.tp, truth.length),
    octaveErrRate: P(octErr, det.length) === 1 && !det.length ? 0 : octErr / Math.max(1, det.length),
    onsetPrecision: P(otp, dg.length),
    onsetRecall: P(otp, tg.length),
    meanOffsetMs: mean(ex.offs),
    confTP: meanConf((e) => det.indexOf(e) >= 0 && ex.usedD[det.indexOf(e)]),
    confFP: meanConf((e) => det.indexOf(e) >= 0 && !ex.usedD[det.indexOf(e)]),
  };
}

// --------------------------------------------------------------- Szenarien

const SR_DEFAULT = 44100;

function notesToTruth(notes, lead) {
  return notes.map((n) => ({ pitch: n.pitch, timeMs: (n.start + lead) * 1000 }));
}

function scenarioSingles({ sr, noiseDb = -65, reverb = 0, step = 1, from = 21, to = 108, gap = 0.5, seed = 1 }) {
  const rnd = makeRng(seed);
  const notes = [];
  let t = 0;
  for (let p = from; p <= to; p += step) {
    notes.push({ pitch: p, start: t, dur: gap * 0.9, vel: 60 + Math.floor(rnd() * 50) });
    t += gap;
  }
  const lead = 0.6;
  return { audio: synthesizeNotes(notes, { sampleRate: sr, noiseDb, reverb, lead, seed }), truth: notesToTruth(notes, lead) };
}

function scenarioIntervals({ sr, interval, noiseDb = -65, reverb = 0.15, seed = 2, from = 36, to = 84 }) {
  const rnd = makeRng(seed);
  const notes = [];
  let t = 0;
  for (let p = from; p + interval <= to; p += 2) {
    const v = 60 + Math.floor(rnd() * 40);
    notes.push({ pitch: p, start: t, dur: 0.5, vel: v });
    notes.push({ pitch: p + interval, start: t + rnd() * 0.01, dur: 0.5, vel: v - 5 });
    t += 0.6;
  }
  const lead = 0.6;
  return { audio: synthesizeNotes(notes, { sampleRate: sr, noiseDb, reverb, lead, seed }), truth: notesToTruth(notes, lead) };
}

function scenarioTriads({ sr, noiseDb = -60, reverb = 0.2, seed = 3, n = 30, withBass = false }) {
  const rnd = makeRng(seed);
  const notes = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    const root = 48 + Math.floor(rnd() * 20);
    const third = rnd() < 0.5 ? 3 : 4;
    const inv = Math.floor(rnd() * 3);
    let ch = [root, root + third, root + 7];
    for (let k = 0; k < inv; k++) ch = [...ch.slice(1), ch[0] + 12];
    if (withBass) ch.push(root - 12 - (rnd() < 0.5 ? 0 : 12));
    const v = 55 + Math.floor(rnd() * 45);
    for (const p of ch) notes.push({ pitch: p, start: t + rnd() * 0.015, dur: 0.7, vel: v + Math.floor(rnd() * 10 - 5) });
    t += 0.8;
  }
  const lead = 0.6;
  return { audio: synthesizeNotes(notes, { sampleRate: sr, noiseDb, reverb, lead, seed }), truth: notesToTruth(notes, lead) };
}

function scenarioFast({ sr, ioi = 0.125, noiseDb = -60, reverb = 0.2, seed = 4, pedal = false }) {
  const rnd = makeRng(seed);
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const notes = [];
  let t = 0;
  for (let i = 0; i < 48; i++) {
    const deg = i < 24 ? i : 47 - i;
    const p = 60 + 12 * Math.floor(deg / 7) + scale[deg % 7];
    notes.push({ pitch: p, start: t + (rnd() - 0.5) * 0.01, dur: ioi * 0.95, vel: 65 + Math.floor(rnd() * 25) });
    t += ioi;
  }
  const lead = 0.6;
  return { audio: synthesizeNotes(notes, { sampleRate: sr, noiseDb, reverb, lead, seed, pedal }), truth: notesToTruth(notes, lead) };
}

/** Kleines handgebautes Score-Objekt (Melodie + Begleitakkorde), Vertrag aus ARCHITECTURE.md. */
export function demoScore() {
  const events = [];
  const performance = [];
  const measures = [];
  const mel = [72, 74, 76, 77, 79, 77, 76, 74, 72, 71, 72, 74, 76, 74, 72, 72];
  const chords = [[48, 55, 64], [43, 55, 62], [48, 57, 64], [41, 53, 60]];
  let id = 0;
  for (let m = 0; m < 4; m++) {
    measures.push({ index: m, number: String(m + 1), startBeat: m * 4, beats: 4, timeSig: [4, 4] });
    for (let b = 0; b < 4; b++) {
      const pitches = [mel[m * 4 + b]];
      if (b === 0 || b === 2) pitches.push(...chords[m]);
      events.push({ id: 'e' + id, measureIndex: m, beatInMeasure: b, writtenBeat: m * 4 + b, pitches });
      performance.push({ eventId: 'e' + id, perfBeat: m * 4 + b, measureIndex: m });
      id++;
    }
  }
  return { title: 'Demo', divisionsNote: 'beats are quarter notes', measures, events, performance, tempoBpm: 96 };
}

function scenarioScore({ sr, noiseDb = -55, reverb = 0.25, seed = 5 }) {
  const audio = synthesizeScoreAudio(demoScore(), { sampleRate: sr, noiseDb, reverb, lead: 0.6, seed, chordSpreadMs: 15, tempoDrift: 0.03 });
  return { audio, truth: audio.notes };
}

export const SCENARIOS = {
  'single notes A0-C8 (clean)': (o) => scenarioSingles({ ...o, noiseDb: -70 }),
  'single notes A0-C8 (noise -45dB, reverb)': (o) => scenarioSingles({ ...o, noiseDb: -45, reverb: 0.35, seed: 11 }),
  'octaves C2-C6': (o) => scenarioIntervals({ ...o, interval: 12 }),
  'fifths C2-C6': (o) => scenarioIntervals({ ...o, interval: 7, seed: 21 }),
  'thirds C2-C6': (o) => scenarioIntervals({ ...o, interval: 4, seed: 22 }),
  'triads mid-range': (o) => scenarioTriads(o),
  'triads + bass': (o) => scenarioTriads({ ...o, withBass: true, seed: 31 }),
  'fast scale 8 n/s': (o) => scenarioFast(o),
  'fast scale 12 n/s, pedal': (o) => scenarioFast({ ...o, ioi: 0.083, pedal: true, seed: 41 }),
  'score: melody+chords': (o) => scenarioScore(o),
  'score: noisy room -40dB': (o) => scenarioScore({ ...o, noiseDb: -40, reverb: 0.4, seed: 51 }),
};

// Beispielpartituren aus samples/ (falls Parser vorhanden): realistische Notenfolgen
try {
  const { parseMusicXML } = await import('../src/score/musicxml.js');
  const { readFileSync, existsSync } = await import('node:fs');
  for (const f of ['demo-minuet', 'demo-wiegenlied']) {
    const path = new URL(`../samples/${f}.musicxml`, import.meta.url);
    if (!existsSync(path)) continue;
    SCENARIOS[`sample ${f} (noise -50dB, reverb)`] = ({ sr }) => {
      const audio = synthesizeScoreAudio(parseMusicXML(readFileSync(path, 'utf8')), {
        sampleRate: sr, lead: 0.5, noiseDb: -50, reverb: 0.25, chordSpreadMs: 15, tempoDrift: 0.02, seed: 6,
      });
      return { audio, truth: audio.notes };
    };
  }
} catch { /* Parser (noch) nicht vorhanden */ }

const pct = (x) => (Number.isFinite(x) ? (x * 100).toFixed(0).padStart(4) + '%' : '   - ');

export function evaluateAll({ sr = SR_DEFAULT, sensitivity = 0.5, verbose = false, only, expected = false } = {}) {
  const rows = [];
  for (const [name, make] of Object.entries(SCENARIOS)) {
    if (only && !name.includes(only)) continue;
    const { audio, truth } = make({ sr });
    const r = runDetector(audio, sr, { sensitivity, oracleTruth: expected ? truth : null });
    const m = scoreDetection(truth, r.events);
    rows.push({ name, ...m, cpu: r.cpuMs / r.durMs });
    if (verbose) {
      const det = r.events.filter((e) => e.type === 'on');
      console.log('\n## ' + name);
      for (const e of det) {
        const ok = truth.some((t) => t.pitch === e.pitch && Math.abs(t.timeMs - e.time) <= 50);
        console.log(`  ${ok ? ' ' : 'X'} ${e.time.toFixed(0).padStart(6)} p=${e.pitch} c=${e.confidence}`);
      }
      for (const t of truth) {
        if (!det.some((e) => e.pitch === t.pitch && Math.abs(t.timeMs - e.time) <= 50)) console.log(`  MISS ${t.timeMs.toFixed(0).padStart(6)} p=${t.pitch}`);
      }
    }
  }
  return rows;
}

export function formatTable(rows) {
  const head = 'scenario                                       | notes |  P   |  R   |  F1  | P(pc)| R(pc)| oct/harm FP | onset P/R  | dt ms | cTP/cFP   | CPU';
  const lines = [head, '-'.repeat(head.length)];
  for (const r of rows) {
    lines.push([
      r.name.padEnd(46),
      String(r.nTruth).padStart(5),
      pct(r.precision), pct(r.recall), pct(r.f1), pct(r.pcPrecision), pct(r.pcRecall),
      pct(r.octaveErrRate).padStart(11),
      (pct(r.onsetPrecision) + '/' + pct(r.onsetRecall)).padStart(10),
      (Number.isFinite(r.meanOffsetMs) ? r.meanOffsetMs.toFixed(0) : '-').padStart(5),
      ((r.confTP ?? NaN).toFixed(2) + '/' + (Number.isFinite(r.confFP) ? r.confFP.toFixed(2) : ' -  ')).padStart(9),
      (r.cpu * 100).toFixed(1) + '%',
    ].join(' | '));
  }
  return lines.join('\n');
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isMain) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
  const rows = evaluateAll({
    sr: Number(arg('--sr', SR_DEFAULT)),
    sensitivity: Number(arg('--sens', 0.5)),
    verbose: process.argv.includes('--verbose'),
    only: arg('--only'),
    expected: process.argv.includes('--expected'),
  });
  console.log(formatTable(rows));
}
