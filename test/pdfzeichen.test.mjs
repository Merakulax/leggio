import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGlyph, glyphsFromOperators, nameGlyph } from '../src/omr/pdfglyphs.js';
import { applyPrint, comparePrint } from '../src/omr/printcheck.js';
import { extractNotes } from '../src/omr/notes.js';
import { pitchToY } from '../src/omr/staffdetect.js';

test('Notenzeichen: Sonata-Belegung nur in Notenschriften, SMuFL überall', () => {
  assert.deepEqual(classifyGlyph('ABCDEF+OpusStd', 0x222b), { type: 'accidental', alter: -2 });
  assert.equal(classifyGlyph('Maestro', 0xf0cf).shape, 'head');
  assert.equal(classifyGlyph('TimesNewRoman', 0x62), null);
  assert.equal(classifyGlyph('OpusTextStd', 0x62), null);
  assert.deepEqual(classifyGlyph('Leland', 0xe052), { type: 'clef', sign: 'G', line: 2, octaveChange: -1 });
});

test('Kleine Köpfe der zweiten Stimme und Wiederholungszeichen sind bekannt; Unbekanntes einer Notenschrift geht nicht still verloren', () => {
  assert.deepEqual([0x65, 0x45, 0x25].map((c) => classifyGlyph('ABCDEF+RepriseSpecialStd', c)?.shape), ['head', 'half', 'whole']);
  assert.deepEqual(classifyGlyph('OpusStd', 0x2018), { type: 'barrepeat', value: 1 });
  assert.equal(nameGlyph('OpusSpecialStd', 0x71).type, 'unknown');
  assert.equal(nameGlyph('TimesNewRoman', 0x71), null, 'Text ist kein Notenzeichen');
  assert.equal(nameGlyph('Bravura', 0xe0f5).type, 'unknown', 'ein Kopf, den Leggio nicht kennt');
});

test('Zeichenbefehle: Lage aus Transformation, Textmatrix und Vorschub', () => {
  const OPS = Object.fromEntries(['save', 'restore', 'transform', 'beginText', 'setFont', 'setTextMatrix', 'moveText', 'showText'].map((k, i) => [k, i + 1]));
  const ch = (unicode) => ({ unicode, width: 500 });
  const ops = [['save'], ['transform', 2, 0, 0, 2, 10, 20], ['beginText'], ['setFont', 'g_1', 10], ['setTextMatrix', [1, 0, 0, 1, 5, 5]], ['moveText', 1, 0],
    ['showText', [ch('b'), -200, ch('\u0153')]], ['restore'], ['beginText'], ['setFont', 'g_1', 10], ['showText', [ch('\u0153')]]];
  const list = { fnArray: ops.map((o) => OPS[o[0]]), argsArray: ops.map((o) => o.slice(1)) };
  const g = glyphsFromOperators(list, OPS, [1, 0, 0, -1, 0, 100], () => 'OpusStd');
  assert.deepEqual(g.map((x) => [x.type, x.x, x.y, x.w, x.size]), [['accidental', 22, 70, 10, 20], ['head', 36, 70, 10, 20], ['head', 0, 100, 5, 10]]);
});

test('Bögen: einfach gezogen, als Sichel und als Sichel mit Schlusslinie (Finale)', () => {
  const OPS = { constructPath: 1, fill: 2 };
  const up = [0, 10, 10], c1 = [2, 15, 0, 35, 0, 40, 10], back = [2, 35, 2, 15, 2, 10, 10];
  const shapes = { einfach: [...up, ...c1], Sichel: [...up, ...c1, ...back, 4], Finale: [...up, ...c1, 1, 40, 11, ...back.slice(0, 5), 11, 11, 1, 10, 10] };
  for (const [name, data] of Object.entries(shapes)) {
    const g = glyphsFromOperators({ fnArray: [OPS.constructPath], argsArray: [[OPS.fill, [data], null]] }, OPS, [1, 0, 0, 1, 0, 0], () => '');
    assert.deepEqual(g.map((x) => [x.type, x.x, x.y, x.x1, x.y1]), [['curve', 10, 10, 40, 10]], name);
  }
  // Steil abfallend: Ob er oben oder unten liegt, sagt die Wölbung gegen die Gerade zwischen den Enden
  const steil = (c) => glyphsFromOperators({ fnArray: [OPS.constructPath], argsArray: [[OPS.fill, [[0, 10, 10, 2, ...c, 40, 60]], null]] }, OPS, [1, 0, 0, 1, 0, 0], () => '')[0].up;
  assert.deepEqual([steil([20, 15, 35, 35]), steil([15, 30, 30, 55])], [true, false]);
});

