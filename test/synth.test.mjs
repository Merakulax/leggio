// Tests für den synthetischen Testkorpus (tools/bench/synth.mjs): Verovio-Satz → PDF (Druck/Scan)
// mit geprüfter Wahrheit. Ohne verovio (nicht in package.json, „npm install --no-save verovio“),
// @napi-rs/canvas oder pdfjs-dist werden die Satz-Tests übersprungen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareScores } from '../src/score/compare.js';
import { renderAvailable, renderPdf } from '../tools/bench/render.mjs';
import { collectPieces } from '../tools/benchmark.mjs';
import { synthAvailable, renderMusicXmlToPdf, verifyRendering, makePrintable, makeRng, hash32, main } from '../tools/bench/synth.mjs';

const DEMO = new URL('../samples/demo-minuet.musicxml', import.meta.url);
const canSynth = await synthAvailable();
const canRender = await renderAvailable();
const SKIP = !canSynth ? 'verovio, @napi-rs/canvas oder pdf-lib nicht installiert (npm install --no-save verovio)'
  : !canRender ? 'pdfjs-dist/@napi-rs/canvas nicht installiert' : false;

test('Zufall ist deterministisch und hängt nur vom Seed ab', () => {
  const a = makeRng(42), b = makeRng(42), c = makeRng(43);
  const sa = Array.from({ length: 5 }, () => a()), sb = Array.from({ length: 5 }, () => b());
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, Array.from({ length: 5 }, () => c()));
  for (const v of sa) assert.ok(v >= 0 && v < 1);
  assert.equal(hash32('1:demo'), hash32('1:demo'));
  assert.notEqual(hash32('1:demo'), hash32('2:demo'));
});

test('makePrintable ergänzt fehlende Versetzungszeichen, ohne den Notentext zu ändern', async () => {
  const xml = await readFile(DEMO, 'utf8');
  const p = makePrintable(xml);
  assert.equal(p.vorzeichen, 2); // cis in T. 20 und T. 22 steht ohne <accidental> in der Datei
  assert.equal((p.xml.match(/<accidental>sharp<\/accidental>/g) || []).length, 2);
  assert.equal(compareScores(xml, p.xml).notes.f1, 1);
});

test('Prüfung merkt, wenn der Druck die Wahrheit nicht zeigt (fehlendes Kreuz)', { skip: canSynth ? false : SKIP }, async () => {
  const raw = await readFile(DEMO, 'utf8');
  const bad = await verifyRendering(raw);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.fehler, ['lesbarkeit']);
  assert.match(bad.grund, /gedruckt c4, Wahrheit cis4/);
  const good = await verifyRendering(makePrintable(raw).xml);
  assert.equal(good.ok, true, good.grund);
  assert.equal(good.pruefung.noten.fehlen, 0);
  assert.equal(good.pruefung.noten.zusaetzlich, 0);
});

for (const stil of ['druck', 'scan']) {
  test(`Demo-Menuett als ${stil === 'druck' ? 'Druck' : 'Scan'}: PDF, Systeme erkannt, Wahrheit = Referenz, gleiche Bytes bei gleichem Seed`, { skip: SKIP }, async () => {
    const xml = await readFile(DEMO, 'utf8');
    const res = await renderMusicXmlToPdf(xml, { stil, seed: 1 });
    assert.equal(res.report.ok, true, res.report.grund);
    assert.ok(res.pdfBytes && res.pdfBytes.length > 10000);
    assert.ok(res.pages.length >= 1);

    // so wie der Benchmark die PDF sieht: auf jeder Seite so viele Systeme wie Verovio gesetzt hat
    const rendered = await renderPdf(res.pdfBytes);
    assert.equal(rendered.length, res.pages.length);
    rendered.forEach((r, k) => {
      assert.ok(r.analysis.systems.length > 0, `Seite ${k + 1}: keine Systeme erkannt`);
      assert.equal(r.analysis.systems.length, res.pages[k].systeme, `Seite ${k + 1}`);
    });

    // Wahrheit: Notentext unverändert, nur Umbrüche und Darstellung ergänzt
    assert.equal(compareScores(xml, res.groundTruthXml).notes.f1, 1);
    assert.match(res.groundTruthXml, /<print new-page="yes"|<print new-system="yes"/);
    if (stil === 'scan') {
      for (const p of res.pages) assert.ok(p.scan && p.scan.jpeg >= 55 && p.scan.jpeg <= 85);
      assert.equal(Buffer.from(res.pdfBytes.slice(0, 5)).toString(), '%PDF-');
    }

    const again = await renderMusicXmlToPdf(xml, { stil, seed: 1 });
    assert.ok(Buffer.from(again.pdfBytes).equals(Buffer.from(res.pdfBytes)), 'gleicher Seed, andere Bytes');
    assert.equal(again.groundTruthXml, res.groundTruthXml);
  });
}

test('Kommandozeile legt Stücke an, die collectPieces findet (ohne „quelle“)', { skip: SKIP }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-synth-'));
  try {
    const log = console.log;
    console.log = () => {};
    let code;
    try { code = await main([fileURLToPath(DEMO), '--ziel', join(dir, 'stuecke'), '--stil', 'druck', '--seed', '3']); } finally { console.log = log; }
    assert.equal(code, 0);
    const files = (await readdir(join(dir, 'stuecke'))).sort();
    assert.deepEqual(files, ['demo-minuet-synth-druck.json', 'demo-minuet-synth-druck.musicxml', 'demo-minuet-synth-druck.pdf']);
    const meta = JSON.parse(await readFile(join(dir, 'stuecke', 'demo-minuet-synth-druck.json'), 'utf8'));
    assert.equal(meta.kategorie, 'Synthetisch (Druck)');
    assert.equal(meta.stil, 'engraved');
    assert.equal(meta.herkunft, 'demo-minuet.musicxml');
    assert.match(meta.generator, /^verovio \d/);
    assert.equal(typeof meta.seed, 'number');
    assert.ok(!('quelle' in meta) && !('seiten' in meta));
    const pieces = await collectPieces(dir);
    assert.equal(pieces.length, 1);
    assert.equal(pieces[0].slug, 'demo-minuet-synth-druck');
    assert.ok(pieces[0].pdf && pieces[0].ref);
    const bericht = JSON.parse(await readFile(join(dir, 'synth-bericht.json'), 'utf8'));
    assert.equal(bericht.stuecke[0].ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
