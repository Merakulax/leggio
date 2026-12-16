/**
 * PSheetHero – Simulierte Aufführungen für Tests und Auswertung des ScoreFollowers.
 * Erzeugt aus einem Score-Modell NoteEvents mit bekannter Wahrheit (perfIndex je Ton) und misst,
 * wie gut der Follower folgt. Deterministisch über `seed`.
 */
import { ScoreFollower } from '../src/follow/follower.js';

/** Small deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** First performance index of the k-th performed measure (0-based ordinal). */
export function perfIndexOfMeasureOrdinal(score, ordinal) {
  const ord = measureOrdinals(score);
  const i = ord.findIndex((o) => o >= ordinal);
  return i < 0 ? score.performance.length - 1 : i;
}

/** Ordinal of the performed measure for every performance index. */
export function measureOrdinals(score) {
  const pm = score.performanceMeasures;
  const out = new Array(score.performance.length);
  let k = 0;
  for (let i = 0; i < out.length; i++) {
    while (k + 1 < pm.length && pm[k + 1].perfBeat <= score.performance[i].perfBeat + 1e-9) k++;
    out[i] = k;
  }
  return out;
}

/**
 * @param {object} score
 * @param {object} o
 *   seed, bpm (default score tempo), tempo: 'steady'|'rubato'|'accel'|'slow',
 *   wrong, drop, extra, octave, dropChordTone: probabilities,
 *   source: 'midi'|'audio'|'sim', conf: [min,max], spreadMs (chord spread), jitterMs,
 *   segments: [[fromPerfIndex, toPerfIndexExclusive], ...] played one after another (default: all),
 *   segmentGapMs, pauses: [{ atPerfIndex, ms }]
 * @returns {{notes: Array<{ev:object, truth:number, segment:number}>, endTime:number}}
 */
export function simulatePerformance(score, o = {}) {
  const rand = rng(o.seed ?? 1);
  const perf = score.performance;
  const evs = new Map(score.events.map((e) => [e.id, e]));
  const bpm = o.bpm || score.tempoBpm || 100;
  const source = o.source || 'midi';
  const conf = o.conf || (source === 'audio' ? [0.5, 0.8] : [1, 1]);
  const spread = o.spreadMs ?? (source === 'audio' ? 60 : 25);
  const jitter = o.jitterMs ?? (source === 'audio' ? 25 : 8);
  const segments = o.segments || [[0, perf.length]];
  const pauses = new Map((o.pauses || []).map((p) => [p.atPerfIndex, p.ms]));
  const tempoFactor = (beat, total) => {
    switch (o.tempo) {
      case 'rubato': return 1 + 0.25 * Math.sin(beat / 5.3) + 0.1 * Math.sin(beat / 1.7);
      case 'accel': return 0.6 + 1.0 * (beat / total);
      case 'slow': return 0.5;
      case 'fast': return 1.6;
      default: return 1;
    }
  };
  const total = score.totalPerfBeats || perf[perf.length - 1].perfBeat + 1;
  const notes = [];
  let t = o.startTime ?? 1000;
  const mk = (pitch, time, truth, segment) => {
    notes.push({
      ev: {
        type: 'on', pitch, velocity: 80, time, source,
        confidence: conf[0] + (conf[1] - conf[0]) * rand(),
      },
      truth, segment,
    });
  };
  segments.forEach(([from, to], si) => {
    if (si > 0) t += o.segmentGapMs ?? 700;
    for (let i = from; i < to; i++) {
      if (i > from) {
        const db = perf[i].perfBeat - perf[i - 1].perfBeat;
        t += db * 60000 / (bpm * tempoFactor(perf[i].perfBeat, total));
      }
      if (pauses.has(i)) t += pauses.get(i);
      const pitches = evs.get(perf[i].eventId).pitches;
      const chord = pitches.length > 1;
      for (const p of pitches) {
        const time = t + (chord ? rand() * spread : 0) + (rand() - 0.5) * jitter;
        if (rand() < (o.drop || 0)) continue;
        if (chord && rand() < (o.dropChordTone || 0)) continue;
        let pitch = p;
        if (rand() < (o.wrong || 0)) pitch = p + (rand() < 0.5 ? -1 : 1) * (1 + Math.floor(rand() * 3));
        else if (rand() < (o.octave || 0)) pitch = p + (rand() < 0.5 ? -12 : 12);
        mk(Math.max(0, Math.min(127, pitch)), time, i, si);
      }
      if (rand() < (o.extra || 0)) {
        const base = pitches[Math.floor(rand() * pitches.length)];
        const harm = [12, 19, -12, 7, 5, -5, 3, 24][Math.floor(rand() * 8)];
        const db = i + 1 < to ? perf[i + 1].perfBeat - perf[i].perfBeat : 1;
        mk(Math.max(0, Math.min(127, base + harm)), t + rand() * 0.8 * db * 60000 / bpm, i, si);
      }
    }
  });
  notes.sort((a, b) => a.ev.time - b.ev.time);
  const steady = { undefined: 1, steady: 1, slow: 0.5, fast: 1.6 }[o.tempo];
  return { notes, endTime: t + 1000, trueBpm: steady ? bpm * steady : undefined };
}

