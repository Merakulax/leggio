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
import { restsForQuarters } from '../score/takt.js';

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

// ---------------------------------------------------------------------------------------------
// Mehrere Noten auf einmal. Im Editor trägt jede Note eine Kennung `u` und den Schlüssel `clef`, unter dem
// sie gedruckt steht ({sign, line, octaveChange}; octaveChange 1 = 8va). Beide überstehen Änderungen;
// validateReading lässt sie beim Schreiben weg. Eine Auswahl ist eine Menge von Kennungen.

const LETTERS = 'CDEFGAB';
const CLEF_BASE = { G: 4 * 7 + 4, F: 3 * 7 + 3, C: 4 * 7 };
export const TREBLE = { sign: 'G', line: 2, octaveChange: 0 };
export const BASS = { sign: 'F', line: 4, octaveChange: 0 };
export const isRest = (n) => n.pitch === 'rest';
export const lineClef = (c) => (c.sign === 'F' ? 4 : c.sign === 'C' ? 3 : 2);

export function keyAlter(step, fifths) {
  const i = 'FCGDAEB'.indexOf(step);
  return fifths > 0 ? (i < fifths ? 1 : 0) : fifths < 0 ? (6 - i < -fifths ? -1 : 0) : 0;
}
/** Druckstelle in halben Linienabständen unter der obersten Linie, wie in inkcheck.js. */
export function stepOf(pitch, clef) {
  const p = parsePitch(pitch);
  return 8 - (p.octave * 7 + LETTERS.indexOf(p.step) - (CLEF_BASE[clef.sign] - 2 * (clef.line - 1) + 7 * (clef.octaveChange || 0)));
}
/** Tonhöhe an einer Druckstelle; ohne `alter` gilt die Vorzeichnung. */
export function pitchAtStep(k, clef, fifths, alter = null) {
  const d = 8 - k + CLEF_BASE[clef.sign] - 2 * (clef.line - 1) + 7 * (clef.octaveChange || 0), step = LETTERS[((d % 7) + 7) % 7];
  return pitchName({ step, octave: Math.floor(d / 7), alter: alter ?? keyAlter(step, fifths) });
}

let serial = 0;
/** Kennungen ergänzen, wo sie fehlen oder doppelt sind; fehlende Schlüssel vom Nachbarn übernehmen. */
export function tag(reading, clefs = []) {
  const seen = new Set();
  for (const s of reading.staves) for (const v of s.voices) {
    let clef = v.find((n) => n.clef)?.clef || s.voices.flat().find((n) => n.clef)?.clef || clefs[s.staff - 1] || TREBLE;
    for (const n of v) {
      if (!n.u || seen.has(n.u)) n.u = `n${++serial}`;
      seen.add(n.u);
      n.clef ??= clef; clef = n.clef;
    }
  }
  return reading;
}
export const allNotes = (r) => r.staves.flatMap((s) => s.voices.flatMap((v, voice) => v.map((n, index) => ({ n, staff: s.staff, voice, index }))));
export const find = (r, u) => allNotes(r).find((x) => x.n.u === u) || null;

/** Kopie bearbeiten: fn(Stimme, Zeile) für jede Stimme. */
function each(reading, fn) {
  const r = structuredClone(reading);
  for (const s of r.staves) { s.voices.forEach((v, i) => { s.voices[i] = fn(v, s) || v; }); tidy(s); }
  return tag(r);
}
/** Leere Stimmen weg; die letzte Stimme einer Zeile wird zur Taktpause. */
function tidy(s) {
  s.voices = s.voices.filter((v) => v.length);
  if (!s.voices.length) s.voices.push([{ ...REST }]);
}
/** Stimme in Anschläge zerlegt: [{notes, grace}], Akkordtöne beim Hauptton. */
export function groups(v) {
  const out = [];
  for (const n of v) if (n.chord && out.length) out[out.length - 1].notes.push(n); else out.push({ notes: [n], grace: n.grace });
  return out;
}
const flat = (gs) => gs.flatMap((g) => g.notes.map((n, i) => ({ ...n, chord: i > 0 })));
const lenOf = (g) => (g.grace ? 0 : quarters(g.notes[0]));

