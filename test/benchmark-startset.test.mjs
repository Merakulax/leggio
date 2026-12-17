// Tests für den Startsatz des Benchmarks (tools/bench/startset.mjs) und das Merkmal-Orakel – ohne Netz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePageRange, resolveSource, cutPdf, prepareStartSet, START_SET } from '../tools/bench/startset.mjs';
import { featuresFromReference } from '../tools/bench/metrics.mjs';
import { collectPieces } from '../tools/benchmark.mjs';

let PDFDocument = null;
try { ({ PDFDocument } = await import('pdf-lib')); } catch { /* optional */ }

test('Seitenangaben werden gelesen und gegen die Seitenzahl geprüft', () => {
  assert.deepEqual(parsePageRange('3', 5), [2]);
  assert.deepEqual(parsePageRange('2-4', 5), [1, 2, 3]);
  assert.deepEqual(parsePageRange(' 1, 3-4 ', 5), [0, 2, 3]);
  assert.throws(() => parsePageRange('', 5), /unverständlich/);
  assert.throws(() => parsePageRange('4-2', 5), /passt nicht/);
  assert.throws(() => parsePageRange('6', 5), /passt nicht/);
  assert.throws(() => parsePageRange('1;2', 5), /unverständlich/);
});

test('Quell-PDF nur als Dateiname im Benchmark-Ordner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-start-'));
  try {
    await mkdir(join(dir, 'quellen'));
    await writeFile(join(dir, 'quellen', 'heft.pdf'), '%PDF');
    assert.equal(resolveSource(dir, 'heft.pdf'), join(dir, 'quellen', 'heft.pdf'));
    assert.throws(() => resolveSource(dir, '../heft.pdf'), /ohne Ordner/);
    assert.throws(() => resolveSource(dir, 'sub/heft.pdf'), /ohne Ordner/);
    assert.throws(() => resolveSource(dir, 'heft.txt'), /ohne Ordner/);
    assert.throws(() => resolveSource(dir, 'fehlt.pdf'), /noch in quellen\/ gefunden/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Seiten aus einer Sammel-PDF schneiden', { skip: PDFDocument ? false : 'pdf-lib nicht installiert' }, async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i++) doc.addPage([100 + i, 200]);
  const { bytes, pages } = await cutPdf(await doc.save(), '2-3');
  assert.equal(pages, 2);
  const cut = await PDFDocument.load(bytes);
  assert.deepEqual(cut.getPages().map((p) => p.getWidth()), [101, 102]);
});

test('Stücke aus <slug>.json mit „quelle“: Sammel-PDF zählt nicht selbst als Stück', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-start-'));
  try {
    await mkdir(join(dir, 'stuecke'), { recursive: true });
    await mkdir(join(dir, 'quellen'));
    await writeFile(join(dir, 'quellen', 'heft.pdf'), '%PDF');
    await writeFile(join(dir, 'stuecke', 'sammel.pdf'), '%PDF');
    await writeFile(join(dir, 'stuecke', 'x.json'), JSON.stringify({ quelle: 'heft.pdf', seiten: '2' }));
    await writeFile(join(dir, 'stuecke', 'y.json'), JSON.stringify({ quelle: 'sammel.pdf', seiten: '1' }));
    await writeFile(join(dir, 'stuecke', 'z.json'), JSON.stringify({ quelle: 'fehlt.pdf' }));
    await writeFile(join(dir, 'stuecke', 'eigen.pdf'), '%PDF');
    const p = await collectPieces(dir);
    assert.deepEqual(p.map((x) => x.slug), ['eigen', 'x', 'y', 'z']);
    assert.equal(p[1].pdf, join(dir, 'quellen', 'heft.pdf'));
    assert.equal(p[2].pdf, join(dir, 'stuecke', 'sammel.pdf'));
    assert.match(p[3].meta.fehler, /noch in quellen\/ gefunden/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Merkmale aus der Referenz: Vorschläge, gebalkte Vorschläge, Fingersatz, Tremolo', () => {
  const x = (notes) => `<score-partwise><part-list><score-part id="P1"/></part-list><part id="P1"><measure number="1">${notes}</measure></part></score-partwise>`;
  assert.deepEqual(featuresFromReference(x('<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>')), []);
  assert.deepEqual(featuresFromReference(x('<note><grace/><pitch><step>D</step><octave>4</octave></pitch></note>')), ['small_noteheads']);
  assert.deepEqual(featuresFromReference(x('<note><grace/><pitch><step>D</step><octave>4</octave></pitch><beam number="1">begin</beam></note>'
    + '<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><notations><technical><fingering>3</fingering></technical><ornaments><tremolo>3</tremolo></ornaments></notations></note>')),
  ['fingerings', 'small_beams', 'small_noteheads', 'tremolos']);
});

test('Startsatz anlegen: Referenzen, <slug>.json, Anleitung – vorhandene Dateien bleiben', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-start-'));
  const asked = [];
  const catalog = { scores: START_SET.filter((e) => !e.ref).map((e) => ({ slug: e.slug, title: `T ${e.slug}`, composer: 'K', score_path: `scores/${e.slug}.musicxml` })) };
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.endsWith('/CATALOG.json')) return { ok: true, json: async () => catalog };
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode(`<score-partwise><!-- ${url} --></score-partwise>`).buffer };
  };
  try {
    await mkdir(join(dir, 'stuecke'), { recursive: true });
    const own = { kategorie: 'meins', quelle: 'imslp-57501.pdf', seiten: '3-4' };
    await writeFile(join(dir, 'stuecke', 'la-candeur-op-100-no-1.json'), JSON.stringify(own));
    const res = await prepareStartSet(dir, { fetchImpl, log: () => {} });
    assert.equal(res.failed.length, 0);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'stuecke', 'la-candeur-op-100-no-1.json'), 'utf8')), own);
    const druck = JSON.parse(await readFile(join(dir, 'stuecke', 'pastorale-op-100-no-3-druck.json'), 'utf8'));
    assert.equal(druck.quelle, undefined);
    assert.equal(druck.kategorie, 'Druck');
    // Druck-Stück bekommt die Referenz des gleichnamigen Scans
    assert.match(await readFile(join(dir, 'stuecke', 'pastorale-op-100-no-3-druck.musicxml'), 'utf8'), /pastorale-op-100-no-3\.musicxml/);
    const scan = JSON.parse(await readFile(join(dir, 'stuecke', 'traeumerei-op-15-no-7.json'), 'utf8'));
    assert.equal(scan.quelle, 'imslp-289791.pdf');
    assert.equal(scan.seiten, '');
    const guide = await readFile(res.guide, 'utf8');
    assert.match(guide, /ReverseLookup\/289791/);
    assert.ok(existsSync(join(dir, 'quellen')));
    assert.ok(asked.every((u) => u.startsWith('https://raw.githubusercontent.com/AICoevolution/mirrormind-public-shelf/main/')));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
