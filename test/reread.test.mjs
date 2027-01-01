/** Zeilen einzeln nachlesen, in denen homr einen Takt übersehen hat (tools/reread.mjs), und PNG ohne Zeichenfläche (tools/graypng.mjs). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { betterLine, doubtfulLines, dropGhosts, joinStaves, replaceLine, rereadLines } from '../tools/reread.mjs';
import { readGray, strip, writeGray } from '../tools/graypng.mjs';
import { readLines } from '../tools/api.mjs';
import { extractNotes } from '../src/omr/notes.js';

const note = (step, dur = 4) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${dur}</duration><voice>1</voice><type>whole</type><staff>1</staff></note>`;
const key = (n) => `<key><fifths>${n}</fifths></key>`, clef = (s, l) => `<clef><sign>${s}</sign><line>${l}</line></clef>`;
const time = (b) => `<time><beats>${b}</beats><beat-type>4</beat-type></time>`;
const score = (...ms) => `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${ms.map((m, i) => `<measure number="${i + 1}">${m}</measure>`).join('')}</part></score-partwise>`;
const NEW = '<print new-system="yes"/>', att = (...x) => `<attributes>${x.join('')}</attributes>`;
// Zeile 2 hat im Druck drei Takte. homr hat den ersten verloren und mit ihm Tonart und Schlüssel
const PAGE = score(att('<divisions>1</divisions>', key(4), time(4), clef('G', 2)) + note('C'), note('D'),
  NEW + att(key(0), clef('F', 4)) + note('E'), note('F'),
  NEW + att(key(4)) + note('G'), note('A'));
const LINE = score(att('<divisions>2</divisions>', key(4), time(17), clef('G', 2)) + note('B', 8), note('E', 8), note('F', 8));
const D = { line: 1, had: 2, want: 3, key: 4 };
const steps = (xml) => extractNotes(xml).measures.map((m) => m.notes.map((n) => n.midi).join());

test('Auffällig ist eine Zeile mit weniger Takten als im Bild oder mit einer Tonart, die nur sie hat', () => {
  const lines = (...n) => n.map((measures) => ({ measures }));
  assert.deepEqual(doubtfulLines(PAGE, lines(2, 3, 2)), [D]);
  assert.deepEqual(doubtfulLines(PAGE, lines(2, 2, 2)), [{ line: 1, had: 2, want: 2, key: 4 }]);
  assert.deepEqual(doubtfulLines(PAGE.replace('<fifths>0<', '<fifths>4<'), lines(2, 2, 1)), []);
  assert.deepEqual(doubtfulLines(PAGE, lines(2, 3)), [], 'andere Zahl von Zeilen: nicht zuzuordnen');
});

test('Übernommen wird nur eine Lesart, die den Grund beseitigt', () => {
  assert.equal(betterLine(PAGE, LINE, D), true);
  assert.equal(betterLine(PAGE, LINE, { ...D, key: -1 }), false, 'andere Tonart');
  assert.equal(betterLine(PAGE, score(att(key(4)) + note('E'), note('F')), D), false, 'immer noch zwei Takte');
  assert.equal(betterLine(PAGE, LINE, { ...D, want: 2 }), false, 'mehr Takte als im Bild');
  assert.equal(betterLine(PAGE, LINE.replace(clef('G', 2), '<staves>2</staves>'), D), false, 'andere Zahl von Notenzeilen');
});

test('Die Zeile wird ersetzt; Taktart, Umbruch, Dauern und alles Folgende bleiben', () => {
  const x = extractNotes(replaceLine(PAGE, LINE, 1));
  assert.equal(x.measures.length, 7);
  assert.deepEqual(x.measures.map((m) => m.newSystem), [true, false, true, false, false, true, false]);
  assert.ok(x.measures.every((m) => m.timeSig.join() === '4,4' && m.keyFifths === 4), 'keine erfundene Taktart, eine Tonart');
  assert.ok(x.measures.every((m) => m.notes[0].dur === x.measures[0].notes[0].dur), 'andere divisions der neuen Lesart wirken nicht nach');
  // Was homr für die nächste Zeile nicht noch einmal sagt, gilt weiter wie zuvor gelesen
  assert.deepEqual(x.measures.map((m) => m.clefs[0].sign), ['G', 'G', 'G', 'G', 'G', 'F', 'F']);
});

test('Klavierzeilen ohne erkannte Klammer kommen wieder untereinander, jede mit ihrem Schlüssel', () => {
  const page = score(att('<divisions>1</divisions>', key(4), time(4), clef('G', 2)) + note('C'), note('D'),
    NEW + att(clef('F', 4)) + note('E'), note('F'), NEW + att(clef('G', 2)) + note('G'), NEW + att(clef('F', 4)) + note('A'));
  const two = [{ staves: 2 }, { staves: 2 }], x = extractNotes(joinStaves(page, two));
  assert.equal(x.staffCount, 2);
  assert.deepEqual(x.measures.map((m) => m.notes.map((n) => `${n.staff}${n.step}`).join()), ['0C,1E', '0D,1F', '0G,1A']);
  assert.ok(x.measures.every((m) => m.clefs.map((c) => c.sign).join() === 'G,F' && m.keyFifths === 4 && m.timeSig.join() === '4,4'));
  assert.equal(joinStaves(page, [{ staves: 1 }, { staves: 1 }, { staves: 1 }, { staves: 1 }]), null, 'wirklich einzelne Zeilen');
  assert.equal(joinStaves(PAGE, two), null, 'andere Zahl von Zeilen');
  assert.equal(joinStaves(page.replace(note('D'), note('D') + '</measure><measure number="9">' + note('D')), two), null, 'ungleich viele Takte');
});

test('Erfundene Zeilen aus der durchscheinenden Rückseite fallen weg, was davor galt, gilt weiter', () => {
  const both = (a, b) => note(a) + '<backup><duration>4</duration></backup>' + note(b).replace('<staff>1', '<staff>2');
  const start = att('<divisions>1</divisions>', key(2), time(4), '<staves>2</staves>', clef('G', 2)), two = [{ staves: 2 }, { staves: 2 }];
  const bars = (xml) => extractNotes(xml).measures.map((m) => m.notes.map((n) => n.step).join(''));
  const page = score(start + both('C', 'D'), NEW + att(time(3), key(-3)) + note('A'), note('B'), NEW + both('E', 'F'));
  const x = dropGhosts(page, two);
  assert.deepEqual(bars(x), ['CD', 'EF']);
  assert.ok(extractNotes(x).measures.every((m) => m.timeSig.join() === '4,4' && m.keyFifths === 2));
  assert.deepEqual(bars(dropGhosts(score(att('<divisions>1</divisions>', key(2), time(4), '<staves>2</staves>') + note('A'), NEW + both('C', 'D'), NEW + both('E', 'F')), two)), ['CD', 'EF'], 'auch als erste Zeile');
  assert.equal(dropGhosts(page, [...two, { staves: 2 }]), null, 'im Bild sind es wirklich drei Zeilen');
  assert.equal(dropGhosts(PAGE, two), null);
  // als eigene Stimme neben dem Klavier
  const real = score(start + both('C', 'D'), NEW + both('E', 'F'));
  const more = real.replace('<score-part id="P1">', '<score-part id="P0"><part-name/></score-part><score-part id="P1">').replace('<part id="P1">', `<part id="P0"><measure number="1">${note('G')}</measure></part><part id="P1">`);
  assert.equal(extractNotes(dropGhosts(more, two)).staffCount, 2);
  assert.deepEqual(bars(dropGhosts(more, two)), ['CD', 'EF']);
});

test('Nachlesen: erst 100 %, dann 90 %; ohne bessere Lesart bleibt die Seite, wie sie war', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-zeile-'));
  const png = await writeGray({ data: new Uint8Array(200 * 300).fill(9), width: 200, height: 300 });
  const systems = [2, 3, 2].map((measures, i) => ({ top: 20 + 100 * i, bottom: 60 + 100 * i, spacing: 5, measures }));
  const seen = [];
  const run = (answer, more) => rereadLines({ xml: PAGE, png, systems, dir, read: async (image, name) => { seen.push([name, (await readGray(await readFile(image))).width]); return answer(name); }, ...more });
  const good = await run((name) => { if (/100/.test(name)) throw new Error('nichts gefunden'); return LINE; });
  assert.deepEqual(seen, [['zeile-2-100', 200], ['zeile-2-90', 180]]);
  assert.deepEqual([good.asked, good.fixed, steps(good.xml).length], [1, 1, 7]);
  assert.deepEqual(await run(() => PAGE), { xml: PAGE, asked: 1, fixed: 0 });
  assert.deepEqual(await run(() => LINE, { stop: () => true }), { xml: PAGE, asked: 0, fixed: 0 });
});

test('PNG: alle Zeilenfilter lesen, schreiben und Streifen mit weißem Rand', async () => {
  const width = 5, height = 5, n = 4, px = (x, y) => (x * 50 + y * 37) & 255;
  const raw = [];
  for (let y = 0; y < height; y++) {
    raw.push(y); // Filter 0 bis 4, je Zeile ein anderer
    for (let i = 0; i < width * n; i++) {
      const v = (k, r) => (k < 0 || r < 0 ? 0 : k % n === 3 ? 255 : px(k >> 2, r)), a = v(i - n, y), b = v(i, y - 1), c = i < n ? 0 : v(i - n, y - 1), p = a + b - c;
      const near = [a, b, c].reduce((m, q) => (Math.abs(p - q) < Math.abs(p - m) ? q : m));
      raw.push((v(i, y) - [0, a, b, (a + b) >> 1, near][y]) & 255);
    }
  }
  const template = await writeGray({ data: new Uint8Array(25), width, height }), data = deflateSync(Buffer.from(raw)), head = Buffer.from(template.subarray(0, 33)), size = Buffer.alloc(4);
  head[25] = 6; size.writeUInt32BE(data.length);
  const img = await readGray(Buffer.concat([head, size, Buffer.from('IDAT'), data, Buffer.alloc(4)]));
  assert.deepEqual([...img.data], Array.from({ length: 25 }, (_, i) => px(i % 5, Math.floor(i / 5))));
  assert.deepEqual(await readGray(await writeGray(img)), img);
  const cut = strip(img, { top: 1, bottom: 3, margin: 2, scale: 1 });
  assert.deepEqual([cut.width, cut.height], [5, 6]);
  assert.deepEqual([...cut.data.subarray(0, 10)], Array(10).fill(255));
  assert.deepEqual([...cut.data.subarray(10, 20)], [...img.data.subarray(5, 15)]);
  await assert.rejects(readGray(Buffer.from('kein Bild')), /Kein PNG/);
});

test('Notenzeilen aus der Anfrage: je Seite eine Liste mit Zahlen', () => {
  const bytes = (x) => Buffer.from(JSON.stringify(x)), line = { top: 1, bottom: 9, spacing: 2, measures: 3 };
  assert.deepEqual(readLines(bytes([[line], []]), 2), [[line], []]);
  for (const [x, n] of [[[[line]], 2], [[[{ ...line, top: '1' }]], 1], [[[{ ...line, spacing: 0 }]], 1], [{}, 1]]) assert.throws(() => readLines(bytes(x), n), (e) => e.status === 400);
  assert.throws(() => readLines(Buffer.from('['), 1), (e) => e.status === 400);
});
