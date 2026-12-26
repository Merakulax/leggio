/**
 * Leggio – Korrekturvorschlag für einen Takt prüfen, beschreiben und einsetzen.
 *
 * Claude liest einen Takt neu und antwortet als „Lesung“ (READING_SCHEMA, src/score/takt.js). Hier
 * passiert alles, was danach ohne KI entschieden wird:
 *  - diffReadings: Was ändert sich gegenüber der jetzigen Partitur? (lesbare Liste für die Bestätigung)
 *  - applyCorrection: Lesung in die MusicXML schreiben. Ändern sich nur Tonhöhen, werden nur diese
 *    Noten angefasst (Bögen, Balken und Lage bleiben); sonst wird der Takt neu geschrieben.
 *  - assess: Prüfung vor der Bestätigung – Taktlänge, Pixelprüfung, passt der Bildausschnitt zum Takt?
 *  - fingerprint: Hat sich der Takt (oder sein Kasten) geändert, seit Claude ihn gesehen hat?
 *
 * Notenzeilen sind hier über alle Stimmen (Parts) durchgezählt, 1 = oberste, wie im Bild.
 * Läuft ohne DOM (Node und Browser).
 */

import { applyManyReadings, applyReadings, readingFromMeasure, tupletRests, validateReading } from '../score/takt.js';
import { checkRhythm } from '../score/rhythmcheck.js';
import { marked, num, tr } from '../i18n.js';
import { joinTies } from './bows.js';
import { applyEdits } from './edit.js';
import { noteLabel } from './notes.js';

const QUARTERS = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, '64th': 0.0625 };
export const VALUE_NAME = marked({ whole: 'Ganze', half: 'Halbe', quarter: 'Viertel', eighth: 'Achtel', '16th': 'Sechzehntel', '32nd': 'Zweiunddreißigstel', '64th': 'Vierundsechzigstel' });
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** „F#4“ → {step, alter, octave}; null bei „rest“. */
export function parsePitch(p) {
  const m = /^([A-G])(#{0,2}|b{0,2})(-?\d)$/.exec(p);
  return m ? { step: m[1], alter: m[2].startsWith('#') ? m[2].length : -m[2].length, octave: Number(m[3]) } : null;
}
const midi = (p) => { const x = parsePitch(p); return x ? 12 * (x.octave + 1) + SEMI[x.step] + x.alter : NaN; };

// ---------------------------------------------------------------------------------------------
// Lesen und Schreiben über alle Parts

/** Takt als Lesung, Zeilen über alle Parts durchgezählt. */
export function currentReading(xmlText, extracted, mi) {
  return { staves: extracted.parts.flatMap((p, pi) => readingFromMeasure(xmlText, mi, { partIndex: pi }).staves.map((s) => ({ ...s, staff: s.staff + p.firstStaff }))) };
}

const partReading = (reading, part) => ({
  staves: reading.staves.filter((s) => s.staff > part.firstStaff && s.staff <= part.firstStaff + part.staves).map((s) => ({ ...s, staff: s.staff - part.firstStaff })),
});

const shape = (n) => `${n.pitch === 'rest' ? 'r' : 'n'}|${n.duration}|${n.dots}|${n.chord}|${n.grace}|${n.tuplet}|${n.tie}`;

/** Nur Tonhöhen anders? Dann die Änderungen als Edits für edit.js, sonst null. */
function pitchEdits(before, after, extracted, mi) {
  const filled = (r) => r.staves.filter((s) => s.voices.some((v) => v.length));
  const a = filled(before), b = filled(after);
  if (a.length !== b.length) return null;
  const used = new Set(), edits = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i].staff !== b[i].staff || a[i].voices.length !== b[i].voices.length) return null;
    for (let v = 0; v < a[i].voices.length; v++) {
      const va = a[i].voices[v], vb = b[i].voices[v];
      if (va.length !== vb.length || va.some((n, k) => shape(n) !== shape(vb[k]))) return null;
      const on = onsets(va);
      for (let k = 0; k < va.length; k++) {
        const p = parsePitch(va[k].pitch);
        if (!p) continue;
        const same = extracted.measures[mi].notes.filter((n) => !used.has(n.id) && !n.rest && n.staff === a[i].staff - 1 && n.grace === va[k].grace
          && Math.abs(n.onset - on[k]) < 1e-3 && n.step === p.step && n.alter === p.alter && n.octave === p.octave);
        // Zwei Stimmen können denselben Ton gleichzeitig mit verschiedenem Notenwert haben
        const note = same.find((n) => n.type === va[k].duration && n.dots === va[k].dots) || same[0];
        if (!note) return null;
        used.add(note.id);
        if (va[k].pitch !== vb[k].pitch) edits.push({ id: note.id, op: 'pitch', ...parsePitch(vb[k].pitch) });
      }
    }
  }
  return edits;
}

