import test from 'node:test';
import assert from 'node:assert/strict';
import { rateReading, isWeak, isBetter } from '../src/omr/secondreader.js';

const read = (same, other = 0) => [...Array(same).fill({ same: true }), ...Array(other).fill({ same: false }), null];

test('Bewertung: Anteil der gedruckten Takte, die genau so in der Partitur stehen', () => {
  const r = rateReading(read(47, 2), 51, 51);
  assert.equal(r.proven, 47);
  assert.ok(!isWeak(r));
  assert.ok(isWeak(rateReading(read(48), 64, 65)));
});

test('Passt gar nichts zur PDF, ist die Lesung schwach, und gleich schlecht ist nicht besser', () => {
  const none = rateReading([], 50, 51);
  assert.equal(none.share, 0);
  assert.ok(isWeak(none));
  assert.ok(isBetter(rateReading(read(47), 51, 51), none));
  assert.ok(!isBetter(rateReading([], 51, 51), none));
  assert.equal(rateReading([], 0, 0).share, 0);
});

test('Erfundene Takte zählen gegen eine Lesung', () => {
  assert.ok(!isBetter(rateReading(read(50), 161, 65), rateReading(read(48), 64, 65)));
});
