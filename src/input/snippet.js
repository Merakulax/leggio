/**
 * Leggio – ein paar Töne ab einer Stelle, zum Nachhören mitten im Üben. Gespielt wie beim Vorspielen (gleiches Tempo, gleiche
 * Stimmen), eine Taktlänge weit. Rein rechnend, auch in Node.
 */
import { ScoreSimulator } from './simulator.js';

/** Länger dauert ein Nachhören nie, auch in langsamen oder langen Takten. */
export const LONGEST_MS = 6000;
const FADE_MS = 300; // so weit darf der letzte Ton über das Ende hinaus klingen

/**
 * @param {object} score
 * @param {number} perfIndex  Anschlag im Ablauf, mit dem es beginnt
 * @param {object} [opts]     wie beim ScoreSimulator; dazu backingVolume, Lautstärke der Begleitung
 * @returns {{notes:{pitch:number, velocity:number, at:number, len:number}[], length:number}}  Sekunden, passend zu synth.js, playNotes
 */
export function snippetOf(score, perfIndex, { backingVolume = 1, ...opts } = {}) {
  const perf = score.performance, first = perf[perfIndex];
  if (!first) return { notes: [], length: 0 };
  const until = first.perfBeat + score.measures[first.measureIndex].beats;
  const end = perf.findIndex((p, i) => i > perfIndex && p.perfBeat > until - 1e-6);
  const all = new ScoreSimulator(score, null, { ...opts, startPerfIndex: perfIndex, endPerfIndex: end < 0 ? undefined : end }).generate(0);
  const down = new Map(), notes = [];
  for (const e of all) {
    if (e.mute || e.type === 'click') continue;
    if (e.type === 'off') { const n = down.get(e.pitch)?.shift(); if (n) n.off = e.time; continue; }
    const n = { pitch: e.pitch, velocity: Math.max(1, e.velocity * (e.backing ? backingVolume : 1)), on: e.time, off: e.time };
    notes.push(n);
    down.set(e.pitch, [...(down.get(e.pitch) || []), n]);
  }
  if (!notes.length) return { notes, length: 0 };
  const t0 = notes[0].on, kept = notes.filter((n) => n.on - t0 < LONGEST_MS); // Vorschläge und Gebrochenes beginnen vor dem Schlag
  const last = Math.min(LONGEST_MS, Math.max(...kept.map((n) => n.off)) - t0);
  return {
    notes: kept.map((n) => ({ pitch: n.pitch, velocity: n.velocity, at: (n.on - t0) / 1000, len: Math.max(40, Math.min(n.off - t0, last + FADE_MS) - (n.on - t0)) / 1000 })),
    length: last / 1000,
  };
}