/** Wurde eine Pause ausdrücklich gezeigt oder ausgeblendet (`hidden` true/false)? Fehlt die Angabe, etwa bei Claude, zählt das nicht. */
const veilChanged = (before, reading) => reading.staves.some((s) => s.voices.some((v, i) => v.some((n, k) => {
  const was = before.staves.find((o) => o.staff === s.staff)?.voices[i]?.[k];
  return n.pitch === 'rest' && typeof n.hidden === 'boolean' && was?.pitch === 'rest' && n.hidden !== !!was.hidden;
})));

/**
 * Lesung in die Partitur schreiben.
 * @returns {{xml:string, mode:'pitch'|'measure'}}
 * @throws {Error} deutsche Meldung, wenn die Lesung nicht zur Partitur passt
 */
export function applyCorrection(xmlText, extracted, mi, reading, { rewrite = false } = {}) {
  const after = validateReading(reading);
  const extra = after.staves.find((s) => s.staff > extracted.staffCount && s.voices.some((v) => v.length));
  if (extra) throw new Error(`Der Vorschlag hat Noten in Zeile ${extra.staff}, die Partitur hat nur ${extracted.staffCount}.`);
  const before = currentReading(xmlText, extracted, mi);
  const veiled = rewrite || veilChanged(before, reading), edits = veiled ? null : pitchEdits(before, after, extracted, mi);
  if (edits) return { xml: edits.length ? joinTies(applyEdits(xmlText, edits), extracted, mi) : xmlText, mode: 'pitch' };
  const list = [];
  extracted.parts.forEach((part, pi) => {
    const next = partReading(after, part);
    if (!next.staves.some((s) => s.voices.some((v) => v.length))) return; // Part kommt im Vorschlag nicht vor: stehen lassen
    if (!veiled && !diffReadings(partReading(before, part), next).length) return;
    list.push({ reading: next, partIndex: pi, missingStaves: 'keep' });
  });
  return { xml: list.length ? joinTies(applyReadings(xmlText, mi, list), extracted, mi) : xmlText, mode: 'measure' };
}

/**
 * Lesungen in eine leere Partitur schreiben (skeletonFromPrint). Takt für Takt mit applyCorrection dauerte das bei langen
 * Partituren Minuten, weil jeder Takt die ganze Datei neu zerlegt.
 * @param {Map<number, object>} readings  Taktindex → Lesung
 */
export function fillEmpty(xmlText, extracted, readings) {
  const jobs = [...readings].map(([mi, reading]) => {
    const after = validateReading(reading);
    return { measureIndex: mi, list: extracted.parts.map((part, pi) => ({ reading: partReading(after, part), partIndex: pi, missingStaves: 'keep' })).filter((x) => x.reading.staves.some((s) => s.voices.some((v) => v.length))) };
  });
  return applyManyReadings(xmlText, jobs).xml;
}

// ---------------------------------------------------------------------------------------------
// Unterschiede

export const quarters = (n) => (n.grace ? 0 : QUARTERS[n.duration] * (2 - 1 / 2 ** n.dots) * (n.tuplet ? 2 ** Math.floor(Math.log2(n.tuplet)) / n.tuplet : 1));

/** Einsatz jeder Note einer Stimme in Vierteln. */
export function onsets(voice) {
  let t = 0, main = 0;
  return voice.map((n) => {
    if (n.chord && !n.grace) return main;
    if (n.grace) return t;
    main = t; t += quarters(n);
    return main;
  });
}

function eventsOf(reading) {
  const byStaff = new Map();
  for (const s of reading.staves) {
    const list = [];
    for (const v of s.voices) {
      const on = onsets(v);
      v.forEach((n, k) => list.push({ ...n, onset: on[k], value: `${n.duration}|${n.dots}|${n.tuplet}` }));
    }
    byStaff.set(s.staff, list);
  }
  return byStaff;
}

/**
 * Musikalische Unterschiede zweier Lesungen. Stimmen-Aufteilung allein zählt nicht als Unterschied.
 * @returns {Array<{staff:number, onset:number, kind:'pitch'|'value'|'tie'|'moved'|'added'|'removed', from:object|null, to:object|null}>}
 */
