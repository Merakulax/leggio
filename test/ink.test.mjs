// Stift-Striche (Geometrie) und Rückgängig-Verlauf der Annotationen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePoints, encodePoints, inkHit, inkPath, simplify } from '../src/annot/ink.js';
import { History } from '../src/annot/history.js';

test('Strich: Speichern und Lesen erhält Form und Druck, unabhängig vom Zoom', () => {
  const pts = [{ x: 100, y: 200, p: 0.2 }, { x: 150, y: 260, p: 0.8 }, { x: 220, y: 210, p: 0.5 }];
  const small = encodePoints(pts, 100, 200, 0.5);
  const big = encodePoints(pts.map((q) => ({ ...q, x: q.x * 3, y: q.y * 3 })), 300, 600, 1.5);
  assert.deepEqual(small, big);
  assert.ok(small.every(Number.isInteger));
  assert.deepEqual(decodePoints(small)[1], { x: 100, y: 120, p: 0.8 });
});

test('Strich: gerade Strecken schrumpfen auf zwei Punkte, Ecken bleiben', () => {
  const line = Array.from({ length: 200 }, (_, i) => ({ x: i, y: i / 2 }));
  assert.equal(simplify(line, 0.35).length, 2);
  const corner = [...Array.from({ length: 50 }, (_, i) => ({ x: i, y: 0 })), ...Array.from({ length: 50 }, (_, i) => ({ x: 49, y: i + 1 }))];
  assert.deepEqual(simplify(corner, 0.35).map((q) => [q.x, q.y]), [[0, 0], [49, 0], [49, 50]]);
});

test('Strich: Pfad ist für alle Formen gültig, Unbrauchbares ergibt nichts', () => {
  const shapes = { Punkt: [0, 0, 50], Linie: [0, 0, 50, 100, 0, 50], Spitzkehre: [0, 0, 50, 100, 0, 50, 0, 5, 50], doppelt: [0, 0, 50, 0, 0, 50, 10, 10, 50] };
  for (const [name, points] of Object.entries(shapes)) for (const tool of ['pen', 'marker']) {
    const d = inkPath({ tool, size: 3, points });
    assert.match(d, /^M/, `${name} ${tool}`);
    assert.doesNotMatch(d, /NaN|undefined|Infinity/, `${name} ${tool}`);
  }
  for (const points of [undefined, 'x', [], [1, 2], ['a', 'b', 'c']]) assert.equal(inkPath({ tool: 'pen', size: 3, points }), '');
});

test('Radierer trifft die Linie zwischen den Punkten, nicht daneben', () => {
  const item = { size: 2, points: [0, 0, 50, 1000, 0, 50] }; // 100 Einheiten lang
  assert.ok(inkHit(item, 50, 5, 4));
  assert.ok(!inkHit(item, 50, 5.5, 4));
  assert.ok(!inkHit(item, 110, 0, 4));
});

const it = (id, value = '1') => ({ id, kind: 'finger', value, anchor: { page: 1, x: 0, y: 0 } });

test('Rückgängig: anlegen, ändern, löschen und wieder zurück', () => {
  const h = new History(), items = [];
  const a = it('a'); items.push(a); h.record(null, a);
  const before = { ...a }; a.value = '4'; h.record(before, a);
  items.pop(); h.record(a, null);
  h.undo(items); assert.equal(items[0].value, '4');
  h.undo(items); assert.equal(items[0].value, '1');
  h.undo(items); assert.equal(items.length, 0);
  assert.equal(h.undo(items), false);
  h.redo(items); h.redo(items); assert.equal(items[0].value, '4');
  h.record(null, it('b')); assert.equal(h.canRedo, false, 'neue Änderung verwirft das Wiederholen');
});

test('Rückgängig: eine Gruppe ist ein Schritt, angelegt und verworfen ist keiner', () => {
  const h = new History(), items = [it('a'), it('b')];
  h.begin(); for (const x of items.splice(0)) h.record(x, null); h.end();
  assert.equal(h.done.length, 1);
  h.undo(items); assert.deepEqual(items.map((x) => x.id).sort(), ['a', 'b']);
  // Notiz: leer angelegt, dann Text eingetippt
  const n = { ...it('n', ''), kind: 'text' };
  h.begin(); items.push(n); h.record(null, n); const b = { ...n }; n.value = 'ruhig'; h.record(b, n); h.end();
  h.undo(items); assert.ok(!items.some((x) => x.id === 'n'));
  h.redo(items); assert.equal(items.find((x) => x.id === 'n').value, 'ruhig');
  const steps = h.done.length;
  h.begin(); h.record(null, it('z')); h.record(it('z'), null); h.end();
  assert.equal(h.done.length, steps);
});

test('Rückgängig: verträgt Änderungen von außen (Tablet, Import)', () => {
  const h = new History(), a = it('a'), items = [a];
  h.record(null, a);
  items.unshift(it('fremd'));
  h.undo(items); assert.deepEqual(items.map((x) => x.id), ['fremd']);
  h.redo(items); items.splice(0); // vom anderen Gerät gelöscht
  assert.equal(h.undo(items), true); assert.equal(items.length, 0);
});
