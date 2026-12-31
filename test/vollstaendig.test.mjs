import test from 'node:test';
import assert from 'node:assert/strict';
import { extractNotes } from '../src/omr/notes.js';
import { layoutNotes } from '../src/omr/geometry.js';
import { readPrint } from '../src/omr/printread.js';
import { applyPrintReadings, comparePrintReadings } from '../src/omr/printapply.js';
import { countGaps, uncovered } from '../src/omr/printcover.js';
import { barRepeats, bySystem, slashLayer } from '../src/omr/printlayers.js';
import { alignMeasures, evenParts, matchMeasures, moveReview } from '../src/omr/printmeasures.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { readingToText } from '../src/score/takt.js';

// Eine Zeile im Violinschlüssel, Linienabstand 10, je Takt 500 breit
const S = 10, staff = { top: 100, bottom: 140, spacing: S, x0: 0, x1: 2000 };
const pageOf = (bars) => [{ staves: [staff], systems: [{ x0: 0, x1: 500 * bars, top: 100, bottom: 140, spacing: S, staffIdx: [0], exact: true, measures: Array.from({ length: bars }, (_, i) => ({ x0: 500 * i, x1: 500 * (i + 1) })) }] }];
const placedOf = (bars) => Array.from({ length: bars }, (_, i) => ({ measureIndex: i, page: 1, system: 0, box: { x0: 500 * i, x1: 500 * (i + 1), top: 100, bottom: 140 }, status: 'ok', staves: [staff], notes: [] }));
const line = (x, y, x1, y1) => ({ type: 'line', x, y, x1, y1, w: Math.abs(x1 - x), h: 1 });
const head = (x, y, shape = 'head') => ({ type: 'head', shape, x: x - 6, y, w: 12, size: 40 });
const up = (x, y) => line(x + 6, y - 1, x + 6, y - 35), down = (x, y) => line(x - 6, y + 1, x - 6, y + 35);
const dot = (x, y) => ({ type: 'dot', x, y, w: 3, size: 40 });
const paper = (bars) => [...[100, 110, 120, 130, 140].map((y) => line(0, y, 500 * bars, y)), { type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 5, y: 130, w: 20, size: 40 }];
const quarters = (x, ys) => ys.flatMap((y, i) => [head(x + 100 * i, y), down(x + 100 * i, y)]);

const note = (step, octave, dur, type, more = '') => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration><voice>1</voice><type>${type}</type>${more}</note>`;
const attrs = (beats = 4) => `<attributes><divisions>2</divisions><time><beats>${beats}</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>`;
const score = (bodies, beats) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bodies.map((b, i) => `<measure number="${i + 1}">${i ? '' : attrs(beats)}${b}</measure>`).join('')}</part></score-partwise>`;
const four = (...steps) => steps.map((s) => note(s, 5, 2, 'quarter')).join('');
const FOUR = [115, 110, 105, 100]; // C5 D5 E5 F5
const readAll = (xml, glyphs, bars = 1) => { const ex = extractNotes(xml), pages = pageOf(bars), placed = placedOf(bars), reads = readPrint(ex, pages, placed, [glyphs]); return { ex, pages, placed, reads, left: uncovered(ex, pages, placed, [glyphs], reads) }; };

test('Vollständig: Ein unbekanntes Zeichen, ein Hals ohne Kopf und eine leere Hilfslinie machen den Takt offen', () => {
  const xml = score([four('C', 'D', 'E', 'F')]), all = [...paper(1), ...quarters(80, FOUR)];
  assert.deepEqual(readAll(xml, all).left, [[]], 'alles gelesen, nichts übrig');
  const types = (extra) => readAll(xml, [...all, ...extra]).left[0].map((g) => g.type);
  assert.deepEqual(types([{ type: 'unknown', x: 430, y: 120, w: 10, size: 28 }]), ['unknown']);
  assert.deepEqual(types([line(440, 130, 440, 95)]), ['stem'], 'der Kopf dazu fehlt');
  assert.deepEqual(types([line(430, 90, 450, 90)]), ['ledger']);
});