export function diffReadings(before, after) {
  const A = eventsOf(before), B = eventsOf(after);
  const out = [];
  for (const staff of [...new Set([...A.keys(), ...B.keys()])].sort((x, y) => x - y)) {
    let a = (A.get(staff) || []).slice(), b = (B.get(staff) || []).slice();
    // Zeile fehlt im Vorschlag: applyCorrection lässt sie stehen, also keine Änderung
    if (!b.length) continue;
    const at = (x, y) => Math.abs(x.onset - y.onset) < 1e-4 && x.grace === y.grace;
    const match = (test, kind, cost = null) => {
      const restA = [];
      for (const x of a) {
        const cands = b.filter((y) => test(x, y));
        if (!cands.length) { restA.push(x); continue; }
        const y = cost ? cands.reduce((m, c) => (cost(x, c) < cost(x, m) ? c : m)) : cands[0];
        b.splice(b.indexOf(y), 1);
        const k = typeof kind === 'function' ? kind(x, y) : kind;
        if (k) out.push({ staff, onset: y.onset, kind: k, from: x, to: y });
      }
      a = restA;
    };
    const rest = (x) => x.pitch === 'rest';
    match((x, y) => at(x, y) && x.pitch === y.pitch && x.value === y.value, (x, y) => (x.tie !== y.tie ? 'tie' : null));
    match((x, y) => at(x, y) && x.pitch === y.pitch, 'value');
    match((x, y) => at(x, y) && !rest(x) && !rest(y), 'pitch', (x, y) => Math.abs(midi(x.pitch) - midi(y.pitch)) + (x.value === y.value ? 0 : 0.5));
    match((x, y) => x.grace === y.grace && !rest(x) && x.pitch === y.pitch, 'moved', (x, y) => Math.abs(x.onset - y.onset));
    for (const x of a) out.push({ staff, onset: x.onset, kind: 'removed', from: x, to: null });
    for (const y of b) out.push({ staff, onset: y.onset, kind: 'added', from: null, to: y });
  }
  return out.sort((x, y) => x.staff - y.staff || x.onset - y.onset);
}

const label = (n) => (n.pitch === 'rest' ? tr('Pause') : noteLabel(parsePitch(n.pitch)));
function valueText(n) {
  const name = tr(VALUE_NAME[n.duration]);
  const value = n.dots > 1 ? tr`doppelt punktierte ${name}` : n.dots ? tr`punktierte ${name}` : name;
  return !n.tuplet ? value : n.tuplet === 3 ? tr`${value} (Triole)` : tr`${value} (${n.tuplet}er-Gruppe)`;
}
const TIE_TEXT = marked({ none: 'kein Haltebogen', start: 'Haltebogen zur nächsten Note', stop: 'Haltebogen von der vorigen Note', both: 'Haltebogen auf beiden Seiten' });

/** Unterschiede als kurze Zeilen, z. B. „Zeile 1, Zählzeit 2,5: fis'' statt f''“. */
export const describeDiff = (diff, where) => describeChanges(diff, where).map((l) => l.text);
/** Dieselben Zeilen mit den Unterschieden, von denen sie sprechen: [{text, of}]. */
export function describeChanges(diff, { timeSig = [4, 4], staffCount = 2 } = {}) {
  const beat = (q) => num(Math.round((1 + (q * timeSig[1]) / 4) * 100) / 100);
  const lines = [], moved = new Map();
  for (const d of diff) {
    if (d.kind === 'moved' && d.from.value === d.to.value) { moved.set(d.staff, [...(moved.get(d.staff) || []), d]); continue; }
    const name = (n) => (n.grace ? tr`Vorschlag ${label(n)}` : label(n));
    const { from, to } = d;
    const text = {
      pitch: () => (from.value === to.value ? tr`${name(to)} statt ${label(from)}` : tr`${name(to)} statt ${label(from)} (${valueText(to)} statt ${valueText(from)})`),
      value: () => tr`${name(to)}: ${valueText(to)} statt ${valueText(from)}`,
      moved: () => tr`${name(to)}: jetzt hier als ${valueText(to)}, vorher Zählzeit ${beat(from.onset)}`,
      tie: () => `${label(to)}: ${tr(TIE_TEXT[to.tie])}`,
      added: () => tr`${name(to)} (${valueText(to)}) kommt dazu`,
      removed: () => tr`${name(from)} (${valueText(from)}) entfällt`,
    }[d.kind]();
    lines.push({ text: `${staffCount > 1 ? tr`Zeile ${d.staff}, Zählzeit ${beat(d.onset)}` : tr`Zählzeit ${beat(d.onset)}`}: ${text}`, of: [d] });
  }
  for (const [staff, of] of moved) {
    const n = of.length;
    const text = n > 1 ? tr`${n} Noten rücken dadurch auf eine andere Zählzeit` : tr('1 Note rückt dadurch auf eine andere Zählzeit');
    lines.push({ text: staffCount > 1 ? `${tr`Zeile ${staff}`}: ${text}` : text, of });
  }
  return lines;
}

