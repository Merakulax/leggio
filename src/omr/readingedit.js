/**
 * Leggio – einen Takt von Hand bearbeiten. Arbeitet auf der „Lesung“ (src/score/takt.js), nicht auf
 * der MusicXML: Jede Funktion bekommt eine Lesung und eine Stelle und liefert eine neue Lesung samt
 * neuer Stelle. Geschrieben wird erst am Ende mit applyCorrection (correct.js).
 *
 * Stelle: { staff: 1-basiert, voice: Index, index: Index in der Stimme }. Akkordtöne stehen in der
 * Stimme direkt hinter ihrem Hauptton (chord: true); Notenwerte gelten immer für den ganzen Akkord.
 */

import { onsets, parsePitch, quarters } from './correct.js';
import { shiftStep } from './edit.js';

export const DURATIONS_BY_KEY = { 1: '64th', 2: '32nd', 3: '16th', 4: 'eighth', 5: 'quarter', 6: 'half', 7: 'whole' };
const ACC = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' };
export const pitchName = ({ step, alter = 0, octave }) => `${step}${ACC[alter] ?? ''}${octave}`;
const REST = { pitch: 'rest', duration: 'whole', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' };

const voiceOf = (r, at) => r.staves.find((s) => s.staff === at.staff)?.voices[at.voice];
export const noteAt = (r, at) => (at ? voiceOf(r, at)?.[at.index] || null : null);

/** Anfang und Ende (ausschließlich) des Akkords, zu dem die Stelle gehört. */
function chordRange(v, index) {
  let a = index, b = index + 1;
  while (a > 0 && v[a].chord) a--;
  while (b < v.length && v[b].chord) b++;
  return [a, b];
}

function edit(reading, at, fn) {
  const r = structuredClone(reading), v = voiceOf(r, at);
  if (!v?.[at.index]) return { reading, at };
  const next = fn(v, r);
  return { reading: r, at: next === undefined ? at : next };
}

export const setDuration = (reading, at, duration) => edit(reading, at, (v) => {
  const [a, b] = chordRange(v, at.index);
  for (let i = a; i < b; i++) { v[i].duration = duration; v[i].dots = 0; }
});
export const toggleDot = (reading, at) => edit(reading, at, (v) => {
  const [a, b] = chordRange(v, at.index), dots = v[a].dots ? 0 : 1;
  for (let i = a; i < b; i++) v[i].dots = dots;
});
export const toggleTriplet = (reading, at) => edit(reading, at, (v) => {
  const [a, b] = chordRange(v, at.index), tuplet = v[a].tuplet ? 0 : 3;
  for (let i = a; i < b; i++) v[i].tuplet = tuplet;
});

/** Note (oder ganzer Akkord) ↔ Pause mit gleichem Wert. */
export const toggleRest = (reading, at, pitch) => edit(reading, at, (v) => {
  const [a, b] = chordRange(v, at.index);
  if (v[a].grace) return at;
  if (v[a].pitch === 'rest') v[a] = { ...v[a], pitch };
  else v.splice(a, b - a, { ...v[a], pitch: 'rest', tie: 'none', chord: false });
  return { ...at, index: a };
});

const repitch = (reading, at, fn) => edit(reading, at, (v) => {
  const p = parsePitch(v[at.index].pitch);
  if (!p) return;
  const q = pitchName(fn(p)), [a, b] = chordRange(v, at.index);
  if (v.slice(a, b).some((n, i) => a + i !== at.index && n.pitch === q)) return; // Ton gibt es im Akkord schon
  v[at.index].pitch = q;
});
export const movePitch = (reading, at, steps, fifths = 0) => repitch(reading, at, (p) => shiftStep(p, steps, fifths));
export const alterPitch = (reading, at, by) => repitch(reading, at, (p) => ({ ...p, alter: Math.max(-2, Math.min(2, p.alter + by)) }));

/** Haltebogen zur nächsten Note; steht sie im selben Takt, bekommt sie das Gegenstück. */
export const toggleTie = (reading, at) => edit(reading, at, (v) => {
  const n = v[at.index];
  if (n.pitch === 'rest' || n.grace) return;
  const [, b] = chordRange(v, at.index);
  const on = n.tie === 'start' || n.tie === 'both';
  const [, end] = b < v.length ? chordRange(v, b) : [b, b];
  const next = v.slice(b, end).find((x) => x.pitch === n.pitch);
  const has = (t, k) => t === k || t === 'both';
  const make = (start, stop) => (start && stop ? 'both' : start ? 'start' : stop ? 'stop' : 'none');
  n.tie = make(!on, has(n.tie, 'stop'));
  if (next) next.tie = make(has(next.tie, 'start'), !on);
});

/** Löscht den Ton. Der letzte Inhalt einer Zeile wird zur Taktpause, sonst bliebe beim Schreiben der alte stehen. */
export const removeNote = (reading, at) => edit(reading, at, (v, r) => {
  const [a, b] = chordRange(v, at.index);
  if (b - a > 1 && at.index === a) v[a + 1].chord = false;
  v.splice(at.index, 1);
  const staff = r.staves.find((s) => s.staff === at.staff);
  if (!v.length) {
    staff.voices = staff.voices.filter((x) => x.length);
    if (!staff.voices.length) staff.voices.push([{ ...REST }]);
    return { staff: at.staff, voice: 0, index: 0 };
  }
  return { ...at, index: Math.min(at.index, v.length - 1) };
});

/** Neue Note oder Pause hinter (oder vor) dem Akkord an der Stelle. */
export const insertNote = (reading, at, { pitch, duration, dots = 0 }, { before = false } = {}) => edit(reading, at, (v) => {
  const [a, b] = chordRange(v, at.index);
  const n = { ...REST, pitch, duration, dots };
  // Eine alleinstehende Taktpause ist nur ein Platzhalter
  if (v.length === 1 && v[0].pitch === 'rest' && v[0].duration === 'whole') { v[0] = n; return { ...at, index: 0 }; }
  v.splice(before ? a : b, 0, n);
  return { ...at, index: before ? a : b };
});

/** Weiterer Ton im Akkord an der Stelle; aus einer Pause wird die Note. */
export const addChordTone = (reading, at, pitch) => edit(reading, at, (v) => {
  const [a, b] = chordRange(v, at.index);
  if (v[a].pitch === 'rest') { v[a].pitch = pitch; return { ...at, index: a }; }
  const same = v.slice(a, b).findIndex((n) => n.pitch === pitch);
  if (same >= 0) return { ...at, index: a + same };
  v.splice(b, 0, { ...v[a], pitch, chord: true, tie: 'none' });
  return { ...at, index: b };
});

/** Vorige/nächste Note über Stimmen und Zeilen hinweg. */
export function step(reading, at, dir) {
  const all = reading.staves.flatMap((s) => s.voices.flatMap((v, voice) => v.map((_, index) => ({ staff: s.staff, voice, index }))));
  if (!all.length) return null;
  const k = at ? all.findIndex((x) => x.staff === at.staff && x.voice === at.voice && x.index === at.index) : -1;
  return all[Math.max(0, Math.min(all.length - 1, k < 0 ? 0 : k + dir))];
}

/** Länge jeder Stimme gegen die Taktart, z. B. [{staff, voice, sum: 3.5, want: 4}] in Vierteln. */
export function lengths(reading, timeSig) {
  const want = (timeSig[0] * 4) / timeSig[1];
  return reading.staves.flatMap((s) => s.voices.map((v, voice) => {
    const fills = v.length === 1 && v[0].pitch === 'rest' && v[0].duration === 'whole' && !v[0].dots;
    return { staff: s.staff, voice, want, sum: fills ? want : v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0) };
  }));
}

/** Zuordnung „staff:voice:index“ → Noten-ID im geschriebenen Takt, für Auswahl und Klick im Bild. */
export function idsOf(reading, measure) {
  const used = new Set(), map = new Map();
  for (const s of reading.staves) s.voices.forEach((v, voice) => {
    const on = onsets(v);
    v.forEach((n, index) => {
      const p = parsePitch(n.pitch);
      const c = measure.notes.filter((x) => !used.has(x.id) && x.staff === s.staff - 1 && x.rest === !p && x.grace === n.grace && Math.abs(x.onset - on[index]) < 1e-3
        && (!p || (x.step === p.step && x.alter === p.alter && x.octave === p.octave)));
      const hit = c.find((x) => x.type === n.duration && x.dots === n.dots) || c[0];
      if (hit) { used.add(hit.id); map.set(`${s.staff}:${voice}:${index}`, hit.id); }
    });
  });
  return map;
}
