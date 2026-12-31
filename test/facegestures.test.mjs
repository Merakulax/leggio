/** Leggio – Tests fürs Blättern mit Kopf und Augen, an Messwerten eines gerenderten Kopfs (test/fixtures/kopf/). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FaceGestures } from '../src/turn/facegestures.js';

const seen = JSON.parse(readFileSync(new URL('fixtures/kopf/messwerte.json', import.meta.url), 'utf8'));
const FPS = 15;
const face = ([yaw, pitch, right, left]) => ({ yaw, pitch, right, left });
/** Alle Auslöser in Reihenfolge, z. B. [1] */
function play(frames, opts, g = new FaceGestures(opts)) {
  return frames.map((f, i) => g.see(f && face(f), (i * 1000) / FPS)).filter(Boolean);
}

const HEAD = { 'schnellen rechts': [1], 'schnellen links': [-1], 'schnellen rechts mit Nicken': [1], 'schnellen rechts, Tablet steht schräg': [1] };
const WINK = { 'Zwinkern rechts': [1], 'Zwinkern links': [-1] };

test('Kopf: Schnellen blättert genau einmal, alles andere nie', () => {
  for (const sensitivity of [0.3, 0.5, 0.7]) for (const [name, frames] of Object.entries(seen)) {
    assert.deepEqual(play(frames, { kind: 'head', sensitivity }), HEAD[name] || [], `${name}, ${sensitivity}`);
  }
});

test('Augen: Zwinkern blättert genau einmal, Blinzeln und Kopfbewegungen nie', () => {
  for (const [name, frames] of Object.entries(seen)) assert.deepEqual(play(frames, { kind: 'wink', sensitivity: 0.5 }), WINK[name] || [], name);
});

const rest = [0, 0, 0.3, 0.3], still = (n) => Array(n).fill(rest);
const flick = (deg) => [0.4, 1, 1, 0.5, 0].map((x) => [deg * x, 0, 0.3, 0.3]);

test('Kopf: zweimal schnellen blättert zweimal, Nachschwingen nicht', () => {
  assert.deepEqual(play([...still(20), ...flick(28), ...still(12), ...flick(28), ...still(10)]), [1, 1]);
  assert.deepEqual(play([...still(20), ...flick(30), ...flick(-22), ...still(10)]), [1]);
});

test('Kopf: Wer sich anders hinsetzt, blättert nicht und kann von dort aus schnellen', () => {
  const moved = (f) => [f[0] + 30, ...f.slice(1)];
  assert.deepEqual(play([...still(20), ...still(50).map(moved), ...flick(-28).map(moved), ...still(5).map(moved)]), [-1]);
});

test('Gesicht weg: kurze Lücken stören nicht, nach langen beginnt es neu', () => {
  const quick = flick(28);
  assert.deepEqual(play([...still(20), quick[0], quick[1], null, quick[3], quick[4], ...still(5)]), [1]);
  // aus dem Bild gebeugt und seitlich wieder aufgetaucht
  assert.deepEqual(play([...still(20), ...flick(28).slice(0, 2), ...Array(15).fill(null), ...still(10)]), []);
});

test('Augen: Ein lange zugekniffenes Auge blättert nur einmal', () => {
  const shut = Array(30).fill([0, 0, 0.12, 0.29]);
  assert.deepEqual(play([...still(20), ...shut, ...still(5)], { kind: 'wink' }), [1]);
});

const wink = (right, left, n = 6) => Array(n).fill([0, 0, 0.3 * right, 0.3 * left]);
const eyes = (frames, sensitivity) => play([...still(20), ...frames, ...still(15)], { kind: 'wink', sensitivity });

test('Augen: Das andere Auge darf mitkneifen', () => {
  assert.deepEqual(eyes(wink(0.65, 0.35)), [-1]);
  assert.deepEqual(eyes(wink(0.35, 0.65)), [1]);
  assert.deepEqual(eyes([...wink(0.65, 0.35, 2), ...wink(0.9, 0.8, 1), ...wink(0.65, 0.35, 3)]), [-1], 'ein Ausreißer dazwischen');
});

test('Augen: Zusammenkneifen, schiefes Blinzeln und kurzes Zucken blättern nicht', () => {
  assert.deepEqual(eyes(wink(0.6, 0.55, 30)), []);
  assert.deepEqual(eyes([...wink(0.5, 0.8, 1), ...wink(0.2, 0.3, 3), ...wink(0.6, 0.8, 1)]), []);
  assert.deepEqual(eyes(wink(0.4, 0.9, 2)), []);
});

test('Augen: Der Balken zeigt, wie deutlich ein Auge zu ist', () => {
  const g = new FaceGestures({ kind: 'wink' });
  play([...still(20), ...wink(0.9, 0.78, 1)], null, g);
  assert.ok(g.share < -0.3 && g.share > -0.8, String(g.share));
});