test('Vollständig: Taktart im Druck und in der Partitur müssen übereinstimmen', () => {
  const time = (a, b) => [{ type: 'time', value: a, x: 40, y: 110, w: 10, size: 40 }, { type: 'time', value: b, x: 40, y: 130, w: 10, size: 40 }];
  const xml = score([four('C', 'D', 'E', 'F')]), all = [...paper(1), ...quarters(80, FOUR)];
  assert.deepEqual(readAll(xml, [...all, ...time(4, 4)]).left[0], []);
  assert.deepEqual(readAll(xml, [...all, ...time(3, 4)]).left[0].map((g) => g.type), ['time']);
});

test('Taktzählung: gemeldet wird die Zeile, ab der Druck und Partitur auseinanderlaufen, ein Auftakt nicht', () => {
  const row = (top) => ({ top, bottom: top + 40, spacing: S, x0: 0, x1: 500 }), staves = [100, 300, 500].map(row);
  const analysis = { staves, systems: staves.map((st, i) => ({ ...st, staffIdx: [i] })) };
  const label = (n, top) => ({ text: String(n), x0: 2, x1: 12, y: top - 15 });
  const at = (list) => list.map((measureIndex, i) => ({ measureIndex, page: 1, system: i, box: { x0: 0 } }));
  const gaps = (numbers, first, rhythm) => countGaps([{ analysis, texts: numbers.map((n, i) => label(n, staves[i].top)) }], at(first), rhythm).map((g) => [g.printed, g.off]);
  assert.deepEqual(gaps([1, 5, 9], [0, 4, 8]), []);
  assert.deepEqual(gaps([4, 8, 12], [4, 8, 12]), [], 'Auftakt');
  assert.deepEqual(gaps([1, 5, 9], [0, 3, 7]), [[5, -1]]);
  // Takt 3 ist am Wiederholungszeichen geteilt (2 + 1 Viertel): im Druck ein Takt, in der Partitur zwei
  const three = (repeat) => { const xml = score(Array.from({ length: 12 }, (_, i) => ['C', 'D', 'E'].slice(0, { 2: 2, 3: 1 }[i] ?? 3).map((x) => note(x, 5, 2, 'quarter')).join('') + (repeat && i === 2 ? '<barline location="right"><repeat direction="backward"/></barline>' : '')), 3); return checkRhythm(xml); };
  assert.deepEqual(gaps([1, 5, 9], [0, 5, 9], three(true)), []);
  assert.deepEqual(gaps([1, 5, 9], [0, 5, 9], three(false)), [[5, 1]], 'ohne Strich ist es ein Lesefehler');
});

test('Zwei Stimmen im Einklang: Halbe und Viertel nebeneinander teilen sich einen Punkt', () => {
  // 3/4: oben eine punktierte Halbe C5, unten punktierte Viertel C5, Achtel D5, Viertel E5
  const glyphs = [...paper(1), head(100, 115, 'half'), up(100, 115), head(115, 115), down(115, 115), dot(128, 115), head(230, 110), down(230, 110), { type: 'flag', value: 1, x: 224, y: 146, w: 8, size: 40 }, head(330, 105), down(330, 105)];
  const { reads, left } = readAll(score([note('C', 5, 6, 'half', '<dot/>')], 3), glyphs);
  assert.deepEqual(reads[0].problems, []);
  assert.match(readingToText(reads[0].reading), /C5\/2\.[^]*C5\/4\. D5\/8 E5\/4/);
  assert.deepEqual(left[0], []);
});

test('Ein Hals, der an einer zweiten Note nur vorbeigeht, macht sie nicht zum Akkordton', () => {
  // Oben D5 (Hals nach unten, 3,5 Abstände lang), darunter G4 am eigenen Hals: G4 klingt nur einmal
  const glyphs = [...paper(1), head(100, 110), line(94, 111, 94, 145), head(100, 130), line(94, 131, 94, 175), ...quarters(200, [115, 110, 105])];
  const { reads } = readAll(score([four('D', 'C', 'D', 'E')]), glyphs);
  const first = reads[0].marks.filter((m) => m.onset === 0).map((m) => `${m.step}${m.octave}`).sort();
  assert.deepEqual(first, ['D5', 'G4']);
});

