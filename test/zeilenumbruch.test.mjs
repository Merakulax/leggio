// Ansicht „Zeilen“: gleichmäßiger Umbruch (breakRows) und was zu welcher Zeile gehört (rowink.js)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breakRows } from '../src/score/layout.js';
import { withNext } from '../src/score/rowcut.js';
import { ownInk } from '../src/score/rowink.js';

/** Zeilen aus lauter Takten der Breiten `bars`, mit 60 px Kopf */
const rows = (bars, full) => breakRows(bars.length, (i, j) => (i ? 60 : 80) + bars.slice(i, j).reduce((a, b) => a + b, 0), full);
const count = (list) => list.map((r) => r.to - r.from);

test('gleich breite Takte: überall gleich viele, und jeder Takt kommt genau einmal vor', () => {
  const list = rows(Array(24).fill(200), 780);
  assert.deepEqual([...new Set(count(list))], [4]);
  assert.deepEqual(list.flatMap((r) => Array.from({ length: r.to - r.from }, (_, k) => r.from + k)), Array.from({ length: 24 }, (_, k) => k));
});

test('schwankende Takte: höchstens einer Unterschied, wo Vollstopfen zwischen 3 und 6 springt', () => {
  const bars = Array.from({ length: 40 }, (_, i) => 150 + 45 * Math.sin(i * 1.7)), n = count(rows(bars, 780)).slice(0, -1);
  assert.ok(Math.max(...n) - Math.min(...n) <= 1, n.join());
});

test('volle Zeilen: Größe höchstens 30 % vom Zoom entfernt, Köpfe höchstens 8 % gezogen', () => {
  for (const r of rows(Array.from({ length: 40 }, (_, i) => 150 + 45 * Math.sin(i * 1.7)), 780)) {
    assert.ok(r.scale > 0.7 && r.scale < 1.4, String(r.scale));
    if (r.stretch !== null) assert.ok(r.stretch >= 1 / 1.081 && r.stretch <= 1.081, String(r.stretch));
  }
});

test('ein Takt, breiter als der Bildschirm, wird verkleinert statt abgeschnitten', () => {
  const [r] = rows([1900], 780);
  assert.ok(Math.abs(1980 * r.scale * r.stretch - 780) < 1);
});

test('ein einzelner kurzer Takt am Ende wird nicht aufgeblasen', () => {
  assert.equal(rows([200], 780).at(-1).stretch, null);
});

const W = 600, H = 520;
function sheet(...boxes) {
  const d = new Uint8Array(W * H);
  for (const [x0, y0, x1, y1] of boxes) for (let y = y0; y < y1; y++) d.fill(1, y * W + x0, y * W + x1);
  const sys = (top) => ({ top, bottom: top + 40, sp: 10, bandTop: top - 60, bandBottom: top + 100 });
  return ownInk((x, y) => d[y * W + x] === 1, W, H, [sys(120), sys(300)]);
}
const inside = (o, [, y0, , y1]) => o.top <= y0 && o.bottom >= y1;

test('Pedal gehört nach oben, Tempo nach unten, und die Nachbarzeile zeigt keins davon halb', () => {
  const ped = [200, 185, 230, 197], tempo = [100, 262, 160, 274], [a, b] = sheet(ped, tempo);
  assert.ok(inside(a, ped) && !inside(b, ped));
  assert.ok(inside(b, tempo) && !inside(a, tempo));
});

test('tiefe Note neben hohem Tempowort: Der Ausschnitt reicht für beide, Fremdes wird übermalt', () => {
  const low = [300, 160, 306, 250], tempo = [100, 225, 160, 237], high = [100, 245, 106, 300], [a, b] = sheet(low, tempo, high);
  assert.ok(inside(a, low) && inside(b, tempo));
  assert.ok(a.wipe.some((r) => r[0] < 160 && r[2] > 100) && b.wipe.some((r) => r[0] < 306 && r[2] > 300));
});

test('Titel und Fußzeile fallen weg, das Tempo über der ersten Zeile bleibt', () => {
  const title = [200, 10, 400, 30], tempo = [60, 90, 120, 102], footer = [50, 385, 420, 395], [a, b] = sheet(title, tempo, footer);
  assert.ok(inside(a, tempo) && !inside(a, title) && !inside(b, footer));
});

test('rückt ein Wort an den Zeilenanfang, kommt das nächste mit, statt überdeckt zu werden', () => {
  const words = [[60, 10, 80, 20], [90, 9, 130, 20], [90, 40, 120, 50], [170, 10, 190, 20]];
  assert.deepEqual(withNext(words[0], words, 15), [60, 9, 130, 20]); // andere Höhe und weit entfernte bleiben stehen
  assert.deepEqual(withNext(words[0], words, 5), words[0]);
});
