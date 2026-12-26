import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../src/omr/readingedit.js';
import * as R from '../src/omr/repairs.js';
import { glyphMarks, glyphSign } from '../src/omr/glyphmarks.js';
import { writeClefs } from '../src/omr/clefmarks.js';
import { applyCorrection, currentReading, quarters } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';

const S = 10;
const n = (pitch, duration = 'quarter', o = {}) => ({ pitch, duration, dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none', ...o });
const reading = (...staves) => ({ staves: staves.map((voices, i) => ({ staff: i + 1, voices })) });
/** Kopf im Druck: Zeile (0-basiert), Spalte, Tonhöhe unter einem Schlüssel. */
const head = (staff, x, pitch, clef = staff ? E.BASS : E.TREBLE) => { const k = E.stepOf(pitch, clef); return { staff, x, y: staff * 200 + k * 5, k, score: 1, clear: true }; };
/**
 * Bild und Lesung zusammenbringen wie editfacts.js. `cols[Zeile][Stimme]` = Spalte je Anschlag; ohne Angabe
 * liegt der i-te Anschlag in der i-ten Spalte.
 */
function facts(r, printed, { signs = {}, cols, ...more } = {}) {
  E.tag(r, [E.TREBLE, E.BASS]);
  const pos = new Map(), sg = new Map();
  for (const st of r.staves) st.voices.forEach((v, vi) => {
    let i = -1;
    for (const m of v) {
      if (!m.chord) i++;
      if (E.isRest(m)) continue;
      const x = cols?.[st.staff - 1]?.[vi]?.[i] ?? 100 + i * 40, k = E.stepOf(m.pitch, m.clef);
      const hit = printed.some((h) => h.staff === st.staff - 1 && Math.abs(h.x - x) < 5 && h.k === k);
      pos.set(m.u, { x, y: (st.staff - 1) * 200 + k * 5, check: hit ? 'ok' : 'nohead', staff: st.staff });
      const s = signs[`${st.staff}:${x}:${k}`];
      sg.set(m.u, s === undefined ? { alter: null, p: 1 } : { alter: s, p: 1 });
    }
  });
  return { reading: r, timeSig: [4, 4], fifths: 0, s: S, pos, signs: sg, printed, ...more };
}
const row = (staff, pitches, clef) => pitches.map((p, i) => head(staff, 100 + i * 40, p, clef));
const sure = (f) => R.findRepairs(f).filter((r) => r.sure);
const pitches = (r, staff = 1, voice = 0) => r.staves[staff - 1].voices[voice].map((m) => m.pitch);

test('Stimmt der Takt, gibt es nichts vorzuschlagen', () => {
  const p = ['C5', 'D5', 'E5', 'F5'];
  assert.deepEqual(R.findRepairs(facts(reading([p.map((x) => n(x))]), row(0, p))), []);
});

test('Zu lange Gruppe wird Triole, wenn dann beide Zeilen übereinander stehen', () => {
  const top = ['C5', 'D5', 'E5', 'F5', 'G5', 'A5'], low = ['C3', 'D3', 'E3', 'F3'], x = [100, 140, 160, 180, 220, 260];
  const r = reading([[n('C5'), n('D5', 'eighth'), n('E5', 'eighth'), n('F5', 'eighth'), n('G5'), n('A5')]], [low.map((p) => n(p))]);
  const heads = [...top.map((p, i) => head(0, x[i], p)), ...low.map((p, i) => head(1, [100, 140, 220, 260][i], p))];
  const best = R.findRepairs(facts(r, heads, { cols: [[x], [[100, 140, 220, 260]]] }))[0];
  assert.equal(best.kind, 'tuplet');
  assert.ok(best.sure);
  assert.match(best.title, /Triole/);
  assert.deepEqual(best.reading.staves[0].voices[0].map((m) => m.tuplet), [0, 3, 3, 3, 0, 0]);
  assert.deepEqual(r.staves[0].voices[0].map((m) => m.tuplet), [0, 0, 0, 0, 0, 0], 'das Original bleibt');
});

test('Doppel-b gilt auf seiner Stufe bis zum Taktende, nicht davor und nicht auf anderen Stufen', () => {
  const p = ['B4', 'B4', 'B5', 'B4'], f = facts(reading([p.map((x) => n(x))]), row(0, p), { signs: { [`1:140:${E.stepOf('B4', E.TREBLE)}`]: -2 } });
  const [best] = sure(f);
  assert.equal(best.kind, 'sign');
  assert.deepEqual(pitches(best.reading), ['B4', 'Bbb4', 'B5', 'Bbb4']);
});

test('Undeutliches Vorzeichen ist nur ein Hinweis, nie „passt“', () => {
  const p = ['B4', 'C5', 'D5', 'E5'], f = facts(reading([p.map((x) => n(x))]), row(0, p), { signs: { [`1:100:${E.stepOf('B4', E.TREBLE)}`]: -1 } });
  for (const [u, s] of f.signs) f.signs.set(u, { ...s, p: s.alter === null ? 1 : 0.6 });
  assert.ok(R.findRepairs(f).every((r) => !r.sure));
  for (const [u, s] of f.signs) f.signs.set(u, { ...s, p: s.alter === null ? 1 : 0.45 });
  assert.equal(R.findRepairs(f).length, 0);
});

test('Schlüssel im Bild: Köpfe bleiben und Töne ändern sich, oder umgekehrt, je nachdem was sitzt', () => {
  const low = ['C3', 'D3', 'E3', 'F3'], clefs = [{ staff: 1, x: 90, sign: 'G' }], top = [n('rest', 'whole')];
  // gelesen im Bassschlüssel, die Köpfe sitzen: Töne sind falsch
  const wrong = sure(facts(reading([top], [low.map((p) => n(p))]), row(1, low), { clefs })).find((r) => r.kind === 'clef');
  assert.deepEqual(pitches(wrong.reading, 2), ['A4', 'B4', 'C5', 'D5']);
  // Töne schon richtig, nur der Schlüssel fehlt: Dann dürfen sie sich nicht ändern
  const right = ['A4', 'B4', 'C5', 'D5'], only = sure(facts(reading([top], [right.map((p) => n(p))]), row(1, right, E.TREBLE), { clefs })).find((r) => r.kind === 'clef');
  assert.deepEqual(pitches(only.reading, 2), right);
  assert.ok(only.reading.staves[1].voices[0].every((m) => m.clef.sign === 'G'));
});

test('8va-Strichlinie über den letzten Noten', () => {
  const p = ['C5', 'D5', 'E5', 'F5'], r = sure(facts(reading([p.map((x) => n(x))]), row(0, p), { dashes: [{ staff: 1, dir: 1, x0: 180, x1: 230 }] }))[0];
  assert.equal(r.kind, 'ottava');
  assert.deepEqual(pitches(r.reading), ['C5', 'D5', 'E6', 'F6']);
  assert.deepEqual(r.reading.staves[0].voices[0].map((m) => m.clef.octaveChange), [0, 0, 1, 1]);
});

test('Fehlender Akkordton wird ergänzt, ein Kopf auf freier Zählzeit nur als unsicher', () => {
  const p = ['C5', 'D5', 'E5', 'F5'], heads = [...row(0, p), head(0, 140, 'F5')];
  const best = sure(facts(reading([p.map((x) => n(x))]), heads))[0];
  assert.equal(best.kind, 'add');
  assert.deepEqual(pitches(best.reading), ['C5', 'D5', 'F5', 'E5', 'F5']);
  assert.equal(best.reading.staves[0].voices[0][2].chord, true);
  const three = facts(reading([[n('C5'), n('D5'), n('E5')]]), [...row(0, p.slice(0, 3)), head(0, 300, 'F5')]); // ungleiche Abstände: kein Neuaufbau
  const add = R.findRepairs(three).find((r) => r.kind === 'add');
  assert.equal(add.sure, false);
});

test('Durcheinander gelesene Zeile wird nach den gedruckten Spalten neu aufgebaut', () => {
  const low = ['C3', 'E3', 'G3', 'C4', 'C3', 'E3', 'G3', 'C4'], x = low.map((_, i) => 100 + i * 30);
  const mixed = ['C3', 'E3', 'C4', 'G3', 'G3', 'C3', 'E3', 'G3', 'C4'];
  const r = reading([[n('rest', 'whole')]], [mixed.map((p) => n(p, 'eighth'))]);
  const best = sure(facts(r, low.map((p, i) => head(1, x[i], p)), { cols: [[], [[...x, 340]]] })).find((o) => o.kind === 'rebuild');
  assert.deepEqual(pitches(best.reading, 2), low);
  assert.ok(best.reading.staves[1].voices[0].every((m) => m.duration === 'eighth'));
});

test('Reine Pausenstimme löschen; Bogen im Bild bleibt ein unsicherer Vorschlag', () => {
  const p = ['C5', 'C5', 'E5', 'F5'], r = reading([p.map((x) => n(x)), [n('rest', 'half')]]);
  const all = R.findRepairs(facts(r, row(0, p), { arc: (s, a, b) => a.x === 100 && b?.x === 140 }));
  assert.equal(all.find((o) => o.kind === 'voice').reading.staves[0].voices.length, 1);
  const tie = all.find((o) => o.kind === 'tie');
  assert.equal(tie.sure, false);
  assert.deepEqual(tie.reading.staves[0].voices[0].map((m) => m.tie), ['start', 'stop', 'none', 'none']);
});

test('settle wiederholt einen Vorschlag, bis er nichts mehr ändert', () => {
  const p = ['B4', 'B4', 'C5', 'D5'], k = E.stepOf('B4', E.TREBLE), f = facts(reading([p.map((x) => n(x))]), row(0, p), { signs: { [`1:140:${k}`]: -2 } });
  let calls = 0;
  const first = sure(f)[0], r = R.settle(first, (x) => { calls++; return facts(x, row(0, p), { signs: { [`1:140:${k}`]: -2, [`1:100:${k}`]: -2 } }); });
  assert.deepEqual(pitches(r).slice(0, 2), ['Bbb4', 'Bbb4']);
  assert.ok(calls <= 3);
});

test('Schlüssel und 8va landen in der MusicXML, die Takte danach klingen wie vorher', () => {
  const xml = readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8'), ex = extractNotes(xml), mi = 1;
  const r = E.tag(currentReading(xml, ex, mi), ex.measures[mi].clefs), all = E.allNotes(r).filter((x) => x.staff === 1 && !E.isRest(x.n));
  const sel = new Set(all.slice(-2).map((x) => x.n.u));
  const next = E.setOttava(r, sel, 1, ex.measures[mi].keyFifths || 0);
  const written = writeClefs(applyCorrection(xml, ex, mi, next).xml, mi, next), ex2 = extractNotes(written);
  const midi = (m) => m.notes.filter((x) => !x.rest).map((x) => [x.staff, x.onset, x.midi]);
  ex.measures.forEach((m, i) => { if (i !== mi) assert.deepEqual(midi(ex2.measures[i]), midi(m), `Takt ${m.number}`); });
  const top = ex2.measures[mi].notes.filter((x) => x.staff === 0 && !x.rest), before = ex.measures[mi].notes.filter((x) => x.staff === 0 && !x.rest);
  assert.deepEqual(top.map((x, i) => x.midi - before[i].midi).slice(-3), [0, 12, 12]);
  assert.deepEqual(top.slice(-3).map((x) => x.clef.octaveChange || 0), [0, 1, 1]);
  assert.equal(writeClefs(written, mi, next), written, 'zweimal schreiben ändert nichts');
  // Schlüsselwechsel in der unteren Zeile
  const low = new Set(E.allNotes(r).filter((x) => x.staff === 2).map((x) => x.n.u)), g = E.readWithClef(r, low, E.TREBLE, ex.measures[mi].keyFifths || 0);
  const ex3 = extractNotes(writeClefs(applyCorrection(xml, ex, mi, g).xml, mi, g));
  assert.ok(ex3.measures[mi].notes.filter((x) => x.staff === 1 && !x.rest).every((x) => x.clef.sign === 'G'));
  assert.equal(ex3.measures[mi + 1].notes.find((x) => x.staff === 1 && !x.rest).clef.sign, 'F');
  ex.measures.forEach((m, i) => { if (i !== mi) assert.deepEqual(midi(ex3.measures[i]), midi(m)); });
});

const low4 = () => [n('rest', 'whole')];
const kinds = (f) => R.findRepairs(f).filter((r) => r.sure).map((r) => r.kind);

test('Zwei kurze Stimmen hintereinander sind eine; ohne volle Zeile daneben nur ein Hinweis', () => {
  const p = ['C5', 'D5', 'E5', 'F5'], split = () => [[n('C5'), n('D5')], [n('E5'), n('F5')]], cols = [[[100, 140], [180, 220]]];
  const best = R.findRepairs(facts(reading(split(), [low4()]), row(0, p), { cols }))[0];
  assert.equal(best.kind, 'join');
  assert.ok(best.sure);
  assert.equal(best.reading.staves[0].voices.length, 1);
  assert.deepEqual(pitches(best.reading), p);
  assert.ok(!kinds(facts(reading(split()), row(0, p), { cols })).includes('join'), 'könnte ein Auftakt sein');
});

test('Fehlende Endpause ist belegt, wenn hinter der letzten Note noch ein Zeichen steht', () => {
  const p = ['C5', 'D5', 'E5'], make = (rests) => facts(reading([p.map((x) => n(x))], [low4()]), row(0, p), { rests: () => rests });
  const [best] = sure(make(1));
  assert.deepEqual(pitches(best.reading), [...p, 'rest']);
  assert.equal(sure(make(0)).length, 0);
});

test('Akkordton ohne Kopf wird gelöscht, ein Fleck zwischen zwei Terztönen ist keiner', () => {
  const chord = (extra) => [n('C5'), ...extra.map((x) => n(x, 'quarter', { chord: true })), n('D5'), n('E5'), n('F5')], heads = row(0, ['C5', 'D5', 'E5', 'F5']);
  const [best] = sure(facts(reading([chord(['G5'])]), heads));
  assert.equal(best.kind, 'delete');
  assert.deepEqual(pitches(best.reading), ['C5', 'D5', 'E5', 'F5']);
  const both = [...heads, head(0, 100, 'E5'), head(0, 100, 'D5')];
  assert.deepEqual(R.findRepairs(facts(reading([chord(['E5'])]), both)), []);
});

test('Kleiner Kopf ohne gelesene Note wird Vorschlagsnote, am Schlüssel nicht', () => {
  const p = ['C5', 'D5', 'E5', 'F5'], small = [{ ...head(0, 125, 'E5'), main: 140 }], make = (more) => facts(reading([p.map((x) => n(x))]), row(0, p), { small, ...more });
  const best = R.findRepairs(make({}))[0];
  assert.equal(best.kind, 'grace');
  assert.deepEqual(best.reading.staves[0].voices[0].map((m) => [m.pitch, m.grace]), [['C5', false], ['E5', true], ['D5', false], ['E5', false], ['F5', false]]);
  assert.deepEqual(R.findRepairs(make({ clefs: [{ staff: 0, x: 122, sign: 'G' }] })), []);
});

test('Freie hohle Köpfe werden zusammen als zweite Stimme angeboten, nie als „passt“', () => {
  const p = ['C5', 'D5', 'E5', 'F5'], hollow = [{ ...head(0, 100, 'E4'), hollow: true }, { ...head(0, 180, 'F4'), hollow: true }];
  const hit = R.findRepairs(facts(reading([p.map((x) => n(x))]), row(0, p), { hollow })).find((r) => r.kind === 'second');
  assert.ok(hit && !hit.sure);
  assert.deepEqual(hit.reading.staves[0].voices[1].map((m) => [m.pitch, m.duration]), [['E4', 'half'], ['F4', 'half']]);
});

// ---- Notenzeichen aus der PDF (glyphmarks.js) ----

const STAFF = [{ top: 100, bottom: 140, spacing: 10, left: 0, right: 1000 }, { top: 220, bottom: 260, spacing: 10, left: 0, right: 1000 }];
const glyphHead = (x, y, o = {}) => ({ type: 'head', shape: 'head', x: x - 6, y, w: 12, size: 40, ...o });
const BLANK = { width: 1000, height: 400, data: new Uint8Array(400000).fill(255), ink: new Uint8Array(400000) };
const glyphs = (list) => glyphMarks(list, 40, { img: BLANK, staves: STAFF, s: 10, box: { x0: 100, x1: 500 } });

test('Zeichen der PDF: Köpfe nach Art und Zeile, kleine sind Vorschlagsnoten, Nachbartakte bleiben draußen', () => {
  const m = glyphs([glyphHead(150, 120), glyphHead(200, 225, { shape: 'whole' }), glyphHead(250, 110, { size: 26 }), glyphHead(600, 120)]);
  assert.deepEqual(m.printed.map((h) => [h.staff, h.k]), [[0, 4]]);
  assert.deepEqual(m.hollow.map((h) => [h.staff, h.k, h.stem]), [[1, 1, false]]);
  assert.deepEqual(m.small.map((h) => [h.staff, h.k]), [[0, 2]]);
});

test('Zeichen der PDF: Ein Schlüssel am Taktende gehört zum nächsten Takt', () => {
  const clef = (x, y, sign) => ({ type: 'clef', sign, x, y, w: 14, size: 40 });
  const m = glyphs([clef(20, 120, 'G'), clef(20, 240, 'F'), glyphHead(150, 240), clef(480, 240, 'G')]);
  assert.deepEqual(m.clefs.map((c) => [c.staff, c.sign]), [[0, 'G'], [1, 'F']]);
  assert.deepEqual(m.cues.map((c) => [c.staff, c.sign]), [[1, 'G']]);
});

test('Zeichen der PDF: Ein Vorzeichen gilt dem Kopf rechts daneben, nicht dem übernächsten', () => {
  const m = glyphs([{ type: 'accidental', alter: 0, x: 130, y: 120, w: 6, size: 40 }, glyphHead(150, 120), glyphHead(185, 120)]);
  assert.equal(glyphSign(m, 150, 120, 10).alter, 0);
  assert.equal(glyphSign(m, 185, 120, 10).alter, null);
  assert.equal(glyphSign(m, 150, 125, 10).alter, null);
});

test('Steht laut PDF kein Vorzeichen da, gilt die Vorzeichnung, außer an einem Haltebogen', () => {
  const p = ['C5', 'D5', 'E5', 'F5'], r = () => reading([[n('C5'), n('D#5'), n('E5'), n('F5')]]);
  const signOnly = (f) => R.accidentalRepairs(R.makeContext(f));
  assert.equal(signOnly(facts(r(), row(0, p))).length, 0, 'aus dem Bild allein folgt nichts');
  const f = facts(r(), row(0, p), { glyphs: true, signAt: () => ({ alter: null, p: 1 }) });
  const [fix] = signOnly(f);
  assert.ok(fix.sure);
  assert.deepEqual(pitches(fix.reading), p);
  const tied = r(); tied.staves[0].voices[0][1].tie = 'stop';
  assert.equal(signOnly(facts(tied, row(0, p), { glyphs: true, signAt: () => ({ alter: null, p: 1 }) })).length, 0);
});

/** Wie „Violet city“, Takt 17: kleiner Kopf mitten in der Sechzehntelgruppe, als Vorschlag gelesen; alle Stimmen sind 1/16 zu kurz. */
function smallHead(gap = 40) {
  const x = [100, 140, 140 + gap, 220, 260, 340, 380, 420, 500, 580, 620], up = ['G5', 'E5', 'B4', 'E5', 'G5', 'G5', 'A5', 'B5', 'rest', 'D6', 'E6'];
  const dur = ['16th', '16th', 'quarter', '16th', 'eighth', '16th', '16th', 'quarter', 'eighth', '16th', '16th'], hid = { hidden: true };
  const lx = [100, 340, 420, 460, 500, 580, 620], low = ['E3', 'E3', 'E3', 'E3', 'B3', 'G3', 'F3'];
  const r = reading(
    [[n('F6', 'half', { dots: 1 }), n('rest', 'eighth', hid), n('rest', '16th', hid)], up.map((p, i) => n(p, dur[i], { grace: i === 2 }))],
    [[n('E3', 'quarter', { dots: 1 }), n('rest', 'half', hid)], [n('rest', 'quarter', hid), n('rest', '16th', hid), ...low.slice(1).map((p, i) => n(p, i < 4 ? 'eighth' : '16th'))]]);
  r.staves[1].voices[0].push(n('rest', '16th', hid));
  const small = [{ staff: 0, x: x[2], y: E.stepOf('B4', E.TREBLE) * 5, k: E.stepOf('B4', E.TREBLE) }];
  const printed = [head(0, 100, 'F6'), ...up.flatMap((p, i) => (p === 'rest' || i === 2 ? [] : [head(0, x[i], p)])), ...low.map((p, i) => head(1, lx[i], p))];
  const f = facts(r, printed, { cols: [[[100, 0, 0], x], [[100, 0, 0], [0, 0, ...lx.slice(1)]]], small });
  for (const st of r.staves) for (const v of st.voices) for (const m of v) if (m.grace) f.pos.set(m.u, { ...f.pos.get(m.u), check: 'ok', small: true });
  return f;
}
const lengths = (r) => r.staves.flatMap((s) => s.voices.map((v) => v.reduce((q, m) => q + (m.chord ? 0 : quarters(m)), 0)));

test('Kleiner Kopf mit eigenem Platz zählt mit, und alle Stimmen rücken an derselben Stelle nach', () => {
  const all = R.findRepairs(smallHead()), [best] = all;
  assert.equal(best.kind, 'small');
  assert.ok(best.sure);
  assert.deepEqual(lengths(best.reading), [4, 4, 4, 4]);
  const b = best.reading.staves[0].voices[1][2];
  assert.deepEqual([b.pitch, b.duration, b.grace], ['B4', '16th', false]);
  // Zeile 2: das zweite e steht im Druck unter der 5. Sechzehntel nach dem Kopf, also auf 1,5 und nicht mehr auf 1,25
  const v = best.reading.staves[1].voices[1];
  assert.equal(v.slice(0, v.findIndex((m) => m.pitch !== 'rest')).reduce((q, m) => q + quarters(m), 0), 1.5);
  assert.ok(!all.some((r) => r.kind === 'value'), 'keine Füllpausen am Ende mehr');
});

test('Klebt der kleine Kopf an der nächsten Note, bleibt er Vorschlag; Füllen gilt dann für alle Stimmen', () => {
  const all = R.findRepairs(smallHead(66));
  assert.ok(!all.some((r) => r.kind === 'small'));
  const values = all.filter((r) => r.kind === 'value');
  assert.ok(values.length);
  for (const r of values) assert.deepEqual(lengths(r.reading), [4, 4, 4, 4], r.title);
});

test('Nach einem Schlüsselwechsel im Takt gilt ein Vorzeichen für den Ton, nicht für die Höhe im Bild', () => {
  // As im Bassschlüssel, danach im Violinschlüssel F auf derselben Höhe und das As von vorher
  const r = reading([[n('Ab2', 'quarter', { clef: E.BASS }), n('Ab3', 'quarter', { clef: E.BASS }), n('F4', 'quarter', { clef: E.TREBLE }), n('G4', 'quarter', { clef: E.TREBLE })]]);
  const f = facts(r, [], { signAt: () => ({ alter: null, p: 1 }) });
  assert.equal(E.stepOf('Ab2', E.BASS), E.stepOf('F4', E.TREBLE), 'gleiche Höhe');
  const at = (x, pitch) => R.pitchOfHead(f, { staff: 0, x, y: E.stepOf(pitch, E.TREBLE) * 5, k: E.stepOf(pitch, E.TREBLE) }).pitch;
  assert.equal(at(200, 'F4'), 'F4');
  assert.equal(at(200, 'A3'), 'Ab3');
});
