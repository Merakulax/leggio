import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STAND, demos, folgeVergleich, kurz, leseUnterschiede, pruefe, spielweisen } from '../tools/kernprobe.mjs';
import { parseMusicXML } from '../src/score/musicxml.js';

const stand = JSON.parse(readFileSync(STAND, 'utf8')).stuecke;

test('Kern-Probe: die mitgelieferten Stücke werden gelesen und verfolgt wie beim letzten Stand', async () => {
  const neu = {};
  for (const d of demos()) {
    if (!stand[d.name]) continue; // neu dazugekommen: `npm run kernprobe -- --merken` nimmt es auf
    const s = await pruefe({ ...d, folgen: d.demo && d.folgen });
    assert.deepEqual(leseUnterschiede(stand[d.name].lesen, s.lesen), [], `${d.name}: anders gelesen. Gewollt? npm run kernprobe -- --merken`);
    if (s.folgen) neu[d.name] = s.folgen;
  }
  const alt = Object.fromEntries(Object.keys(neu).map((n) => [n, stand[n].folgen]));
  // nur wenige Stücke: Ein anders ausgegangener Zufall macht hier schon einen Punkt aus
  for (const z of folgeVergleich(alt, neu)) assert.ok(z.diff < 4, `${z.weise}: ${z.neu.toFixed(1)} % der Zeit daneben, vorher ${z.alt.toFixed(1)} %`);
});

test('Kern-Probe: nennt, was sich geändert hat', () => {
  assert.equal(kurz([0, 1, 2, 0, 1, 3]), '1-3 1-2 4');
  const a = { takte: ['a', 'b', 'c', 'd'], ablauf: '1-4' };
  assert.deepEqual(leseUnterschiede(a, a), []);
  assert.deepEqual(leseUnterschiede(a, { takte: ['a', 'x', 'y', 'd'], ablauf: '1-4 1-4' }), ['andere Noten in Takt 2-3', 'Ablauf 1-4 1-4, vorher 1-4']);
  assert.deepEqual(leseUnterschiede(a, { fehler: 'kaputt' }), ['nicht mehr lesbar: kaputt']);
  const [z] = folgeVergleich({ s: { 'rechts midi': 2 }, t: { 'rechts midi': 2 } }, { s: { 'rechts midi': 30 }, t: { 'rechts midi': 1 } });
  assert.equal(z.schlechter, true);
  assert.deepEqual(z.schlimm, ['s 2 → 30']);
});

test('Kern-Probe: Spielweisen je nach Besetzung', () => {
  const klavier = parseMusicXML(readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8'));
  const w = spielweisen(klavier);
  assert.deepEqual(Object.keys(w), ['alles', 'rechts', 'links', 'wechselnd']);
  assert.deepEqual(w.links.zeilen, [['0/2']]);
  const lied = { events: [{ lines: ['0/1', '1/1', '1/2'] }] };
  assert.deepEqual(spielweisen(lied)['ohne sie'].zeilen, [['1/1', '1/2']]);
  assert.deepEqual(Object.keys(spielweisen({ events: [{ lines: ['0/1'] }] })), ['alles']);
});
