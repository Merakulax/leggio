// PDFs aus LilyPond: Zeichennamen aus der Schrift, Eigenheiten des Satzes und ein ganzer Takt-für-Takt-Lauf an einem eigenen Satz.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lilyKind, lilyMarks, lilyRest, lilyText, textRuns } from '../src/omr/lilypond.js';
import { hiddenDuplets, hiddenTuplets } from '../src/omr/hiddentuplets.js';
import { analyzePage, toGray } from '../src/omr/staffdetect.js';
import { readPageGlyphs } from '../src/omr/pdfglyphs.js';
import { barsFromPrint } from '../src/omr/printbars.js';
import { extractNotes } from '../src/omr/notes.js';
import { assignMeasures, layoutNotes } from '../src/omr/geometry.js';
import { readHeads, writeHeads } from '../src/omr/printhead.js';
import { readPrint } from '../src/omr/printread.js';
import { uncovered } from '../src/omr/printcover.js';
import { applyPrintReadings } from '../src/omr/printapply.js';
import { loadRenderLibs, renderAvailable } from '../tools/bench/render.mjs';

const SIZE = 40, S = 10;
const head = (x, y, size = SIZE) => ({ type: 'head', shape: 'head', x, y, w: 12, size });
const line = (x, y, x1, y1, more = {}) => ({ type: 'line', x, y, x1, y1, dashed: false, stroke: 1, ...more });

test('LilyPond: Zeichennamen alter und neuer Fassungen bedeuten dasselbe', () => {
  assert.deepEqual(lilyKind('accidentals.M2'), lilyKind('accidentals.flat'));
  assert.deepEqual(lilyKind('accidentals.2'), lilyKind('accidentals.sharp'));
  assert.ok(lilyKind('noteheads.s2') && lilyKind('rests.3') && lilyKind('clefs.G'));
});

test('LilyPond: Eine unbekannte Note bleibt als unbekannt sichtbar, Beiwerk nicht', () => {
  assert.equal(lilyRest('noteheads.s2neu').type, 'unknown');
  assert.equal(lilyRest('scripts.neu').type, 'sign');
  assert.equal(lilyRest(' '), null);
});

test('LilyPond: 8va und kursive Ziffern sind Zeichen, gewöhnliche Zahlen und Wörter nicht', () => {
  assert.equal(lilyText('C059-BdIta', '8').value, 8);
  assert.equal(lilyText('CenturySchL-Ital', '3').type, 'digit');
  assert.deepEqual([lilyText('C059-Italic', '8va').value, lilyText('C059-Roman', '15mb').value], [1, -2]);
  assert.equal(lilyText('C059-Roman', '86'), null);
  assert.equal(lilyText('C059-Italic', 'dolce'), null);
});

test('LilyPond: Zwei Triolenziffern in einem Textbefehl bleiben zwei', () => {
  const three = { unicode: '3', width: 500 };
  assert.deepEqual(textRuns([three, -4000, three]), [{ text: '3', from: 0, to: 500 }, { text: '3', from: 4500, to: 5000 }]);
  assert.deepEqual(textRuns([{ unicode: '1', width: 500 }, 20, { unicode: '2', width: 500 }]).map((r) => r.text), ['12']);
});

test('LilyPond: Doppelt Gezeichnetes zählt einmal, zwei Köpfe auf demselben Ton bleiben zwei', () => {
  const sharp = { type: 'accidental', alter: 1, x: 80, y: 100, w: 8, size: SIZE }, stem = line(112, 60, 112, 100);
  const out = lilyMarks([head(100, 100), head(100, 100), sharp, { ...sharp }, stem, { ...stem, x: 112.3, x1: 112.3 }]);
  assert.deepEqual(['head', 'accidental', 'line'].map((t) => out.filter((g) => g.type === t).length), [2, 1, 1]);
});

test('LilyPond: Balken in Stücken von Hals zu Hals werden einer', () => {
  const part = (x, x1) => ({ type: 'beam', x, x1, y: 60, y1: 60, h: 5 });
  const beams = lilyMarks([head(100, 100), part(112, 140), part(140, 170), part(200, 230)]).filter((g) => g.type === 'beam');
  assert.deepEqual(beams.map((b) => [b.x, b.x1]), [[112, 170], [200, 230]]);
});

test('LilyPond: Der Haken der 8va-Linie sagt, ob es höher oder tiefer geht', () => {
  const sign = { type: 'digit', value: 8, text: true, x: 100, y: 50, w: 8, size: 20 }, dash = line(115, 50, 300, 50, { dashed: true });
  const value = (hook) => lilyMarks([head(120, 100), sign, dash, hook]).find((g) => g.type === 'ottava')?.value;
  assert.equal(value(line(300, 50, 300, 50 + S)), 1);
  assert.equal(value(line(300, 50, 300, 50 - S)), -1);
});

