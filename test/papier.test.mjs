// Graues Papier in Scans: Papierfarbe messen (src/view/whiten.js)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paperMap } from '../src/view/whiten.js';

const W = 100, H = 140;
/** Seite aus color(x, y) → [r, g, b] mit fünf schwarzen Linien je 20 Zeilen */
function page(color) {
  const px = new Uint8ClampedArray(4 * W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set([...(y % 20 < 10 && y % 2 === 0 ? [20, 20, 20] : color(x, y)), 255], 4 * (y * W + x));
  return px;
}
const field = (m, i, j) => [...m.rgba.slice(4 * (j * m.w + i), 4 * (j * m.w + i) + 3)];

test('weiße Seiten bleiben unberührt', () => {
  assert.equal(paperMap(page(() => [255, 255, 255]), W, H), null);
});

test('vergilbtes Papier: die Karte trägt seine Farbe, die Noten zählen nicht mit', () => {
  const m = paperMap(page(() => [214, 206, 180]), W, H);
  assert.deepEqual([m.w, m.h], [10, 14]);
  assert.deepEqual(field(m, 5, 7), [214, 206, 180]);
});

test('Schatten am Falz: dort ist die Karte dunkler', () => {
  const m = paperMap(page((x) => Array(3).fill(x < 20 ? 195 : 220)), W, H);
  assert.deepEqual(field(m, 0, 7), [195, 195, 195]);
  assert.deepEqual(field(m, 8, 7), [220, 220, 220]);
});

test('ein dunkles Bild auf der Seite wird nicht aufgehellt, sondern wie das Papier daneben behandelt', () => {
  const m = paperMap(page((x, y) => (x > 60 && y > 100 ? [90, 60, 40] : [220, 220, 220])), W, H);
  assert.deepEqual(field(m, 8, 12), [220, 220, 220]);
});

test('farbiger Einband oder Foto: Seite bleibt, wie sie ist', () => {
  assert.equal(paperMap(page((x, y) => [(x * 7) % 256, (y * 5) % 120, (x * y) % 200]), W, H), null);
  assert.equal(paperMap(page(() => [40, 60, 90]), W, H), null);
});
