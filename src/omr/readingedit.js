/**
 * Leggio – einen Takt von Hand bearbeiten. Arbeitet auf der „Lesung“ (src/score/takt.js), nicht auf
 * der MusicXML: Jede Funktion bekommt eine Lesung und eine Auswahl und liefert eine neue Lesung.
 * Geschrieben wird erst am Ende mit applyCorrection (correct.js).
 *
 * Akkordtöne stehen in der Stimme direkt hinter ihrem Hauptton (chord: true); Notenwerte gelten immer für
 * den ganzen Akkord. Im Editor trägt jede Note eine Kennung `u` und den Schlüssel `clef`, unter dem sie
 * gedruckt steht ({sign, line, octaveChange}; octaveChange 1 = 8va). Beide überstehen Änderungen;
 * validateReading lässt sie beim Schreiben weg. Eine Auswahl ist eine Menge von Kennungen.
 */

import { onsets, parsePitch, quarters } from './correct.js';
import { shiftStep } from './edit.js';
import { tupletRests } from '../score/takt.js';

export const DURATIONS_BY_KEY = { 1: '64th', 2: '32nd', 3: '16th', 4: 'eighth', 5: 'quarter', 6: 'half', 7: 'whole' };
const ACC = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' };
export const pitchName = ({ step, alter = 0, octave }) => `${step}${ACC[alter] ?? ''}${octave}`;
const REST = { pitch: 'rest', duration: 'whole', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' };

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
  // Eine Zeile, die schon vorher leer war, bleibt leer: Dort ist auch keine Pause gedruckt
  for (const s of r.staves) if (s.voices.length) { s.voices.forEach((v, i) => { s.voices[i] = fn(v, s) || v; }); tidy(s); }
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
/** Nur den Schlüssel tauschen: Die Töne bleiben, die Stelle im Notensystem ändert sich. */
export const setClef = (reading, sel, fn) => each(reading, (v) => v.map((n) => (sel.has(n.u) ? { ...n, clef: fn(n) } : n)));
/** 8va (1), 8vb (−1) oder keine Oktavierung (0). */
export const setOttava = (reading, sel, by, fifths) => readWithClef(reading, sel, (n) => ({ ...n.clef, octaveChange: by }), fifths);

/** Ausgewählte Töne löschen. Mit `keepTime` wird aus einem ganz gelöschten Anschlag eine Pause. */
export const removeNotes = (reading, sel, keepTime = false) => each(reading, (v) => flat(groups(v).flatMap((g) => {
  const left = g.notes.filter((n) => !sel.has(n.u));
  if (left.length) return [{ ...g, notes: left }];
  return keepTime && !g.grace ? [{ notes: [{ ...g.notes[0], pitch: 'rest', tie: 'none' }] }] : [];
})));
/** Pause nur als Füllung (steht nicht im Druck) oder sichtbar. */
export const setHidden = (reading, sel, on) => each(reading, (v) => v.map((n) => (sel.has(n.u) && isRest(n) ? { ...n, hidden: on } : n)));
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

/** Pausen für eine Lücke, wenn möglich gewöhnliche, sonst in der ersten N-tole, in der sie aufgeht. */
function restNotes(q) {
  if (q > 1e-6) for (const t of [0, 3, 5, 7, 9, 11, 13]) { const out = tupletRests(q, t); if (out.length) return out; }
  return [];
}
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
/** Geht eine N-tole nur ohne die Punkte ihrer Noten auf? Dann sind die Punkte ein Rest der falschen Lesung. */
function falseDots(notes, t) {
  const plain = notes.map((n) => quarters({ ...n, dots: 0, tuplet: 0 })), full = t * Math.min(...plain), sum = (a) => a.reduce((p, q) => p + q, 0);
  const fits = (q) => Math.abs(q / full - Math.round(q / full)) < 1e-6;
  return notes.some((n) => n.dots) && fits(sum(plain)) && !fits(sum(notes.map((n) => quarters({ ...n, tuplet: 0 }))));
}
/**
 * N-tole für ausgewählte Anschläge. Ist die Gruppe unvollständig (ihre übrigen Töne stehen in der anderen Zeile),
 * wird sie mit Pausen ergänzt: davor, wenn sie nicht auf ihrer Zählzeit beginnt und dort eine Pause steht, sonst dahinter.
 */
export function setTuplet(reading, sel, t) {
  if (!t) return setValues(reading, sel, { tuplet: 0 });
  const normal = 2 ** Math.floor(Math.log2(t)), dotted = new Set();
  for (const { n } of allNotes(reading)) if (sel.has(n.u) && n.dots) dotted.add(n.u);
  const each1 = reading.staves.flatMap((s) => s.voices.map((v) => groups(v).filter((g) => !g.grace && g.notes.some((n) => sel.has(n.u))).map((g) => g.notes[0]))).filter((a) => a.length);
  const r = setValues(reading, sel, { tuplet: t, ...(dotted.size && each1.every((a) => falseDots(a, t)) ? { dots: 0 } : {}) });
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
/**
 * Eine N-tole, die über mehrere Stimmen oder Zeilen läuft: Die Spalten im Bild sind ihre Noten, der Reihe nach. In jeder
 * Stimme bleibt die Zeit der anderen als Pause stehen, so dass jede Note an ihrer Stelle beginnt.
 * @param {(u:string) => number|undefined} xOf Lage einer Note im Bild
 * @param {number} near so weit auseinander gilt noch als dieselbe Spalte
 * @param {number} want Taktlänge in Vierteln
 */
export function setTupletAcross(reading, sel, t, xOf, near, want) {
  const rows = [], isMine = (g) => !g.grace && !isRest(g.notes[0]) && g.notes.some((n) => sel.has(n.u));
  for (const s of reading.staves) s.voices.forEach((v, voice) => {
    const gs = groups(v);
    let on = 0;
    const mine = gs.flatMap((g, i) => { const at = on; on += lenOf(g); return isMine(g) ? [{ i, g, on: at, x: g.notes.map((n) => xOf(n.u)).find((x) => x !== undefined) }] : []; });
    if (mine.length) rows.push({ staff: s.staff, voice, gs, mine, sum: on });
  });
  if (!t || rows.length < 2 || rows.some((r) => r.mine.some((m) => m.x === undefined)
    || r.gs.slice(r.mine[0].i, r.mine[r.mine.length - 1].i).some((g) => !g.grace && !isRest(g.notes[0]) && !isMine(g)))) return setTuplet(reading, sel, t);
  const cols = [];
  for (const m of rows.flatMap((r) => r.mine).sort((a, b) => a.x - b.x)) { const c = cols[cols.length - 1]; if (c && m.x - c.x < near) c.all.push(m); else cols.push({ x: m.x, all: [m] }); }
  const written = (n, dots) => quarters({ ...n, tuplet: 0, dots: dots ? n.dots : 0 }), short = (c, dots) => c.all.map((m) => m.g.notes[0]).sort((a, b) => written(a, dots) - written(b, dots))[0];
  const dots = !falseDots(cols.map((c) => short(c, false)), t), normal = 2 ** Math.floor(Math.log2(t)), f = normal / t;
  const full = normal * Math.min(...cols.map((c) => written(short(c, false), false))), start = Math.floor(Math.min(...cols[0].all.map((m) => m.on)) / full + 1e-6) * full;
  let end = start;
  for (const c of cols) { c.on = end; end += written(short(c, dots), dots) * f; }
  end = start + Math.ceil((end - start) / full - 1e-6) * full;
  const r = structuredClone(reading), sum = (gs) => gs.reduce((q, g) => q + lenOf(g), 0), rests = (q) => groups(restNotes(q)), gap = (q) => groups(restNotes(q / f).map((n) => ({ ...n, tuplet: t })));
  for (const row of rows) {
    const { gs, mine } = row, last = mine[mine.length - 1].i;
    const lead = (i) => { let a = i; while (gs[a - 1]?.grace) a--; return gs.slice(a, i); }; // Vorschläge gehören zur Note
    // Davor: Pausen so kürzen oder ergänzen, dass die Gruppe auf ihrer Zählzeit beginnt
    const before = gs.slice(0, mine[0].i - lead(mine[0].i).length);
    while (before.length && isRest(before[before.length - 1].notes[0]) && sum(before) > start + 1e-6) before.pop();
    const out = [...before, ...rests(start - sum(before))];
    let at = start;
    for (const m of mine) {
      const on = cols.find((c) => c.all.includes(m)).on;
      out.push(...gap(on - at), ...lead(m.i), { ...m.g, notes: m.g.notes.map((n) => ({ ...n, tuplet: t, dots: dots ? n.dots : 0 })) });
      at = Math.max(at, on) + written(m.g.notes[0], dots) * f;
    }
    out.push(...gap(end - at));
    // Danach: Die erste Pause gleicht aus, was sich verschoben hat
    let b = last + 1;
    while (gs[b] && !gs[b].grace && isRest(gs[b].notes[0])) b++;
    const rest = gs.slice(b), keep = Math.abs(row.sum - want) < 1e-6 && rest.length;
    if (b > last + 1) out.push(...rests((keep ? sum(gs.slice(0, b)) : want - sum(rest)) - Math.max(at, end)));
    r.staves.find((s) => s.staff === row.staff).voices[row.voice] = flat([...out, ...rest]);
  }
  return tag(r);
}
/**
 * Alle Stimmen einer Zeile zu einer: der Reihe nach, wie sie im Bild stehen, was übereinander steht als Akkord. Pausen
 * bleiben nur, wenn die Noten allein den Takt nicht füllen.
 */
export function mergeVoices(reading, staff, xOf, near, want) {
  const r = structuredClone(reading), s = r.staves.find((x) => x.staff === staff), items = [];
  for (const v of s.voices) {
    let on = 0, lead = [];
    for (const g of groups(v)) {
      if (g.grace) { lead.push(g); continue; }
      if (!isRest(g.notes[0])) { items.push({ on, x: g.notes.map((n) => xOf(n.u)).find((x) => x !== undefined), notes: g.notes, lead }); lead = []; }
      on += lenOf(g);
    }
  }
  const seen = items.every((i) => i.x !== undefined), cols = [];
  for (const i of items.sort((a, b) => (seen ? a.x - b.x : a.on - b.on))) {
    const c = cols[cols.length - 1];
    if (!c || (seen ? i.x - c.x > near : i.on - c.on > 1e-6)) { cols.push({ ...i }); continue; }
    const [short, long] = quarters(i.notes[0]) < quarters(c.notes[0]) ? [i, c] : [c, i], { duration, dots, tuplet } = short.notes[0];
    c.notes = [...short.notes, ...long.notes.filter((n) => !short.notes.some((m) => m.pitch === n.pitch)).map((n) => ({ ...n, duration, dots, tuplet, tie: 'none' }))];
    c.lead = [...c.lead, ...i.lead]; c.on = Math.min(c.on, i.on);
  }
  const room = want - cols.reduce((q, c) => q + quarters(c.notes[0]), 0) > 1e-6, out = [];
  let t = 0;
  for (const c of cols) {
    if (room && c.on > t + 1e-6) { out.push(...groups(restNotes(c.on - t))); t = c.on; }
    out.push(...c.lead, { notes: c.notes }); t += quarters(c.notes[0]);
  }
  s.voices = [flat(out)];
  tidy(s);
  return tag(r);
}
/** Stimme am Ende mit Pausen auffüllen. */
export function fillVoice(reading, staff, voice, want) {
  const r = structuredClone(reading), v = r.staves.find((s) => s.staff === staff).voices[voice];
  v.push(...restNotes(want - v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0)));
  return tag(r);
}