/**
 * Run a follower over a simulated performance and collect metrics.
 * "Recovery" = notes at the start of each segment until the follower is first within ±1 measure.
 */
export function evaluate(score, sim, followerOpts = {}, hooks = {}) {
  const f = hooks.follower || new ScoreFollower(score, followerOpts);
  const ord = measureOrdinals(score);
  const perf = score.performance;
  let within = 0, n = 0, trackN = 0, trackWithin = 0, exact = 0;
  let maxLag = 0, maxLead = 0, falseForward = 0, ahead = false;
  let confSum = 0, lostN = 0, maxRecovery = 0;
  let seg = -1, recovering = false, recCount = 0;
  let tempoErrSum = 0, tempoN = 0;
  let clock = sim.notes.length ? sim.notes[0].ev.time - 200 : 0;
  const tickMs = 50;
  for (const note of sim.notes) {
    while (clock + tickMs < note.ev.time) { clock += tickMs; f.tick(clock); if (hooks.onTick) hooks.onTick(f, clock); }
    f.onNote(note.ev);
    const s = f.state;
    if (hooks.onNote) hooks.onNote(f, note);
    if (note.segment !== seg) { seg = note.segment; recovering = true; recCount = 0; ahead = false; }
    // "within one measure": by performed measure, or (same notes on the page) by written measure
    const dPerf = ord[s.perfIndex] - ord[note.truth];
    const dWritten = perf[s.perfIndex].measureIndex - perf[note.truth].measureIndex;
    const sameSpot = Math.abs(dPerf) > 1 && Math.abs(dWritten) <= 1;
    const dOrd = sameSpot ? dWritten : dPerf;
    const ok = Math.abs(dOrd) <= 1;
    n++;
    if (ok) within++;
    if (recovering) {
      if (ok) { recovering = false; if (recCount > maxRecovery) maxRecovery = recCount; } else recCount++;
    }
    if (!recovering) {
      trackN++;
      if (ok) trackWithin++;
      const evOf = (i) => score.events[perf[i].eventId];
      if (Math.abs(s.perfIndex - note.truth) <= 1 || (sameSpot && Math.abs(perf[s.perfIndex].eventId - perf[note.truth].eventId) <= 1)) exact++;
      const lag = sameSpot ? evOf(note.truth).writtenBeat - evOf(s.perfIndex).writtenBeat
        : perf[note.truth].perfBeat - perf[s.perfIndex].perfBeat;
      if (lag > maxLag) maxLag = lag;
      if (-lag > maxLead) maxLead = -lag;
      const isAhead = dOrd > 1;
      if (isAhead && !ahead) falseForward++;
      ahead = isAhead;
      confSum += s.confidence;
      if (s.lost) lostN++;
      if (sim.trueBpm) { tempoErrSum += Math.abs(s.tempoBpm - sim.trueBpm) / sim.trueBpm; tempoN++; }
    }
  }
  if (recovering && recCount > maxRecovery) maxRecovery = recCount;
  for (let k = 0; k < 10; k++) { clock += tickMs; f.tick(clock); }
  return {
    notes: n,
    within1: n ? 100 * within / n : 0,
    trackWithin1: trackN ? 100 * trackWithin / trackN : 0,
    exact: trackN ? 100 * exact / trackN : 0,
    maxLagBeats: maxLag,
    maxLeadBeats: maxLead,
    falseForward,
    recoveryNotes: maxRecovery,
    meanConf: trackN ? confSum / trackN : 0,
    lostPct: trackN ? 100 * lostN / trackN : 0,
    tempoErrPct: tempoN ? 100 * tempoErrSum / tempoN : NaN,
    finalState: f.state,
    follower: f,
  };
}