test('Haltebogen über den Zeilenwechsel beginnt bei zwei Stimmen im Einklang an der Note, die bis zum Taktstrich klingt', () => {
  const rows = [100, 300].map((top) => ({ top, bottom: top + 40, spacing: S }));
  const pages = [{ staves: rows, systems: rows.map((r, i) => ({ x0: 0, x1: 500, ...r, staffIdx: [i] })) }];
  const placed = rows.map((r, i) => ({ measureIndex: i, page: 1, system: i, box: { x0: 0, x1: 500, top: r.top, bottom: r.bottom }, status: 'ok', staves: [r], notes: [] }));
  const lines = rows.flatMap((r) => [...[0, 10, 20, 30, 40].map((d) => line(0, r.top + d, 500, r.top + d)), { type: 'clef', sign: 'G', line: 2, octaveChange: 0, x: 5, y: r.top + 30, w: 20, size: 40 }]);
  const glyphs = [...lines, head(100, 115, 'half'), up(100, 115), head(115, 115), down(115, 115), dot(128, 115), head(230, 110), down(230, 110), { type: 'flag', value: 1, x: 224, y: 146, w: 8, size: 40 }, head(330, 105), down(330, 105),
    { type: 'curve', x: 126, y: 108, x1: 498, y1: 108, up: true }, { type: 'curve', x: 60, y: 308, x1: 92, y1: 308, up: true }, head(100, 315, 'half'), up(100, 315), dot(112, 315)];
  const half = note('C', 5, 6, 'half', '<dot/>'), reads = readPrint(extractNotes(score([half, half], 3)), pages, placed, [glyphs]);
  assert.deepEqual(reads[0].reading.staves[0].voices.map((v) => [v[0].duration, v[0].tie]), [['half', 'start'], ['quarter', 'none']]);
  assert.equal(reads[1].reading.staves[0].voices[0][0].tie, 'stop');
});

test('Eine Taktpause, die in der Datei länger ist als der Takt, wird neu geschrieben', () => {
  const three = ['C', 'D', 'E'].map((x) => note(x, 5, 2, 'quarter')).join(''), xml = score([three, '<note><rest measure="yes"/><duration>8</duration><voice>1</voice></note>', three], 3);
  const glyphs = [...paper(3), ...quarters(80, FOUR.slice(0, 3)), ...quarters(1080, FOUR.slice(0, 3)), { type: 'rest', duration: 'whole', x: 740, y: 120, w: 12, size: 40 }], { ex, reads, placed } = readAll(xml, glyphs, 3);
  assert.deepEqual(comparePrintReadings(xml, ex, reads, checkRhythm(xml)).map((d) => d.same), [true, false, true]);
  const fixed = applyPrintReadings(xml, reads, [0, 1, 2], placed).xml;
  assert.equal(checkRhythm(fixed).summary.over, 0);
  assert.equal(comparePrintReadings(fixed, extractNotes(fixed), reads, checkRhythm(fixed))[1].same, true);
});

test('Rhythmusstriche über der Zeile gehören zur Begleitung, Striche in der Zeile sind Zeit ohne Töne', () => {
  const [pm] = placedOf(1), slash = (x, y) => ({ type: 'slash', x, y, w: 14, size: 40 });
  const above = slash(100, 80), stem = line(114, 60, 114, 30), inside = slash(300, 132);
  const { apart, beats } = slashLayer([...paper(1), above, stem, inside], pm, S);
  assert.deepEqual([apart.has(above), apart.has(stem), apart.has(inside)], [true, true, false]);
  assert.deepEqual(beats.map((b) => [b.staff, b.duration]), [[0, 'quarter']]);
  const xml = score([four('C', 'D', 'E', 'F')]);
  assert.deepEqual(readAll(xml, [...paper(1), ...quarters(80, FOUR), above, stem]).left[0], [], 'Begleitung ist erklärt');
});

