/**
 * Leggio – Tests für die Begriffe: das Wörterbuch selbst, Anweisungen im Druck, in der MusicXML und aus der
 * Texterkennung, und die Suche.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GLOSSARY, entryOf } from '../src/score/glossary.js';
import { findEntries, plain, readScanned, readTerm, signTerm, termsInScore, termsOnPage } from '../src/score/terms.js';
import { exampleOf } from '../src/score/termsound.js';
import { textSheet, textSpots } from '../src/omr/scanwords.js';
import { normalizeDoc } from '../src/annot/storage.js';
import { short } from '../src/ui/terms.js';

const ids = (hit) => hit?.entries.map((e) => e.id) ?? null;

test('Wörterbuch: jeder Eintrag ist in beiden Sprachen erklärt, keine Schreibweise steht doppelt', () => {
  const seen = new Map();
  for (const e of GLOSSARY) {
    const [de, deHow] = e.text.de, [en, enHow] = e.text.en;
    assert.equal(!!de, !!en, e.id);
    if (e.group !== 'little') assert.ok(de && deHow && enHow, e.id);
    if (e.sign) { assert.equal(e.names.length, 2, e.id); continue; }
    for (const n of new Set(e.names.map(plain))) { assert.ok(n, e.id); assert.ok(!seen.has(n), `„${n}“ bei ${e.id} und ${seen.get(n)}`); seen.set(n, e.id); }
  }
  assert.equal(new Set(GLOSSARY.map((e) => e.id)).size, GLOSSARY.length);
  assert.ok(GLOSSARY.length > 300);
});

test('Gedrucktes: Wendungen werden aus ihren Teilen erklärt', () => {
  assert.deepEqual(ids(readTerm('poco a poco più animato')), ['poco a poco', 'più', 'animato']);
  assert.deepEqual(ids(readTerm('Allegro ma non troppo (♩ = 120)')), ['allegro', 'ma', 'non troppo']);
  assert.deepEqual(ids(readTerm('D.C. al Fine')), ids(readTerm('D. C. al fine')));
  assert.equal(readTerm('D.C. al Fine').entries.length, 1);
  assert.deepEqual(ids(readTerm('subito p')), ['subito', 'piano']);
});

test('Gedrucktes: Titel, Namen, Liedtext und Zahlen sind keine Anweisung', () => {
  for (const t of ['Piano', 'Claude Debussy', 'Für Elise', '12', 'p', 'Swing low, sweet chariot, coming for to carry me home', 'e', 'Public Domain', '']) assert.equal(readTerm(t), null, t);
  assert.deepEqual(ids(readTerm('p', { own: true })), ['piano']); // selbst geschrieben ist es eine
});

test('Eine Seite: Textstücke werden verbunden, Liedtext bleibt draußen, Zeichen kommen dazu', () => {
  const at = (text, x0, y, w = text.length * 5) => ({ text, x0, x1: x0 + w, y, size: 10 });
  const terms = termsOnPage({
    texts: [at('poco', 10, 50, 20), at('rit.', 34, 50, 15), at('fine', 100, 200), at('day', 140, 200), at('sunshine', 180, 200), at('morning', 240, 200)],
    marks: [{ type: 'dynamic', text: 'm', x: 10, y: 90, w: 8, size: 20 }, { type: 'dynamic', text: 'f', x: 18, y: 90, w: 6, size: 20 }, { type: 'fermata', x: 50, y: 20, w: 10, size: 20 }, { type: 'head', x: 0, y: 0, w: 5, size: 20 }],
  });
  assert.deepEqual(terms.map((t) => [t.text, t.ids]), [['', ['#fermata']], ['poco rit.', ['poco', 'ritardando']], ['mf', ['mezzoforte']]]);
  assert.ok(terms[1].x0 <= 10 && terms[1].x1 >= 49);
});

test('Notenzeichen: Unbekanntes stürzt nicht ab', () => {
  assert.equal(signTerm({ type: 'dynamic', text: 'sff' })?.id ?? null, null);
  assert.equal(signTerm({ type: 'dynamic', text: 'z' }), null);
  assert.equal(signTerm({ type: 'dynamic', text: 'sfz' }).id, 'sforzato');
  assert.ok(entryOf(signTerm({ type: 'sign', name: 'pedal.Ped' }).id));
});

test('MusicXML: Wörter, Lautstärke, Gabeln und Zeichen mit ihrem Takt', () => {
  const xml = `<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">
    <measure number="1"><direction><direction-type><words>poco</words></direction-type><direction-type><words>rit.</words></direction-type></direction>
      <direction><direction-type><dynamics><pp/></dynamics></direction-type></direction><note><rest/><duration>4</duration></note></measure>
    <measure number="2"><direction><direction-type><wedge type="crescendo"/></direction-type></direction>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><notations><fermata/><articulations><staccato/></articulations></notations></note>
      <direction><direction-type><wedge type="stop"/></direction-type></direction></measure></part></score-partwise>`;
  const terms = termsInScore(xml);
  assert.deepEqual(terms.map((t) => [t.bar, t.ids.join('+')]), [[0, 'poco+ritardando'], [0, 'pianissimo'], [1, '#crescendo'], [1, '#fermata'], [1, '#staccato']]);
  for (const t of terms) assert.ok(t.ids.every(entryOf));
  const lull = termsInScore(readFileSync(new URL('../samples/demo-wiegenlied.musicxml', import.meta.url), 'utf8'));
  assert.deepEqual(lull.map((t) => t.text), ['Fine', 'D.C. al Fine']);
});

test('Texterkennung: Verlesenes wird berichtigt, Unsinn zählt nicht', () => {
  const read = (t, opt) => readScanned(t, opt)?.text ?? null;
  assert.equal(read('erese.'), 'cresc.');
  assert.equal(read("l'empo"), 'a tempo');
  assert.equal(read('1º tempo'), 'tempo primo');
  assert.equal(read('strmgendo'), 'stringendo');
  assert.equal(read('ritardan', { hand: true }), 'ritardando');
  assert.equal(read('peorl diminuendo', { hand: true }), 'diminuendo'); // was niemand kennt, steht nicht da
  for (const t of ['|| 4 #', 'ooo', 'Amin G7', 'xq']) assert.equal(read(t), null, t);
  // Ein gedrucktes f erkennt niemand sicher am Buchstaben, ein von Hand geschriebenes steht frei
  assert.equal(read('ff'), null);
  assert.equal(read('ff', { hand: true }), 'ff');
});

test('Kurzfassung: Beiwörter kehren den Sinn nicht um', () => {
  const say = (t) => short(readTerm(t).entries.map((e) => e.id));
  assert.equal(say('meno mosso'), 'weniger bewegt');
  assert.equal(say('un peu moins vite'), 'ein wenig weniger schnell');
  assert.equal(say('Allegro ma non troppo'), 'munter, schnell, nicht zu sehr');
  assert.equal(say('più dim.'), 'leiser werden');
  assert.equal(say('molto rit.'), 'viel langsamer werden');
});

test('Suche: Name vor Bedeutung, in beiden Sprachen, auch ohne Akzente', () => {
  assert.equal(findEntries('dolce', 'de')[0].id, 'dolce');
  assert.equal(findEntries('rit.', 'de')[0].id, 'ritardando');
  assert.equal(findEntries('tres', 'de')[0].names[0], 'très');
  assert.equal(findEntries('fermat', 'de')[0].id, '#fermata');
  assert.ok(findEntries('langsam', 'de').some((e) => e.id === 'lento'));
  assert.ok(!findEntries('langsam', 'de').some((e) => e.id === 'pianissimo')); // „langsam gedrückte Tasten“ meint das nicht
  assert.ok(findEntries('slow', 'en').some((e) => e.id === 'lento'));
  assert.deepEqual(findEntries('  ', 'de'), []);
  assert.deepEqual(findEntries('qqqq', 'de'), []);
});

test('Wörter im Scan: Getrennte Flecken neben den Notenzeilen werden zu einer Zeile, Notenzeilen nicht', () => {
  const width = 400, height = 200, s = 10, data = new Uint8Array(width * height).fill(255);
  const box = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data[y * width + x] = 0; };
  for (let i = 0; i < 5; i++) box(10, 100 + i * s, 380, 1);
  for (const x of [50, 60, 70, 80]) box(x, 40, 6, 12);   // vier Buchstaben
  for (const x of [200, 210, 220]) box(x, 112, 6, 8);    // Notenköpfe in der Zeile
  const spots = textSpots({ data, width, height }, s, [{ top: 100, bottom: 140, x0: 10, x1: 390 }]);
  assert.equal(spots.length, 1);
  assert.deepEqual([spots[0].x0, spots[0].x1, spots[0].y0, spots[0].y1], [50, 86, 40, 52]);
  const sheet = textSheet({ data, width, height }, spots, s);
  assert.deepEqual(sheet.rows, [{ y0: sheet.pad, y1: sheet.pad + 12, x: 50, y: 40 }]);
  assert.equal(sheet.data[sheet.pad * sheet.width + sheet.pad], 0);
  assert.equal(sheet.data.filter((v) => v === 0).length, 4 * 6 * 12);
});

test('Gelesenes bleibt beim Stück', () => {
  const words = { v: 1, pages: { 1: [] } }, file = { name: 'a.pdf', hash: 'h' };
  assert.deepEqual(normalizeDoc({ words }, file).words, words);
  assert.equal(normalizeDoc({ words: { v: 1 } }, file).words, undefined);
});

test('Klangbeispiel: jede Spielart hat eines, Sprünge und Handangaben nicht', () => {
  const silent = [];
  for (const e of GLOSSARY.filter((x) => x.group !== 'little')) {
    const x = exampleOf([e.id]);
    if (!x) { silent.push(e); continue; }
    assert.ok(x.length > 1 && x.length < 9, `${e.id}: ${x.length} s`);
    for (const n of x.notes) assert.ok(n.at >= 0 && n.len > 0 && n.pitch >= 21 && n.pitch <= 108 && n.velocity >= 1 && n.velocity <= 127, e.id);
  }
  assert.deepEqual(silent.filter((e) => !['hands', 'form', 'band'].includes(e.group)).map((e) => e.id), ["l'istesso tempo", 'simile']);
  for (const list of [['da capo'], ['mano destra'], ['poco'], ['non', 'legato'], []]) assert.equal(exampleOf(list), null, list.join(' '));
});

test('Klangbeispiel: Beiwörter zählen, auch dahinter', () => {
  const long = (...list) => exampleOf(list).length, top = (...list) => Math.max(...exampleOf(list).notes.map((n) => n.velocity));
  assert.ok(long('poco', 'ritardando') < long('ritardando') && long('ritardando') < long('molto', 'ritardando'));
  assert.equal(long('ritardando', 'molto'), long('molto', 'ritardando'));
  assert.ok(long('meno', 'mosso') > long('più', 'mosso'));
  assert.ok(top('crescendo', 'poco') < top('crescendo'));
  assert.ok(long('andante') > long('allegretto'));
  const [first, last] = [0, 3].map((t) => exampleOf(['piano']).notes.filter((n) => n.at >= t && n.at < t + 2.4).map((n) => n.velocity)); // erst ohne, dann leise
  assert.ok(Math.min(...first) > Math.min(...last));
  assert.equal(short(['diminuendo', 'molto']), 'viel leiser werden');
});
