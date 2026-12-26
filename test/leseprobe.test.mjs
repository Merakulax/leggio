// Die feste Vergleichsprobe: Alle mitgelieferten Stücke müssen gelesen werden wie beim letzten Stand (tools/leseprobe.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAvailable } from '../tools/bench/render.mjs';
import { demos, kurz, pruefeAlle, stand, takte, vergleiche, zeichen } from '../tools/leseprobe.mjs';

test('Leseprobe: die mitgelieferten Stücke werden gelesen wie beim letzten Stand', { skip: !(await renderAvailable()) && 'npm install' }, async () => {
  const alt = stand(), neu = await pruefeAlle(demos().filter((d) => alt[d.name]));
  assert.ok(neu.size > 35);
  for (const [name, s] of neu) {
    const { schlechter, anders } = vergleiche(alt[name], s.lesen, s.vorlage);
    assert.deepEqual([...schlechter, ...anders], [], `${name}: anders gelesen. Gewollt? npm run leseprobe -- --merken`);
  }
});

test('Leseprobe: nennt, was schlechter, anders und besser ist', () => {
  assert.equal(kurz([0, 1, 2, 0, 1, 3]), '1-3 1-2 4');
  const a = { takte: ['a', 'b', 'c', 'd', 'e'], offen: '4', ablauf: '1-5', zeichen: { slur: 2 } };
  assert.deepEqual(vergleiche(a, structuredClone(a)), { schlechter: [], anders: [], besser: [] });
  const b = { takte: ['x', 'y', 'c', 'z', 'e'], offen: '5', ablauf: '1-5 1-5', zeichen: { slur: 2, pedal: 1 } };
  assert.deepEqual(vergleiche(a, b, ['a', 'y', 'c', 'd', 'e']), {
    schlechter: ['jetzt offen: Takt 5'], besser: ['jetzt verstanden: Takt 4'],
    anders: ['andere Noten in Takt 2, jetzt wie in der Notendatei', 'andere Noten in Takt 1', 'Ablauf 1-5 1-5, vorher 1-5', 'Zeichen: pedal 1 statt 0'],
  });
  assert.deepEqual(vergleiche(a, { ...a, takte: ['a'] }).anders, ['1 statt 5 Takte']);
  assert.deepEqual(vergleiche(a, { fehler: 'kaputt' }).schlechter, ['nicht mehr lesbar: kaputt']);
  assert.deepEqual(vergleiche({ fehler: 'kaputt' }, a).besser, ['wieder lesbar']);
});

test('Leseprobe: Der Abdruck eines Takts hängt an Tönen und Zeiten, nicht an Stimmen und Pausen', () => {
  const xml = (noten) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>${noten}</measure></part></score-partwise>`;
  const note = (step, dur, stimme) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${dur}</duration><voice>${stimme}</voice></note>`, pause = '<note><rest/><duration>1</duration><voice>1</voice></note>';
  assert.deepEqual(takte(xml(note('C', 1, 1) + pause)), takte(xml(note('C', 1, 3) + pause)));
  assert.notDeepEqual(takte(xml(note('C', 1, 1) + pause)), takte(xml(pause + note('C', 1, 1))));
  assert.notDeepEqual(takte(xml(note('C', 1, 1))), takte(xml(note('C', 2, 1))));
  assert.deepEqual(zeichen('<slur type="start"/><slur type="stop"/><staccato/><time><beats>3</beats></time>'), { slur: 1, staccato: 1, time: 1 });
});