/** Notenwert, Punkt, N-tole für alle Anschläge mit einer ausgewählten Note. */
export const setValues = (reading, sel, patch) => each(reading, (v) => { for (const g of groups(v)) if (g.notes.some((n) => sel.has(n.u))) for (const n of g.notes) Object.assign(n, patch); });
/** Jede ausgewählte Note einzeln ändern. */
export const mapNotes = (reading, sel, fn) => each(reading, (v) => v.map((n) => (sel.has(n.u) && !isRest(n) ? { ...n, ...fn(n) } : n)));
export const setAlter = (reading, sel, alter) => mapNotes(reading, sel, (n) => ({ pitch: pitchName({ ...parsePitch(n.pitch), alter }) }));
export const moveSteps = (reading, sel, steps, fifths) => mapNotes(reading, sel, (n) => ({ pitch: pitchName(shiftStep(parsePitch(n.pitch), steps, fifths)) }));
export const moveOctave = (reading, sel, by) => mapNotes(reading, sel, (n) => { const p = parsePitch(n.pitch); return { pitch: pitchName({ ...p, octave: p.octave + by }) }; });

/** Mit anderem Schlüssel lesen: Die Druckstelle bleibt, die Tonhöhe ändert sich. Ausdrückliche Vorzeichen bleiben. */
export const readWithClef = (reading, sel, clef, fifths) => each(reading, (v) => v.map((n) => {
  if (!sel.has(n.u)) return n;
  const next = typeof clef === 'function' ? clef(n) : clef;
  if (isRest(n)) return { ...n, clef: next };
  const old = parsePitch(n.pitch), own = keyAlter(old.step, fifths), k = stepOf(n.pitch, n.clef);
  return { ...n, clef: next, pitch: pitchAtStep(k, next, fifths, old.alter === own ? null : old.alter) };
}));
/** 8va (1), 8vb (−1) oder keine Oktavierung (0). */
/** Nur den Schlüssel tauschen: Die Töne bleiben, die Stelle im Notensystem ändert sich. */
export const setClef = (reading, sel, fn) => each(reading, (v) => v.map((n) => (sel.has(n.u) ? { ...n, clef: fn(n) } : n)));
export const setOttava = (reading, sel, by, fifths) => readWithClef(reading, sel, (n) => ({ ...n.clef, octaveChange: by }), fifths);

/** Ausgewählte Töne löschen. Mit `keepTime` wird aus einem ganz gelöschten Anschlag eine Pause. */
export const removeNotes = (reading, sel, keepTime = false) => each(reading, (v) => flat(groups(v).flatMap((g) => {
  const left = g.notes.filter((n) => !sel.has(n.u));
  if (left.length) return [{ ...g, notes: left }];
  return keepTime && !g.grace ? [{ notes: [{ ...g.notes[0], pitch: 'rest', tie: 'none' }] }] : [];
})));
/** Vorschlagsnote ↔ normale Note. */
export const setGrace = (reading, sel, grace) => each(reading, (v) => { for (const g of groups(v)) if (!isRest(g.notes[0]) && g.notes.some((n) => sel.has(n.u))) for (const n of g.notes) Object.assign(n, { grace }, grace ? { tuplet: 0, dots: 0, tie: 'none' } : {}); });

/** Haltebögen der ausgewählten Töne zum nächsten Anschlag setzen oder wegnehmen. */
export const setTies = (reading, sel, on) => each(reading, (v) => {
  const gs = groups(v).filter((g) => !g.grace), has = (n, k) => n.tie === k || n.tie === 'both';
  const make = (a, b) => (a && b ? 'both' : a ? 'start' : b ? 'stop' : 'none');
  gs.forEach((g, i) => { for (const n of g.notes) if (sel.has(n.u) && !isRest(n)) {
    const next = gs[i + 1]?.notes.find((x) => x.pitch === n.pitch);
    if (on && gs[i + 1] && !next) continue; // kein gleicher Ton danach: kein Haltebogen möglich
    n.tie = make(on, has(n, 'stop'));
    if (next) next.tie = make(has(next, 'start'), on);
  } });
});

