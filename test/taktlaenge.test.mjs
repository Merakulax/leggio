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

const val = (pitch, duration, tuplet = 0, dots = 0) => ({ pitch, duration, dots, chord: false, grace: false, tuplet, tie: 'none' });
const REST3 = val('rest', 'half', 0, 1);

test('Ergänzte Pausen gehen genau auf und bleiben in ihrer N-tole', () => {
  for (const [n, unit, below, above] of [[9, '32nd', 1, 8], [6, '16th', 3, 3], [11, '32nd', 4, 7], [9, '32nd', 4, 5]]) {
    const run = (p, k) => Array.from({ length: k }, () => val(p, unit, n));
    const { reading, filled } = completeTuplets({ staves: [
      { staff: 1, voices: [[REST3, ...run('rest', below), ...run('C5', above)]] },
      { staff: 2, voices: [[REST3, ...run('C3', below)]] },
    ] }, SIG);
    assert.deepEqual(filled, [2], `${n}-tole`);
    assert.ok(reading.staves[1].voices[0].slice(1).every((x) => x.tuplet === n), `${n}-tole bleibt ganz`);
    for (const l of lengths(reading, SIG)) assert.ok(Math.abs(l.sum - 4) < 1e-6, `${n}-tole: ${l.sum}`);
  }
});

test('Zwei ergänzte Stimmen derselben Zeile nennen die Zeile einmal', () => {
  const two = [val('C3', '16th', 5), val('E3', '16th', 5)];
  const { filled } = completeTuplets({ staves: [
    { staff: 1, voices: [[REST3, val('rest', 'eighth', 5), val('C5', '16th', 5), val('D5', '16th', 5), val('E5', '16th', 5)]] },
    { staff: 2, voices: [[REST3, ...two], [REST3, ...two]] },
  ] }, SIG);
  assert.deepEqual(filled, [2]);
});

// Zeile 1 steht zuerst im Takt; Schlüssel und 8va von Zeile 2 dürfen nicht in ihren Notenstrom geraten
const n2 = (step, type, dur, staff) => `<note><pitch><step>${step}</step><octave>${staff === 1 ? 5 : 3}</octave></pitch><duration>${dur}</duration><voice>${staff}</voice><type>${type}</type><staff>${staff}</staff></note>`;
const two = (low) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>${['C', 'D', 'E', 'F'].map((s) => n2(s, 'quarter', 2, 1)).join('')}<backup><duration>8</duration></backup>${low}</measure></part></score-partwise>`;
const CLEF = '<attributes><clef number="2"><sign>G</sign><line>2</line></clef></attributes>';
const OCT = (t) => `<direction><direction-type><octave-shift type="${t}" size="8" number="1"/></direction-type><staff>2</staff></direction>`;
const TOP = { staff: 1, voices: [['C5', 'D5', 'E5', 'F5'].map((p) => val(p, 'quarter'))] };
const fix = (xml, low) => extractNotes(applyCorrection(xml, extractNotes(xml), 0, { staves: [TOP, { staff: 2, voices: [low] }] }).xml).measures[0].notes
  .filter((n) => n.staff === 1 && !n.rest).map((n) => `${n.step}${n.clef.sign}${n.clef.octaveChange}`);

test('Schlüssel der unteren Zeile landet nicht im Strom der oberen', () => {
  const xml = two(n2('C', 'quarter', 2, 2) + CLEF + n2('D', 'quarter', 2, 2) + n2('E', 'half', 4, 2));
  // Zählzeit 2 gibt es danach nur noch oben
  assert.deepEqual(fix(xml, [val('C3', 'half'), val('D3', 'quarter'), val('E3', 'quarter')]), ['CF0', 'DG0', 'EG0']);
  // keine Note wiedererkannt: trotzdem in der eigenen Zeile
  assert.deepEqual(fix(xml, [val('A3', 'half'), val('B3', 'half')]).length, 2);
  assert.equal(fix(xml, [val('A3', 'half', 0, 1), val('B3', 'quarter')])[0], 'AG0');
});

test('8va-Ende nach der letzten Note bleibt dahinter', () => {
  const xml = two(OCT('down') + n2('C', 'quarter', 2, 2) + n2('D', 'quarter', 2, 2) + OCT('stop'));
  assert.deepEqual(fix(xml, [val('C3', 'half'), val('D3', 'half')]), ['CF1', 'DF1']);
});
