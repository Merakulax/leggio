/**
 * Leggio – viele PDFs auf einmal mit Audiveris in MusicXML umwandeln (über Nacht laufen lassen).
 *
 *   node tools/omr-batch.mjs <ordner-oder-pdf> [...] [--jazz] [--force] [--on=smallHeads,smallBeams] [--off=lyrics]
 *
 * --on/--off setzen Audiveris-Erkennungsschalter (Namen in tools/prescan.mjs), z. B. --on=smallHeads,smallBeams
 * für Vorschlagsnoten. Einen Claude-Vorabscan macht das Stapelwerkzeug nicht.
 *
 * Legt neben jede PDF eine gleichnamige .musicxml. Vorhandene werden übersprungen (außer --force).
 * Geprüft wird hier nichts: Die Kontrolle (Overlay, Pixelprüfung, KI) passiert danach in der
 * Werkstatt, PDF und MusicXML zusammen hineinziehen.
 * Audiveris-Pfad: Umgebungsvariable AUDIVERIS oder automatische Suche (wie die Werkstatt).
 */

import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { findAudiveris, runAudiveris, collectOutput } from './audiveris.mjs';
import { configDir, loadConfig } from './config.mjs';
import { SWITCHES } from './prescan.mjs';
import { joinMovements } from '../src/omr/movements.js';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const inputs = args.filter((a) => !a.startsWith('--'));
if (!inputs.length) {
  console.log('Aufruf: node tools/omr-batch.mjs <ordner-oder-pdf> [...] [--jazz] [--force] [--on=smallHeads,smallBeams] [--off=lyrics]');
  process.exit(1);
}
const switches = {};
for (const a of args) {
  const m = /^--(on|off)=(.*)$/.exec(a);
  if (!m) continue;
  for (const k of m[2].split(',').filter(Boolean)) {
    if (!Object.hasOwn(SWITCHES, k)) { console.error(`Unbekannter Schalter „${k}“. Bekannt: ${Object.keys(SWITCHES).join(', ')}`); process.exit(1); }
    switches[k] = m[1] === 'on';
  }
}
const exe = findAudiveris((await loadConfig(configDir())).audiverisPath);
if (!exe) { console.error('Audiveris nicht gefunden. AUDIVERIS=<Pfad zur Audiveris.exe> setzen.'); process.exit(2); }

async function collect(p, out) {
  const st = await lstat(p);
  if (st.isSymbolicLink()) return; // keine Verknüpfungen verfolgen (Schleifen)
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
    // Kopie mit festem Namen: Dateinamen wie „Simon & Garfunkel.pdf“ gelangen so nie in eine Befehlszeile.
    const input = join(dir, 'input.pdf');
    await copyFile(pdf, input);
    const outDir = join(dir, 'out');
    await mkdir(outDir);
    await runAudiveris({ pdfPath: input, outDir, exe, font: flags.has('--jazz') ? 'FinaleJazz' : null, switches, log });
    const res = await collectOutput(outDir);
    if (!res.length) throw new Error('keine MusicXML exportiert');
    await writeFile(target, joinMovements(res.map((r) => r.musicxml)));
    ok++;
    console.log(`[${k + 1}/${pdfs.length}] ✓ ${pdf} (${Math.round((Date.now() - t0) / 1000)} s${res.length > 1 ? `, ${res.length} Sätze` : ''})`);
  } catch (e) {
    failed++;
    console.log(`[${k + 1}/${pdfs.length}] ✗ ${pdf}: ${e.message}`);
    console.log('   ' + log.slice(-5).join('\n   '));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
console.log(`Fertig: ${ok} erkannt, ${skipped} übersprungen, ${failed} fehlgeschlagen.`);
process.exitCode = failed ? 1 : 0;
