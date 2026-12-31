/**
 * @file simulator.js – Partitur-Simulator und Offline-Klaviersynthese.
 *
 * `ScoreSimulator` spielt ein Score-Modell (siehe docs/ARCHITECTURE.md: `performance` mit
 * `perfBeat`, `events` mit `pitches`) in Echtzeit als NoteEvents auf einen NoteBus – mit
 * Tempo, Tempodrift/Rubato und typischen Spielfehlern (falsche, fehlende, zusätzliche Töne,
 * gebrochene Akkorde). Im Modus `mode: 'audio'` imitiert er zusätzlich die Schwächen der
 * Audioerkennung (niedrigere confidence, Oktavfehler, verlorene Akkordtöne, Zeitjitter).
 *
 * `generate()` liefert dieselbe Folge deterministisch (seed) als Array – ideal für Tests ohne
 * Echtzeit. `synthesizeNotes()` / `synthesizeScoreAudio()` erzeugen offline ein klavierähnliches
 * Signal (Teiltöne mit Inharmonizität, exponentielles Abklingen, Hammergeräusch, optional
 * Raumrauschen und Hall), um den AudioNoteDetector zu testen. `playThroughSpeakers()` spielt
 * das im Browser über ein AudioContext ab.
 *
 * Keine DOM-Abhängigkeiten (außer optional AudioContext in playThroughSpeakers).
 */

import { pulseOf } from '../score/backing.js';
import { NEUTRAL, dynamicsOf } from '../score/dynamics.js';
import { expressionOf } from '../score/expression.js';
import { normalizeSwing, swingWarp } from '../score/swing.js';
import { tempoWarp } from '../score/tempomap.js';
import { normalizeVoices, voicing } from '../score/voices.js';

