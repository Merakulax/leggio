import test from 'node:test';
import assert from 'node:assert/strict';
import { readPrint } from '../src/omr/printread.js';
import { applyPrintReadings, comparePrintReadings } from '../src/omr/printapply.js';
import { extractNotes } from '../src/omr/notes.js';
import { currentReading } from '../src/omr/correct.js';
import { readingToText, applyReading } from '../src/score/takt.js';
import { gatherFacts } from '../src/omr/editfacts.js';
import * as E from '../src/omr/readingedit.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';

// Eine Zeile, ein Takt 4/4 im Violinschlüssel. Gedruckt: Viertel C5, zwei Achtel D5 E5 am Balken, Halbe F5 unter einer 8va.
const S = 10, staff = { top: 100, bottom: 140, spacing: S };
const pages = [{ staves: [staff], systems: [{ x0: 0, x1: 500, top: 100, bottom: 140, spacing: S, staffIdx: [0] }] }];
const placed = [{ measureIndex: 0, page: 1, system: 0, box: { x0: 0, x1: 500, top: 100, bottom: 140 }, status: 'ok', staves: [staff], notes: [] }];
const line = (x, y, x1, y1, o = {}) => ({ type: 'line', x, y, x1, y1, w: Math.abs(x1 - x), h: 1, ...o });
const head = (x, y, shape = 'head') => ({ type: 'head', shape, x: x - 6, y, w: 12, size: 40 });
const down = (x, y) => line(x - 6, y, x - 6, y + 35);
const glyphs = (eighths = true) => [[
  ...[100, 110, 120, 130, 140].map((y) => line(0, y, 500, y)),
  { type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 5, y: 130, w: 20, size: 40 },
  head(100, 115), down(100, 115), head(200, 110), down(200, 110), head(260, 105), down(260, 105),
  ...(eighths ? [{ type: 'beam', x: 194, y: 143, x1: 254, y1: 143, w: 60, h: 5 }] : []),
  head(340, 100, 'half'), down(340, 100),
  { type: 'ottava', value: 1, x: 325, y: 70, w: 15, size: 40 }, line(345, 68, 420, 68, { dashed: true }),
]];
const n = (step, octave, dur, type, x) => `<note${x ? ` default-x="${x}"` : ''}><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration><voice>1</voice><type>${type}</type></note>`;
const score = (body) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1" width="500"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${body}</measure></part></score-partwise>`;
// erkannt: Achtel als Viertel, 8va übersehen
const XML = score(n('C', 5, 2, 'quarter', 94) + n('D', 5, 2, 'quarter', 194) + n('E', 5, 2, 'quarter', 254) + n('F', 5, 4, 'half', 334));
const readingToTagged = (voice) => { const r = { staves: [{ staff: 1, voices: [voice] }] }; E.tag(r, [E.TREBLE]); return r; };
const text = (xml) => readingToText(currentReading(xml, extractNotes(xml), 0));

test('Takt aus der PDF: Notenwerte aus Balken und Hälsen, Oktave aus der 8va-Linie', () => {
  const ex = extractNotes(XML), reads = readPrint(ex, pages, placed, glyphs());
  assert.deepEqual(reads[0].problems, []);
  assert.match(readingToText(reads[0].reading), /C5\/4 D5\/8 E5\/8 F6\/2/);
  assert.equal(comparePrintReadings(XML, ex, reads, checkRhythm(XML))[0].same, false);

  const { xml, changed } = applyPrintReadings(XML, reads, [0], placed);
  assert.deepEqual([...changed.keys()], [0]);
  assert.match(text(xml), /C5\/4 D5\/8 E5\/8 F6\/2/);
  const now = extractNotes(xml);
  assert.deepEqual(now.measures[0].notes.map((o) => o.shift || 0), [0, 0, 0, 1]);
  assert.ok(now.measures[0].notes.every((o) => o.defaultX !== null), 'neue Noten haben eine Lage');
  assert.equal(comparePrintReadings(xml, now, reads, checkRhythm(xml))[0].same, true);
});