test('Wiederholungszeichen in der Zeile holt den Takt davor, über der Zeile nicht', () => {
  const sign = (y, value = 1, x = 750) => ({ type: 'barrepeat', value, x: x - 10, y, w: 20, size: 40 }), placed = placedOf(5);
  const found = (g) => [...barRepeats(placed, [[[g]]])].map(([mi, m]) => [mi, m.get(0)]);
  assert.deepEqual(found(sign(128)), [[1, 1]]);
  assert.deepEqual(found(sign(80)), []);
  assert.deepEqual(found(sign(128, 2, 1500)), [[2, 2], [3, 2]]);
  const { reads, left } = readAll(score([four('C', 'D', 'E', 'F'), four('C', 'C', 'C', 'C')]), [...paper(2), ...quarters(80, FOUR), sign(128)], 2);
  assert.match(readingToText(reads[1].reading), /C5\/4 D5\/4 E5\/4 F5\/4/);
  assert.deepEqual(left, [[], []]);
});

test('Ein Kopf zwischen zwei Systemen gehört dorthin, wohin seine Hilfslinien führen', () => {
  const systems = [100, 260].map((top) => ({ top, bottom: top + 40, spacing: S })), h = head(100, 195), stem = down(100, 195);
  const ledgers = [150, 160, 170, 180, 190].map((y) => line(90, y, 110, y));
  assert.ok(bySystem({ systems }, [h, stem])[1].includes(h) || bySystem({ systems }, [h, stem])[0].includes(h));
  const [first] = bySystem({ systems }, [h, stem, ...ledgers]);
  assert.ok(first.includes(h) && first.includes(stem));
});

test('Takte nach dem Druck richten: übersehener Taktstrich, verschluckter und erfundener Takt', () => {
  const rows = [FOUR, [100, 105, 110, 115], [115, 115, 110, 110], [105, 100, 105, 100]], glyphs = [...paper(4), ...rows.flatMap((ys, i) => quarters(500 * i + 80, ys))];
  const bodies = [four('C', 'D', 'E', 'F'), four('F', 'E', 'D', 'C'), four('C', 'C', 'D', 'D'), four('E', 'F', 'E', 'F')];
  const steps = (list) => { const m = matchMeasures(extractNotes(score(list)), pageOf(4), [glyphs]); return m && [m.steps.map((s) => s.op).join(' '), m.map]; };
  assert.equal(steps(bodies), null, 'passt schon');
  assert.deepEqual(steps([bodies[0], bodies[2], bodies[3]]), ['keep new keep keep', [0, 2, 3]]);
  assert.deepEqual(steps([bodies[0], '', ...bodies.slice(1)]), ['keep drop keep keep keep', [0, null, 1, 2, 3]]);
  assert.deepEqual(steps([bodies[0], bodies[1] + bodies[2], bodies[3]]), ['keep keep new keep', [0, 1, 3]]);

  const list = [bodies[0], bodies[2], bodies[3]], { steps: st } = matchMeasures(extractNotes(score(list)), pageOf(4), [glyphs]), xml = alignMeasures(score(list), st), now = extractNotes(xml);
  assert.deepEqual(now.measures.map((m) => m.number), ['1', '2', '3', '4']);
  assert.equal(checkRhythm(xml).summary.over + checkRhythm(xml).summary.short, 0, 'der neue Takt ist eine ganze Pause');
  const { reads } = readAll(xml, glyphs, 4), done = extractNotes(applyPrintReadings(xml, reads, [0, 1, 2, 3], placedOf(4)).xml);
  assert.deepEqual(done.measures[1].notes.map((n) => n.step).join(''), 'FEDC', 'danach füllt ihn die Lesung');
});

