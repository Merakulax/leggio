import test from 'node:test';
import assert from 'node:assert/strict';
import { headMisfits, signDoubts, tieDoubts } from '../src/omr/proof.js';

const n = (pitch, more = {}) => ({ pitch, value: 'quarter', dots: 0, ...more });
const bar = (...notes) => ({ staves: [{ staff: 1, voices: [notes] }] });

test('Haltebögen: gefragt wird, wo ein Ton neu angeschlagen oder gehalten würde', () => {
  const free = bar(n('A4'), n('C5')), held = bar(n('A4', { tie: 'stop' }), n('C5')), out = bar(n('A4'), n('C5', { tie: 'start' }));
  assert.deepEqual(tieDoubts(free, free), []);
  const [a] = tieDoubts(free, held), [b] = tieDoubts(held, free), [c] = tieDoubts(free, out);
  assert.match(a.text, /^a' wird neu gehalten/);
  assert.match(b.text, /^a' wird neu angeschlagen/);
  assert.match(c.text, /^c'' soll in den nächsten Takt/);
  assert.ok([a, b, c].every((d) => d.level === 'ask'));
  // Ein Bogen innerhalb des Takts zählt einmal, an seinem Ende
  assert.equal(tieDoubts(bar(n('A4'), n('A4')), bar(n('A4', { tie: 'start' }), n('A4', { tie: 'stop' }))).length, 1);
  // Auch wenn sich zugleich der Notenwert ändert
  assert.equal(tieDoubts(held, bar(n('A4', { value: 'eighth' }), n('C5'))).length, 1);
});

test('Köpfe und Noten: 0 heißt, sie gehen eins zu eins auf', () => {
  const at = (x, onset, more = {}) => ({ x, y: 50, staff: 1, check: 'ok', note: { onset }, ...more }), pm = (...notes) => ({ notes, staves: { 1: { spacing: 10 } } });
  assert.equal(headMisfits(pm(at(0, 0), at(30, 1)), null), 0);
  assert.equal(headMisfits(pm(at(0, 0), at(3, 1)), null), 1); // zwei Einsätze auf einem Kopf
  assert.equal(headMisfits(pm(at(0, 0), at(0, 0)), null), 0); // Akkord
  assert.equal(headMisfits(pm(at(0, 0, { check: 'missing' })), { hints: [{ code: 'unclaimed' }, { code: 'clash' }] }), 2);
  assert.equal(headMisfits(pm(at(0, 0, { check: 'missing', rest: true })), null), 0);
});

test('Vorzeichen: ohne Bild oder Kasten keine Aussage', () => {
  assert.deepEqual(signDoubts({ diff: [{ staff: 1, from: n('F5'), to: n('F#5') }], measure: { notes: [] }, pm: { box: null, notes: [] }, img: null }), []);
});
