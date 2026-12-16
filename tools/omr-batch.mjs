/**
 * Leggio – viele PDFs auf einmal mit Audiveris in MusicXML umwandeln (über Nacht laufen lassen).
 *
 *   node tools/omr-batch.mjs <ordner-oder-pdf> [...] [--jazz] [--force]
 *
 * Legt neben jede PDF eine gleichnamige .musicxml. Vorhandene werden übersprungen (außer --force).
 * Geprüft wird hier nichts: Die Kontrolle (Overlay, Pixelprüfung, KI) passiert danach in der
 * Werkstatt, PDF und MusicXML zusammen hineinziehen.
 * Audiveris-Pfad: Umgebungsvariable AUDIVERIS oder automatische Suche (wie die Werkstatt).
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { findAudiveris, runAudiveris, collectOutput } from './audiveris.mjs';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const inputs = args.filter((a) => !a.startsWith('--'));
if (!inputs.length) {
  console.log('Aufruf: node tools/omr-batch.mjs <ordner-oder-pdf> [...] [--jazz] [--force]');
  process.exit(1);
}
const exe = findAudiveris();
if (!exe) { console.error('Audiveris nicht gefunden. AUDIVERIS=<Pfad zur Audiveris.exe> setzen.'); process.exit(2); }

async function collect(p, out) {
  const st = await stat(p);
  if (st.isDirectory()) { for (const e of await readdir(p)) await collect(join(p, e), out); }
  else if (extname(p).toLowerCase() === '.pdf') out.push(p);
}
const pdfs = [];
for (const i of inputs) await collect(i, pdfs);
console.log(`${pdfs.length} PDF(s), Audiveris: ${exe}`);

let ok = 0, skipped = 0, failed = 0;
for (const [k, pdf] of pdfs.entries()) {
  const target = pdf.replace(/\.pdf$/i, '.musicxml');
  if (existsSync(target) && !flags.has('--force')) { skipped++; continue; }
  const t0 = Date.now();
  const dir = await mkdtemp(join(tmpdir(), 'leggio-batch-'));
  const log = [];
  try {
    await runAudiveris({ pdfPath: pdf, outDir: dir, exe, font: flags.has('--jazz') ? 'FinaleJazz' : null, log });
    const res = await collectOutput(dir);
    if (!res.length) throw new Error('keine MusicXML exportiert');
    await writeFile(target, res[0].musicxml);
    ok++;
    console.log(`[${k + 1}/${pdfs.length}] ✓ ${pdf} (${Math.round((Date.now() - t0) / 1000)} s${res.length > 1 ? `, ${res.length} Sätze – nur der erste gespeichert` : ''})`);
  } catch (e) {
    failed++;
    console.log(`[${k + 1}/${pdfs.length}] ✗ ${pdf}: ${e.message}`);
    console.log('   ' + log.slice(-5).join('\n   '));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
console.log(`Fertig: ${ok} erkannt, ${skipped} übersprungen, ${failed} fehlgeschlagen.`);
