/**
 * Leggio – Audiveris (Open-Source-Notenerkennung, Java) finden und im Stapelbetrieb aufrufen.
 * Genutzt von der Werkstatt-API (tools/api.mjs) und vom Stapelwerkzeug (tools/omr-batch.mjs).
 *
 * Aufruf laut Audiveris-Handbuch (CLI):  Audiveris -batch -transcribe -export -output <ordner> -- <datei.pdf>
 * Für Handschrift-/Jazz-Notensatz: -constant org.audiveris.omr.ui.symbol.MusicFont.defaultMusicFamily=FinaleJazz
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, delimiter, join } from 'node:path';
import { extractMxl } from '../src/score/musicxml.js';

export function audiverisCandidates(configured) {
  const c = [];
  if (configured) c.push(configured);
  if (process.env.AUDIVERIS) c.push(process.env.AUDIVERIS);
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  for (const base of pf) c.push(join(base, 'Audiveris', 'Audiveris.exe'), join(base, 'Audiveris', 'bin', 'Audiveris.bat'));
  c.push('/opt/audiveris/bin/Audiveris', '/opt/audiveris/bin/audiveris', '/usr/bin/audiveris', '/usr/local/bin/audiveris',
    '/Applications/Audiveris.app/Contents/MacOS/Audiveris');
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    for (const n of ['audiveris', 'Audiveris', 'audiveris.exe', 'Audiveris.exe', 'audiveris.bat', 'Audiveris.bat']) c.push(join(dir, n));
  }
  return c;
}

export function findAudiveris(configured) { return audiverisCandidates(configured).find((p) => p && existsSync(p)) || null; }

/**
 * @param {{pdfPath:string, outDir:string, exe:string|null, font?:string|null, log?:string[], onChild?:Function, onSheet?:Function}} o
 */
export function runAudiveris({ pdfPath, outDir, exe, font, log = [], onChild, onSheet }) {
  if (!exe) return Promise.reject(Object.assign(new Error('Audiveris wurde nicht gefunden. Installieren (github.com/Audiveris/audiveris/releases) oder den Pfad in den Werkstatt-Einstellungen eintragen.'), { status: 503 }));
  const args = ['-batch', '-transcribe', '-export', '-output', outDir];
  if (font) args.push('-constant', `org.audiveris.omr.ui.symbol.MusicFont.defaultMusicFamily=${font}`);
  args.push('--', pdfPath);
  log.push(`$ ${basename(exe)} ${args.join(' ')}`);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { shell: /\.(bat|cmd)$/i.test(exe), windowsHide: true });
    onChild?.(child);
    const onData = (d) => {
      for (const line of String(d).split(/\r?\n/)) {
        if (!line.trim()) continue;
        log.push(line.length > 400 ? line.slice(0, 400) + '…' : line);
        if (log.length > 400) log.splice(1, log.length - 400);
        const m = /sheet#(\d+)/i.exec(line) || /Sheet (\d+)/.exec(line);
        if (m) onSheet?.(Number(m[1]));
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Audiveris endete mit Code ${code}`))));
  });
}

/** Alle exportierten MusicXML-Dateien eines Ausgabeordners lesen (.mxl wird entpackt). */
export async function collectOutput(outDir) {
  const found = [];
  async function walk(d) {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (/\.(mxl|musicxml|xml)$/i.test(e.name)) found.push(p);
    }
  }
  await walk(outDir);
  found.sort();
  const results = [];
  for (const p of found) {
    const bytes = new Uint8Array(await readFile(p));
    const text = bytes[0] === 0x50 && bytes[1] === 0x4b ? await extractMxl(bytes) : new TextDecoder().decode(bytes);
    results.push({ name: basename(p), musicxml: text });
  }
  return results;
}