test('Geht der gedruckte Takt nicht auf, gibt es keine Änderung', () => {
  const ex = extractNotes(XML), reads = readPrint(ex, pages, placed, glyphs(false));
  assert.equal(comparePrintReadings(XML, ex, reads, checkRhythm(XML))[0], null);
  assert.equal(applyPrintReadings(XML, reads, [0], placed).changed.size, 0);
});

test('Füllpausen bleiben beim Schreiben und Lesen unsichtbar', () => {
  const rest = { pitch: 'rest', duration: 'half', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' };
  const xml = applyReading(XML, 0, { staves: [{ staff: 1, voices: [[{ ...rest, hidden: true }, rest]] }] });
  assert.equal((xml.match(/print-object="no"/g) || []).length, 1);
  assert.deepEqual(currentReading(xml, extractNotes(xml), 0).staves[0].voices[0].map((o) => !!o.hidden), [true, false]);
});

// Takt 17 aus „Violet City“, nach dem Druck nachgebaut: Die kleine h' („l.h.“) hängt am normalen Balken der ersten Sechzehntel.
const T = 18, up = { top: 387, bottom: 459, spacing: T }, low = { top: 559, bottom: 631, spacing: T };
const pages17 = [{ staves: [up, low], systems: [{ x0: 400, x1: 1100, top: 387, bottom: 631, spacing: T, staffIdx: [0, 1] }] }];
const placed17 = [{ measureIndex: 0, page: 1, system: 0, box: { x0: 490, x1: 1081, top: 387, bottom: 631 }, status: 'ok', staves: [up, low], notes: [] }];
function measure17({ smallBeam = 9 } = {}) {
  const W = 23, g = [];
  const put = (x, y, { size = 72, shape = 'head', to, upward = false } = {}) => {
    const w = (W * size) / 72;
    g.push({ type: 'head', shape, x: x - w / 2, y, w, size });
    const sx = upward ? x + w / 2 : x - w / 2;
    if (to) g.push(line(sx, y, sx, to));
    for (const st of [up, low]) if (Math.abs(y - (st.top + st.bottom) / 2) < 110) {
      for (let l = st.top - T; l > y - 5; l -= T) g.push(line(x - 18, l, x + 18, l));
    }
    return sx;
  };
  const beam = (a, b, y, h = 9) => g.push({ type: 'beam', x: a, y, x1: b, y1: y, w: b - a, h });
  for (const st of [up, low]) for (let i = 0; i < 5; i++) g.push(line(400, st.top + i * T, 1100, st.top + i * T));
  g.push({ type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 410, y: 441, w: 30, size: 72 }, { type: 'clef', sign: 'F', line: 4, octaveChange: 0, x: 410, y: 577, w: 30, size: 72 });
  const sharp = (x, y) => g.push({ type: 'accidental', alter: 1, x, y, w: 14, size: 72 });
  sharp(500, 378); sharp(772, 369); sharp(975, 568);
  put(540, 324, { shape: 'half', to: 270, upward: true }); g.push({ type: 'dot', x: 562, y: 324, w: 5, size: 72 });
  const a = put(540, 378, { to: 475 }); put(584, 396, { to: 475 });
  const b = put(619, 423, { size: 48, to: smallBeam === 9 ? 475 : 455 }), c = put(663, 396, { to: 475 });
  beam(a, c, 475); beam(a, c, 460);
  if (smallBeam !== 9) beam(b - 1, b + 12, 455, smallBeam);
  const d = put(703, 378, { to: 440 }), e = put(754, 378, { to: 440 }), f = put(812, 369, { to: 440 });
  beam(d, f, 440); beam(e, f, 426);
  put(853, 360, { to: 422 });
  g.push({ type: 'rest', duration: 'eighth', x: 945, y: 423, w: 18, size: 72 });
  const h = put(1010, 342, { to: 422 }), i = put(1053, 333, { to: 422 });
  beam(h, i, 422); beam(h, i, 407);
  put(540, 586, { to: 645 }); g.push({ type: 'dot', x: 562, y: 586, w: 5, size: 72 });
  const k = put(754, 586, { to: 645 }); g.push({ type: 'flag', value: 1, x: k, y: 645, w: 15, size: 72 });
  const l = put(853, 586, { to: 645 }), m = put(904, 586, { to: 645 });
  beam(l, m, 645);
  const o = put(957, 550, { to: 625 }), p = put(1010, 568, { to: 625 }), q = put(1053, 577, { to: 625 });
  beam(o, q, 625); beam(p, q, 611);
  g.push({ type: 'curve', x: 765, y: 570, x1: 845, y1: 570, up: true });
  return [g];
}
const XML17 = `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="17" width="591"><attributes><divisions>4</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes><note><pitch><step>B</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note><backup><duration>4</duration></backup><note><pitch><step>E</step><octave>3</octave></pitch><duration>6</duration><voice>5</voice><type>quarter</type><dot/><staff>2</staff></note></measure></part></score-partwise>`;

test('Kleine Note am normalen Balken zählt als echte Note', () => {
  const ex = extractNotes(XML17), reads = readPrint(ex, pages17, placed17, measure17());
  assert.deepEqual(reads[0].problems, []);
  const got = readingToText(reads[0].reading);
  assert.match(got, /G#5\/16 E5\/16 B4\/16 E5\/16 G#5\/8 G#5\/16 A#5\/16 B5\/4 rest\/8 D6\/16 E6\/16/);
  assert.doesNotMatch(got, /grace|Vorschlag/i);
  const { xml, changed } = applyPrintReadings(XML17, reads, [0], placed17);
  assert.equal(changed.size, 1);
  assert.equal(checkRhythm(xml).measures[0].status, 'ok');
});

test('Füllt die Lesung den Takt nicht, gilt sie nicht', () => {
  const ex = extractNotes(XML17), reads = readPrint(ex, pages17, placed17, measure17());
  const short = [{ ...reads[0], end: 3.75 }];
  assert.equal(comparePrintReadings(XML17, ex, short, { measures: [{ status: 'short' }] })[0], null);
  assert.ok(comparePrintReadings(XML17, ex, short, { measures: [{ status: 'pickup' }] })[0], 'ein Auftakt darf kürzer sein');
});

test('Vorschlag mit eigenem dünnem Balken bleibt Vorschlag', () => {
  const reads = readPrint(extractNotes(XML17), pages17, placed17, measure17({ smallBeam: 5 }));
  assert.equal(reads[0].graces.length, 1);
});

test('Staccatopunkt über der nächsten Note verlängert nichts', () => {
  const g = glyphs();
  g[0].push({ type: 'dot', x: 258, y: 114, w: 4, size: 40 }); // knapp neben D5, aber mittig unter E5
  const near = g[0].find((m) => m.type === 'head' && m.x === 194);
  near.x = 230; for (const m of g[0]) { if (m.type === 'line' && m.x === 194 && m.x1 === 194) { m.x = m.x1 = 230; } if (m.type === 'beam') { m.x = 230; m.w = 24; } }
  assert.match(readingToText(readPrint(extractNotes(XML), pages, placed, g)[0].reading), /C5\/4 D5\/8 E5\/8 F6\/2/);
});

// Zwei Zeilen mit je einem Takt: C5 D5 E5 F5 (Viertel), dann F5 G5 A5 B5
const row = (top) => ({ top, bottom: top + 40, spacing: S });
const twoPages = [{ staves: [row(100), row(300)], systems: [100, 300].map((top, i) => ({ x0: 0, x1: 500, top, bottom: top + 40, spacing: S, staffIdx: [i] })) }];
const twoPlaced = [100, 300].map((top, i) => ({ measureIndex: i, page: 1, system: i, box: { x0: 0, x1: 500, top, bottom: top + 40 }, status: 'ok', staves: [row(top)], notes: [] }));
const bar = (top, ys) => [...[0, 10, 20, 30, 40].map((d) => line(0, top + d, 500, top + d)), { type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 5, y: top + 30, w: 20, size: 40 }, ...ys.flatMap((d, i) => [head(100 + 100 * i, top + d), down(100 + 100 * i, top + d)])];
const curve = (x, y, x1, y1, up = true) => ({ type: 'curve', x, y, x1, y1, up });
const twoBars = (...curves) => [[...bar(100, [15, 10, 5, 0]), ...bar(300, [0, -5, -10, -15]), ...curves]];
const q = (step, extra = '') => n(step, 5, 2, 'quarter').replace('</note>', `${extra}</note>`);
const TWO = score(q('C', '<notations><slur type="start"/></notations>') + q('D', '<notations><slur type="stop"/></notations>') + q('E') + q('F')).replace('</part>', `<measure number="2" width="500">${q('F') + q('G') + q('A') + q('B')}</measure></part>`);
const bowsIn = (xml) => extractNotes(xml).measures.flatMap((m) => m.notes.flatMap((o) => [o.tieStart && `${o.id}~${o.tieTo}`, ...(o.slurs || []).filter((s) => s.type === 'start').map((s) => `${o.id}(${s.other}`)].filter(Boolean)));

test('Haltebogen über den Zeilenwechsel, auch wenn nur die Hälfte am Zeilenende gedruckt ist; doppelt gezeichnet zählt einmal', () => {
  const ex = extractNotes(TWO), half = curve(410, 94, 480, 94), slur = curve(200, 303 - 15, 400, 300 - 25);
  const reads = readPrint(ex, twoPages, twoPlaced, twoBars(half, { ...half }, slur, { ...slur }));
  assert.deepEqual(reads.map((r) => r.problems), [[], []]);
  assert.match(readingToText(reads[0].reading), /F5\/4~/);
  assert.match(readingToText(reads[1].reading), /~F5\/4/);
  assert.deepEqual(reads.map((r) => r.slurs.length), [0, 1]);
  // Der gelesene Bindebogen C–D ist nicht gedruckt, der von G nach B fehlt
  const { xml } = applyPrintReadings(TWO, reads, [0, 1], twoPlaced);
  assert.deepEqual(bowsIn(xml), ['0:0:3~1:0:0', '1:0:1(1:0:3']);
  // Ein Bogenende ohne Anfang, übrig aus der alten Lesung, verschwindet
  const loose = applyPrintReadings(TWO.replace('<slur type="start"/>', ''), reads, [0, 1], twoPlaced).xml;
  assert.deepEqual(extractNotes(loose).measures.flatMap((m) => m.notes.flatMap((o) => (o.slurs || []).filter((s) => !s.other))), []);
  assert.ok(comparePrintReadings(xml, extractNotes(xml), reads, checkRhythm(xml)).every((r) => r.same));
});

// Zwei Takte in einem System, x ab 0 und ab 500
const oneLine = [{ staves: [row(100)], systems: [{ x0: 0, x1: 1000, top: 100, bottom: 140, spacing: S, staffIdx: [0] }] }];
const inLine = [0, 1].map((i) => ({ measureIndex: i, page: 1, system: 0, box: { x0: 500 * i, x1: 500 * (i + 1), top: 100, bottom: 140 }, status: 'ok', staves: [row(100)], notes: [] }));
const lines5 = [0, 10, 20, 30, 40].map((d) => line(0, 100 + d, 1000, 100 + d)), treble = { type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 5, y: 130, w: 20, size: 40 };

test('Haltebogen im zweiten Takt einer neuen Zeile geht nicht an deren ersten Takt verloren', () => {
  const three = TWO.replace('</part>', `<measure number="3" width="800">${q('C') + q('C') + q('E') + q('F')}</measure></part>`);
  const pages3 = [{ staves: twoPages[0].staves, systems: [twoPages[0].systems[0], { ...twoPages[0].systems[1], x1: 1000 }] }];
  const placed3 = [twoPlaced[0], ...[[0, 200], [200, 1000]].map(([x0, x1], i) => ({ ...twoPlaced[1], measureIndex: i + 1, box: { x0, x1, top: 300, bottom: 340 } }))];
  const third = [15, 15, 5, 0].flatMap((d, i) => [head(300 + 100 * i, 300 + d), down(300 + 100 * i, 300 + d)]);
  const reads = readPrint(extractNotes(three), pages3, placed3, [[...bar(100, [15, 10, 5, 0]), ...bar(300, []), ...[0, 10, 20, 30, 40].map((d) => line(500, 300 + d, 1000, 300 + d)), head(100, 300, 'whole'), ...third, curve(310, 309, 390, 309)]]);
  assert.match(readingToText(reads[2].reading), /C5\/4~ ~C5\/4 E5\/4 F5\/4/);
});

test('Haltebögen am Akkord mit versetztem Kopf gelten auch für die übrigen Töne', () => {
  // F4 C5 D5: D5 steht rechts vom Hals, alle drei Bögen beginnen erst hinter ihm
  const chord = (x) => [{ type: 'line', x: x + 6, y: 135, x1: x + 6, y1: 75, w: 0, h: 60 }, head(x, 135), head(x, 115), head(x + 12, 110)];
  const glyphs2 = [[...lines5, treble, ...chord(100), ...chord(200), head(300, 105), down(300, 105), head(400, 100), down(400, 100), curve(125, 108, 191, 108), curve(125, 119, 191, 119, false), curve(125, 139, 191, 139, false)]];
  const reads = readPrint(extractNotes(TWO), oneLine, [inLine[0]], glyphs2);
  assert.match(readingToText(reads[0].reading), /\[F4~ C5~ D5~\]\/4 \[~F4 ~C5 ~D5\]\/4/);
});

test('Ohne lesbare Bögen in der PDF bleiben die Bindebögen der Partitur', () => {
  const reads = readPrint(extractNotes(TWO), twoPages, twoPlaced, twoBars());
  assert.deepEqual(bowsIn(applyPrintReadings(TWO, reads, [0, 1], twoPlaced).xml), ['0:0:0(0:0:1']);
});

test('Takt-Editor: eine zählende kleine Note gilt nicht als Note ohne Kopf', () => {
  const s = 10, staves = [{ top: 100, bottom: 140, spacing: s }], small = { staff: 0, k: 4, x: 200, y: 120, small: true };
  const r = readingToTagged([{ pitch: 'B4', duration: '16th', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' }]);
  const ex = extractNotes(score(n('B', 4, 1, 'eighth', 190))), note = ex.measures[0].notes[0];
  const check = (x) => gatherFacts({
    reading: r, timeSig: [4, 4], fifths: 0, measure: ex.measures[0], img: null,
    pm: { box: placed[0].box, notes: [{ ...note, x, y: 120, staff: 0, check: 'ok' }] },
    marks: { exact: true, s, staves, printed: [], hollow: [], small: [small], clefs: [], signs: [], dashes: [], far: [], beams: new Set() },
  }).pos.get(r.staves[0].voices[0][0].u).check;
  assert.equal(check(203), 'ok');
  assert.equal(check(230), 'nohead');
});

test('Ohne lesbare Bögen in der PDF bleiben auch die Haltebögen der Partitur; mit Bögen zählt der Druck', () => {
  const tied = score(q('C') + q('D') + q('E') + n('F', 5, 2, 'quarter').replace('</note>', '<notations><tied type="start"/></notations></note>'))
    .replace('</part>', `<measure number="2" width="500">${n('F', 5, 2, 'quarter').replace('</note>', '<notations><tied type="stop"/></notations></note>') + q('G') + q('A') + q('B')}</measure></part>`);
  const ex = extractNotes(tied), all = (...c) => readPrint(ex, twoPages, twoPlaced, twoBars(...c)).map((r) => readingToText(r.reading)).join(' ');
  assert.match(all(), /F5\/4~.*~F5\/4/s);
  assert.match(all({ ...curve(-10, 100, -2, 200), up: false }), /F5\/4~.*~F5\/4/s, 'eine Akkoladenklammer ist kein Bogen');
  assert.doesNotMatch(all(curve(200, 303 - 15, 400, 300 - 25)), /~/);
});

test('Ein zum Strich zusammengefallener Bogen macht die Bindebögen des Takts nicht unsicher', () => {
  const slur = curve(200, 303 - 15, 400, 300 - 25), half = curve(410, 94, 480, 94);
  const slurs = (...c) => readPrint(extractNotes(TWO), twoPages, twoPlaced, twoBars(half, slur, ...c)).map((r) => r.slurs?.length ?? null);
  assert.deepEqual(slurs(), [0, 1]);
  assert.deepEqual(slurs(curve(250, 85, 252, 85)), [0, 1]);
});