/** Standard scenarios used by the tests and by tools/eval-follower.mjs. */
export function scenarios(score) {
  const N = score.performance.length;
  const m = (k) => perfIndexOfMeasureOrdinal(score, k);
  const mid = Math.floor(N / 2);
  const totalMeasures = score.performanceMeasures.length;
  const back = Math.min(totalMeasures - 2, 24);
  return [
    { name: 'MIDI exakt', o: { seed: 11 } },
    { name: 'MIDI rubato', o: { seed: 12, tempo: 'rubato' } },
    { name: 'MIDI accelerando 0.6x→1.6x', o: { seed: 13, tempo: 'accel' } },
    { name: 'MIDI halbes Tempo', o: { seed: 14, tempo: 'slow' } },
    { name: 'MIDI 10% falsche Töne', o: { seed: 15, wrong: 0.1 } },
    { name: 'MIDI 10% fehlende Töne', o: { seed: 16, drop: 0.1 } },
    { name: 'MIDI 10% Zusatztöne', o: { seed: 17, extra: 0.1 } },
    { name: 'MIDI falsch+fehlend+extra+rubato', o: { seed: 18, wrong: 0.1, drop: 0.1, extra: 0.1, tempo: 'rubato' } },
    { name: 'Audio-artig (Oktav, Akkordlücken)', o: { seed: 19, source: 'audio', octave: 0.12, dropChordTone: 0.3, extra: 0.15, drop: 0.05, tempo: 'rubato' } },
    { name: 'Audio-artig, schlecht', o: { seed: 20, source: 'audio', octave: 0.2, dropChordTone: 0.4, extra: 0.3, drop: 0.1, wrong: 0.05, conf: [0.4, 0.7] } },
    { name: 'Pause 5 s in der Mitte', o: { seed: 21, pauses: [{ atPerfIndex: mid, ms: 5000 }] } },
    { name: 'Start in Takt 17', o: { seed: 22, segments: [[m(16), N]] } },
    { name: 'Start in Takt 25, 10% Fehler', o: { seed: 23, wrong: 0.1, drop: 0.05, segments: [[m(24), N]] } },
    { name: '8 Takte zurück (Üben)', o: { seed: 24, segments: [[0, m(back)], [m(back - 8), N]] } },
    { name: 'Üben: 3× dieselben 4 Takte', o: { seed: 25, segments: [[0, m(12)], [m(8), m(12)], [m(8), m(12)], [m(8), N]] } },
    { name: 'Sprung vorwärts 24 Takte', o: { seed: 26, segments: [[0, m(6)], [m(30), N]] } },
    { name: 'Audio-artig, Start Takt 17', o: { seed: 27, source: 'audio', octave: 0.12, dropChordTone: 0.3, extra: 0.15, segments: [[m(16), N]] } },
  ];
}