test('Fünf Notenlinien in einem Pfad (macOS) werden einzelne Linien, ein Umriss nicht', () => {
  const OPS = { constructPath: 1, fill: 2, stroke: 3, setLineWidth: 4 }, rows = [100, 110, 120, 130, 140];
  const read = (paint, data) => glyphsFromOperators({ fnArray: [OPS.setLineWidth, OPS.constructPath], argsArray: [[2], [paint, [data], null]] }, OPS, [1, 0, 0, 1, 0, 0], () => '');
  const five = rows.flatMap((y) => [0, 0, y, 1, 500, y]);
  assert.deepEqual(read(OPS.stroke, five).map((g) => [g.type, g.x, g.y, g.x1, g.y1, g.stroke]), rows.map((y) => ['line', 0, y, 500, y, 2]));
  assert.deepEqual(read(OPS.fill, five), []);
  assert.deepEqual(read(OPS.stroke, [0, 0, 100, 1, 50, 100, 1, 50, 130, 1, 80, 160, 1, 90, 170, 1, 95, 190]), [], 'zusammenhängender Zug');
});

// Eine Zeile, zwei Takte, Bassschlüssel. Gedruckt: im ersten Takt Doppel-Be und Wechsel in den Violinschlüssel.
const F = { sign: 'F', line: 4, octaveChange: 0 }, G = { sign: 'G', line: 2, octaveChange: 0 };
const n = (step, octave, alter = 0) => `<note><pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`;
const XML = `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>-2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>${n('B', 2, -1)}${n('D', 3)}${n('B', 2, -1)}${n('C', 3)}</measure><measure number="2">${n('D', 3)}${n('F', 3)}${n('C', 3)}${n('E', 3, -1)}</measure></part></score-partwise>`;
const staff = { top: 100, bottom: 140, spacing: 10 };
const pages = [{ staves: [staff], systems: [{ x0: 0, x1: 900, top: 100, bottom: 140, spacing: 10, staffIdx: [0] }] }];
const X = [[200, 260, 320, 400], [560, 620, 700, 760]], BOX = [[0, 480], [480, 900]];
const place = (xml) => {
  const ex = extractNotes(xml);
  return [ex, ex.measures.map((m, mi) => ({
    measureIndex: mi, page: 1, system: 0, box: { x0: BOX[mi][0], x1: BOX[mi][1], top: 100, bottom: 140 }, status: 'ok', staves: [staff],
    notes: m.notes.map((o, i) => ({ id: o.id, staff: 0, x: X[mi][i], y: pitchToY(staff, o.step, o.octave, o.clef), rest: false, note: o })),
  }))];
};
const head = (x, y) => ({ type: 'head', shape: 'head', x: x - 6, y, w: 12, size: 40 });
const [ex0, pl0] = place(XML);
const heads = pl0.flatMap((m) => m.notes.map((o) => head(o.x, o.y)));
const clef = (x, c) => ({ type: 'clef', x, y: 140 - (c.line - 1) * 10, w: 20, size: 40, ...c });
const GLYPHS = [[...heads, clef(5, F), { type: 'accidental', alter: -2, x: 180, y: pl0[0].notes[0].y, w: 8, size: 40 }, clef(360, G)]];
const pitches = (xml) => extractNotes(xml).measures.map((m) => m.notes.map((o) => `${o.step}${o.alter}/${o.octave}${o.clef.sign}`));

test('Abgleich findet Doppel-Be und übersehenen Schlüssel und trägt beides ein', () => {
  const p = comparePrint(ex0, pages, pl0, GLYPHS);
  assert.ok(p.ok);
  assert.equal(p.matched, 8);
  assert.equal(p.diffs.filter((d) => d.clef).length, 5);
  const xml = applyPrint(XML, ex0, p);
  // das Doppel-Be gilt im Takt weiter; ab dem Violinschlüssel gleiche Lage, anderer Ton
  assert.deepEqual(pitches(xml), [['B-2/2F', 'D0/3F', 'B-2/2F', 'A0/4G'], ['B-1/4G', 'D0/5G', 'A0/4G', 'C0/5G']]);
  const [ex, pl] = place(xml);
  assert.deepEqual(comparePrint(ex, pages, pl, GLYPHS).diffs, []);
});

