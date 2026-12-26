import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looseSigns, printedEndings, printedJumps, signsOf, takePrinted, writeSigns, writeTempo } from '../src/omr/signs.js';
import { parseMusicXML, unfoldMeasureOrder } from '../src/score/musicxml.js';
import { extractNotes } from '../src/omr/notes.js';
import { buildSkeleton, playRuns, compressRanges, runText } from '../src/score/skeleton.js';
import { defaultTempo, metronomeFromXml, tempoFromText } from '../src/score/tempo.js';

const note = (step) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>`;
/** Stück mit n Takten in zwei Stimmen; extra: Takt-Index → Inhalt vor und nach der Note (nur erste Stimme). */
function piece(n, extra = {}) {
  const part = (id, own) => `<part id="${id}">${Array.from({ length: n }, (_, i) => {
    const [before = '', after = ''] = (own && extra[i]) || [];
    return `<measure number="${i + 1}">${i ? '' : '<print/><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}${before}${note('CDEFGAB'[i % 7])}${after}</measure>`;
  }).join('')}</part>`;
  return `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part><score-part id="P2"><part-name/></score-part></part-list>${part('P1', true)}${part('P2', false)}</score-partwise>`;
}
const order = (xml) => compressRanges(unfoldMeasureOrder(parseMusicXML(xml).measures).map((i) => String(i + 1)));
const change = (xml, f) => { const s = signsOf(parseMusicXML(xml)); f(s); return writeSigns(xml, s); };
const runs = (xml) => playRuns(parseMusicXML(xml)).map(runText);

test('Zeichen: Wiederholung setzen, versetzen und wieder wegnehmen', () => {
  const plain = piece(25);
  assert.equal(order(plain), '1–25');
  const once = change(plain, (s) => { s[4].start = true; s[19].end = true; });
  assert.equal(order(once), '1–20, 5–25');
  // Taktstriche stehen in jeder Stimme, links hinter <print>, rechts am Ende
  assert.equal((once.match(/<repeat direction="forward"/g) || []).length, 2);
  assert.match(once, /<measure number="5">\s*<barline location="left"><bar-style>heavy-light<\/bar-style><repeat direction="forward"\/><\/barline>/);
  const moved = change(once, (s) => { s[19].end = false; s[23].end = true; });
  assert.equal(order(moved), '1–24, 5–25');
  const thrice = change(once, (s) => { s[19].times = 3; });
  assert.equal(order(thrice), '1–20, 5–20, 5–25');
  const none = change(thrice, (s) => { s[4].start = false; s[19].end = false; });
  assert.equal(order(none), '1–25');
  assert.doesNotMatch(none, /<barline|heavy/);
  // Noten bleiben, wie sie waren
  assert.deepEqual(extractNotes(none).measures.map((m) => m.notes), extractNotes(plain).measures.map((m) => m.notes));
});

test('Zeichen: Klammern über mehrere Takte, auch mit mehreren Nummern', () => {
  const xml = change(piece(12), (s) => {
    s[1].start = true;
    for (const i of [5, 6]) s[i].ending = [1, 2];
    s[6].end = true;
    s[7].ending = [3];
  });
  assert.equal(order(xml), '1–7, 2–7, 2–5, 8–12');
  assert.equal((xml.match(/<ending number="1, 2" type="start"/g) || []).length, 2); // je Stimme eine, nicht je Takt
  assert.deepEqual(signsOf(parseMusicXML(xml))[6], { start: false, end: true, times: 2, ending: [1, 2], segno: false, coda: false, tocoda: false, fine: false, dacapo: false, dalsegno: false });
  // Klammer ohne Ende in der Datei (reicht dann bis zur nächsten): Ändern an anderer Stelle lässt die Reihenfolge stehen
  const open = piece(10, { 3: ['<barline location="left"><ending number="1" type="start"/></barline>', '<barline location="right"><repeat direction="backward"/></barline>'], 4: ['<barline location="left"><ending number="2" type="start"/></barline>'] });
  const before = order(open);
  assert.equal(order(change(open, (s) => { s[9].fine = true; })), before);
  assert.equal(order(change(open, (s) => { for (let i = 5; i < 10; i++) s[i].ending = null; })), '1–4, 1–3, 5–10');
});

test('Zeichen: Schlussstrich bleibt, wenn die Wiederholung am Ende wegfällt', () => {
  const xml = piece(4, { 3: ['', '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>'] });
  assert.equal(order(xml), '1–4, 1–4');
  const out = change(xml, (s) => { s[3].end = false; });
  assert.equal(order(out), '1–4');
  assert.match(out, /<bar-style>light-heavy<\/bar-style>/);
});

test('Zeichen: Sprünge setzen und wegnehmen', () => {
  const xml = change(piece(10), (s) => { s[3].fine = true; s[9].dacapo = true; });
  assert.equal(order(xml), '1–10, 1–4');
  assert.match(xml, /<words>D\.C\.<\/words>/);
  assert.equal((xml.match(/dacapo=/g) || []).length, 1); // nur in der ersten Stimme
  const segno = change(xml, (s) => { s[9].dacapo = false; s[9].dalsegno = true; s[2].segno = true; });
  assert.equal(order(segno), '1–10, 3–4');
  assert.doesNotMatch(segno, /D\.C\./);
  const none = change(segno, (s) => { s[9].dalsegno = s[2].segno = s[3].fine = false; });
  assert.equal(order(none), '1–10');
  assert.doesNotMatch(none, /<direction|<sound|segno/);
});

test('Zeichen: Gedrucktes ohne Wirkung wird benutzt statt verdoppelt, Fremdes bleibt', () => {
  const xml = piece(6, {
    1: ['<direction placement="above"><direction-type><segno/></direction-type></direction>'],
    5: ['', '<direction placement="above"><direction-type><words>D.S. al Fine</words></direction-type><direction-type><dynamics><f/></dynamics></direction-type><sound dalsegno="segno" dynamics="90"/></direction>'],
  });
  assert.equal(order(xml), '1–6, 2–6'); // das Zeichen allein genügt
  const bare = piece(6, { 5: ['', '<direction placement="above"><direction-type><words>D.S.</words></direction-type></direction>'] });
  assert.equal(order(bare), '1–6'); // wohin, steht nirgends
  const set = change(bare, (s) => { s[1].segno = true; s[5].dalsegno = true; });
  assert.equal(order(set), '1–6, 2–6');
  assert.equal((set.match(/D\.S\./g) || []).length, 1);
  const out = change(xml, (s) => { s[1].segno = false; s[2].segno = true; });
  assert.equal(order(out), '1–6, 3–6');
  assert.equal((out.match(/<segno\/>/g) || []).length, 1);
  const gone = change(out, (s) => { s[5].dalsegno = false; });
  assert.equal(order(gone), '1–6');
  assert.match(gone, /<f\/>/);
  assert.match(gone, /dynamics="90"/);
  assert.doesNotMatch(gone, /D\.S\./);
});

test('Zeichen: meldet, was noch fehlt', () => {
  const s = signsOf(parseMusicXML(piece(8)));
  assert.deepEqual(looseSigns(s), []);
  s[1].start = true;
  assert.deepEqual(looseSigns(s), [{ kind: 'noEnd', measureIndex: 1 }]);
  s[4].ending = [1]; s[5].ending = [2]; s[7].dalsegno = true; s[6].tocoda = true;
  assert.deepEqual(looseSigns(s).map((x) => x.kind), ['noEnd', 'noEndingRepeat', 'noCoda', 'noSegno']);
  s[4].end = true; s[0].segno = true; s[7].coda = true;
  assert.deepEqual(looseSigns(s), []);
});

test('Spielreihenfolge in Worten', () => {
  assert.deepEqual(runs(piece(43)), ['Takt 1 bis 43']);
  assert.deepEqual(runs(change(piece(25), (s) => { s[4].start = true; s[19].end = true; })), ['Takt 1 bis 20', 'noch einmal Takt 5 bis zum Schluss']);
  assert.deepEqual(runs(change(piece(10), (s) => { s[3].ending = [1]; s[3].end = true; s[4].ending = [2]; })), ['Takt 1 bis 4', 'noch einmal Takt 1 bis 3', 'weiter mit Takt 5 bis zum Schluss (2. Klammer)']);
  assert.deepEqual(runs(change(piece(10), (s) => { s[3].fine = true; s[9].dacapo = true; })), ['Takt 1 bis 10', 'D.C., von vorn: Takt 1 bis 4']);
  assert.deepEqual(runs(change(piece(12), (s) => { s[2].segno = true; s[5].tocoda = true; s[9].coda = true; s[8].dalsegno = true; })), ['Takt 1 bis 9', 'D.S., ab dem Segno: Takt 3 bis 6', 'Coda: Takt 10 bis zum Schluss']);
  // Ein einzelner Takt, der letzte Takt allein
  assert.deepEqual(runs(change(piece(5), (s) => { s[4].start = s[4].end = true; })), ['Takt 1 bis 5', 'noch einmal Takt 5']);
});

test('Taktgerüst: Zeichen setzen ändert die Signatur', () => {
  const sig = (xml) => buildSkeleton(parseMusicXML(xml), extractNotes(xml)).signature;
  const plain = piece(8), changed = change(plain, (s) => { s[7].end = true; });
  assert.notEqual(sig(plain), sig(changed));
  assert.equal(sig(plain), sig(change(changed, (s) => { s[7].end = false; })));
});

test('Tempo: neu setzen, ersetzen, Wort daneben behalten', () => {
  const plain = piece(3);
  assert.equal(metronomeFromXml(plain), null);
  const one = writeTempo(plain, { bpm: 92, beatUnit: 'eighth', dots: 1 });
  assert.deepEqual(metronomeFromXml(one), { bpm: 92, beatUnit: 'eighth', dots: 1 });
  assert.equal(parseMusicXML(one).tempoBpm, 69);
  const two = writeTempo(one, { bpm: 120, beatUnit: 'quarter', dots: 0 });
  assert.deepEqual(defaultTempo(parseMusicXML(two), two), { bpm: 120, beatUnit: 'quarter', dots: 0 });
  assert.equal((two.match(/<metronome/g) || []).length, 1);
  assert.equal((two.match(/tempo=/g) || []).length, 1);
  const word = writeTempo(piece(3, { 0: ['<direction placement="above"><direction-type><words>Moderato</words></direction-type><staff>1</staff></direction><sound tempo="100"/>'] }), { bpm: 88, beatUnit: 'quarter' });
  assert.match(word, /Moderato/);
  assert.equal(parseMusicXML(word).tempoBpm, 88);
  assert.equal((word.match(/<direction /g) || []).length, 1);
  assert.doesNotMatch(word, /<sound\/>/);
});

test('Tempo aus dem Text der PDF: Notenzeichen, Buchstaben der Sibelius-Schrift, sonst Zählzeit', () => {
  assert.deepEqual(tempoFromText('Allegro ♩ = 120'), { bpm: 120, beatUnit: 'quarter', dots: 0 });
  assert.deepEqual(tempoFromText('rubato. q=86'), { bpm: 86, beatUnit: 'quarter', dots: 0 });
  assert.deepEqual(tempoFromText('\uECA5\uECB7 = ca. 60', [6, 8]), { bpm: 60, beatUnit: 'quarter', dots: 1 });
  assert.deepEqual(tempoFromText('= 176', [2, 2]), { bpm: 176, beatUnit: 'half', dots: 0 });
  // Buchstaben am Ende eines Worts sind kein Notenzeichen, unsinnige Zahlen kein Tempo
  assert.deepEqual(tempoFromText('Tempo che=90', [3, 4]), { bpm: 90, beatUnit: 'quarter', dots: 0 });
  assert.equal(tempoFromText('Opus = 12'), null);
  assert.equal(tempoFromText('Moderato'), null);
});

test('„To Coda“ ohne D.C. und D.S.: Der Sprung gilt beim letzten Mal in der Wiederholung', () => {
  // Violet City: Takt 1 bis 20 mit Wiederholung ab 5, beim zweiten Mal nach Takt 12 zum Outro in Takt 21
  const xml = change(piece(25), (s) => { s[4].start = true; s[19].end = true; s[11].tocoda = true; s[20].coda = true; });
  assert.equal(order(xml), '1–20, 5–12, 21–25');
  assert.deepEqual(runs(xml), ['Takt 1 bis 20', 'noch einmal Takt 5 bis 12', 'Coda: Takt 21 bis zum Schluss']);
  assert.deepEqual(looseSigns(signsOf(parseMusicXML(xml))), []);
  // Ohne Wiederholungen läuft es einmal durch
  assert.equal(unfoldMeasureOrder(parseMusicXML(xml).measures, { skipRepeats: true }).length, 25);
  // Dreimal gespielt: erst beim dritten Mal
  assert.equal(order(change(xml, (s) => { s[19].times = 3; })), '1–20, 5–20, 5–12, 21–25');
  // Mit D.C. gilt der Sprung wie bisher erst danach
  assert.equal(order(change(xml, (s) => { s[19].dacapo = true; })), '1–20, 5–20, 1–12, 21–25');
  // Außerhalb einer Wiederholung bewirkt er nichts, das sagt Leggio
  const alone = change(piece(25), (s) => { s[4].start = true; s[9].end = true; s[11].tocoda = true; s[20].coda = true; });
  assert.equal(order(alone), '1–10, 5–25');
  assert.deepEqual(looseSigns(signsOf(parseMusicXML(alone))), [{ kind: 'noReturn', measureIndex: 11 }]);
});

test('Sprünge als Wort im Druck: nächstes System, darin der nächste Takt; Titel und Vortragswörter zählen nicht', () => {
  const bar = (measureIndex, page, system, x0, x1, top, bottom) => ({ measureIndex, page, system, box: { x0, x1, top, bottom } });
  const placed = [bar(9, 1, 3, 100, 700, 1660, 1910), bar(10, 1, 3, 700, 1227, 1660, 1910), bar(11, 1, 3, 1227, 1657, 1663, 1908), bar(12, 1, 4, 100, 700, 2080, 2330), bar(18, 2, 1, 100, 1290, 580, 842), bar(20, 2, 1, 1290, 1711, 580, 841)];
  const texts = (...list) => list.map(([text, x, y]) => ({ text, x, y }));
  const pages = [
    { num: 1, texts: texts(['Outro', 900, 200], ['(to Outro)', 1667, 1912], ['dolce', 400, 1900], ['da', 300, 1900]) },
    { num: 2, texts: texts(['(Outro)', 1349, 534], ['rit.', 1258, 934], ['Fine.', 1600, 860], ['D.C. al Fine', 1690, 850]) },
  ];
  assert.deepEqual(printedJumps(pages, placed), [
    { kind: 'tocoda', measureIndex: 11, text: 'to Outro' }, { kind: 'coda', measureIndex: 20, text: 'Outro' },
    { kind: 'fine', measureIndex: 20, text: 'Fine.' }, { kind: 'dacapo', measureIndex: 20, text: 'D.C. al Fine' },
  ]);
  assert.deepEqual(printedJumps([{ num: 1 }], placed), []);
});

test('Segno, Coda und Klammern aus den Zeichen der PDF: D.S. al Coda wird gespielt', () => {
  // Drei Zeilen zu vier Takten, Zeilenabstand 200, je Takt 200 breit; Notenzeile 40 hoch
  const S = 10, at = (k) => ({ top: 200 + 200 * k, bottom: 240 + 200 * k });
  const placed = Array.from({ length: 12 }, (_, i) => { const k = Math.floor(i / 4), st = { ...at(k), spacing: S }; return { measureIndex: i, page: 1, system: k, staves: [st], box: { x0: 100 + 200 * (i % 4), x1: 300 + 200 * (i % 4), ...at(k) } }; });
  const text = (t, x0, y) => ({ text: t, x: x0 + 20, x0, x1: x0 + 40, y }), line = (x, x1, y) => ({ type: 'line', x, x1, y, y1: y }), sign = (type, x, y) => ({ type, x, y, w: 30 });
  const page = {
    num: 1, texts: [text('1.', 705, 160), text('2.', 305, 360), text('D.S. al Coda', 640, 555)],
    // Klammer 1 über Takt 4 und, in der nächsten Zeile weiter, Takt 5; Klammer 2 nur über den Anfang von Takt 6
    glyphs: [...[200, 240, 400, 440].map((y) => line(100, 900, y)), line(700, 900, 150), line(180, 298, 350), line(302, 360, 350), line(500, 700, 330), sign('segno', 310, 160), sign('coda', 860, 360), sign('coda', 690, 560)],
  };
  const jumps = printedJumps([page], placed), endings = printedEndings([page], placed);
  assert.deepEqual(jumps.map((j) => [j.kind, j.measureIndex]), [['segno', 1], ['tocoda', 7], ['dalsegno', 10], ['coda', 11]]);
  assert.deepEqual(endings, [{ numbers: [1], from: 3, to: 4 }, { numbers: [2], from: 5, to: 5 }]);
  const xml = change(piece(12), (s) => { s[2].start = true; assert.ok(takePrinted(s, jumps, endings)); assert.ok(!takePrinted(s, jumps, endings)); });
  assert.equal(order(xml), '1–5, 3, 6–11, 2–3, 6–8, 12');
  // Fehlt ein Ziel, bleibt die Reihenfolge, wie sie ist, und Schritt 4 fragt
  assert.ok(!takePrinted(signsOf(parseMusicXML(piece(12))), jumps.filter((j) => j.kind !== 'coda'), []));
  assert.ok(!takePrinted(signsOf(parseMusicXML(piece(12))), jumps.filter((j) => j.kind !== 'segno'), []));
});

test('Lange Klammer, in der Mitte weggelassen: Eine Linie ohne Zahl mit Haken direkt vor der 2 gehört noch zur 1', () => {
  const placed = Array.from({ length: 8 }, (_, i) => { const st = { top: 200, bottom: 240, spacing: 10 }; return { measureIndex: i, page: 1, system: 0, staves: [st], box: { x0: 100 + 200 * i, x1: 300 + 200 * i, top: 200, bottom: 240 } }; });
  const line = (x, y, x1, y1) => ({ type: 'line', x, y, x1, y1 }), haken = line(1100, 150, 1100, 170);
  const seite = (...mehr) => [{ num: 1, texts: [{ text: '1.', x: 330, x0: 305, x1: 325, y: 162 }, { text: '2.', x: 1130, x0: 1105, x1: 1125, y: 162 }], glyphs: [line(300, 150, 500, 150), line(900, 150, 1100, 150), line(1100, 150, 1300, 150), ...mehr] }];
  assert.deepEqual(printedEndings(seite(haken), placed), [{ numbers: [1], from: 1, to: 4 }, { numbers: [2], from: 5, to: 5 }]);
});