/** Die Note einer Lesung in den Noten ihres Takts; `used`: Kennungen, die schon vergeben sind. */
export function findNote(measure, staff, m, used = new Set()) {
  const p = parsePitch(m.pitch); // null = Pause
  return measure.notes.find((x) => !used.has(x.id) && x.rest === !p && x.staff === staff - 1 && x.grace === m.grace
    && Math.abs(x.onset - m.onset) < 1e-3 && (p ? x.step === p.step && x.alter === p.alter && x.octave === p.octave
      : x.measureRest || (x.type === m.duration && x.dots === m.dots)));
}
/** IDs der Noten im neuen Takt, die sich geändert haben (für die Markierung „korrigiert“). */
export function changedNoteIds(diff, extracted, mi) {
  const ids = new Set();
  for (const { staff, to } of diff) {
    if (!to) continue;
    const n = findNote(extracted.measures[mi], staff, to, ids);
    if (n) ids.add(n.id);
  }
  return ids;
}

// ---------------------------------------------------------------------------------------------
// N-tolen über beide Zeilen

/**
 * Wechselt eine Quintole (oder andere N-tole) zwischen den Zeilen, braucht jede Zeile Pausen für die Töne
 * der anderen. Gedruckt sind sie nicht, und die letzte fehlt in Lesungen leicht. Ergänzt wird nur, wenn es
 * eindeutig ist: Die Stimme endet mitten in einer N-tole, deren Rest genau bis zum Taktende reicht, und in
 * einer anderen, vollen Stimme stehen in dieser Zeit Töne derselben N-tole.
 * @returns {{reading:object, filled:number[]}} filled = Zeilen, in denen eine Pause ergänzt wurde
 */
export function completeTuplets(reading, timeSig) {
  const want = (timeSig[0] * 4) / timeSig[1], near = (a, b) => Math.abs(a - b) < 1e-6;
  const out = structuredClone(reading), filled = [];
  const all = out.staves.flatMap((s) => s.voices.map((v) => ({ staff: s.staff, v, on: onsets(v), sum: v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0) })));
  for (const x of all) {
    if (x.sum >= want - 1e-6) continue;
    let group = null;
    for (const n of x.v) {
      if (n.grace || n.chord) continue;
      if (!n.tuplet) { group = null; continue; }
      if (!group || group.tuplet !== n.tuplet || group.done) group = { tuplet: n.tuplet, unit: Infinity, acc: 0, done: false };
      group.unit = Math.min(group.unit, QUARTERS[n.duration]);
      group.acc += quarters(n);
      group.full = group.unit * 2 ** Math.floor(Math.log2(n.tuplet));
      group.done = group.acc >= group.full - 1e-6;
    }
    if (!group || group.done || !near(x.sum + group.full - group.acc, want)) continue;
    const across = all.some((y) => y.staff !== x.staff && near(y.sum, want)
      && y.v.some((n, k) => n.pitch !== 'rest' && !n.grace && n.tuplet === group.tuplet && y.on[k] >= x.sum - 1e-6));
    if (!across) continue;
    const rests = tupletRests(want - x.sum, group.tuplet);
    if (!rests.length) continue; // geht in dieser N-tole nicht genau auf
    x.v.push(...rests);
    if (!filled.includes(x.staff)) filled.push(x.staff);
  }
  return { reading: filled.length ? out : reading, filled };
}

// ---------------------------------------------------------------------------------------------
// Prüfung vor der Bestätigung

/** Zustand eines Takts samt Kasten; ändert er sich, gilt ein alter Vorschlag nicht mehr. */
export function fingerprint(measure, box) {
  return JSON.stringify([
    measure.timeSig, measure.keyFifths, measure.clefs,
    measure.notes.map((n) => [n.staff, n.rest ? 'r' : `${n.step}${n.alter}/${n.octave}`, Math.round(n.onset * 960), Math.round(n.dur * 960), n.type, n.dots, n.grace, n.tieStop]),
    box ? [box.page, box.system, Math.round(box.x0), Math.round(box.x1)] : null,
  ]);
}

