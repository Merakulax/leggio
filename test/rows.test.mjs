// Notenzeilen weglassen (src/score/rows.js) und ein Takt als eigene Partitur (src/score/excerpt.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractNotes } from '../src/omr/notes.js';
import { firstMeasures, measureAlone } from '../src/score/excerpt.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { dropHiddenRows, dropRows, rowsOf } from '../src/score/rows.js';

const HIDE = '<staff-details print-object="no"/>';
const n = (step, octave = 5, extra = '') => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type>${extra}</note>`;
const REST = '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>';
const start = (clef = '<sign>G</sign><line>2</line>', more = '') => `<attributes><divisions>1</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef>${clef}</clef>${more}</attributes>`;
const score = (...parts) => `<score-partwise version="3.1"><part-list>${parts.map(([name], i) => `<score-part id="P${i + 1}"><part-name>${name}</part-name></score-part>`).join('')}</part-list>${parts.map(([, ...bars], i) => `<part id="P${i + 1}">${bars.map((b, k) => `<measure number="${k + 1}">${b}</measure>`).join('')}</part>`).join('')}</score-partwise>`;
const TEMPO = '<direction placement="above"><direction-type><words>Andante</words></direction-type><sound tempo="72"/></direction>';
const tones = (xml) => parseMusicXML(xml).performance.map((p) => JSON.stringify(p));

test('Leere, als versteckt gekennzeichnete Zeilen fallen weg; Tempo und Töne bleiben', () => {
  const xml = score(['Violine', start(undefined, HIDE) + TEMPO + REST, REST], ['Klavier', start() + n('C'), n('D')]), out = dropHiddenRows(xml);
  assert.deepEqual(rowsOf(xml).map((r) => [r.name, r.notes, r.hidden]), [['Violine', 0, true], ['Klavier', 2, false]]);
  assert.deepEqual(rowsOf(out).map((r) => r.name), ['Klavier']);
  assert.equal(parseMusicXML(out).tempoBpm, 72);
  assert.deepEqual(tones(out).length, tones(xml).length);
});

test('Versteckt mit Noten, oder leer ohne Kennzeichnung: bleibt', () => {
  const played = score(['Violine', start(undefined, HIDE) + n('E')], ['Klavier', start() + n('C')]);
  assert.equal(rowsOf(dropHiddenRows(played)).length, 2);
  const silent = score(['Violine', start() + REST], ['Klavier', start() + n('C')]);
  assert.equal(dropHiddenRows(silent), silent);
});

test('Es bleibt immer mindestens eine Zeile', () => {
  const xml = score(['A', start(undefined, HIDE) + REST], ['B', start(undefined, HIDE) + REST]);
  assert.ok(rowsOf(dropHiddenRows(xml)).length >= 1);
  assert.ok(rowsOf(dropRows(xml, [0, 1])).length >= 1);
});

test('Ein Takt allein: Schlüssel, Tonart und laufende 8va gelten weiter, Bögen und Text fallen weg', () => {
  const up = '<direction><direction-type><octave-shift type="down" size="8"/></direction-type></direction>', end = '<direction><direction-type><octave-shift type="stop" size="8"/></direction-type></direction>';
  const xml = score(['Cello', start('<sign>F</sign><line>4</line>') + up + n('C', 5, '<notations><slur type="start" number="1"/></notations>'), TEMPO + n('D', 5, '<notations><slur type="stop" number="1"/></notations>'), n('E') + end]);
  const one = measureAlone(xml, 1), x = extractNotes(one), was = extractNotes(xml).measures[1];
  assert.equal(x.measures.length, 1);
  assert.equal(x.measures[0].keyFifths, 2);
  assert.deepEqual(x.measures[0].notes.map((o) => [o.midi, o.clef]), was.notes.map((o) => [o.midi, o.clef]));
  assert.equal(x.measures[0].notes[0].clef.octaveChange, 1);
  assert.doesNotMatch(one, /slur|Andante/);
});

test('Bindebögen mit derselben Nummer in beiden Händen: jedes Ende gehört zu seiner Hand', () => {
  const q = (step, voice, staff, slur) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>2</duration><voice>${voice}</voice><type>half</type><staff>${staff}</staff><notations><slur type="${slur}" number="1"/></notations></note>`;
  const xml = score(['Klavier', `${start(undefined, '<staves>2</staves>')}${q('G', 1, 1, 'start')}${q('A', 1, 1, 'stop')}<backup><duration>4</duration></backup>${q('C', 2, 2, 'start')}${q('D', 2, 2, 'stop')}`]);
  const { notes } = extractNotes(xml).measures[0];
  assert.deepEqual(notes.map((o) => o.slurs[0].other), [notes[1].id, notes[0].id, notes[3].id, notes[2].id]);
});

test('Anfang eines Stücks: jede Stimme behält nur ihre ersten Takte, kurze Stücke bleiben, wie sie sind', () => {
  const bars = (n) => Array.from({ length: n }, (_, i) => `<measure number="${i + 1}"><note/></measure>`).join('\n');
  const xml = `<score-partwise><part-list><score-part id="P1"/></part-list><part id="P1">${bars(5)}</part><part id="P2">${bars(5)}</part></score-partwise>`;
  assert.equal(firstMeasures(xml, 2), xml.replaceAll(bars(5), bars(2)));
  assert.equal(firstMeasures(xml, 9), xml);
});
