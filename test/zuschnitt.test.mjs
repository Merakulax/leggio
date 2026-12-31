// Zuschnitt der Seiten und Eintragungen zwischen Druck und eigenem Notensatz
import assert from 'node:assert/strict';
import test from 'node:test';
import { cropLayout, dragCorner, normalizeCrop, suggestCrop } from '../src/score/crop.js';
import { fromPrint, mapStaffY, staffY, toPrint, xToBeat } from '../src/score/printanchor.js';
import { beatX } from '../src/score/layout.js';
import { normalizeDoc } from '../src/annot/storage.js';

const staves = (top) => [{ top, bottom: top + 0.03 }, { top: top + 0.07, bottom: top + 0.1 }];
const system = (page, top) => ({ page, top, bottom: top + 0.1, x0: 0.15, x1: 0.85, headerX1: 0.22, spacing: 0.0075, spacingX: 0.01, bandTop: top - 0.05, bandBottom: top + 0.15, staves: staves(top) });
const layout = () => ({
  systems: [system(1, 0.3), system(1, 0.5), system(2, 0.1)],
  measures: [{ system: 0, x0: 0.15, x1: 0.5 }, { system: 0, x0: 0.5, x1: 0.85 }, { system: 1, x0: 0.15, x1: 0.85 }, null, { system: 2, x0: 0.15, x1: 0.85 }],
  spots: { bars: [[[0, 0.24], [1, 0.3], [3, 0.42]], [], [], [], []] },
});

test('Zuschnitt: Unsinn fliegt raus, ganze Seiten werden nicht gespeichert', () => {
  assert.equal(normalizeCrop(null), null);
  assert.equal(normalizeCrop([1]), null);
  assert.equal(normalizeCrop({ 1: [0, 0, 1, 1], 2: [0.5, 0, 0.51, 1], x: [0, 0, 0.5, 0.5], 3: ['a', 0, 1, 1] }), null);
  assert.deepEqual(normalizeCrop({ 2: [-1, 0.1, 0.9, 3] }), { 2: [0, 0.1, 0.9, 1] });
  assert.deepEqual(normalizeDoc({ items: [], crop: { 1: [0.1, 0.1, 0.9, 0.9], 0: [0, 0, 0.5, 0.5] } }).crop, { 1: [0.1, 0.1, 0.9, 0.9] });
  assert.equal('crop' in normalizeDoc({ items: [], crop: 'x' }), false);
});

test('Vorschlag: um die Notenzeilen, mit Platz links; Überschrift und Seiten ohne Noten bleiben', () => {
  const c = suggestCrop(layout());
  assert.deepEqual(Object.keys(c), ['1', '2']);
  assert.equal(c[1][1], 0); // die Noten beginnen erst bei 0,3
  assert.ok(c[2][1] > 0 && c[2][1] < 0.05);
  for (const b of [c[1], c[2]]) assert.ok(b[0] < 0.12 && b[0] > 0 && b[2] > 0.86 && b[2] < 1);
  assert.deepEqual(suggestCrop(null), {});
});

test('Layout im Rahmen: Bänder enden an ihm, Notenlinien schneidet er nicht an, das Original bleibt', () => {
  const L = layout(), c = cropLayout(L, { 1: [0.1, 0.28, 0.9, 0.55] });
  assert.equal(c.systems[0].bandTop, 0.28);
  assert.ok(c.systems[1].bandBottom >= L.systems[1].bottom);
  assert.equal(c.systems[2].bandTop, L.systems[2].bandTop);
  assert.equal(L.systems[0].bandTop, 0.25);
  L.spots = 'später gefunden';
  assert.equal(c.spots, 'später gefunden');
  assert.equal(cropLayout(L, null), L);
});

test('Ecken ziehen: Der Rahmen klappt nicht um und bleibt auf der Seite', () => {
  assert.deepEqual(dragCorner([0.1, 0.1, 0.9, 0.9], 0, 0.2, 0.3), [0.2, 0.3, 0.9, 0.9]);
  const b = dragCorner([0.1, 0.1, 0.9, 0.9], 2, -1, -1);
  assert.ok(b[2] > b[0] && b[3] > b[1]);
  assert.deepEqual(dragCorner([0.1, 0.1, 0.9, 0.9], 1, 4, -4), [0.1, 0, 1, 0.9]);
});

test('Stellen im Druck: Takt und Schlag hin und zurück', () => {
  const L = layout(), beats = () => 4;
  for (const beat of [0, 0.5, 1, 2.2, 3, 3.9]) assert.ok(Math.abs(xToBeat(L, 0, beatX(L, 0, beat, 4), 4) - beat) < 1e-6);
  assert.equal(fromPrint(L, { page: 1, x: 0.5, y: 0.1 }, beats), null); // Titel
  assert.equal(fromPrint(L, { page: 1, x: 0.6, y: 0.35 }, beats).mi, 1);
  assert.equal(toPrint(L, { mi: 3, beat: 0, staves: [], y: 0 }, beats), null); // Takt ohne Kasten
  // Derselbe Punkt nach dem Weg über einen Satz mit anderen Abständen und einer dritten Zeile darunter
  const set = [{ top: 100, bottom: 140, i: 0 }, { top: 220, bottom: 260, i: 1 }, { top: 330, bottom: 370, i: 2 }];
  for (const a of [{ page: 1, x: 0.33, y: 0.29 }, { page: 1, x: 0.7, y: 0.352 }, { page: 1, x: 0.17, y: 0.31 }, { page: 2, x: 0.8, y: 0.22 }]) {
    const at = fromPrint(L, a, beats), back = toPrint(L, { mi: at.mi, beat: at.beat, left: at.left, staves: set, y: staffY(at, set) }, beats);
    assert.equal(back.page, a.page);
    assert.ok(Math.abs(back.x - a.x) < 2e-4 && Math.abs(back.y - a.y) < 2e-4, JSON.stringify([a, back]));
  }
  // Ausgeblendete rechte Hand: Die linke bleibt die linke
  const at = fromPrint(L, { page: 1, x: 0.7, y: 0.37 }, beats);
  assert.ok(Math.abs(staffY(at, [set[1]]) - 220) < 0.01);
});

test('Höhen: nah an der Zeile unverändert, dazwischen gedehnt, immer steigend', () => {
  const a = [{ top: 0, bottom: 4 }, { top: 9, bottom: 13 }], b = [{ top: 0, bottom: 40 }, { top: 140, bottom: 180 }];
  assert.equal(mapStaffY(a, b, -1), -10);
  assert.equal(Math.round(mapStaffY(a, b, 5)), 50);
  assert.equal(Math.round(mapStaffY(a, b, 8)), 130);
  assert.equal(Math.round(mapStaffY(a, b, 14)), 190);
  let last = -Infinity;
  for (let y = -3; y < 16; y += 0.1) { const v = mapStaffY(a, b, y); assert.ok(v >= last); last = v; }
});