test('Ohne genaue Taktstriche oder bei einer fremden Partitur bleibt die Zählung, wie sie ist', () => {
  const glyphs = [...paper(2), ...quarters(80, FOUR), ...quarters(580, FOUR)], xml = score([four('C', 'D', 'E', 'F')]), blurred = pageOf(2);
  blurred[0].systems[0].exact = false;
  assert.equal(matchMeasures(extractNotes(xml), blurred, [glyphs]), null);
  assert.equal(matchMeasures(extractNotes(score([four('G', 'A', 'B', 'G')])), pageOf(2), [glyphs]), null);
});

test('Geprüftes zieht mit um, wenn sich die Taktzählung ändert', () => {
  const state = { corrections: [{ measureIndex: 1, noteId: '1:0:2' }, { measureIndex: 2 }], claudeIssues: [{ key: 'ki:1', measureIndex: 2 }], edited: new Set(['2:0:1', '1:0:0']), reviewed: new Set([0, 1, 2]), kiReviewed: new Set([2]), issueState: new Map([['rh:2:over', 'ignored'], ['open:1', 'done'], ['ki:1', 'done']]), proposals: new Map([[2, 'p']]), fixNotes: new Map([[1, 'x']]) };
  const now = moveReview(state, [0, null, 3]); // Takt 2 fällt weg, Takt 3 wird Takt 4
  assert.deepEqual(now.corrections, [{ measureIndex: 3 }]);
  assert.deepEqual(now.claudeIssues, [{ key: 'ki:1', measureIndex: 3 }]);
  assert.deepEqual([...now.edited], ['3:0:1']);
  assert.deepEqual([[...now.reviewed], [...now.kiReviewed]], [[0, 3], [3]]);
  assert.deepEqual([...now.issueState], [['rh:3:over', 'ignored'], ['ki:1', 'done']]);
  assert.deepEqual([[...now.proposals], [...now.fixNotes]], [[[3, 'p']], []]);
});

// Läufe aus bloßen Köpfen, wie in „All Was Well“ (Wintergatan)
const bare = (x, ys) => ys.map((y, i) => head(x + 25 * i, y));
const again = (x) => ({ type: 'barrepeat', value: 1, x, y: 122, w: 16, size: 40 });
const LOOP = [135, 125, 115, 105, 115, 125]; // E4 G4 B4... auf und ab
const textOf = (r) => readingToText(r.reading).replace(/^.*?: /, '');

test('Köpfe ohne Hals: zwölf im 3/4-Takt sind Sechzehntel und füllen ihn', () => {
  const { reads, left } = readAll(score([note('C', 5, 6, 'half', '<dot/>')], 3), [...paper(1), ...bare(80, [...LOOP, ...LOOP])]);
  assert.deepEqual(reads[0].problems, []);
  assert.equal(textOf(reads[0]).split(' ').filter((n) => n.endsWith('/16')).length, 12);
  assert.deepEqual([reads[0].run, reads[0].free, reads[0].end], [true, false, 3]);
  assert.deepEqual(left, [[]]);
});

test('Köpfe ohne Hals: Geht der Takt nicht auf, ist er so lang wie der Lauf, der nächste hat wieder die Taktart', () => {
  const half = note('C', 5, 6, 'half', '<dot/>'), xml = score([half, half, half], 3), threeQuarters = (x) => quarters(x, [115, 110, 105]);
  // Takt 1: 4 Köpfe und eine Viertel, Takt 2: wie davor, Takt 3: drei Viertel
  const glyphs = [...paper(3), ...bare(80, LOOP.slice(0, 4)), ...quarters(300, [115]), again(740), ...threeQuarters(1080)];
  const { ex, placed, reads, left } = readAll(xml, glyphs, 3);
  assert.deepEqual(reads.map((r) => [r.free, r.end]), [[true, 2], [true, 2], [false, 3]]);
  assert.deepEqual(left, [[], [], []]);
  const out = applyPrintReadings(xml, reads, [0, 1, 2], placed).xml, now = extractNotes(out);
  assert.deepEqual(now.measures.map((m) => [!!m.free, m.lenBeats, m.timeSig.join('/')]), [[true, 2, '3/4'], [true, 2, '3/4'], [false, 3, '3/4']]);
  assert.equal(out.match(/<time print-object="no"/g).length, 2, 'einmal frei, einmal zurück, beides unsichtbar');
  assert.deepEqual(checkRhythm(out).measures.map((m) => m.status), ['free', 'free', 'ok']);
  assert.deepEqual(parseMusicXML(out).measures.map((m) => m.beats), [2, 2, 3]);
  // Noch einmal gelesen ändert sich nichts mehr
  const second = readPrint(now, pageOf(3), placed, [glyphs]);
  assert.ok(comparePrintReadings(out, now, second, checkRhythm(out)).every((d) => d.same));
  assert.equal(applyPrintReadings(out, second, [0, 1, 2], placed).xml, out);
  assert.equal(ex.measures.some((m) => m.free), false);
});