/** Deterministischer Zufall (mulberry32). */
export function makeRng(seed = 1) {
  let a = seed >>> 0 || 1;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rnd.normal = () => {
    const u = Math.max(1e-12, rnd()), v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return rnd;
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
/** Länge eines Vorschlags */
const GRACE_MS = 90;
/** Abstand der Töne eines gebrochenen Akkords; gemessen, siehe docs/ARCHITECTURE.md */
const ROLL_MS = 65;
/** Ein Ton eines Trillers, und so lange höchstens dauern Doppelschlag und Pralltriller zusammen */
const TRILL_MS = 75;
/** Streuung im Akkord; gemessen: die Hälfte aller Akkorde liegt binnen 14 ms */
const FINGER_MS = 8;
/** Anteil der Länge, den ein Ton der Begleitung klingt */
const BACKING_LEGATO = 0.95;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/**
 * Töne einer Verzierung, der Hauptton zuerst; `step` ist die Dauer jedes Tons außer dem letzten. null: keine, oder der Ton ist zu kurz dafür
 * @param {{kind:'trill'|'turn'|'mordent'|'short', up:number, down:number}|null} [o]  score/musicxml.js
 */
function ornament(o, pitch, ms) {
  if (!o) return null;
  const { up, down } = o, n = o.kind === 'trill' ? 2 * Math.floor((ms / TRILL_MS - 1) / 2) + 1 : 0;
  const notes = { trill: Array.from({ length: Math.max(0, n) }, (_, k) => (k % 2 ? up : pitch)), turn: [pitch, up, pitch, down, pitch], mordent: [pitch, down, pitch], short: [pitch, up, pitch] }[o.kind];
  if (notes.length < 3 || ms < notes.length * TRILL_MS * 0.6) return null;
  return Object.assign(notes, { step: o.kind === 'trill' ? ms / n : Math.min(TRILL_MS, ms / notes.length) });
}

/**
 * @typedef {Object} SimOptions
 * @property {number} [tempoBpm]        Standard: score.tempoBpm || 100
 * @property {{style?:string, ratio?:number}} [swing]  Spielweise statt der gedruckten, siehe score/swing.js
 * @property {boolean} [flat=false]     p, f, Akzente, Staccato und Pedal der Partitur auslassen
 * @property {boolean} [lively=false]   Oberstimme hervorheben, Töne nicht maschinengenau anschlagen (score/expression.js)
 * @property {Object[]|null} [backing]  Begleitung aus den Akkordnamen (score/backing.js); geht nur an onBacking, nie an den bus
 * @property {(ev:Object)=>void} [onBacking]
 * @property {boolean} [count=false]    Zählzeiten als { type: 'click', strong }, ebenfalls nur an onBacking
 * @property {boolean} [ownVelocity=false]  Anschlagstärken aus der MusicXML (events[].vels) statt Lautstärkezeichen und lebendig
 * @property {{mute?:string[], front?:string[], level?:object}|null} [voices]  Stimmen stumm, lauter oder leiser (score/voices.js). Stumme Töne
 *                                      kommen mit `mute: true`: Der Follower braucht sie für die Stelle, nur der Klang lässt sie aus
 * @property {boolean} [steady=false]   Tempowechsel und Fermaten der Partitur auslassen
 * @property {number} [tempoDrift=0]    relative Zufallsdrift des Tempos pro Schlag (z.B. 0.02)
 * @property {number} [rubato=0]        Amplitude einer langsamen Tempowelle (z.B. 0.15 = ±15 %)
 * @property {number} [rubatoPeriodBeats=8]
 * @property {number} [wrongNoteRate=0] Anteil Töne, die um 1–2 Halbtöne verfehlt werden
 * @property {number} [dropRate=0]      Anteil ausgelassener Töne
 * @property {number} [extraNoteRate=0] Wahrscheinlichkeit pro Anschlag für einen Zusatzton
 * @property {number} [rhythmErrorRate=0] Anteil Anschläge, die zu früh oder spät kommen, ebenso oft zu kurz oder lang sind (alles Weitere
 *                                      verschiebt sich) und klingend zu kurz oder lang bleiben; ein Viertel so oft stockt es
 * @property {number} [readPauseRate=0] Wahrscheinlichkeit je Takt, 5 bis 25 s anzuhalten (Noten lesen)
 * @property {number} [chordSpreadMs=0] max. Streuung der Akkordtöne (ungenau gegriffen; Wellenlinien der Noten klingen immer gebrochen)
 * @property {number} [timingJitterMs=0]
 * @property {number} [startPerfIndex=0]
 * @property {number} [endPerfIndex]    exklusiv
 * @property {'midi'|'audio'} [mode='midi']  'audio' = Audio-Erkennung imitieren
 * @property {'sim'|'audio'|'midi'} [source='sim']
 * @property {number} [legato=0.9]      klingender Anteil der notierten Länge; bei langen Tönen fehlt höchstens so viel wie bei einem Viertel.
 *                                      Ohne notierte Längen (events[].lens) zählt der Abstand zum nächsten Anschlag
 * @property {number} [velocity=80]
 * @property {number} [seed=1]
 * @property {number} [latencyMs=0]     nur Modus 'audio': zusätzliche Verzögerung
 * @property {()=>number} [now]         Uhr (Standard performance.now)
 * @property {(ev:Object)=>void} [onEvent] zusätzlich zu bus.emit
 * @property {()=>void} [onEnd]
 * @property {()=>void} [onPlan]        neu geplant: `ahead` beginnt von vorn
 */

export class ScoreSimulator {
  /**
   * @param {Object} score  Score-Modell
   * @param {{emit:Function}|null} bus
   * @param {SimOptions} [opts]
   */
  constructor(score, bus, opts = {}) {
    this.score = score;
    this.bus = bus;
    this.opts = { ...opts };
    this.playing = false;
    this._timer = null;
    this._queue = [];
    this._qi = 0;
    this._ai = 0;
    this.now = opts.now || nowMs;
    /** Index im performance-Array des zuletzt gespielten Anschlags (für Tests/Anzeige) */
    this.perfIndex = -1;
  }

  /**
   * Erzeugt die komplette Folge von NoteEvents (sortiert) ab `startTimeMs`.
   * Zusätzliches Feld `perfIndex` (Wahrheit) und bei Fehlern `sim: 'wrong'|'extra'|'octave'`.
   * @param {number} [startTimeMs=0]
   * @returns {Object[]}
   */
  generate(startTimeMs = 0) {
    const o = this.opts;
    const sc = this.score;
    const rnd = makeRng(o.seed ?? 1);
    const perf = sc.performance || [];
    const evById = new Map((sc.events || []).map((e) => [e.id, e]));
    const start = clamp(o.startPerfIndex ?? 0, 0, perf.length);
    const end = clamp(o.endPerfIndex ?? perf.length, start, perf.length);
    const baseBpm = o.tempoBpm || sc.tempoBpm || 100;
    const audio = o.mode === 'audio';
    const source = o.source || 'sim';
    const legato = o.legato ?? 0.9;
    const vel0 = o.velocity ?? 80;
    const touch = o.flat ? null : dynamicsOf(sc);
    const lively = o.lively ? expressionOf(sc) : null, hand = makeRng((o.seed ?? 1) + 7919); // eigene Zufallsfolge: Spielfehler bleiben dieselben
    const voices = voicing(o.voices);
    /** Anschlagstärke von Ton i: Zeichen der Noten, dazu die kleinen Zugaben */
    const strength = (ev, i) => o.ownVelocity && !o.flat && ev.vels?.[i] ? ev.vels[i] : vel0 + (touch ? touch.velocity(ev, i) - NEUTRAL : 0) + (lively ? lively(ev, i) : 0);
    const out = [];
    if (end <= start) return out;

    // Onset-Zeiten der Anschläge (Tempo integriert über Schläge)
    const times = [], stops = []; // stops: Stille nach Anschlag i, in der nichts weiterklingt
    let t = startTimeMs;
    let drift = 1;
    const beat0 = perf[start].perfBeat;
    const warp = o.steady ? null : tempoWarp(sc);
    const swing = swingWarp(sc, o.swing);
    const heard = swing ? (beat) => swing.at(beat) : (beat) => beat;
    const slip = makeRng((o.seed ?? 1) + 15485863), slips = o.rhythmErrorRate || 0; // eigene Zufallsfolge wie oben
    const barLen = new Map(); // Anschläge je Takt
    if (o.readPauseRate) for (const pe of perf) barLen.set(pe.measureIndex, (barLen.get(pe.measureIndex) || 0) + 1);
    const visits = new Map(); // … und wie oft er gespielt wird
    if (o.readPauseRate) for (const m of sc.performanceMeasures || []) visits.set(m.measureIndex, (visits.get(m.measureIndex) || 0) + 1);
    for (let i = start; i < end; i++) {
      times.push(t);
      stops.push(0);
      if (i + 1 < end) {
        const from = heard(perf[i].perfBeat), to = Math.max(from, heard(perf[i + 1].perfBeat));
        const db = to - from;
        if (o.tempoDrift) drift = clamp(drift * Math.exp(rnd.normal() * o.tempoDrift * Math.sqrt(db || 0.25)), 0.6, 1.6);
        const phase = ((perf[i].perfBeat - beat0) / (o.rubatoPeriodBeats || 8)) * 2 * Math.PI;
        const rub = 1 + (o.rubato || 0) * Math.sin(phase);
        const bpm = baseBpm * drift * rub;
        let gap = ((warp ? warp.at(to) - warp.at(from) : db) * 60000) / bpm, stop = 0;
        if (slips && slip() < slips) gap *= slip() < 0.5 ? 0.35 + 0.45 * slip() : 1.25 + 1.25 * slip();
        if (slips && slip() < slips / 4) stop = 400 + 1400 * slip();
        const m = perf[i].measureIndex;
        if (o.readPauseRate && slip() < (o.readPauseRate * (visits.get(m) || 1)) / barLen.get(m)) stop = 5000 * 5 ** slip();
        stops[i - start] = stop;
        t += gap + stop;
      }
    }
    // Einzelne Anschläge zu früh oder zu spät, ohne den Nachbarn zu erreichen; das Übrige bleibt
    const strays = times.map((at, k) => (slips && k && k + 1 < times.length && slip() < slips
      ? (slip() - 0.5) * 0.7 * Math.min(at - times[k - 1] - stops[k - 1], times[k + 1] - at - stops[k]) : 0));
    strays.forEach((d, k) => { times[k] += d; });
    // Der letzte Anschlag klingt einen Schlag, mit Tempowechseln und Fermaten bis zum Taktende
    const lastBeat = perf[end - 1].perfBeat;
    const lastGap = (60000 / baseBpm) * (warp ? Math.max(1, warp.barEnd(lastBeat) - warp.at(heard(lastBeat))) : 1);

    /** Zeit zu einem Schlag der Spielfolge, zwischen zwei Anschlägen gleichmäßig verteilt */
    const timeAt = (beat, from) => {
      let j = from;
      while (j + 1 < end && perf[j + 1].perfBeat <= beat) j++;
      const at = heard(perf[j].perfBeat), over = Math.max(0, heard(beat) - at), gap = j + 1 < end ? heard(perf[j + 1].perfBeat) - at : 0;
      if (j + 1 < end) return times[j - start] + (gap > 0 ? ((times[j + 1 - start] - times[j - start] - stops[j - start]) * over) / gap : 0);
      return times[j - start] + (warp ? Math.min(lastGap, (60000 / baseBpm) * (warp.at(heard(beat)) - warp.at(at))) : (60000 / baseBpm) * over);
    };

    for (let i = start; i < end; i++) {
      const pe = perf[i];
      const ev = evById.get(pe.eventId);
      if (!ev || !ev.pitches || !ev.pitches.length) continue;
      const on = times[i - start];
      const nextT = i + 1 < end ? times[i + 1 - start] : on + lastGap;
      const nextDur = Math.max(40, (nextT - on - stops[i - start]) * legato);
      const hold = slips && slip() < slips ? (slip() < 0.5 ? 0.3 + 0.4 * slip() : 1.3 + 0.7 * slip()) : 1; // zu kurz oder zu lang gehalten
      /** Gehaltene Töne klingen unter den anderen Stimmen weiter */
      const durOf = (p) => {
        const at = ev.pitches.indexOf(p), len = voices ? voices.tone(ev, at).len : ev.lens?.[at];
        if (!(len > 0)) return nextDur;
        const share = touch ? touch.share(ev, at) : 1, sounding = len * share, held = touch ? touch.held(ev, at, sounding) : len;
        const full = timeAt(pe.perfBeat + held - (stops[i - start] ? 1e-6 : 0), i) - on; // vor einer Pause, nicht erst danach, loslassen
        if (share < 1 || held > sounding) return Math.max(40, full);
        if (touch?.joined(ev, at)) return Math.max(40, full);
        return Math.max(40, full - (1 - legato) * Math.min(full, 60000 / baseBpm));
      };
      // Vorschläge kurz vor dem Schlag, höchstens über die halbe Zeit seit dem letzten Anschlag
      const graces = audio ? [] : ev.graces || [], room = i > start ? (on - times[i - 1 - start]) / 2 : Infinity;
      // Gebrochene Akkorde beginnen vor dem Schlag, ihr letzter Ton trifft ihn; Vorschläge kommen noch davor
      const rolls = ev.rolls || [], rolling = Math.max(0, ...rolls.map((r) => r.pitches.length - 1)) * ROLL_MS;
      const squeeze = Math.min(1, room / (rolling + graces.length * GRACE_MS || 1)), step = GRACE_MS * squeeze, first = on - rolling * squeeze;
      const early = new Map(rolls.flatMap((r) => r.pitches.map((p, k) => [p, (r.pitches.length - 1 - k) * ROLL_MS * squeeze])));
      graces.forEach((chord, g) => {
        const time = first - step * (graces.length - g), part = voices?.grace(ev, g), mute = part?.mute && { mute: true };
        for (const pitch of chord) {
          out.push({ type: 'on', pitch, velocity: clamp(Math.round(0.85 * strength(ev, ev.pitches.length - 1) * (part?.gain ?? 1)), 1, 127), time, source, confidence: 1, sim: 'grace', ...mute });
          out.push({ type: 'off', pitch, velocity: 0, time: time + step, source, confidence: 1, ...mute });
        }
      });
      const sorted = [...ev.pitches].sort((a, b) => a - b);
      const spreadDir = rnd() < 0.8 ? 1 : -1;
      sorted.forEach((p0, j) => {
        const dur = Math.max(40, durOf(p0) * hold);
        if (o.dropRate && rnd() < o.dropRate) return;
        // Audio: Akkordtöne (nicht der oberste) gehen leichter verloren
        if (audio && sorted.length > 1 && j < sorted.length - 1 && rnd() < 0.2) return;
        let p = p0, tag;
        if (o.wrongNoteRate && rnd() < o.wrongNoteRate) {
          p = p0 + (rnd() < 0.5 ? -1 : 1) * (rnd() < 0.7 ? 1 : 2);
          tag = 'wrong';
        }
        if (audio && rnd() < 0.06) { p = p + (rnd() < 0.7 ? 12 : -12); tag = 'octave'; }
        p = clamp(p, 0, 127);
        const lead = early.get(p0) || 0;
        let time = on - lead;
        if (o.chordSpreadMs && sorted.length > 1 && !early.has(p0)) {
          const k = spreadDir > 0 ? j : sorted.length - 1 - j;
          time += (k / (sorted.length - 1)) * o.chordSpreadMs * (0.6 + 0.4 * rnd());
        }
        // Finger treffen einen Akkord nie ganz gleichzeitig; bei schnellen Noten weniger
        if (lively) time += clamp(hand.normal() * FINGER_MS, -1.5 * FINGER_MS, 1.5 * FINGER_MS) * Math.min(1, room / 100);
        if (o.timingJitterMs) time += rnd.normal() * o.timingJitterMs;
        if (audio) time += (o.latencyMs || 0) + rnd.normal() * 12;
        const part = voices?.tone(ev, ev.pitches.indexOf(p0)), mute = part?.mute && { mute: true };
        const velocity = clamp(Math.round(strength(ev, ev.pitches.indexOf(p0)) * (part?.gain ?? 1)), 1, 127);
        rnd.normal(); // die Zufallsfolge bleibt, wie sie war: gleiche Fehler bei gleichem Startwert
        const confidence = audio ? Math.round((0.35 + 0.55 * rnd()) * 100) / 100 : 1;
        const e = { type: 'on', pitch: p, velocity, time, source, confidence, perfIndex: i, ...mute };
        if (tag) e.sim = tag;
        out.push(e);
        // Verzierungen: Der Hauptton zählt als Anschlag, was danach kommt, ist nur zu hören wie ein Vorschlag
        const turns = audio || tag || p !== p0 ? null : ornament(ev.ornaments?.[ev.pitches.indexOf(p0)], p, dur);
        if (turns) turns.forEach((q, k) => {
          const from = time + k * turns.step, to = k === turns.length - 1 ? Math.max(from + turns.step, time + lead + dur) : from + turns.step;
          if (k) out.push({ type: 'on', pitch: q, velocity: clamp(velocity - 8, 1, 127), time: from, source, confidence: 1, sim: 'grace', ...mute });
          out.push({ type: 'off', pitch: q, velocity: 0, time: to, source, confidence: 1, ...(!k && { perfIndex: i }), ...mute });
        });
        else out.push({ type: 'off', pitch: p, velocity: 0, time: time + lead + dur, source, confidence: 1, perfIndex: i, ...mute });
        // Audio: gelegentlich Oberton als Geisterton
        if (audio && rnd() < 0.05) {
          const g = p + (rnd() < 0.6 ? 12 : 19);
          if (g <= 127) {
            out.push({ type: 'on', pitch: g, velocity: 30, time: time + 5, source, confidence: 0.25, perfIndex: i, sim: 'extra' });
            out.push({ type: 'off', pitch: g, velocity: 0, time: time + dur * 0.5, source, confidence: 1, perfIndex: i });
          }
        }
      });
      if (o.extraNoteRate && rnd() < o.extraNoteRate) {
        const ref = sorted[Math.floor(rnd() * sorted.length)];
        const p = clamp(ref + (Math.round(rnd.normal() * 5) || 3), 21, 108);
        const time = on + rnd() * Math.min(150, nextT - on);
        out.push({ type: 'on', pitch: p, velocity: 50, time, source, confidence: audio ? 0.4 : 1, perfIndex: i, sim: 'extra' });
        out.push({ type: 'off', pitch: p, velocity: 0, time: time + nextDur * 0.5, source, confidence: 1, perfIndex: i });
      }
    }
    // Eine Taste kann nur einmal unten sein: Wird ein klingender Ton neu angeschlagen, endet er dort. Stummes beendet nichts
    const down = new Map();
    const strikes = out.flatMap((e, i) => (e.type === 'on' ? [{ on: e, off: out[i + 1] }] : [])).sort((a, b) => a.on.time - b.on.time);
    for (const s of strikes) {
      const key = s.on.mute ? -s.on.pitch : s.on.pitch, last = down.get(key);
      if (last && last.time > s.on.time) last.time = s.on.time;
      down.set(key, s.off);
    }
    const span = { from: beat0, to: end < perf.length ? perf[end].perfBeat : sc.totalPerfBeats ?? Infinity, timeAt: (beat) => timeAt(beat, start) };
    if (o.backing?.length) out.push(...this._backing(strikes, { ...span, touch, vel0, lively }));
    if (o.count) out.push(...this._count(span));
    // Note-offs vor gleichzeitigem Neuanschlag desselben Tons
    out.sort((a, b) => a.time - b.time || (a.type === 'off' ? -1 : 1) - (b.type === 'off' ? -1 : 1));
    return out;
  }

  /**
   * Begleitung zu den schon geplanten Tönen, mit `backing: true` markiert. Beginnt das Spiel mitten in einem Akkord, klingt
   * er gleich mit. Töne, die die Melodie gerade hält, fehlen; schlägt sie einen an, gibt die Begleitung ihn frei.
   */
  _backing(strikes, { from, to, timeAt, touch, vel0, lively }) {
    const out = [], hand = makeRng((this.opts.seed ?? 1) + 104729), source = this.opts.source || 'sim';
    const close = Math.max(...strikes.map((s) => s.off.time)); // auch stumme: Die Begleitung geht weiter, wenn die Melodie schweigt
    const tune = new Map();
    for (const s of strikes) if (!s.on.mute) tune.set(s.on.pitch, [...(tune.get(s.on.pitch) || []), s]);
    const sounding = new Map(); // Ton → sein letztes Ende
    for (const b of this.opts.backing) {
      if (b.beat >= to - 1e-6 || b.end <= from + 1e-6) continue;
      const on = timeAt(Math.max(b.beat, from)), off = Math.min(close, on + (timeAt(Math.min(b.end, to)) - on) * BACKING_LEGATO);
      const level = vel0 + (touch ? touch.velocity({ writtenBeat: b.written }, 0) - NEUTRAL : 0);
      for (const pitch of b.pitches) {
        const time = on + (lively ? clamp(hand.normal() * FINGER_MS, 0, 1.5 * FINGER_MS) : 0), mine = tune.get(pitch) || [];
        if (mine.some((s) => s.on.time < time + 30 && s.off.time > time)) continue;
        const stop = Math.min(off, ...mine.filter((s) => s.on.time > time).map((s) => s.on.time));
        if (stop - time < 40) continue;
        const last = sounding.get(pitch);
        if (last && last.time > time) last.time = time;
        const end = { type: 'off', pitch, velocity: 0, time: stop, source, confidence: 1, backing: true };
        out.push({ type: 'on', pitch, velocity: clamp(Math.round(level), 1, 127), time, source, confidence: 1, backing: true }, end);
        sounding.set(pitch, end);
      }
    }
    return out;
  }

  /** Ein Klick je Zählzeit, der erste im Takt betont */
  _count({ from, to, timeAt }) {
    return (this.score.performanceMeasures || []).flatMap(({ measureIndex, perfBeat }) => {
      const m = this.score.measures[measureIndex], pulse = pulseOf(m.timeSig), out = [];
      for (let b = 0; b < m.beats - 1e-6; b += pulse) {
        const beat = perfBeat + b;
        if (beat > from - 1e-6 && beat < to - 1e-6) out.push({ type: 'click', strong: b === 0, time: timeAt(beat), backing: true });
      }
      return out;
    });
  }

  /** Echtzeit-Wiedergabe starten (performance.now-Uhr), erster Ton nach `waitMs`. */
  start(waitMs = 50) {
    this.stop();
    const t0 = this.now() + waitMs;
    this._queue = this.generate(t0);
    // Beginnt das Stück mit einem gebrochenen Akkord oder Vorschlag, liegt dessen erster Ton vor dem Schlag
    const late = t0 - (this._queue[0]?.time ?? t0);
    if (late > 0) for (const e of this._queue) e.time += late;
    this._qi = this._ai = 0;
    this.playing = true;
    this.opts.onPlan?.();
    this._tick();
    return this;
  }

  /** Was bis `until` zu spielen ist und hier noch nicht abgeholt wurde, für eine Ausgabe, die im Voraus planen muss. */
  ahead(until) {
    const from = this._ai;
    while (this.playing && this._ai < this._queue.length && this._queue[this._ai].time < until) this._ai++;
    return this._queue.slice(from, this._ai);
  }

  /** `ahead` erst ab jetzt */
  skipAhead() { this._ai = this._qi; }

  /** Tempo oder Spielweise ändern; laufende Wiedergabe setzt am nächsten Anschlag fort. */
  setTempo(bpm, steady = this.opts.steady, swing = this.opts.swing) {
    const old = this.opts.tempoBpm || this.score.tempoBpm || 100;
    const same = JSON.stringify(normalizeSwing(swing)) === JSON.stringify(normalizeSwing(this.opts.swing));
    if (bpm === old && !!steady === !!this.opts.steady && same) return;
    this._replan({ tempoBpm: bpm, steady, swing: swing && { ...swing } }, old / bpm);
  }

  /** Begleitung wechseln oder weglassen (null), auch mitten im Spiel. */
  setBacking(backing) { this._replan({ backing }, 1); }

  /** Stimmen stumm schalten oder hervorheben, auch mitten im Spiel. */
  setVoices(voices) {
    if (JSON.stringify(normalizeVoices(voices)) !== JSON.stringify(normalizeVoices(this.opts.voices))) this._replan({ voices }, 1);
  }

  /** Zählzeit an oder aus, auch mitten im Spiel. */
  setCount(count) { this._replan({ count }, 1); }

  /** Zeichen der Noten auslassen (`flat`) oder lebendig spielen (`lively`), auch mitten im Spiel. */
  setStyle({ flat = this.opts.flat, lively = this.opts.lively }) {
    if (!!flat !== !!this.opts.flat || !!lively !== !!this.opts.lively) this._replan({ flat, lively }, 1);
  }

  /** Fehler ändern (wrongNoteRate, dropRate, extraNoteRate, rhythmErrorRate, readPauseRate), auch mitten im Spiel. */
  setMistakes(rates) { this._replan(rates, 1, rates.readPauseRate ? Infinity : 3000); } // eine laufende Lesepause endet mit dem Ausschalten

  /** Rest neu planen; der Weg bis zum nächsten Anschlag wird mit `stretch` gestreckt. */
  _replan(opts, stretch, longest = Infinity) {
    Object.assign(this.opts, opts);
    if (!this.playing) return;
    // Was schon klingt, wird nicht noch einmal angeschlagen
    const last = this._queue.findLast((e, i) => i < this._qi && e.type === 'on' && !e.backing)?.perfIndex ?? -1;
    const next = this._queue.find((e, i) => i >= this._qi && e.type === 'on' && e.perfIndex > last);
    if (!next) return; // der letzte Anschlag klingt nur noch aus
    const first = this._queue.find((e, i) => i >= this._qi && e.type === 'on' && (e === next || e.sim === 'grace'));
    this.opts.startPerfIndex = next.perfIndex;
    this.start(Math.max(50, Math.min(longest, (first.time - this.now()) * stretch)));
  }

  /** Laufende Wiedergabe an einer anderen Stelle fortsetzen. */
  jumpTo(perfIndex) {
    this.opts.startPerfIndex = perfIndex;
    if (this.playing) this.start();
  }

  stop() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    if (this.playing) {
      // hängende Töne beenden
      const t = this.now();
      const open = new Map();
      for (let i = 0; i < this._qi; i++) {
        const e = this._queue[i];
        if (e.type === 'click') continue;
        const key = e.backing ? -e.pitch : e.pitch; // Töne der Begleitung getrennt zählen
        open.set(key, (open.get(key) || 0) + (e.type === 'on' ? 1 : -1));
      }
      for (const [p, n] of open) if (n > 0) this._send({ type: 'off', pitch: Math.abs(p), velocity: 0, time: t, source: this.opts.source || 'sim', confidence: 1, ...(p < 0 && { backing: true }) });
    }
    this.playing = false;
  }

  _send(e) {
    if (e.backing) { this.opts.onBacking?.(e); return; }
    if (e.type === 'on' && e.perfIndex !== undefined) this.perfIndex = e.perfIndex;
    if (this.bus && this.bus.emit) this.bus.emit(e);
    if (this.opts.onEvent) this.opts.onEvent(e);
  }

  _tick() {
    if (!this.playing) return;
    const now = this.now();
    const q = this._queue;
    while (this._qi < q.length && q[this._qi].time <= now + 2) this._send(q[this._qi++]);
    if (this._qi >= q.length) {
      this.playing = false;
      if (this.opts.onEnd) this.opts.onEnd();
      return;
    }
    const wait = clamp(q[this._qi].time - now, 1, 20);
    this._timer = setTimeout(() => this._tick(), wait);
  }
}

// ------------------------------------------------------------------ Synthese

/** Schroeder-Hall (4 Kammfilter + 2 Allpässe), in-place gemischt. */
function schroederReverb(x, sr, wet, rt60) {
  if (!wet) return;
  const combs = [1557, 1617, 1491, 1422].map((d) => Math.round((d * sr) / 44100));
  const aps = [225, 556].map((d) => Math.round((d * sr) / 44100));
  const y = new Float32Array(x.length);
  for (const d of combs) {
    const g = Math.pow(10, (-3 * d) / (rt60 * sr));
    const buf = new Float32Array(d);
    let idx = 0, lp = 0;
    for (let i = 0; i < x.length; i++) {
      const out = buf[idx];
      lp = out * 0.7 + lp * 0.3; // Dämpfung hoher Frequenzen
      buf[idx] = x[i] + lp * g;
      y[i] += out * 0.25;
      idx = idx + 1 === d ? 0 : idx + 1;
    }
  }
  for (const d of aps) {
    const buf = new Float32Array(d);
    let idx = 0;
    const g = 0.5;
    for (let i = 0; i < y.length; i++) {
      const bo = buf[idx];
      const inp = y[i];
      const out = -g * inp + bo;
      buf[idx] = inp + g * out;
      y[i] = out;
      idx = idx + 1 === d ? 0 : idx + 1;
    }
  }
  for (let i = 0; i < x.length; i++) x[i] = x[i] * (1 - wet * 0.5) + y[i] * wet;
}

/**
 * Offline-Synthese einer Notenliste mit klavierähnlichem Klang.
 * @param {{pitch:number,start:number,dur?:number,vel?:number}[]} notes  start/dur in Sekunden
 * @param {Object} [opts]
 * @param {number} [opts.sampleRate=44100]
 * @param {number} [opts.noiseDb=-70]   Raumrauschen dBFS (RMS), -Infinity = aus
 * @param {number} [opts.reverb=0]      Hall-Anteil 0..1
 * @param {number} [opts.rt60=1.2]
 * @param {number} [opts.tail=1]        Sekunden Nachlauf
 * @param {number} [opts.lead=0]        Sekunden Stille/Rauschen vor allem
 * @param {number} [opts.seed=7]
 * @param {boolean} [opts.pedal=false]  Töne klingen bis zum natürlichen Ende
 * @param {number} [opts.gain=1]
 * @returns {Float32Array}
 */
export function synthesizeNotes(notes, opts = {}) {
  const sr = opts.sampleRate || 44100;
  const rnd = makeRng(opts.seed ?? 7);
  const lead = opts.lead || 0;
  let endT = 0;
  for (const n of notes) endT = Math.max(endT, n.start + (n.dur ?? 1));
  const len = Math.ceil((lead + endT + (opts.tail ?? 1)) * sr);
  const out = new Float32Array(len);
  const gainAll = opts.gain ?? 1;

  for (const n of notes) {
    const p = n.pitch;
    const f0 = 440 * Math.pow(2, (p - 69) / 12);
    const vel = (n.vel ?? 80) / 127;
    const A = 0.12 * Math.pow(vel, 1.6) * gainAll;
    const B = 3e-4 * Math.pow(2, (p - 60) / 14);
    const tau0 = 3.5 * Math.pow(2, -(p - 21) / 22); // Sekunden
    const dur = n.dur ?? 1;
    const relTau = opts.pedal ? tau0 : 0.06 + 0.1 * Math.pow(2, -(p - 21) / 24);
    const s0 = Math.round((lead + n.start) * sr);
    const noteLen = Math.min(len - s0, Math.round((dur + 6 * relTau) * sr), Math.round(10 * tau0 * sr));
    if (noteLen <= 0) continue;
    const offS = Math.round(dur * sr);
    const nyq = sr / 2;
    const maxH = Math.min(30, Math.floor((Math.min(nyq * 0.95, 10000)) / f0));
    const bright = 0.8 + 0.6 * vel;
    for (let h = 1; h <= maxH; h++) {
      const fh = h * f0 * Math.sqrt(1 + B * h * h);
      if (fh >= nyq * 0.95) break;
      let a = Math.pow(h, -1.25 / bright) * Math.exp(-(fh / 6000) * 0.8);
      // schwacher Grundton im Bass
      if (h === 1 && p < 45) a *= 0.25 + 0.75 * clamp((p - 21) / 24, 0, 1);
      if (h === 2 && p < 33) a *= 0.6;
      a *= Math.pow(10, (rnd.normal() * 3) / 20); // ±3 dB Streuung
      // Hammer-Anschlagposition (~1/8): jeder 8. Teilton schwach
      if (h % 8 === 0) a *= 0.2;
      const tauFast = (tau0 * 0.25) / (1 + 0.25 * (h - 1));
      const tauSlow = tau0 / (1 + 0.12 * (h - 1));
      const dFast = Math.exp(-1 / (tauFast * sr)), dSlow = Math.exp(-1 / (tauSlow * sr));
      const dRel = Math.exp(-1 / (relTau / (1 + 0.1 * (h - 1)) * sr));
      // Oszillator per Rotation
      const w = (2 * Math.PI * fh) / sr;
      const cw = Math.cos(w), sw = Math.sin(w);
      let re = Math.cos(rnd() * 2 * Math.PI), im = Math.sin(rnd() * 2 * Math.PI);
      let eF = 0.6, eS = 0.4, rel = 1;
      const att = Math.max(8, Math.round(sr * 0.002));
      for (let i = 0; i < noteLen; i++) {
        const nr = re * cw - im * sw;
        im = re * sw + im * cw;
        re = nr;
        eF *= dFast; eS *= dSlow;
        if (i >= offS) rel *= dRel;
        const env = (eF + eS) * rel * (i < att ? i / att : 1);
        out[s0 + i] += A * a * env * im;
      }
    }
    // Hammergeräusch: kurzer, tiefpassgefilterter Rauschimpuls
    const hn = Math.round(sr * 0.025);
    let lp = 0;
    const cut = clamp((f0 * 4) / sr, 0.02, 0.6);
    for (let i = 0; i < hn && s0 + i < len; i++) {
      lp += cut * ((rnd() * 2 - 1) - lp);
      out[s0 + i] += A * 0.6 * lp * Math.exp(-i / (sr * 0.005));
    }
  }

  schroederReverb(out, sr, opts.reverb || 0, opts.rt60 || 1.2);

  const nDb = opts.noiseDb ?? -70;
  if (Number.isFinite(nDb)) {
    const g = Math.pow(10, nDb / 20);
    let pink = 0;
    for (let i = 0; i < len; i++) {
      const wn = rnd.normal();
      pink = pink * 0.97 + wn * 0.243; // brummiges Raumrauschen
      out[i] += g * (0.5 * wn + 0.85 * pink);
    }
  }
  for (let i = 0; i < len; i++) out[i] = out[i] > 1 ? 1 : out[i] < -1 ? -1 : out[i];
  return out;
}

/**
 * Synthetisiert die Aufführung einer Partitur.
 * Rückgabe: Float32Array mit zusätzlicher Eigenschaft `notes` (Wahrheit: pitch, timeMs).
 * @param {Object} score
 * @param {SimOptions & Parameters<typeof synthesizeNotes>[1]} [opts]
 * @returns {Float32Array & {notes:{pitch:number,timeMs:number,perfIndex:number}[]}}
 */
export function synthesizeScoreAudio(score, opts = {}) {
  const sim = new ScoreSimulator(score, null, { ...opts, mode: 'midi' });
  const evs = sim.generate(0);
  const onIdx = new Map();
  const notes = [];
  for (const e of evs) {
    if (e.type === 'on') {
      const n = { pitch: e.pitch, start: e.time / 1000, dur: 0.5, vel: e.velocity, perfIndex: e.perfIndex };
      notes.push(n);
      onIdx.set(e.pitch, n);
    } else {
      const n = onIdx.get(e.pitch);
      if (n) { n.dur = Math.max(0.05, e.time / 1000 - n.start); onIdx.delete(e.pitch); }
    }
  }
  const audio = synthesizeNotes(notes, opts);
  const lead = opts.lead || 0;
  audio.notes = notes.map((n) => ({ pitch: n.pitch, timeMs: (n.start + lead) * 1000, perfIndex: n.perfIndex }));
  return audio;
}

/**
 * Browser-Hilfe: Partitur synthetisieren und über die Lautsprecher abspielen (z.B. um die
 * Mikrofonkette ohne Klavier zu testen).
 * @param {Object} score
 * @param {AudioContext} audioContext
 * @param {Object} [opts]  wie synthesizeScoreAudio
 * @returns {{stop:()=>void, startedAt:number, notes:Object[], buffer:AudioBuffer}}
 */
export function playThroughSpeakers(score, audioContext, opts = {}) {
  const sr = audioContext.sampleRate;
  const data = synthesizeScoreAudio(score, { noiseDb: -Infinity, ...opts, sampleRate: sr });
  const buffer = audioContext.createBuffer(1, data.length, sr);
  buffer.getChannelData(0).set(data);
  const src = audioContext.createBufferSource();
  src.buffer = buffer;
  src.connect(audioContext.destination);
  const when = audioContext.currentTime + 0.1;
  src.start(when);
  const startedAt = nowMs() + 100;
  return {
    stop() { try { src.stop(); } catch { /* schon beendet */ } src.disconnect(); },
    startedAt,
    notes: data.notes.map((n) => ({ ...n, timeMs: n.timeMs + startedAt })),
    buffer,
  };
}
