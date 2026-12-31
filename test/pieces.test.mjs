// Ein Stück aus einer großen PDF: Anfänge vorschlagen (pieces.js) und Seiten herauslösen (cutpdf.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describePage, endOf, partOf, suggestStarts } from '../src/omr/pieces.js';
import { cropPages, cutPdf } from '../src/omr/cutpdf.js';

const title = (text, size = 3.6, y = 0.1) => ({ text, size, y });
const line = (o = {}) => ({ top: 0, bottom: 0, x: 10, gap: 7, inked: 0.5, above: [], cut: 0, ...o });
const page = (...systems) => ({ systems: systems.map((s, k) => line({ gap: k ? 7 : 11, bottom: (k + 1) / systems.length, cut: k / systems.length, ...s })) });
const starts = (pages, outline) => suggestStarts(pages, outline).map((s) => [s.page, s.system, s.title]);

test('Stückanfänge: Überschriften, auch mitten auf der Seite; Titel des Bands ist nicht der des Stücks', () => {
  const pages = [
    page({ x: 16, above: [title('Zehn Stücke', 6, 0.02), title('Albumblatt')] }, {}, { above: [title('Walzer')], gap: 10 }, {}),
    page({}, {}, { x: 16, above: [title('Im Regen')], gap: 10 }),
  ];
  assert.deepEqual(starts(pages), [[1, 0, 'Albumblatt'], [1, 2, 'Walzer'], [2, 2, 'Im Regen']]);
  assert.deepEqual(endOf({ page: 1, system: 2 }, suggestStarts(pages), pages), { page: 2, system: 1 });
  assert.deepEqual(endOf({ page: 2, system: 2 }, suggestStarts(pages), pages), { page: 2, system: 2 });
});

test('Stückanfänge: Kopfzeilen, Coda, Notenzeichen als Buchstaben und Seiten ohne Noten zählen nicht', () => {
  const head = () => title('Sonaten, Band 1', 3.6, 0.03);
  const pages = [{ systems: [] }, page({ above: [title('Sonate')] }, {}, {}), page({ above: [head()] }, {}, {}), page({ above: [head()] }, { x: 15, gap: 10, inked: 4, above: [title('Coda', 3.4)] }, {}), page({ above: [head()] }, { above: [title('œœœ œ œœ', 4.1)] }, {}), null];
  assert.deepEqual(starts(pages), [[2, 0, 'Sonate']]);
});

test('Stückanfänge im Scan: eingerückt und mit Platz darüber, ohne Titel', () => {
  const pages = [page({ x: 15 }, {}, {}, { x: 13, gap: 11, inked: 5 }), page({}, { x: 11 }, {}), page({ x: 14, gap: 20, inked: 12 }, {}, {})];
  assert.deepEqual(starts(pages), [[1, 0, ''], [1, 3, ''], [3, 0, '']]);
});

test('Lesezeichen der PDF geben Titel und fehlende Anfänge', () => {
  const pages = [page({ x: 15 }, {}, {}), page({}, {}, {})];
  assert.deepEqual(starts(pages, [{ page: 1, title: 'Eins' }, { page: 2, y: 0.4, title: 'Zwei' }, { page: 9, title: 'gibt es nicht' }]), [[1, 0, 'Eins'], [2, 1, 'Zwei']]);
});

test('Auswahl: geschnitten wird nur, wo auf der Seite noch etwas anderes steht', () => {
  const pages = [page({}, {}), page({}, {}), null];
  assert.deepEqual(partOf({ page: 1, system: 1 }, { page: 2, system: 0 }, pages), { first: 1, last: 2, top: 0.5, bottom: 0.5 });
  assert.deepEqual(partOf({ page: 1, system: 0 }, { page: 2, system: 1 }, pages), { first: 1, last: 2, top: 0, bottom: 1 });
  assert.deepEqual(partOf({ page: 2, system: 0 }, { page: 3, system: Infinity }, pages), { first: 2, last: 3, top: 0, bottom: 1 }); // Seite noch nicht angesehen
});

test('Schnitt zwischen zwei Zeilen: über der Überschrift, wenn eine da ist, sonst im breitesten Weiß', () => {
  const width = 400, height = 400, data = new Uint8Array(width * height).fill(255);
  const bar = (y0, y1) => { for (let y = y0; y < y1; y++) data.fill(0, y * width + 20, y * width + 380); };
  bar(100, 141); bar(300, 341); // zwei Zeilen
  bar(150, 160); // Pedal der oberen
  bar(190, 210); // Überschrift
  const staff = (top) => ({ top, bottom: top + 40, x0: 20, x1: 380, spacing: 10 });
  const analysis = { staves: [staff(100), staff(300)], systems: [{ staffIdx: [0] }, { staffIdx: [1] }] };
  const text = (size) => [{ text: 'Im Regen', x: 200, y: 200, x0: 100, x1: 300, size, music: false }];
  assert.equal(describePage({ data, width, height }, analysis, text(36)).systems[1].cut, 175 / 400);
  assert.equal(describePage({ data, width, height }, analysis).systems[1].cut, (210 + 295) / 2 / 400);
});

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs').catch(() => null);
test('Seiten herauslösen: nur die gewählten, erste und letzte beschnitten, auch nach dem zweiten Mal', { skip: !pdfjs && 'pdfjs-dist fehlt' }, async (t) => {
  const open = async (bytes) => { const task = pdfjs.getDocument({ data: new Uint8Array(bytes) }); t.after(() => task.destroy()); return task.promise; };
  const views = async (doc) => Promise.all(Array.from({ length: doc.numPages }, async (_, i) => (await doc.getPage(i + 1)).view.map(Math.round)));
  const doc = await open(await readFile(new URL('../samples/demo-rondo.pdf', import.meta.url)));
  const [, , w, h] = (await doc.getPage(1)).view;
  const bytes = await cutPdf(doc, { first: 2, last: 3, top: 0.25, bottom: 0.5 });
  const piece = await open(bytes);
  assert.deepEqual(await views(piece), [[0, 0, w, h * 0.75], [0, h * 0.5, w, h]].map((v) => v.map(Math.round)));
  // Eine schon beschnittene Seite noch einmal schneiden: gerechnet wird vom sichtbaren Teil
  assert.deepEqual((await views(await open(await cutPdf(piece, { first: 1, last: 1, top: 0.5 }))))[0], [0, 0, w, h * 0.375].map(Math.round));
  await assert.rejects(cropPages(new TextEncoder().encode('%PDF-1.7 kaputt'), [{ index: 0, box: [0, 0, 1, 1] }]), /beschneiden/);
});
