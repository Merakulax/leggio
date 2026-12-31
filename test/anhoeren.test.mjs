/** Leggio – Tests für das kurze Anhören ab einer Stelle (src/input/snippet.js) und das Zielen auf einen Anschlag. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { passesOf } from '../src/score/passes.js';
import { nearestBeat } from '../src/score/layout.js';
import { LONGEST_MS, snippetOf } from '../src/input/snippet.js';

const score = parseMusicXML(readFileSync(new URL('../samples/demo-rondo.musicxml', import.meta.url), 'utf8'));
const at = (mi, beat = 0) => passesOf(score, mi, beat)[0].perfIndex;

test('Anhören: eine Taktlänge ab der Stelle, mit deren Tönen', () => {
  const pi = at(4), s = snippetOf(score, pi, { tempoBpm: 120 }), bar = score.measures[4].beats * 0.5;
  assert.equal(s.notes[0].at, 0);
  assert.ok(Math.abs(s.length - bar) < 0.3 * bar, `${s.length} s statt ${bar}`);
  const event = score.events.find((e) => e.id === score.performance[pi].eventId);
  for (const p of event.pitches) assert.ok(s.notes.some((n) => n.pitch === p && n.at < 0.1), `Ton ${p}`);
  assert.ok(s.notes.every((n) => n.at < bar && n.len > 0 && n.at + n.len <= s.length + 0.31));
});

test('Anhören: mitten im Takt, am Schluss und sehr langsam', () => {
  const m = score.measures[4].beats;
  assert.equal(snippetOf(score, at(4, m / 2), { tempoBpm: 120 }).notes[0].at, 0);
  assert.ok(snippetOf(score, score.performance.length - 1, { tempoBpm: 120 }).notes.length > 0);
  const slow = snippetOf(score, at(4), { tempoBpm: 10 });
  assert.ok(slow.notes.length && slow.length * 1000 <= LONGEST_MS);
  assert.deepEqual(snippetOf(score, 1e6), { notes: [], length: 0 });
});

test('Zielen: der nächstgelegene Anschlag gilt, auch kurz vor der Note', () => {
  const where = (b) => 100 + b * 40;
  assert.equal(nearestBeat([0, 1, 2], 175, where), 2);
  assert.equal(nearestBeat([0, 1, 2], 20, where), 0);
  assert.equal(nearestBeat([], 20, where), null);
});
