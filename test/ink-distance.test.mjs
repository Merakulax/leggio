import test from 'node:test';
import assert from 'node:assert/strict';
import { inkDistance, inkHit } from '../src/annot/ink.js';

// Punkte sind Zehntel einer Einheit: ein Strich von (0, 0) nach (100, 0), 4 breit
const line = { size: 4, points: [0, 0, 50, 1000, 0, 50] };

test('inkDistance misst bis zum Rand des Strichs', () => {
  assert.equal(inkDistance(line, 50, 0), 0);
  assert.equal(inkDistance(line, 50, 12), 10);
  assert.equal(inkDistance(line, 112, 0), 10);
});

test('inkDistance: Punkt und leerer Strich', () => {
  assert.equal(inkDistance({ size: 4, points: [50, 50, 50] }, 5, 17), 10);
  assert.equal(inkDistance({ size: 4, points: [] }, 0, 0), Infinity);
});

test('inkHit trifft genau bis zur Reichweite', () => {
  assert.equal(inkHit(line, 50, 11, 10), true);
  assert.equal(inkHit(line, 50, 14, 10), false);
  assert.equal(inkHit({ size: 4, points: [] }, 0, 0, 10), false);
});
