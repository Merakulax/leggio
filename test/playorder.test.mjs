/**
 * Leggio – Tests für die Spielreihenfolge: unvollständige Klammern und Sprünge, die nur gedruckt dastehen.
 *
 * Ein Stück ist eine Zeile, Takte getrennt durch „/“. Darin: „|:“ und „:|“, „[1“ beginnt eine Klammer, „]“ beendet sie,
 * „]1“ beendet mit Nummer, „§“ und „⊕“ sind die Zeichen für Segno und Coda, „=“ ist ein Doppelstrich, „♯“ eine neue Tonart,
 * „3/4“ steht als „3zu4“ für eine neue Taktart, „<fine>“ wirkt über <sound>, alles andere ist gedruckter Text.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMusicXML } from '../src/score/musicxml.js';
import { JUMP_WORDS, parseEndingNumbers, unfoldMeasureOrder } from '../src/score/playorder.js';
import { signsOf, writeSigns } from '../src/omr/signs.js';

function piece(line) {
  const bars = line.split('/').map((bar, i) => {
    let left = '', right = '', before = '', after = '', text = [], attributes = i ? '' : '<divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>';
    for (const t of bar.trim().split(/\s+/)) {
      if (t === '|:') left += '<repeat direction="forward"/>';
      else if (t === ':|') right += '<repeat direction="backward"/>';
      else if (/^\[/.test(t)) left = `<ending number="${t.slice(1).replaceAll('_', ' ')}" type="start"/>${left}`;
      else if (/^\]/.test(t)) right = `<ending number="${t.slice(1)}" type="stop"/>${right}`;
      else if (t === '=') right = `<bar-style>light-light</bar-style>${right}`;
      else if (t === '§' || t === '⊕') before += `<direction><direction-type><${t === '§' ? 'segno' : 'coda'}/></direction-type></direction>`;
      else if (t === '♯') attributes += `<key><fifths>${i}</fifths></key>`;
      else if (/^\dzu\d$/.test(t)) attributes += `<time><beats>${t[0]}</beats><beat-type>${t[3]}</beat-type></time>`;
      else if (/^<\w+>$/.test(t)) after += `<sound ${t.slice(1, -1)}="yes"/>`;
      else if (t !== '.') text.push(t);
    }
    if (text.length) after = `<direction><direction-type><words>${text.join(' ')}</words></direction-type></direction>${after}`;
    return `<measure number="${i + 1}">${attributes ? `<attributes>${attributes}</attributes>` : ''}${left ? `<barline location="left">${left}</barline>` : ''}${before}`
      + `<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>${after}${right ? `<barline location="right">${right}</barline>` : ''}</measure>`;
  });
  return `<score-partwise><part-list/><part id="P1">${bars.join('')}</part></score-partwise>`;
}
const order = (xml, opts) => unfoldMeasureOrder(parseMusicXML(xml).measures, opts).map((i) => i + 1).join(' ');

const BRACKETS = [
  ['vollständig', '|: / [1 ] :| / [2 ] / .', '1 2 1 3 4', '1 3 4'],
  ['„1.“ ohne „2.“', '. / [1 ] :| / . / .', '1 2 1 3 4', '1 3 4'],
  ['„1.“ ohne „2.“, danach noch eine Wiederholung', '. / [1 ] :| / . / :| / .', '1 2 1 3 4 3 4 5', '1 3 4 5'],
  ['„1.“ endet vor dem Wiederholungszeichen', '. / [1 ] / :| / [2 ] / .', '1 2 3 1 4 5', '1 4 5'],
  ['„2.“ beginnt mit |:', '. / [1 ] :| / |: [2 ] / :| / .', '1 2 1 3 4 3 4 5', '1 3 4 5'],
  ['„2.“ ohne Ende, danach neue Wiederholung', '. / [1 ] :| / [2 / . / |: / :| / .', '1 2 1 3 4 5 6 5 6 7', '1 3 4 5 6 7'],
  ['„2.“ ohne Ende, danach Wiederholung ohne |:', '. / [1 ] :| / [2 / . / :| / .', '1 2 1 3 4 5 4 5 6', '1 3 4 5 6'],
  ['„1.“ ohne Anfang', '. / ]1 :| / [2 ] / .', '1 2 1 3 4', '1 3 4'],
  ['„1.“ ohne Anfang und ohne Nummer', '. / ] :| / [2 ] / .', '1 2 1 3 4', '1 3 4'],
  ['„1.“ ohne Wiederholungszeichen', '. / [1 ] / [2 ] / .', '1 2 1 3 4', '1 3 4'],
  ['„2.“ ohne „1.“', '. / :| / [2 ] / .', '1 2 1 2 3 4', '1 2 3 4'],
  ['„1.-3.“ und „4.“', '. / [1.-3. ] :| / [4 ] / .', '1 2 1 2 1 2 1 3 4', '1 3 4'],
  ['drei Klammern', '. / [1 ] :| / [2 ] :| / [3 ] / .', '1 2 1 3 1 4 5', '1 4 5'],
  ['zwei Paare direkt hintereinander', '. / [1 ] :| / [2 ] / [1 ] :| / [2 ] / .', '1 2 1 3 4 5 6', null],
  ['falsche Nummer an der letzten', '. / [1 ] :| / [5 ] :| / .', '1 2 1 3 4', '1 3 4'],
];
test('Klammern: Fehlendes ergibt sich aus dem Übrigen, kein Takt geht verloren', () => {
  for (const [name, line, want, once] of BRACKETS) {
    assert.equal(order(piece(line)), want, name);
    if (once) assert.equal(order(piece(line), { skipRepeats: true }), once, `${name}, ohne Wiederholungen`);
  }
  assert.deepEqual(['1, 2', '1.2.', '1.-3.', '2 - 4', '', '1.'].map(parseEndingNumbers), [[1, 2], [1, 2], [1, 2, 3], [2, 3, 4], [], [1]]);
});

const JUMPS = [
  ['D.C. al Fine', '. / Fine / . / D.C. al Fine', '1 2 3 4 1 2'],
  ['Fine nur gedruckt, D.C. mit Wirkung', '. / Fine / . / <dacapo>', '1 2 3 4 1 2'],
  ['D.S. zum Zeichen', '. / § / . / D.S.', '1 2 3 4 2 3 4'],
  ['D.S. al Coda', '. / § / To Coda / . / D.S. al Coda / ⊕', '1 2 3 4 5 2 3 6'],
  ['D.S. al Coda, beide Male nur das Zeichen', '. / § / ⊕ / . / D.S. al Coda / ⊕ / .', '1 2 3 4 5 2 3 6 7'],
  ['D.C. al Coda, die Coda als Wort', '. / to Coda / . / Da Capo al Coda / Coda / .', '1 2 3 4 1 2 5 6'],
  ['In der Coda gelten Wiederholungen', '. / To Coda / D.C. al Coda / ⊕ |: / :|', '1 2 3 1 2 4 5 4 5'],
  ['zwei Segnos: das nächste davor', '§ / . / § / D.S. = / .', '1 2 3 4 3 4 5'],
  ['das Wort steht einen Takt zu früh', '. / :| / Fine = / |: / D.C. al Fine / :|', '1 2 1 2 3 4 5 6 4 5 6 1 2 3'],
  ['Menuett und Trio ohne „Fine“', '|: / :| / |: Trio / Menuetto D.C. / :|', '1 2 1 2 3 4 5 3 4 5 1 2'],
  ['… das Trio an der Tonart erkannt, danach eine Coda', '|: / :| / |: ♯ / :| / Da Capo = / Coda / .', '1 2 1 2 3 4 3 4 5 1 2 6 7'],
  ['… das Trio als dritter Teil', '|: / :| / |: / :| / |: / M.D.C. :|', '1 2 1 2 3 4 3 4 5 6 5 6 1 2 3 4'],
  // im Zweifel ohne Wirkung
  ['D.S. ohne Segno', '. / . / D.S.', '1 2 3'],
  ['D.C. nach neuer Taktart: vielleicht ein neuer Satz', '. / . / 3zu4 Menuetto / . / Men. D.C.', '1 2 3 4 5'],
  ['andere Wörter', 'gli DC / rit. al fine / D. C. Schmidt / Coda / .', '1 2 3 4 5'],
];
test('Sprünge: Gedrucktes wirkt auch ohne <sound>, wenn es eindeutig ist', () => {
  for (const [name, line, want] of JUMPS) assert.equal(order(piece(line)), want, name);
  assert.match('D.C. al \nFine', JUMP_WORDS.dacapo);
  assert.match('D.S. al Fine.', JUMP_WORDS.dalsegno);
  assert.doesNotMatch('D. S. Bortnjanski', JUMP_WORDS.dalsegno);
});

test('Sprünge: Was nur gedruckt dasteht, lässt sich von Hand wieder abstellen', () => {
  for (const [name, line] of JUMPS) {
    const xml = piece(line), signs = signsOf(parseMusicXML(xml));
    signs.forEach((s, i) => {
      for (const kind of ['segno', 'coda', 'tocoda', 'fine', 'dacapo', 'dalsegno']) {
        if (!s[kind]) continue;
        const want = structuredClone(signs);
        want[i][kind] = false;
        assert.equal(signsOf(parseMusicXML(writeSigns(xml, want)))[i][kind], false, `${name}: ${kind} in Takt ${i + 1}`);
      }
    });
  }
});