test('Ein einzelner Kopf ohne Hals oder eine zweite Stimme daneben bleibt offen', () => {
  const half = note('C', 5, 6, 'half', '<dot/>'), xml = score([half], 3);
  const lost = readAll(score([half, half], 3), [...paper(2), ...quarters(80, [115, 110]), head(280, 105), ...quarters(580, [115, 110, 105])], 2).reads[0];
  assert.ok(lost.problems.includes('stemless'));
  const two = readAll(xml, [...paper(1), ...bare(80, [...LOOP, ...LOOP]), head(80, 160, 'half'), down(80, 160), dot(92, 155)]).reads[0];
  assert.ok(two.problems.includes('stemless'));
});

test('Quartole: vier Achtel unter einer 4 füllen den 3/4-Takt', () => {
  const beam = { type: 'beam', x: 94, y: 78, x1: 394, y1: 78, w: 300, h: 5 }, four4 = { type: 'digit', value: 4, x: 240, y: 72, w: 8, size: 24 };
  const glyphs = [...paper(1), ...[88, 188, 288, 388].flatMap((x) => [head(x, 115), line(x + 6, 114, x + 6, 78)]), beam, four4];
  const { reads, left } = readAll(score([note('C', 5, 6, 'half', '<dot/>')], 3), glyphs);
  assert.equal(textOf(reads[0]), 'C5/8. C5/8. C5/8. C5/8.');
  assert.deepEqual(left, [[]]);
});

test('Zwischen zwei Systemen gehört 8va samt Linie zur Zeile darunter, eine Ziffer zu ihrem Balken', () => {
  const page = { systems: [{ top: 100, bottom: 140, spacing: S }, { top: 260, bottom: 300, spacing: S }] };
  const sign = { type: 'ottava', value: 1, x: 40, y: 205, w: 10 }, dash = { ...line(60, 190, 400, 190), dashed: true };
  const h = head(300, 255), stem = line(306, 254, 306, 215), beam = { type: 'beam', x: 306, y: 215, x1: 380, y1: 215, w: 74, h: 5 }, three = { type: 'digit', value: 3, x: 340, y: 198, w: 6 };
  const [above, below] = bySystem(page, [sign, dash, h, stem, beam, three]);
  assert.deepEqual(above, []);
  assert.equal(below.length, 6);
});

test('Wiederholter Takt unter der 8va-Linie steht so tief wie sein Vorbild, und nichts rutscht aus dem Takt', () => {
  const xml = score([four('C', 'D', 'E', 'F'), four('C', 'D', 'E', 'F')]), dash = { ...line(80, 60, 980, 60), dashed: true };
  const glyphs = [...paper(2), { type: 'ottava', value: 1, x: 70, y: 62, w: 10, size: 40 }, dash, ...quarters(80, FOUR), again(740)];
  const { pages, placed, reads, left } = readAll(xml, glyphs, 2);
  assert.deepEqual(left, [[], []]);
  const out = applyPrintReadings(xml, reads, [0, 1], placed).xml, now = extractNotes(out);
  for (const m of now.measures) assert.deepEqual(m.notes.map((n) => [n.step + n.octave, n.shift]), [['C6', 1], ['D6', 1], ['E6', 1], ['F6', 1]]);
  assert.equal(out.match(/<octave-shift/g).length, 2, 'eine Klammer über beide Takte');
  // Ohne Kopf im Druck gibt es auch nichts zu suchen: gleichmäßig verteilt, auch wo das Bild etwas Schwarzes zeigt
  const image = { data: new Uint8Array(1000 * 300), width: 1000, height: 300 };
  const boxes = [{ page: 1, system: 0, x0: 0, x1: 500 }, { page: 1, system: 0, x0: 500, x1: 1000 }];
  const [first, second] = layoutNotes(now, pages, [image], { boxes }, [glyphs]);
  assert.deepEqual(second.notes.map((n) => n.check), Array(4).fill('repeat'));
  assert.deepEqual(second.notes.map((n) => Math.round(n.y)), first.notes.map((n) => Math.round(n.y)));
  assert.ok(second.notes.every((n, i, l) => n.x > (i ? l[i - 1].x : 500) && n.x < 1000));
});