/** Ausgewählte Anschläge in eine andere Stimme derselben Zeile legen; an der alten Stelle bleiben Pausen. */
export function toVoice(reading, sel, voice) {
  const r = structuredClone(reading);
  for (const s of r.staves) {
    const out = [];
    s.voices.forEach((v, i) => {
      if (i === voice) return;
      let t = 0;
      s.voices[i] = flat(groups(v).flatMap((g) => {
        const at = t; t += lenOf(g);
        const go = g.notes.filter((n) => sel.has(n.u) && !isRest(n)), stay = g.notes.filter((n) => !go.includes(n));
        if (!go.length) return [g];
        out.push({ at, notes: go, grace: g.grace });
        return stay.length ? [{ ...g, notes: stay }] : g.grace ? [] : [{ notes: [{ ...REST, clef: go[0].clef, duration: go[0].duration, dots: go[0].dots, tuplet: go[0].tuplet }] }];
      }));
    });
    if (!out.length) continue;
    if (voice >= s.voices.length) s.voices.push([]);
    const t = Math.min(voice, s.voices.length - 1);
    for (const o of out) s.voices[t] = putAt(s.voices[t], o.at, flat([o]));
    // Reine Pausenstimmen braucht niemand
    s.voices = s.voices.filter((v, i) => i === t || v.some((n) => !isRest(n)));
  }
  return tag(r);
}
export const removeVoice = (reading, staff, voice) => { const r = structuredClone(reading), s = r.staves.find((x) => x.staff === staff); s.voices.splice(voice, 1); tidy(s); return tag(r); };

const restNotes = (q) => (q > 1e-6 ? restsForQuarters(q) : []);
/** Ist die Stimme in [from, to) frei (Pausen oder hinter dem Ende)? */
export function isFree(v, from, to) {
  let t = 0;
  for (const g of groups(v)) { const q = lenOf(g), a = t; t += q; if (q && !isRest(g.notes[0]) && a < to - 1e-6 && t > from + 1e-6) return false; }
  return true;
}
/**
 * Anschlag an eine Zählzeit legen. Pausen an der Stelle werden ersetzt (Rest bleibt Pause); steht dort schon
 * eine Note, kommt der Anschlag davor und schiebt sie weiter.
 */
export function putAt(v, at, notes) {
  const gs = groups(v), q = notes[0].grace ? 0 : quarters(notes[0]), out = [], placeholder = v.length === 1 && isRest(v[0]) && v[0].duration === 'whole' && !v[0].dots;
  const own = { notes, grace: notes[0].grace };
  if (!v.length || (placeholder && q)) return [...restNotes(at), ...notes];
  if (!q || !isFree(v, at, at + q)) {
    let t = 0, done = false;
    for (const g of gs) { if (!done && t >= at - 1e-6 && (q || !g.grace)) { out.push(own); done = true; } out.push(g); t += lenOf(g); }
    if (!done) { if (at > t + 1e-6) out.push(...groups(restNotes(at - t))); out.push(own); }
    return flat(out);
  }
  let t = 0, done = false;
  const put = () => { if (!done) { out.push(own); done = true; } };
  for (const g of gs) {
    const len = lenOf(g), a = t, b = t + len;
    t = b;
    if (b <= at + 1e-6 && (len || a < at - 1e-6)) { out.push(g); continue; }
    if (a >= at + q - 1e-6) { put(); out.push(g); continue; }
    if (!len) { out.push(g); continue; }
    if (at - a > 1e-6) out.push(...groups(restNotes(at - a)));
    put();
    if (b - at - q > 1e-6) out.push(...groups(restNotes(b - at - q)));
  }
  if (!done) { if (at - t > 1e-6) out.push(...groups(restNotes(at - t))); put(); }
  return flat(out);
}
/** Note an eine Zählzeit einer Zeile setzen: gleicher Wert → Akkordton, sonst freie Stelle, sonst eigene Stimme. `insert` = Stimme, in die zwischen zwei Noten eingeschoben wird. */
export function placeAt(reading, staff, at, note, { insert = null } = {}) {
  const r = structuredClone(reading);
  let s = r.staves.find((x) => x.staff === staff);
  if (!s) { r.staves.push(s = { staff, voices: [[{ ...REST }]] }); r.staves.sort((a, b) => a.staff - b.staff); }
  const n = { ...REST, ...note }, q = quarters(n), rest = isRest(n);
  if (insert !== null && s.voices[insert]) { s.voices[insert] = putAt(s.voices[insert], at, [n]); return tag(r); }
  if (!n.grace) for (const v of s.voices) {
    let t = 0;
    for (const g of groups(v)) {
      if (!rest && Math.abs(t - at) < 1e-6 && !g.grace && !isRest(g.notes[0]) && Math.abs(lenOf(g) - q) < 1e-6) {
        if (g.notes.some((x) => x.pitch === n.pitch)) return tag(r);
        const last = v.indexOf(g.notes[g.notes.length - 1]);
        const { duration, dots, tuplet } = g.notes[0];
        v.splice(last + 1, 0, { ...n, duration, dots, tuplet, chord: true });
        return tag(r);
      }
      t += lenOf(g);
    }
  }
  if (n.grace) {
    const v = s.voices.find((x) => { let t = 0; return groups(x).some((g) => { const hit = !g.grace && !isRest(g.notes[0]) && Math.abs(t - at) < 1e-6; t += lenOf(g); return hit; }); }) || s.voices[0];
    s.voices[s.voices.indexOf(v)] = putAt(v, at, [n]);
    return tag(r);
  }
  const sum = (v) => groups(v).reduce((a, g) => a + lenOf(g), 0);
  const lone = (v) => v.length === 1 && isRest(v[0]) && v[0].duration === 'whole';
  let i = s.voices.findIndex((v) => lone(v) || (isFree(v, at, at + q) && sum(v) > at - 1e-6));
  if (i < 0 && !rest) {
    // Klingt hier schon etwas mit anderem Wert, ist es eine eigene Stimme; dazwischen ein Einschub
    const busy = s.voices.some((v) => { let t = 0; return groups(v).some((g) => { const hit = !g.grace && Math.abs(t - at) < 1e-6 && !isRest(g.notes[0]); t += lenOf(g); return hit; }); });
    if (busy) { s.voices.push(putAt([], at, [n])); return tag(r); }
  }
  if (i < 0) i = 0;
  s.voices[i] = putAt(s.voices[i], at, [n]);
  return tag(r);
}
/**
 * N-tole für ausgewählte Anschläge. Ist die Gruppe unvollständig (ihre übrigen Töne stehen in der anderen Zeile),
 * wird sie mit Pausen ergänzt: davor, wenn sie nicht auf ihrer Zählzeit beginnt und dort eine Pause steht, sonst dahinter.
 */
