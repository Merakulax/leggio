import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyCorrection, completeTuplets, currentReading } from '../src/omr/correct.js';
import { lengths } from '../src/omr/readingedit.js';
import { rhythmStrip, tupletSpans } from '../src/omr/rhythmstrip.js';
import { extractNotes, measureToText } from '../src/omr/notes.js';
import { checkRhythm, lengthMark } from '../src/score/rhythmcheck.js';

// Vier Quintolen über beide Zeilen, Violinschlüssel unten vor der zweiten. Die Partitur hat sie als
// gewöhnliche Sechzehntel (20/16), in der Lesung fehlt unten die letzte Pause.
const file = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const XML = file('quintolen.musicxml'), READING = JSON.parse(file('quintolen.json')), MI = 6, SIG = [4, 4];
const lower = (xml) => extractNotes(xml).measures[MI].notes.filter((n) => n.staff === 1 && !n.rest).map((n) => `${n.step}${n.octave}${n.clef.sign}`);

test('Schlüsselwechsel bleibt vor derselben Note, wenn sich die Notenwerte davor ändern', () => {
  const { xml } = applyCorrection(XML, extractNotes(XML), MI, READING);
  assert.deepEqual(lower(xml), lower(XML));
  assert.deepEqual(lower(xml).slice(1, 3), ['E3F', 'A3G']);
});

test('Fehlende letzte Pause einer N-tole über beide Zeilen wird ergänzt, sonst nichts', () => {
  const { reading, filled } = completeTuplets(READING, SIG);
  assert.deepEqual(filled, [2]);
  assert.deepEqual(lengths(reading, SIG).map((l) => Math.round(l.sum * 1e6) / 1e6), [4, 4]);
  const last = reading.staves[1].voices[0].at(-1);
  assert.deepEqual([last.pitch, last.duration, last.dots, last.tuplet], ['rest', 'eighth', 1, 5]);
  assert.equal(checkRhythm(applyCorrection(XML, extractNotes(XML), MI, reading).xml).measures[MI].status, 'ok');
  // Mitten im Takt fehlt etwas, oder in der anderen Zeile steht dort nichts: nicht raten
  const hole = structuredClone(READING); hole.staves[1].voices[0].splice(2, 1);
  assert.deepEqual(completeTuplets(hole, SIG).filled, []);
  const alone = structuredClone(READING); alone.staves[0].voices[0] = [{ ...last, duration: 'whole', dots: 0, tuplet: 0 }];
  assert.deepEqual(completeTuplets(alone, SIG).filled, []);
});

test('Marke am Takt und Längenstreifen', () => {
  const rc = checkRhythm(XML).measures[MI];
  assert.equal(lengthMark(rc), '+1/4');
  const short = checkRhythm(applyCorrection(XML, extractNotes(XML), MI, READING).xml).measures[MI];
  assert.equal(lengthMark(short), '−3/20');
  assert.match(short.reason, /Zeile 2.*fehlen 3\/20 am Taktende/);
  assert.deepEqual(tupletSpans(READING.staves[0].voices[0]).map((s) => s.tuplet), [5, 5, 5, 5]);
  const html = rhythmStrip(READING, SIG, { bad: true });
  assert.match(html, /gap bad/);
  assert.match(html, /3\/20 fehlen/);
  assert.match(rhythmStrip(currentReading(XML, extractNotes(XML), MI), SIG), /over/);
});

test('Text für Claude nennt die N-tole', () => {
  const { xml } = applyCorrection(XML, extractNotes(XML), MI, READING);
  assert.match(measureToText(extractNotes(xml).measures[MI]), /F4\/16\(5\)/);
});