const RHYTHM_BAD = new Set(['over', 'short', 'voice', 'empty']);
const badHeads = (pm) => (pm?.notes || []).filter((n) => n.check === 'offstep' || n.check === 'nohead').length;

/**
 * Deterministische Prüfung eines Vorschlags. Sie verhindert nichts, sondern sagt vor dem Bestätigen,
 * worauf man schauen muss.
 * @param {{before:object, after:object, newXml:string, mi:number, placedBefore:object, placedAfter:object,
 *   match:'same'|'other'|'unsure', confidence:'high'|'medium'|'low', print?:{wrong:number, extra:number, missing:number}}} o
 *   before/after = Lesungen; print = Abgleich des neuen Takts mit den Notenzeichen der PDF, falls vorhanden
 * @returns {{ok:boolean, checks:Array<{ok:boolean, text:string}>}}
 */
export function assess({ before, after, newXml, mi, placedBefore, placedAfter, match, confidence, print = null }) {
  const checks = [];
  // 1. Gehört der Bildausschnitt zu diesem Takt? Falsche Taktkästen kommen auf Scans oft vor.
  const heads = (r) => r.staves.flatMap((s) => s.voices.flat().filter((n) => n.pitch !== 'rest').map((n) => `${s.staff}:${n.pitch}`));
  const old = heads(before), pool = heads(after);
  let kept = 0;
  for (const h of old) { const k = pool.indexOf(h); if (k >= 0) { pool.splice(k, 1); kept++; } }
  const foreign = old.length >= 4 && kept / old.length < 0.4;
  if (match === 'other') checks.push({ ok: false, text: tr('Claude meint: Der Bildausschnitt zeigt einen anderen Takt. Erst den Taktkasten prüfen.') });
  else if (foreign) checks.push({ ok: false, text: tr`Nur ${kept} von ${old.length} Noten bleiben gleich. Vielleicht zeigt der Ausschnitt einen anderen Takt.` });
  else if (match !== 'same') checks.push({ ok: false, text: tr('Claude ist nicht sicher, ob Bildausschnitt und Takt zusammengehören.') });
  else checks.push({ ok: true, text: tr('Bildausschnitt und Takt passen zusammen') });
  // 2. Taktlänge
  const r = checkRhythm(newXml).measures[mi];
  const bad = RHYTHM_BAD.has(r.status);
  checks.push({ kind: 'length', ok: !bad, text: bad ? tr`Taktlänge geht nicht auf: ${r.reason}` : tr('Taktlänge geht auf') });
  // 3. Notenzeichen der PDF, sonst Pixelprüfung
  if (print) {
    const bad = [
      print.wrong && (print.wrong === 1 ? tr('1 Note steht in der PDF anders') : tr`${print.wrong} Noten stehen in der PDF anders`),
      print.missing && (print.missing === 1 ? tr('1 gedruckte Note fehlt') : tr`${print.missing} gedruckte Noten fehlen`),
      print.extra && (print.extra === 1 ? tr('1 Note ist nicht gedruckt') : tr`${print.extra} Noten sind nicht gedruckt`),
    ].filter(Boolean);
    checks.push(bad.length ? { ok: false, text: tr`Abgleich mit der PDF: ${bad.join(', ')}` } : { ok: true, text: tr('Alle Tonhöhen stimmen mit der PDF überein') });
  } else if (placedAfter?.box) {
    const n0 = badHeads(placedBefore), n1 = badHeads(placedAfter);
    checks.push(n1 === 0 ? { ok: true, text: tr('Pixelprüfung ohne Widerspruch') }
      : { ok: false, text: n1 === 1 ? tr`1 Notenkopf passt nicht zum Bild (vorher ${n0})` : tr`${n1} Notenköpfe passen nicht zum Bild (vorher ${n0})` });
  }
  if (confidence === 'low') checks.push({ ok: false, text: tr('Claude ist sich bei dieser Lesart unsicher') });
  return { ok: checks.every((c) => c.ok), checks, rhythm: r.status };
}

// ---------------------------------------------------------------------------------------------
// Sicherheit eines Vorschlags

