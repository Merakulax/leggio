// Tests für die Annahme-Regel des Hill-Climbs (tools/bench/annahme.mjs): Vorzeichentest, Teilung, Urteil.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zufallsrisiko, mindestWerke, teileTraining, jeWerk, vergleiche, urteil } from '../tools/bench/annahme.mjs';

/** Dasselbe wie zufallsrisiko, aber stur über alle 2^n Vorzeichen gezählt. */
function gezaehlt(d) {
  const summe = d.reduce((a, b) => a + b, 0);
  let n = 0;
  for (let m = 0; m < 2 ** d.length; m++) if (d.reduce((a, x, i) => a + ((m >> i) & 1 ? 1 : -1) * Math.abs(x), 0) >= summe) n++;
  return n / 2 ** d.length;
}

test('Zufallsrisiko: stimmt mit der Aufzählung aller Vorzeichen überein', () => {
  for (const d of [[1], [1, 1, 1, 1, 1, 1], [5, -1, 2, 0, 3], [10, -1, -1, -1], [-2, -3], [7, 7, -7, 2, 1, 1, 4, -3, 0, 12]]) assert.equal(zufallsrisiko(d), gezaehlt(d), JSON.stringify(d));
  assert.equal(zufallsrisiko([]), 1);
  assert.equal(zufallsrisiko([0, 0]), 1);
  assert.equal(zufallsrisiko([30]), 0.5, 'ein einzelnes Werk belegt nichts, egal wie groß der Gewinn');
  assert.ok(zufallsrisiko(Array(60).fill(40)) < 1e-15, 'viele Werke mit großen Differenzen bleiben rechenbar');
});

test('Mindestzahl an Werken: mit weniger kann der Test nie anschlagen', () => {
  for (const [k, alpha, n] of [[1, 0.05, 5], [3, 0.05, 6], [8, 0.05, 8], [1, 0.5, 1]]) {
    assert.equal(mindestWerke(k, alpha), n);
    assert.ok(zufallsrisiko(Array(n).fill(1)) * k <= alpha);
    if (n > 1) assert.ok(zufallsrisiko(Array(n - 1).fill(1)) * k > alpha);
  }
});

test('Teilung: Varianten bleiben zusammen, Kategorien verteilt, fest und unabhängig von der Reihenfolge', () => {
  const stuecke = [];
  for (let i = 0; i < 20; i++) for (const kategorie of i < 8 ? ['Scan', 'Render'] : ['Druck', 'Render']) stuecke.push({ werk: `w${i}`, kategorie });
  const t = teileTraining(stuecke, { anteil: 0.5, mindestens: 6 });
  assert.equal(t.zeige.size, 10);
  assert.equal(t.pruef.size, 10);
  assert.ok([...t.zeige].every((w) => !t.pruef.has(w)));
  const scans = [...t.pruef].filter((w) => Number(w.slice(1)) < 8).length;
  assert.equal(scans, 4, 'Scans je zur Hälfte');
  assert.deepEqual([...teileTraining(stuecke.slice().reverse(), { anteil: 0.5, mindestens: 6 }).pruef].sort(), [...t.pruef].sort());
  // kleine Sätze: der Prüf-Teil bekommt so viele Werke, wie der Test braucht, sonst gibt es keinen
  assert.equal(teileTraining(stuecke.slice(0, 16), { mindestens: 6 }).pruef.size, 6);
  assert.equal(teileTraining(stuecke.slice(0, 14), { mindestens: 6 }), null);
});

test('Urteil: Schwelle, Zufallsrisiko mal Zahl der Versuche, ohne alpha nur die Schwelle', () => {
  const alt = jeWerk([{ werk: 'a', korrekt: 5 }, { werk: 'a', korrekt: 4 }, { werk: 'b', korrekt: 7 }, { werk: 'c', fehler: 'kaputt' }]);
  assert.deepEqual(alt, { a: 9, b: 7, c: 0 });
  assert.deepEqual(vergleiche(alt, { a: 11, b: 6, c: 0 }), { delta: 1, besser: 1, schlechter: 1, p: 0.5 });
  const v = { delta: 6, p: 1 / 64 };
  assert.equal(urteil(v, { minGewinn: 2, alpha: 0.05, tests: 3 }).ok, true);
  assert.equal(urteil(v, { minGewinn: 2, alpha: 0.05, tests: 4 }).ok, false, 'mehr Versuche, strengere Hürde');
  assert.match(urteil(v, { minGewinn: 7, alpha: 0.05 }).grund, /zu kleiner Gewinn/);
  assert.deepEqual(urteil({ delta: 3, p: 0.5 }, { minGewinn: 2, alpha: null }), { ok: true, risiko: null, grund: '' });
});