test('Fehlt einer Stimme ein Takt, kommt dort ein Takt Pause hin, und der Abgleich liest ihn aus dem Druck', () => {
  const bodies = [four('C', 'D', 'E', 'F'), four('F', 'E', 'D', 'C'), four('C', 'C', 'D', 'D')];
  const duo = (missing) => score(bodies).replace('</part-list>', '<score-part id="P2"><part-name/></score-part></part-list>').replace('</score-partwise>', `<part id="P2">${bodies.map((b, i) => (i === missing ? '' : `<measure number="${i + 1}">${i === (missing ? 0 : 1) ? attrs() : ''}${b}</measure>`)).join('')}</part></score-partwise>`);
  const row = (ex, k) => ex.measures.map((m) => m.notes.filter((n) => n.staff === k).map((n) => (n.rest ? '-' : n.step)).join(''));
  assert.equal(evenParts(duo()), duo(), 'nichts fehlt, nichts ändert sich');
  assert.deepEqual(row(extractNotes(evenParts(duo(1))), 1), ['CDEF', '-', 'CCDD']);
  const first = extractNotes(evenParts(duo(0)));
  assert.deepEqual([row(first, 1), first.measures.map((m) => m.lenBeats)], [['-', 'FEDC', 'CCDD'], [4, 4, 4]]);

  const low = { ...staff, top: 200, bottom: 240 }, pages = pageOf(3).map((p) => ({ staves: [staff, low], systems: [{ ...p.systems[0], bottom: 240, staffIdx: [0, 1] }] }));
  const placed = placedOf(3).map((m) => ({ ...m, box: { ...m.box, bottom: 240 }, staves: [staff, low] })), rows = [FOUR, [100, 105, 110, 115], [115, 115, 110, 110]];
  const upper = [...paper(3), ...rows.flatMap((ys, i) => quarters(500 * i + 80, ys))], glyphs = [...upper, ...upper.map((g) => ({ ...g, y: g.y + 100, ...(g.y1 === undefined ? {} : { y1: g.y1 + 100 }) }))];
  const xml = evenParts(duo(1)), ex = extractNotes(xml), reads = readPrint(ex, pages, placed, [glyphs]);
  assert.deepEqual(comparePrintReadings(xml, ex, reads, checkRhythm(xml)).map((d) => d.same), [true, false, true]);
  assert.deepEqual(row(extractNotes(applyPrintReadings(xml, reads, [1], placed).xml), 1), ['CDEF', 'FEDC', 'CCDD']);
});

test('Tremolostriche am Hals sind keine Balken', () => {
  const stroke = (x, y) => ({ type: 'beam', x: x - 6, y: y + 3, x1: x + 6, y1: y - 3, w: 12, h: 5 });
  const strokes = [stroke(74, 135), stroke(74, 142)]; // Hals der ersten Note bei x = 74
  const { reads, left } = readAll(score([four('C', 'D', 'E', 'F')]), [...paper(1), ...quarters(80, FOUR), ...strokes]);
  assert.deepEqual([reads[0].problems, left[0]], [[], []]);
  assert.match(readingToText(reads[0].reading), /C5\/4 D5\/4 E5\/4 F5\/4/);
});
