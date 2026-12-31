// Test für das PDF-Rendering des Benchmarks (tools/bench/render.mjs) mit einem Fax-komprimierten Scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderAvailable, renderPdf } from '../tools/bench/render.mjs';

const SKIP = (await renderAvailable()) ? false : 'pdfjs-dist/@napi-rs/canvas nicht installiert';

test('Fax-komprimierte Scans (CCITT, typisch für IMSLP) werden gelesen statt als weiße Seite gerendert', { skip: SKIP }, async () => {
  const bytes = await readFile(new URL('../samples/demo-wiegenlied.pdf', import.meta.url));
  assert.ok(bytes.includes('/CCITTFaxDecode'), 'Testdatei ist Fax-komprimiert');
  const [seite] = await renderPdf(bytes);
  assert.ok(seite.gray.data.some((v) => v < 128), 'Seite ist nicht leer');
  assert.equal(seite.analysis.systems.length, 2);
});