/**
 * Wie dringend sollte ein Mensch den Vorschlag ansehen?
 *
 *   sure     jede Änderung ist durch eine Messung am Bild oder die Taktlänge gestützt
 *   look     nichts spricht dagegen, aber mindestens eine Änderung lässt sich lokal nicht nachprüfen
 *   critical eine Prüfung widerspricht, oder Claude ist selbst unsicher
 *
 * Das ist keine gemessene Trefferquote. Claudes eigene Angabe kann nur herabstufen, nie heraufstufen.
 *
 * @param {{checks:Array<{ok:boolean,text:string}>, diff:ReturnType<typeof diffReadings>, before:object, confidence:string,
 *   printed?:boolean (alle Tonhöhen des neuen Takts stehen so in der PDF), rhythmBefore?:string, placedBefore?:object, placedAfter?:object, ids?:Set<string>,
 *   suspicionBefore?:{p:number,level:null|string,hints:Array<{code:string}>}, suspicionAfter?:{p:number,level:null|string,hints:Array<{code:string,text:string}>}}} o
 * @returns {{level:'sure'|'look'|'critical', reasons:string[]}}
 */
export function trust({ checks, diff, before, confidence, filled = [], rhythmBefore, placedAfter, ids = new Set(), suspicionBefore, suspicionAfter, printed = false }) {
  const critical = checks.filter((c) => !c.ok).map((c) => c.text);
  const look = [];
  if (!placedAfter?.box) critical.push(tr('Der Takt liegt auf keinem Kasten der Seite, das Bild lässt sich nicht vergleichen'));
  if (!suspicionAfter) look.push(tr('Der Fehlerverdacht ließ sich nicht berechnen'));
  else if (suspicionAfter.level === 'high') critical.push(tr('Der Takt sieht auch nach der Korrektur falsch gelesen aus'));
  else if (suspicionAfter.level) look.push(tr('Der Takt bleibt auch nach der Korrektur auffällig'));
  if (filled.length) look.push(tr`Die letzte Pause in Zeile ${filled.join(tr(' und '))} hat Leggio ergänzt, damit die Gruppe über beide Zeilen aufgeht`);
  if (confidence === 'medium') look.push(tr('Claude ist sich nicht ganz sicher'));
  for (const text of new Set((suspicionAfter?.hints || []).filter((h) => !printed || h.code === 'tie').map((h) => h.text))) look.push(text);

  const values = diff.filter((d) => ['value', 'moved', 'added', 'removed'].includes(d.kind) || (d.kind === 'pitch' && d.from.value !== d.to.value));
  if (values.some((d) => !(d.to || d.from).grace) && !RHYTHM_BAD.has(rhythmBefore)) look.push(tr('Notenwerte oder Notenzahl ändern sich, obwohl die Taktlänge schon vorher aufging'));
  if (diff.some((d) => d.kind === 'tie' || (d.kind === 'added' && d.to.tie !== 'none'))) look.push(tr('Haltebögen lassen sich am Bild nicht nachprüfen'));
  if (!printed && diff.some((d) => d.kind === 'removed' && d.from.chord)) look.push(tr('Ob ein entfallener Akkordton wirklich fehlt, lässt sich nicht nachprüfen'));
  if (!printed && diff.some((d) => (d.to || d.from).grace)) look.push(tr('Vorschlagsnoten lassen sich am Bild kaum nachprüfen'));
  // Gleiche Stufe, anderes Vorzeichen: der Kopf sitzt gleich, die Kopfprüfung sagt dazu nichts
  const signs = diff.filter((d) => d.kind === 'pitch' && d.from.pitch.replace(/[#b]/g, '') === d.to.pitch.replace(/[#b]/g, ''));
  if (!printed && signs.length && !suspicionBefore?.hints?.some((h) => h.code === 'accidental')) look.push(tr('Ein Vorzeichen ändert sich, am Bild war es vorher nicht aufgefallen'));
  if (!printed && placedAfter?.notes?.some((n) => ids.has(n.id) && !n.rest && n.check !== 'ok')) look.push(tr('Ein geänderter Notenkopf ist im Bild nicht deutlich zu finden'));
  const total = before.staves.reduce((s, x) => s + x.voices.reduce((k, v) => k + v.length, 0), 0);
  if (diff.length > Math.max(3, total / 2)) look.push(tr('Mehr als die Hälfte des Takts ändert sich'));
  return { level: critical.length ? 'critical' : look.length ? 'look' : 'sure', reasons: [...new Set([...critical, ...look])] };
}