export function setTuplet(reading, sel, t) {
  const r = setValues(reading, sel, { tuplet: t });
  if (!t) return r;
  const normal = 2 ** Math.floor(Math.log2(t));
  for (const s of r.staves) s.voices.forEach((v, i) => {
    const gs = groups(v), a = gs.findIndex((g) => !g.grace && g.notes.some((n) => sel.has(n.u)));
    if (a < 0) return;
    let b = a;
    while (gs[b + 1] && !gs[b + 1].grace && gs[b + 1].notes.some((n) => sel.has(n.u))) b++;
    const mine = gs.slice(a, b + 1), len = mine.reduce((q, g) => q + lenOf(g), 0), unit = Math.min(...mine.map((g) => quarters({ ...g.notes[0], dots: 0, tuplet: 0 })));
    const full = normal * unit, open = len / full - Math.floor(len / full + 1e-6);
    if (open < 1e-6) return;
    // Gehört schon der Nachbar zur selben Gruppe, ist sie nicht unvollständig
    if ([gs[a - 1], gs[b + 1]].some((g) => g && !g.grace && g.notes[0].tuplet === t)) return;
    const missing = full * (1 - open), old = groups(reading.staves.find((x) => x.staff === s.staff).voices[i]);
    let on = 0; for (const g of old) { if (g.notes.some((n) => sel.has(n.u))) break; on += lenOf(g); }
    const prev = gs[a - 1], start = Math.floor(on / full + 1e-6) * full;
    if (prev && isRest(prev.notes[0]) && on - start > 1e-6) {
      const rest = start + full - len - (on - lenOf(old[a - 1]));
      if (rest > 1e-6) { s.voices[i] = flat([...gs.slice(0, a - 1), ...groups(restNotes(rest)), ...gs.slice(a)]); return; }
    }
    s.voices[i] = flat([...gs.slice(0, b + 1), ...groups(restNotes(missing)), ...gs.slice(b + 1)]);
  });
  return tag(r);
}
/** Stimme am Ende mit Pausen auffüllen. */
export function fillVoice(reading, staff, voice, want) {
  const r = structuredClone(reading), v = r.staves.find((s) => s.staff === staff).voices[voice];
  v.push(...restNotes(want - v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0)));
  return tag(r);
}
