import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finished, mainAction, reachable, STEPS } from '../src/omr/steps.js';

test('Einlesen: Schritte öffnen sich der Reihe nach', () => {
  const open = (s) => STEPS.filter((n) => reachable(n, s));
  assert.deepEqual(open({}), [1]);
  assert.deepEqual(open({ pdf: true }), [1, 2]);
  assert.deepEqual(open({ pdf: true, score: true }), [1, 2, 3, 4]);
});

test('Einlesen: Haken nur, wo wirklich nichts mehr zu tun ist', () => {
  const done = (s) => STEPS.filter((n) => finished(n, s));
  assert.deepEqual(done({}), []);
  assert.deepEqual(done({ pdf: true, open: 0 }), [1]); // ohne Noten ist auch nichts geprüft
  assert.deepEqual(done({ pdf: true, score: true, open: 3 }), [1, 2]);
  assert.deepEqual(done({ pdf: true, score: true, open: 0, saved: true }), [1, 2, 3]); // Reihenfolge noch nicht bestätigt
  assert.deepEqual(done({ pdf: true, score: true, open: 0, saved: false, order: true }), [1, 2, 3]);
  assert.deepEqual(done({ pdf: true, score: true, open: 2, saved: true, order: true }), [1, 2, 4]);
});

test('Einlesen: Haupttaste ist der nächste sinnvolle Handgriff', () => {
  assert.equal(mainAction({ step: 1 }), 'openPdf');
  assert.equal(mainAction({ step: 1, pdf: true }), 'toRecognize');
  assert.equal(mainAction({ step: 1, picking: true }), 'takePiece');
  assert.equal(mainAction({ step: 2, pdf: true }), 'recognize');
  assert.equal(mainAction({ step: 2, pdf: true, handwriting: true }), 'transcribe');
  assert.equal(mainAction({ step: 2, pdf: true, score: true, handwriting: true }), 'toCheck');
  const check = { step: 3, pdf: true, score: true };
  // Kostenlos nach der PDF vor den Vorschlägen von Claude, dann einzeln
  assert.equal(mainAction({ ...check, printBars: 30, proposals: 8, open: 34 }), 'printFix');
  assert.equal(mainAction({ ...check, printBars: 0, proposals: 8, open: 12 }), 'overview');
  assert.equal(mainAction({ ...check, printBars: 0, proposals: 1, open: 5 }), 'nextIssue');
  assert.equal(mainAction({ ...check, printBars: 0, proposals: 0, open: 0 }), 'toApply');
  assert.equal(mainAction({ ...check, step: 4, open: 5 }), 'finish');
});
