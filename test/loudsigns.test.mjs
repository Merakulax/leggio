/** Leggio – Tests für Lautstärkezeichen und Artikulation aus der PDF (loudsigns.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readLoudness, writeLoudness } from '../src/omr/loudsigns.js';
import { extractNotes } from '../src/omr/notes.js';
import { classifyGlyph } from '../src/omr/pdfglyphs.js';
import { loudnessOf } from '../src/score/dynamics.js';
import { parseMusicXML } from '../src/score/musicxml.js';

const s = 10;
/** Ein Takt mit vier Vierteln, Einsätze bei x = 100, 200, 300, 400, Köpfe auf y = 120; vor Ton k steht `before[k]`, an ihm `art[k]` */
const piece = ({ before = {}, art = {} } = {}) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${[0, 1, 2, 3].map((k) => `${before[k] ? `<direction><direction-type>${before[k]}</direction-type></direction>` : ''}<note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>${art[k] ? `<notations><articulations><${art[k]}/></articulations></notations>` : ''}</note>`).join('')}</measure></part></score-partwise>`;
const HEAD = { type: 'head', shape: 'head', x: 95, y: 120, w: 10 };
const sign = (text, x, y = 170) => ({ type: 'dynamic', text, x, y, w: 8 });
const at = (type, x, y) => ({ type, x: x - 4, y, w: 8 });
const line = (x, y, x1, y1) => ({ type: 'line', x, y, x1, y1 });
/** @returns {{xml:string, changed:number, again:number}}  again = Änderungen eines zweiten Laufs */
function run(xml, glyphs, texts = []) {
  const read = (text) => {
    const ex = extractNotes(text), notes = ex.measures[0].notes.map((n) => ({ id: n.id, staff: 0, x: 100 + n.onset * 100, y: 120, rest: n.rest, note: n }));
    return readLoudness(ex, [{ glyphs, texts }], [{ measureIndex: 0, page: 1, system: 0, box: { x0: 50, x1: 480 }, staves: [{ top: 100, bottom: 140, spacing: s }], notes }]);
  };
  const out = writeLoudness(xml, read(xml));
  return { ...out, again: writeLoudness(out.xml, read(out.xml)).changed };
}
const names = (xml) => loudnessOf(parseMusicXML(xml)).signs.map((x) => x.name);
const touched = (xml) => parseMusicXML(xml).events.map((e) => { const t = e.touch?.[0]; return t ? (t.accent ? '>' : '') + (t.share < 1 ? '.' : '') : ''; });

test('Ein erfundenes p fällt weg, ein gedrucktes mf kommt an seine Stelle, ein zweiter Lauf ändert nichts', () => {
  const out = run(piece({ before: { 1: '<dynamics><p/></dynamics>' } }), [HEAD, sign('m', 292), sign('f', 301)]);
  assert.deepEqual(parseMusicXML(out.xml).dynamicMarks.map((m) => [m.name, m.beat]), [['mf', 2]]);
  assert.equal(out.again, 0);
});

test('Was gedruckt ist und schon dasteht, bleibt; ohne Notenschrift in der PDF ändert sich nichts', () => {
  const xml = piece({ before: { 0: '<dynamics><p/></dynamics>' }, art: { 2: 'accent' } });
  assert.equal(run(xml, [HEAD, sign('p', 96), at('accent', 300, 90)]).xml, xml);
  assert.equal(run(xml, []).xml, xml);
});

test('Dasselbe Zeichen als Notenzeichen und als Text zählt einmal; „cresc.“ kommt als Wort', () => {
  const out = run(piece(), [HEAD, sign('m', 92), sign('f', 101)], [{ text: 'mf', x: 100, x0: 92, y: 170 }, { text: 'cresc.', x: 320, x0: 295, y: 170 }]);
  assert.deepEqual(names(out.xml), ['mf', 'cresc.']);
  assert.equal(out.again, 0);
});

test('Gabel aus zwei Linien, erfundene fällt weg', () => {
  const out = run(piece({ before: { 0: '<wedge type="diminuendo"/>', 3: '<wedge type="stop"/>' } }), [HEAD, line(100, 170, 290, 165), line(100, 170, 290, 175)]);
  assert.deepEqual(parseMusicXML(out.xml).dynamicMarks.map((m) => [m.way, m.beat, m.until.beat]), [[1, 0, 2]]);
  assert.equal(out.again, 0);
});

test('Akzente und Staccato stehen am eigenen Kopf; Verlängerungspunkt und Akzent über Rhythmusstrichen zählen nicht', () => {
  const out = run(piece({ art: { 3: 'staccato' } }), [HEAD, at('accent', 100, 90), at('dot', 200, 135), at('dot', 312, 120), at('accent', 400, 60), at('slash', 400, 78)]);
  assert.deepEqual(touched(out.xml), ['>', '.', '', '']);
  assert.equal(out.again, 0);
});

test('Lautstärkezeichen in Sibelius- und SMuFL-Schriften', () => {
  assert.deepEqual(classifyGlyph('Bravura', 0xe52d), { type: 'dynamic', text: 'mf' });
  assert.deepEqual(classifyGlyph('ABCDEF+OpusTextStd', 0x70), { type: 'dynamic', text: 'p' });
  assert.deepEqual(classifyGlyph('ABCDEF+RepriseStd', 0x3e), { type: 'accent' });
});
