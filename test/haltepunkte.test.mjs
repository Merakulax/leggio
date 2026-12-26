// Blättern hält an Zeilenanfängen (src/view/stops.js)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followStop, nextStop } from '../src/view/stops.js';

const stack = (...heights) => { let y = 0; return heights.map((h) => ({ top: y, bottom: y += h })); };

test('vorwärts steht oben immer eine ganze Zeile, und keine wird übersprungen', () => {
  for (const height of [420, 500, 640, 777, 900]) {
    const bands = stack(...Array.from({ length: 30 }, (_, i) => 150 + 50 * Math.sin(i * 2.3)));
    let top = 0, seen = 0;
    for (let n = 0; top !== null && n < 100; n++) {
      assert.ok(bands.some((b) => b.top === top), `${height}: ${top}`);
      const whole = bands.filter((b) => b.top >= top && b.bottom <= top + height + 4);
      assert.ok(bands.indexOf(whole[0]) <= seen);
      seen = bands.indexOf(whole.at(-1)) + 1;
      top = nextStop(bands, top, height, 1);
    }
    assert.equal(seen, bands.length);
  }
});

test('rückwärts genauso, bis ganz nach oben', () => {
  const bands = stack(...Array(20).fill(170));
  let top = bands[18].top, n = 0;
  while (top > 0 && n++ < 50) { const to = nextStop(bands, top, 600, -1); assert.ok(to < top && bands.some((b) => b.top === to)); assert.ok(top - to <= 604); top = to; }
  assert.equal(top, 0);
  assert.equal(nextStop(bands, 0, 600, -1), null);
});

test('von Hand mitten in eine Zeile gescrollt: der nächste Schritt rastet wieder ein', () => {
  const bands = stack(200, 200, 200, 200, 200, 200);
  assert.equal(nextStop(bands, 290, 600, 1), 800);  // Zeile 5 war angeschnitten
  assert.ok(bands.some((b) => b.top === nextStop(bands, 290, 600, -1)));
});

test('eine Zeile höher als der Bildschirm wird in sich geblättert', () => {
  const bands = stack(1000, 1000), tops = [0];
  for (let t; (t = nextStop(bands, tops.at(-1), 600, 1)) !== null;) tops.push(t);
  assert.deepEqual(tops, [0, 400, 1000, 1400]);
  const back = [1400];
  for (let t; (t = nextStop(bands, back.at(-1), 600, -1)) !== null;) back.push(t);
  assert.ok(back.length < 8 && back.at(-1) === 0, back.join());
});

/** Spielt Zeilen der Reihe nach durch und blättert wie PdfView.followMeasure, sobald die nächste nicht zu sehen ist. */
function play(bands, order, height) {
  const tops = [0];
  order.forEach((r, k) => {
    const at = tops.at(-1), seen = (b) => b.top >= at && b.bottom <= at + height, next = bands[order[k + 1] ?? r];
    if (seen(bands[r]) && (seen(next) || next.top < bands[r].top)) return;
    const to = followStop(order.slice(k).map((i) => bands[i]), height);
    if (to !== at) tops.push(to);
  });
  return tops;
}

test('Mitlaufen: eine Wiederholung, die ganz aufs Bild passt, bleibt stehen', () => {
  const bands = stack(200, 200, 200, 200, 200, 200, 200);
  // Zeilen 2 bis 4 zweimal: eine Zeile weiter statt zwei, und kein Zurückspringen
  assert.deepEqual(play(bands, [0, 1, 2, 3, 1, 2, 3, 4, 5], 600), [0, 200, 600]);
  // Zeilen 2 und 3 zweimal, beide schon zu sehen: nichts bewegt sich bis zur Zeile 4
  assert.deepEqual(play(bands, [0, 1, 2, 1, 2, 3, 4], 600), [0, 400]);
});

test('Mitlaufen: passt die Wiederholung nicht, steht wie sonst die gespielte Zeile oben', () => {
  const bands = stack(200, 200, 200, 200, 200, 200, 200);
  assert.equal(followStop([2, 3, 4, 1, 2].map((i) => bands[i]), 600), 400);
  assert.equal(followStop([2, 3, 4, 5].map((i) => bands[i]), 600), 400);
  assert.equal(followStop([bands[2], null, bands[0]], 600), 400); // weiter geht es auf einem anderen Blatt
  assert.equal(followStop([], 600), null);
});
