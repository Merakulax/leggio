import test from 'node:test';
import assert from 'node:assert/strict';
import { pageColor, paintPage } from '../src/omr/pagecolor.js';
import { toGray } from '../src/omr/staffdetect.js';

function page(width, height, colorAt) {
  const rgba = new Uint8ClampedArray(4 * width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([...colorAt(x, y), 255], 4 * (y * width + x));
  return { rgba, width, height, gray: { data: toGray(rgba, width, height), width, height } };
}
const paint = (p, color) => paintPage(p.gray, color, new Uint8ClampedArray(p.rgba.length));

test('Blaue und rote Eintragungen behalten ihre Farbe, Schwarz und Weiß bleiben rein', () => {
  // ungerade Maße: der letzte Farbblock ist nur einen Pixel breit und hoch
  const p = page(41, 31, (x, y) => (y >= 20 ? [0, 0, 0] : x < 10 ? [20, 60, 230] : x >= 30 ? [220, 30, 40] : [255, 255, 255]));
  const out = paint(p, pageColor(p.rgba, p.width, p.height, p.gray.data));
  for (let i = 0; i < out.length; i++) assert.ok(Math.abs(out[i] - p.rgba[i]) <= 3, `Byte ${i}: ${out[i]} statt ${p.rgba[i]}`);
});

test('Blendet das Lesebild die Eintragungen aus, zeigt die Anzeige sie trotzdem', () => {
  const p = page(40, 30, (x) => (x < 10 ? [20, 60, 230] : [255, 255, 255]));
  const color = pageColor(p.rgba, p.width, p.height, p.gray.data);
  const out = paint({ ...p, gray: { ...p.gray, data: new Uint8Array(p.gray.data.length).fill(255) } }, color);
  for (let i = 0; i < out.length; i++) assert.ok(Math.abs(out[i] - p.rgba[i]) <= 3);
});

test('Graue Seite und einzelne farbige Pixel: keine Farbe gespeichert, Bild ist das Graubild', () => {
  const p = page(40, 30, (x, y) => (x === 3 && y < 5 ? [255, 0, 0] : x % 7 ? [250, 248, 240] : [30, 30, 30]));
  assert.equal(pageColor(p.rgba, p.width, p.height, p.gray.data), null);
  const out = paint(p, null);
  for (let i = 0; i < p.gray.data.length; i++) assert.deepEqual([...out.subarray(4 * i, 4 * i + 4)], [p.gray.data[i], p.gray.data[i], p.gray.data[i], 255]);
});