test('Fehlende und erfundene Noten werden gemeldet, Scans und fremde Partituren nicht verglichen', () => {
  const p = comparePrint(ex0, pages, pl0, [[...GLYPHS[0].filter((g) => g !== heads[5]), head(820, 105)]]);
  assert.deepEqual(p.noHead.map((d) => d.noteId), ['1:0:1']);
  assert.deepEqual(p.noNote.map((d) => [d.measureIndex, d.x]), [[1, 820]]);
  assert.equal(comparePrint(ex0, pages, pl0, [[]]), null);
  assert.equal(comparePrint(ex0, pages, pl0, [heads.map((h) => ({ ...h, y: h.y + 25 }))]).ok, false);
});

test('Schlüsselwechsel mitten im Takt gilt nicht für frühere Noten der zweiten Stimme', () => {
  const two = `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><clef><sign>F</sign><line>4</line></clef></attributes>${n('C', 3)}<attributes><clef><sign>G</sign><line>2</line></clef></attributes>${n('C', 5)}<backup><duration>2</duration></backup>${n('E', 3)}${n('E', 5)}</measure></part></score-partwise>`;
  assert.deepEqual(extractNotes(two).measures[0].notes.map((o) => o.clef.sign), ['F', 'G', 'F', 'G']);
});

test('Steht der Schlüsselwechsel erst in der zweiten Stimme, gilt er ab seiner Zählzeit auch für die erste', () => {
  // Mondscheinsonate, 3. Satz, Takt 164: Die gehaltenen Töne standen sonst noch im alten Schlüssel, weit neben dem Druck
  const two = `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><clef><sign>F</sign><line>4</line></clef></attributes>${n('C', 3)}${n('C', 5)}<backup><duration>2</duration></backup>${n('E', 3)}<attributes><clef><sign>G</sign><line>2</line></clef></attributes>${n('E', 5)}</measure></part></score-partwise>`;
  assert.deepEqual(extractNotes(two).measures[0].notes.map((o) => o.clef.sign), ['F', 'G', 'F', 'G']);
});

test('Ein Vorzeichen gilt nach einem Schlüsselwechsel für den Ton, nicht für die Höhe in der Zeile', () => {
  // „Pokémon League“, Takt 24: As im untersten Zwischenraum, nach dem Wechsel liegt dort F. Danach As im Violinschlüssel ohne Zeichen.
  const mk = (alterF, alterA) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>${n('A', 2, -1)}${n('A', 3, -1)}<attributes><clef><sign>G</sign><line>2</line></clef></attributes>${n('F', 4, alterF)}${n('A', 3, alterA)}</measure></part></score-partwise>`;
  const run = (xml) => {
    const [ex, pl] = place(xml), at = pl[0].notes, sign = (o) => ({ type: 'accidental', alter: -1, x: o.x - 20, y: o.y, w: 8, size: 40 });
    assert.equal(at[0].y, at[2].y, 'gleiche Höhe in der Zeile');
    const g = [[...at.map((o) => head(o.x, o.y)), clef(5, F), sign(at[0]), sign(at[1]), clef(290, G)]];
    return { p: comparePrint(ex, pages, pl, g), ex, xml };
  };
  // richtig gelesen: nichts zu ändern, das zweite As behält sein Vorzeichen über den Wechsel hinweg
  assert.deepEqual(run(mk(0, -1)).p.diffs, []);
  // das alte, falsche Fes wird wieder zu F
  const bad = run(mk(-1, -1));
  assert.deepEqual(bad.p.diffs.map((d) => [d.noteId, d.to.step, d.to.alter, d.sure]), [['0:0:2', 'F', 0, true]]);
  assert.deepEqual(pitches(applyPrint(bad.xml, bad.ex, bad.p)), [['A-1/2F', 'A-1/3F', 'F0/4G', 'A-1/3G']]);
});
