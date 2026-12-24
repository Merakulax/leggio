import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../src/omr/readingedit.js';
import { applyCorrection, currentReading, diffReadings, trust } from '../src/omr/correct.js';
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