test('Triolen und Duolen ohne Ziffer: gleiche Gruppen werden gemeinsam angenommen', () => {
  const note = (i, more = {}) => ({ x: i, duration: 'eighth', dots: 0, staff0: 0, up: true, ...more }), value = () => 0.5;
  const events = Array.from({ length: 6 }, (_, i) => note(i)), groups = [events.slice(0, 3), events.slice(3)];
  assert.deepEqual([...hiddenTuplets(events, groups, value)][0].map((r) => r.length), [3, 3]);
  assert.equal([...hiddenTuplets(events, [events.slice(0, 4)], value)].length, 0, 'vier Achtel sind keine Triolen');
  assert.deepEqual([...hiddenDuplets([note(0), note(1), note(2, { duration: 'half' })])].map((l) => l.length), [2]);
});

/** Eine Partitur aus lauter Pausen: Alles, was danach darin steht, kommt aus der PDF. */
const empty = (bars) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${Array.from({ length: bars }, (_, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>12</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'}<note><rest measure="yes"/><duration>48</duration><voice>1</voice><staff>1</staff></note><backup><duration>48</duration></backup><note><rest measure="yes"/><duration>48</duration><voice>5</voice><staff>2</staff></note></measure>`).join('')}</part></score-partwise>`;

test('LilyPond-PDF: jeder Takt kommt vollständig aus dem Druck', { skip: (await renderAvailable()) ? false : 'pdfjs-dist/@napi-rs/canvas nicht installiert' }, async () => {
  const { canvas, pdfjs, fonts, wasm } = await loadRenderLibs();
  const data = new Uint8Array(await readFile(new URL('fixtures/lilypond.pdf', import.meta.url)));
  const doc = await pdfjs.getDocument({ data, standardFontDataUrl: fonts, wasmUrl: wasm, verbosity: 0, fontExtraProperties: true }).promise;
  const page = await doc.getPage(1), vp = page.getViewport({ scale: 1800 / page.getViewport({ scale: 1 }).width });
  const cv = canvas.createCanvas(Math.round(vp.width), Math.round(vp.height)), ctx = cv.getContext('2d');
  await page.render({ canvas: cv, canvasContext: ctx, viewport: vp, background: 'rgb(255,255,255)' }).promise;
  const image = { data: toGray(ctx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height), width: cv.width, height: cv.height };
  const pages = [analyzePage(image)], glyphs = [await readPageGlyphs(page, vp, pdfjs.OPS)];
  barsFromPrint(pages[0], glyphs[0]);
  assert.equal(pages[0].systems.reduce((n, s) => n + s.measures.length, 0), 5);

  let xml = empty(5), ex = extractNotes(xml);
  const place = () => layoutNotes(ex, pages, [image], assignMeasures(pages, ex));
  xml = writeHeads(xml, ex, readHeads(ex, pages, place(), glyphs)); ex = extractNotes(xml);
  const reads = readPrint(ex, pages, place(), glyphs);
  assert.deepEqual(reads.map((r) => r.problems), [[], [], [], [], []]);
  assert.deepEqual(uncovered(ex, pages, place(), glyphs, reads), [[], [], [], [], []], 'jedes gedruckte Zeichen ist erklärt');

  const now = extractNotes(applyPrintReadings(xml, reads, [0, 1, 2, 3, 4], place()).xml);
  const tones = now.measures.map((m) => [0, 1].map((staff) => m.notes.filter((n) => n.staff === staff && n.step).map((n) => `${n.step}${{ 1: '#', 2: '##' }[n.alter] || ''}${n.octave}`).join(' ')));
  assert.deepEqual(tones, [
    ['D5 F#5 A5 D5 F#5 A5 A5', 'D3 A2'],
    ['D5 F5 A5 D5 F5 A5 D5 F5 A5 D5 F5 A5', 'D2 D3'], // Triolen ohne Ziffer
    ['D6 E6 F#6 G6 A6', 'D2 D2'], // 8va oben, 8vb unten
    ['A4 C5 B4 C#5 D5', 'D3 G##2 A2'],
    ['D5 E5 D5 A4 B4 A4 D5 A4 B4 A4', 'D2'],
  ]);
  assert.deepEqual(now.measures[1].notes.filter((n) => n.staff === 0).map((n) => n.tuplet), Array(12).fill(3));
});
