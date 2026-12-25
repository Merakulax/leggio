import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../src/omr/readingedit.js';
import { applyCorrection, currentReading, diffReadings, quarters, trust } from '../src/omr/correct.js';
import { readingToText } from '../src/score/takt.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { extractNotes } from '../src/omr/notes.js';

const demo = readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8');
const n = (pitch, duration = 'quarter', o = {}) => ({ pitch, duration, dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none', ...o });
const reading = (...notes) => ({ staves: [{ staff: 1, voices: [notes] }] });
const at = (index, voice = 0, staff = 1) => ({ staff, voice, index });
const pitches = (r) => r.staves[0].voices[0].map((x) => `${x.chord ? '+' : ''}${x.pitch}/${x.duration}${'.'.repeat(x.dots)}`);

test('Notenwert, Punkt und Pause gelten für den ganzen Akkord, das Original bleibt unverändert', () => {
  const r = reading(n('C4'), n('E4', 'quarter', { chord: true }), n('G4'));
  assert.deepEqual(pitches(E.setDuration(r, at(1), 'eighth').reading), ['C4/eighth', '+E4/eighth', 'G4/quarter']);
  assert.deepEqual(pitches(E.toggleDot(r, at(0)).reading), ['C4/quarter.', '+E4/quarter.', 'G4/quarter']);
  const rest = E.toggleRest(r, at(1), 'C5');
  assert.deepEqual(pitches(rest.reading), ['rest/quarter', 'G4/quarter']);
  assert.deepEqual(rest.at, at(0));
  assert.deepEqual(pitches(E.toggleRest(rest.reading, rest.at, 'C5').reading), ['C5/quarter', 'G4/quarter']);
  assert.deepEqual(pitches(r), ['C4/quarter', '+E4/quarter', 'G4/quarter']);
});

test('Tonhöhe: Stufen folgen der Vorzeichnung, Dopplungen im Akkord werden abgelehnt', () => {
  assert.deepEqual(pitches(E.movePitch(reading(n('E4')), at(0), 1, 1).reading), ['F#4/quarter']);
  assert.deepEqual(pitches(E.alterPitch(reading(n('E4')), at(0), -1).reading), ['Eb4/quarter']);
  const chord = reading(n('C4'), n('D4', 'quarter', { chord: true }));
  assert.deepEqual(pitches(E.movePitch(chord, at(0), 1).reading), pitches(chord));
});

test('Löschen: Akkordton, Hauptton, letzte Note der Zeile', () => {
  const chord = reading(n('C4'), n('E4', 'quarter', { chord: true }), n('G4'));
  assert.deepEqual(pitches(E.removeNote(chord, at(1)).reading), ['C4/quarter', 'G4/quarter']);
  assert.deepEqual(pitches(E.removeNote(chord, at(0)).reading), ['E4/quarter', 'G4/quarter']);
  const last = E.removeNote(reading(n('C4')), at(0));
  assert.deepEqual(pitches(last.reading), ['rest/whole']);
  assert.deepEqual(pitches(E.insertNote(last.reading, last.at, { pitch: 'D4', duration: 'half' }).reading), ['D4/half']);
});

test('Einfügen, Akkordton, Haltebogen, Schrittfolge und Länge', () => {
  const r = reading(n('C4'), n('E4', 'quarter', { chord: true }), n('C4'));
  assert.deepEqual(pitches(E.insertNote(r, at(0), { pitch: 'rest', duration: 'eighth' }).reading), ['C4/quarter', '+E4/quarter', 'rest/eighth', 'C4/quarter']);
  assert.deepEqual(pitches(E.insertNote(r, at(1), { pitch: 'D4', duration: 'eighth' }, { before: true }).reading), ['D4/eighth', 'C4/quarter', '+E4/quarter', 'C4/quarter']);
  assert.deepEqual(pitches(E.addChordTone(r, at(2), 'G4').reading), ['C4/quarter', '+E4/quarter', 'C4/quarter', '+G4/quarter']);
  const tied = E.toggleTie(r, at(0)).reading;
  assert.deepEqual(tied.staves[0].voices[0].map((x) => x.tie), ['start', 'none', 'stop']);
  assert.deepEqual(E.toggleTie(tied, at(0)).reading.staves[0].voices[0].map((x) => x.tie), ['none', 'none', 'none']);
  assert.deepEqual(E.step(r, at(2), 1), at(2));
  assert.deepEqual(E.lengths(r, [3, 4]), [{ staff: 1, voice: 0, want: 3, sum: 2 }]);
});

test('Bearbeiteter Takt landet richtig in der MusicXML, jede Stelle findet ihre Note', () => {
  const ex = extractNotes(demo), mi = 2, before = currentReading(demo, ex, mi);
  const k = before.staves[0].voices[0].findIndex((x) => x.duration === 'quarter');
  let s = E.setDuration(before, at(k), 'eighth');
  s = E.insertNote(s.reading, s.at, { pitch: 'rest', duration: 'eighth' });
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
  assert.equal(trust({ ...pitch, suspicionAfter: { p: 0.6, level: 'high', hints: [] } }).level, 'critical');
  assert.equal(trust({ ...pitch, placedAfter: { box: {}, notes: [{ id: 'x', check: 'weak' }] } }).level, 'look');
  assert.equal(trust(base(reading(n('C#4'), n('E4'), n('G4'), n('C5')))).level, 'look'); // Vorzeichen ohne Beleg im Bild
  const value = base(reading(n('C4', 'eighth'), n('E4'), n('G4'), n('C5')));
  assert.equal(trust(value).level, 'look');
  const chord = reading(n('C4'), n('E4', 'quarter', { chord: true }), n('G4'));
  const gone = trust({ ...pitch, before: chord, rhythmBefore: 'over', diff: diffReadings(chord, reading(n('C4'), n('G4'))) });
  assert.ok(gone.reasons.some((r) => /Akkordton/.test(r)), gone.reasons.join());
  assert.equal(trust(base(reading(n('C4', 'quarter', { tie: 'start' }), n('E4'), n('G4'), n('C5')))).level, 'look');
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
