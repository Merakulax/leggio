import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../src/omr/readingedit.js';
import { applyShown, openPoints, signDiffs } from '../src/omr/editcheck.js';
import { makeContext } from '../src/omr/repairs.js';
import { applyCorrection, currentReading, diffReadings, quarters, trust } from '../src/omr/correct.js';
import { readingToText } from '../src/score/takt.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { extractNotes } from '../src/omr/notes.js';

const demo = readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8');
const n = (pitch, duration = 'quarter', o = {}) => ({ pitch, duration, dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none', ...o });
const reading = (...notes) => ({ staves: [{ staff: 1, voices: [notes] }] });
const pitches = (r) => r.staves[0].voices[0].map((x) => `${x.chord ? '+' : ''}${x.pitch}/${x.duration}${'.'.repeat(x.dots)}`);

test('Notenwert und Punkt gelten für den ganzen Akkord, das Original bleibt unverändert', () => {
  const r = E.tag(reading(n('C4'), n('E4', 'quarter', { chord: true }), n('G4'))), sel = new Set([r.staves[0].voices[0][1].u]);
  assert.deepEqual(pitches(E.setValues(r, sel, { duration: 'eighth', dots: 1 })), ['C4/eighth.', '+E4/eighth.', 'G4/quarter']);
  assert.deepEqual(pitches(r), ['C4/quarter', '+E4/quarter', 'G4/quarter']);
  assert.deepEqual(pitches(E.moveSteps(r, sel, 1, 1)), ['C4/quarter', '+F#4/quarter', 'G4/quarter'], 'Stufen folgen der Vorzeichnung');
  assert.deepEqual(pitches(E.removeNotes(r, new Set(r.staves[0].voices[0].map((x) => x.u)))), ['rest/whole']);
  assert.deepEqual(E.lengths(r, [3, 4]), [{ staff: 1, voice: 0, want: 3, sum: 2 }]);
});

test('Bearbeiteter Takt landet richtig in der MusicXML, jede Stelle findet ihre Note', () => {
  const ex = extractNotes(demo), mi = 2, before = currentReading(demo, ex, mi);
  const k = before.staves[0].voices[0].findIndex((x) => x.duration === 'quarter');
  E.tag(before);
  const s = { reading: E.setValues(before, new Set([before.staves[0].voices[0][k].u]), { duration: 'eighth' }) };
  s.reading.staves[0].voices[0].splice(k + 1, 0, n('rest', 'eighth'));
  const { xml } = applyCorrection(demo, ex, mi, s.reading);
  const now = extractNotes(xml);
  assert.equal(readingToText(currentReading(xml, now, mi)), readingToText(s.reading));
  assert.equal(checkRhythm(xml).measures[mi].status, 'ok');
  const ids = E.idsOf(s.reading, now.measures[mi]);
  assert.equal(ids.size, s.reading.staves.reduce((c, x) => c + x.voices.reduce((q, v) => q + v.length, 0), 0));
});

test('Sicherheit: nur gestützte Änderungen sind sicher, Widerspruch ist kritisch', () => {
  const a = reading(n('C4'), n('E4'), n('G4'), n('C5')), good = { box: {}, notes: [{ id: 'x', check: 'ok' }] };
  const calm = { p: 0.05, level: null, hints: [] };
  const base = (b) => ({ checks: [{ ok: true, text: '' }], diff: diffReadings(a, b), before: a, confidence: 'high', rhythmBefore: 'ok', placedAfter: good, ids: new Set(['x']), suspicionBefore: calm, suspicionAfter: calm });
  const pitch = base(reading(n('D4'), n('E4'), n('G4'), n('C5')));
  assert.equal(trust(pitch).level, 'sure');
  assert.equal(trust({ ...pitch, confidence: 'medium' }).level, 'look');
  assert.equal(trust({ ...pitch, checks: [{ ok: false, text: 'Taktlänge' }] }).level, 'critical');
  assert.equal(trust({ ...pitch, suspicionAfter: { p: 0.6, level: 'high', hints: [] } }).level, 'look');
  assert.equal(trust({ ...pitch, placedAfter: { box: {}, notes: [{ id: 'x', check: 'weak' }] } }).level, 'look');
  assert.equal(trust({ ...pitch, doubts: [{ level: 'ask', text: 'Tonart?' }] }).level, 'look');
  assert.deepEqual(trust({ ...pitch, doubts: [{ level: 'against', text: 'Auflöser' }] }), { level: 'critical', reasons: ['Auflöser'] });
  const value = base(reading(n('C4', 'eighth'), n('E4'), n('G4'), n('C5')));
  assert.equal(trust(value).level, 'look');
  assert.equal(trust({ ...value, misfits: [2, 0] }).level, 'sure'); // vorher lagen Noten neben den Köpfen, jetzt nicht mehr
  const chord = reading(n('C4'), n('E4', 'quarter', { chord: true }), n('G4'));
  const gone = trust({ ...pitch, before: chord, rhythmBefore: 'over', diff: diffReadings(chord, reading(n('C4'), n('G4'))) });
  assert.ok(gone.reasons.some((r) => /Akkordton/.test(r)), gone.reasons.join());
});

test('Auswahl: Vorzeichen, Oktave, Schlüssel und 8va für mehrere Noten auf einmal', () => {
  const r = E.tag(reading(n('B4'), n('C5'), n('E5', 'quarter', { chord: true }), n('B4'))), v = r.staves[0].voices[0], sel = new Set([v[0].u, v[3].u]);
  assert.deepEqual(pitches(E.setAlter(r, sel, -2)), ['Bbb4/quarter', 'C5/quarter', '+E5/quarter', 'Bbb4/quarter']);
  assert.deepEqual(pitches(E.moveOctave(r, sel, 1)), ['B5/quarter', 'C5/quarter', '+E5/quarter', 'B5/quarter']);
  assert.deepEqual(pitches(E.readWithClef(r, sel, E.BASS, 0)), ['D3/quarter', 'C5/quarter', '+E5/quarter', 'D3/quarter']);
  const up = E.setOttava(r, sel, 1, 0);
  assert.deepEqual(pitches(up), ['B5/quarter', 'C5/quarter', '+E5/quarter', 'B5/quarter']);
  assert.deepEqual(pitches(E.setOttava(up, sel, 0, 0)), pitches(r));
  assert.equal(E.stepOf('B5', up.staves[0].voices[0][0].clef), E.stepOf('B4', E.TREBLE));
});

test('N-tole über zwei Zeilen wird mit Pausen auf ihre Zählzeit ergänzt', () => {
  const r = E.tag(reading(n('rest', 'half'), n('rest', '16th'), n('E5', '16th'), n('C5', '16th'))), v = r.staves[0].voices[0];
  const t = E.setTuplet(r, new Set([v[2].u, v[3].u]), 3), sum = (x) => x.reduce((q, m) => q + (m.chord ? 0 : quarters(m)), 0);
  assert.ok(Math.abs(sum(t.staves[0].voices[0]) - 2.5) < 1e-6);
  assert.deepEqual(t.staves[0].voices[0].slice(-2).map((m) => m.tuplet), [3, 3]);
  const five = E.tag(reading(...['C4', 'D4', 'E4', 'F4', 'G4'].map((p) => n(p, '16th'))));
  assert.ok(Math.abs(sum(E.setTuplet(five, new Set(E.allNotes(five).map((x) => x.n.u)), 5).staves[0].voices[0]) - 1) < 1e-6);
});

test('Note an eine Zählzeit setzen: Akkordton, eigene Stimme, Vorschlag, Lücke', () => {
  const r = E.tag(reading(n('C4'), n('rest'), n('E4', 'half')));
  assert.deepEqual(pitches(E.placeAt(r, 1, 0, n('E4'))), ['C4/quarter', '+E4/quarter', 'rest/quarter', 'E4/half']);
  assert.deepEqual(pitches(E.placeAt(r, 1, 1, n('D4', 'eighth'))), ['C4/quarter', 'D4/eighth', 'rest/eighth', 'E4/half']);
  assert.equal(E.placeAt(r, 1, 0, n('C5', 'whole')).staves[0].voices.length, 2);
  const g = E.placeAt(r, 1, 0, n('B3', '16th', { grace: true }));
  assert.deepEqual(g.staves[0].voices[0].slice(0, 2).map((m) => m.grace), [true, false]);
  const back = E.setGrace(g, new Set([g.staves[0].voices[0][0].u]), false);
  assert.equal(back.staves[0].voices[0][0].grace, false);
});

test('Löschen lässt nachrücken oder die Zeit stehen, Stimmen lassen sich trennen und entfernen', () => {
  const r = E.tag(reading(n('C4'), n('G4', 'quarter', { chord: true }), n('D4'))), v = r.staves[0].voices[0];
  assert.deepEqual(pitches(E.removeNotes(r, new Set([v[0].u]))), ['G4/quarter', 'D4/quarter']);
  assert.deepEqual(pitches(E.removeNotes(r, new Set([v[2].u]), true)), ['C4/quarter', '+G4/quarter', 'rest/quarter']);
  const two = E.toVoice(r, new Set([v[1].u]), 1);
  assert.deepEqual(two.staves[0].voices.map((x) => x[0].pitch), ['C4', 'G4']);
  assert.equal(E.removeVoice(two, 1, 1).staves[0].voices.length, 1);
  assert.deepEqual(pitches(E.fillVoice(r, 1, 0, 4)).slice(-1), ['rest/half']);
});

test('N-tole über zwei Zeilen ist eine Gruppe: jede Note beginnt an ihrer Stelle, falsche Punkte fallen weg', () => {
  // Takt 11 im Prüfstück: ges rechts, es und c links bilden eine Sechzehntel-Triole ab Zählzeit 3,5
  const r = E.tag({ staves: [
    { staff: 1, voices: [[n('rest', 'half'), n('rest', 'eighth'), n('G5', '16th')]] },
    { staff: 2, voices: [[n('rest', 'half'), n('rest', 'eighth', { dots: 1 }), n('E5', '16th'), n('C5', '16th', { dots: 1 }), n('rest', 'eighth')]] },
  ] });
  const x = { G5: 100, E5: 120, C5: 140 }, ids = E.allNotes(r).filter((o) => x[o.n.pitch]), at = new Map(ids.map((o) => [o.n.u, x[o.n.pitch]]));
  const t = E.setTupletAcross(r, new Set(at.keys()), 3, (u) => at.get(u), 10, 4);
  const starts = (v) => { let q = 0; return v.flatMap((m) => { const on = q; q += quarters(m); return m.pitch === 'rest' ? [] : [`${m.pitch}@${on.toFixed(3)}`]; }); };
  assert.deepEqual(starts(t.staves[0].voices[0]), ['G5@2.500']);
  assert.deepEqual(starts(t.staves[1].voices[0]), ['E5@2.667', 'C5@2.833']);
  assert.ok(E.allNotes(t).filter((o) => at.has(o.n.u)).every((o) => o.n.tuplet === 3 && !o.n.dots));
  assert.ok(Math.abs(t.staves[1].voices[0].reduce((q, m) => q + quarters(m), 0) - 4) < 1e-6, 'die Pause danach füllt den Takt');
  assert.equal(E.allNotes(r).some((o) => o.n.tuplet), false, 'das Original bleibt');
});

test('Zu einer Stimme: Reihenfolge wie im Bild, Übereinanderstehendes wird Akkord', () => {
  const r = E.tag({ staves: [{ staff: 1, voices: [[n('A2'), n('A2'), n('A2')], [n('rest', 'half'), n('A3'), n('A3'), n('C4', 'half')]] }] });
  const xs = [10, 50, 90, 0, 30, 70, 90], at = new Map(E.allNotes(r).map((o, i) => [o.n.u, xs[i]]));
  const m = E.mergeVoices(r, 1, (u) => at.get(u), 5, 4);
  assert.equal(m.staves[0].voices.length, 1);
  assert.deepEqual(pitches(m), ['A2/quarter', 'A3/quarter', 'A2/quarter', 'A3/quarter', 'A2/quarter', '+C4/quarter']);
});

test('Eine leere Zeile bekommt durch Änderungen anderswo keine Pause', () => {
  const r = E.tag({ staves: [{ staff: 1, voices: [[n('C4')]] }, { staff: 2, voices: [] }] });
  assert.deepEqual(E.setValues(r, new Set([r.staves[0].voices[0][0].u]), { dots: 1 }).staves[1].voices, []);
});

/** Kontext wie aus repairs.js: Noten in Spalten zu 40, jede mit gedrucktem Zeichen und Prüfergebnis. */
function context(r, signs, checks = []) {
  E.tag(r, [E.TREBLE]);
  const all = E.allNotes(r);
  return makeContext({ reading: r, timeSig: [4, 4], fifths: 0, s: 10, printed: [],
    pos: new Map(all.map((o, i) => [o.n.u, { x: 100 + i * 40, y: E.stepOf(o.n.pitch, o.n.clef) * 5, check: checks[i] || 'ok', staff: 1 }])),
    signs: new Map(all.map((o, i) => [o.n.u, signs[i] || { alter: null, p: 1 }])) });
}

test('Vorzeichen anders gedruckt: Es gilt weiter, auch wenn später nur Undeutliches zu sehen ist', () => {
  const r = reading(n('B4'), n('B4'), n('C5'), n('B4')), c = context(r, [{ alter: -2, p: 1 }, { alter: null, p: 0.5 }]);
  assert.deepEqual([...signDiffs(c).values()], [-2, -2, -2]);
  const own = context(reading(n('B4'), n('B4')), [{ alter: -2, p: 1 }, { alter: 0, p: 0.95 }]);
  assert.equal(signDiffs(own).size, 1, 'ein eigenes Auflösungszeichen beendet es');
});

test('Offene Stellen: Länge, Noten ohne Kopf und freie Köpfe zählen, nur dann ist nichts offen', () => {
  const full = context(reading(n('C5'), n('D5'), n('E5'), n('F5')), []);
  assert.equal(openPoints(full, [], new Map()).none, true);
  assert.equal(openPoints(full, [{}], new Map()).none, false);
  const bad = openPoints(context(reading(n('C5'), n('D5'), n('E5')), [], ['ok', 'nohead']), [], new Map());
  assert.equal(bad.lost.length, 1);
  assert.deepEqual(bad.length, [{ staff: 1, voice: 0, d: -1 }]);
  assert.equal(bad.none, false);
});

test('Die passenden übernehmen heißt: nur, was in der Liste stand', () => {
  const f = (title, sure = true) => ({ kind: 'value', title, sure, reading: title });
  // Nach jedem Schritt taucht ein neuer sicherer Vorschlag auf, und B ist nach A nicht mehr sicher
  const applied = [], find = () => [f('neu'), f('B', false), f('C')];
  const end = applyShown('start', [f('A'), f('B'), f('C')], find, (x) => { applied.push(x.title); return x.reading; });
  assert.deepEqual(applied, ['A', 'C']);
  assert.equal(end, 'C');
});

test('Pausen ausblenden und wieder zeigen; Noten bleiben unberührt', () => {
  const r = E.tag(reading(n('rest'), n('C5', 'half', { dots: 1 }))), all = new Set(E.allNotes(r).map((x) => x.n.u));
  const off = E.setHidden(r, all, true), [rest, tone] = off.staves[0].voices[0];
  assert.equal(rest.hidden, true);
  assert.equal('hidden' in tone, false);
  assert.equal(E.setHidden(off, all, false).staves[0].voices[0][0].hidden, false);
});

test('Nur eine Pause ausgeblendet: Das wird geschrieben und wieder gelesen', () => {
  // Erste Note zur Pause machen, dann nur diese ausblenden und wieder zeigen
  const lay = (xml, fn) => { const x = extractNotes(xml), r = E.tag(currentReading(xml, x, 0)); return applyCorrection(xml, x, 0, fn(r, new Set([r.staves[0].voices[0][0].u]))).xml; };
  const seen = (xml) => currentReading(xml, extractNotes(xml), 0).staves[0].voices[0][0];
  const rest = lay(demo, (r, s) => E.removeNotes(r, s, true)), off = lay(rest, (r, s) => E.setHidden(r, s, true)), on = lay(off, (r, s) => E.setHidden(r, s, false));
  assert.deepEqual([seen(rest).pitch, !!seen(rest).hidden, !!seen(off).hidden, !!seen(on).hidden], ['rest', false, true, false]);
  // Eine Lesung ohne Angabe (Claude) deckt Füllpausen nicht auf
  assert.equal(lay(off, (r) => { delete r.staves[0].voices[0][0].hidden; return r; }), off);
});
