/** Leggio – Tests für src/ui/ruhe.js: wann das Pult beim Spielen zurücktritt. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuhe, HIDE_MS } from '../src/ui/ruhe.js';

function setup(t, touch) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const names = new Set(), st = { listening: true, busy: false };
  const body = { classList: { add: (n) => names.add(n), remove: (n) => names.delete(n), contains: (n) => names.has(n) } };
  const ruhe = createRuhe({ body, touch, listening: () => st.listening, busy: () => st.busy, ready: () => true });
  let x = 0;
  return {
    ruhe, st,
    wait: (ms) => t.mock.timers.tick(ms),
    mouse: (atPult, type = 'pointermove') => ruhe.pointer({ type, pointerType: 'mouse', clientX: x += 10, clientY: 0 }, atPult),
    finger: (atPult) => ruhe.pointer({ type: 'pointerdown', pointerType: 'touch', clientX: 0, clientY: 0 }, atPult),
  };
}

test('Maus: Das Pult bleibt unter dem Zeiger und geht erst danach', (t) => {
  const { ruhe, mouse, wait } = setup(t, false);
  mouse(true); wait(60000);
  assert.equal(ruhe.hidden, false);
  mouse(false); wait(HIDE_MS - 1);
  assert.equal(ruhe.hidden, false);
  wait(1);
  assert.equal(ruhe.hidden, true);
  mouse(false);
  assert.equal(ruhe.hidden, false);
});

test('Maus: Klick auf „Zuhören“ lässt das Pult stehen, Verlassen des Fensters nicht', (t) => {
  const { ruhe, st, mouse, wait } = setup(t, false);
  st.listening = false;
  mouse(true); mouse(true, 'pointerdown');
  st.listening = true; ruhe.arm(); wait(60000);
  assert.equal(ruhe.hidden, false);
  ruhe.left(); wait(HIDE_MS);
  assert.equal(ruhe.hidden, true);
});

test('Finger: Das Pult geht nur, wenn man es wegtippt', (t) => {
  const { ruhe, finger, wait } = setup(t, true);
  ruhe.arm(); wait(60000);
  assert.equal(ruhe.hidden, false);
  finger(true); wait(60000);
  assert.equal(ruhe.hidden, false);
  ruhe.hide();
  assert.equal(ruhe.hidden, true);
  ruhe.show(); wait(60000);
  assert.equal(ruhe.hidden, false);
});

test('Touch-Laptop: Es zählt, womit zuletzt bedient wurde', (t) => {
  const { ruhe, mouse, finger, wait } = setup(t, false);
  mouse(true); finger(false); wait(60000);
  assert.equal(ruhe.hidden, false);
  ruhe.hide();
  assert.equal(ruhe.hidden, true, 'die Maus von vorhin hält es nicht mehr fest');
  mouse(false); wait(HIDE_MS);
  assert.equal(ruhe.hidden, true);
});

test('Ist am Pult etwas offen, wartet die Uhr', (t) => {
  const { ruhe, st, mouse, wait } = setup(t, false);
  st.busy = true; mouse(false); wait(HIDE_MS * 3);
  assert.equal(ruhe.hidden, false);
  st.busy = false; wait(HIDE_MS);
  assert.equal(ruhe.hidden, true);
});
