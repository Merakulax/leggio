/**
 * Leggio – Was Claude zu einem Takt gezielt gefragt wird. Ganze Takte neu lesen lassen geht am ehesten dort schief,
 * wo man zweimal hinsehen muss: Haltebögen über den Taktstrich und kleine Vorzeichen. Danach fragt Leggio einzeln und
 * sagt dazu, was das lokale Netz für Vorzeichen im Druck sieht. Texte auf Englisch, sie gehen an Claude.
 * Läuft ohne DOM (Node und Browser).
 */

import { readAccidental } from './accnet.js';
import { onsets, quarters } from './correct.js';
import { accidentalPatch } from './inkcheck.js';

const SURE = 0.6; // am Arabesque-Scan nachgesehen: ab hier stimmte jedes gelesene Zeichen der geprüften Takte, schwächere oft nicht
const SIGN = [null, 'sharp', 'natural', 'flat']; // Reihenfolge der Ausgaben von readAccidental
const MOST = 6; // mehr Fragen lenken vom Takt ab

const tones = (reading) => (reading?.staves || []).flatMap((s) => s.voices.flatMap((v) => {
  const on = onsets(v);
  return v.flatMap((n, k) => (n.pitch === 'rest' || n.grace ? [] : [{ staff: s.staff, pitch: n.pitch, on: on[k], end: on[k] + quarters(n), tie: n.tie }]));
}));
const first = (reading) => tones(reading).filter((t) => t.on < 1e-3);
/** Töne, die bis zum Ende ihrer Zeile klingen. Gemessen an der Zeile, nicht am Takt: Der ist oft falsch lang gelesen. */
function last(reading) {
  const ends = new Map((reading?.staves || []).map((s) => [s.staff, Math.max(0, ...s.voices.map((v) => v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0)))]));
  return tones(reading).filter((t) => t.end > ends.get(t.staff) - 1e-3);
}

/** Gleicher Ton vor und nach einem Taktstrich: gehalten oder neu angeschlagen? */
function across(from, to, ask) {
  const seen = new Set();
  return last(from).flatMap((a) => first(to).filter((b) => b.staff === a.staff && b.pitch === a.pitch && !seen.has(`${a.staff}${a.pitch}`)).map((b) => {
    seen.add(`${a.staff}${a.pitch}`);
    return ask(b, /start|both/.test(a.tie || '') || /stop|both/.test(b.tie || ''));
  }));
}

/**
 * @param {{prev?:object, current:object, next?:object}} o  Lesungen des Takts und seiner Nachbarn
 * @returns {string[]}
 */
export function questionsFor({ prev, current, next }) {
  const now = (tied) => (tied ? 'The transcription has a tie there.' : 'The transcription has no tie there.');
  return [
    ...across(prev, current, (t, tied) => `Staff ${t.staff}: ${t.pitch} ends the previous measure and also starts this one. Does a tie (a short curve from notehead to notehead of this same pitch, not a slur over several notes) cross the left barline here? ${now(tied)}`),
    ...across(current, next, (t, tied) => `Staff ${t.staff}: ${t.pitch} ends this measure and also starts the next one. Does a tie cross the right barline here? ${now(tied)}`),
  ].slice(0, MOST);
}

/**
 * Vorzeichen, die das lokale Netz im Druck deutlich liest.
 * @param {{pm:object, img:{data:Uint8Array,width:number,height:number}}} o  gelegter Takt und Graubild der Seite
 * @returns {string[]}
 */
export function signsSeen({ pm, img }) {
  if (!pm?.box || !img) return [];
  return pm.notes.filter((n) => !n.rest && !n.grace && n.check === 'ok' && n.note?.step).sort((a, b) => a.staff - b.staff || a.x - b.x).flatMap((n) => {
    const odds = readAccidental(accidentalPatch(img, pm.staves[n.staff], n.x, n.y, pm.notes.filter((o) => o !== n && !o.rest)));
    const top = odds.indexOf(Math.max(...odds));
    return top && odds[top] >= SURE ? [`staff ${n.staff + 1}, beat ${1 + Math.round(n.note.onset * 100) / 100}, head on ${n.note.step}${n.note.octave}: ${SIGN[top]}`] : [];
  });
}
