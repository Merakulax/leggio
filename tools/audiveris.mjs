/**
 * Leggio – Audiveris (Open-Source-Notenerkennung, Java) finden und im Stapelbetrieb aufrufen.
 * Genutzt von der Werkstatt-API (tools/api.mjs) und vom Stapelwerkzeug (tools/omr-batch.mjs).
 *
 * Aufruf laut Audiveris-Handbuch (CLI):  Audiveris -batch -transcribe -export -output <ordner> -- <datei.pdf>
 * Für Handschrift-/Jazz-Notensatz: -constant org.audiveris.omr.ui.symbol.MusicFont.defaultMusicFamily=FinaleJazz
 * Erkennungs-Schalter (Vorschlagsnoten, Fingersatz …): -constant org.audiveris.omr.sheet.ProcessingSwitches.<name>=true|false
 * (siehe tools/prescan.mjs)
 */

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, delimiter, extname, isAbsolute, join } from 'node:path';
import { marked, tr } from '../src/i18n.js';
import { extractMxl } from '../src/score/musicxml.js';
import { switchArgs } from './prescan.mjs';

export function audiverisCandidates(configured) {
  const c = [];
  if (configured) c.push(configured);
  if (process.env.AUDIVERIS) c.push(process.env.AUDIVERIS);
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  // .exe vor .bat: die .exe läuft ohne cmd.exe dazwischen
  for (const base of pf) c.push(join(base, 'Audiveris', 'Audiveris.exe'), join(base, 'Audiveris', 'bin', 'Audiveris.exe'), join(base, 'Audiveris', 'bin', 'Audiveris.bat'));
  c.push('/opt/audiveris/bin/Audiveris', '/opt/audiveris/bin/audiveris', '/usr/bin/audiveris', '/usr/local/bin/audiveris',
    '/Applications/Audiveris.app/Contents/MacOS/Audiveris');
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    for (const n of ['audiveris', 'Audiveris', 'audiveris.exe', 'Audiveris.exe', 'audiveris.bat', 'Audiveris.bat', 'audiveris.cmd', 'Audiveris.cmd']) c.push(join(dir, n));
  }
  return c;
}

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

/** Gültiger Audiveris-Pfad? Liefert eine Fehlermeldung oder null. Nur Programme namens „audiveris“. */
export function checkAudiverisPath(p) {
  if (!isAbsolute(p)) return marked('Bitte den vollständigen Pfad zu Audiveris angeben.');
  if (!/^audiveris(\.exe|\.bat|\.cmd)?$/i.test(basename(p))) return marked('Der Pfad muss auf das Audiveris-Programm zeigen (Audiveris.exe, Audiveris.bat oder audiveris).');
  if (!isFile(p)) return marked('Unter diesem Pfad gibt es keine Datei.');
  return null;
}

export function findAudiveris(configured) {
  return audiverisCandidates(configured).find((p, i) => p && isFile(p) && (i > 0 || !configured || !checkAudiverisPath(p))) || null;
}

/** Argument für cmd.exe in Anführungszeichen; Zeichen, die cmd auch dort auswertet, werden abgelehnt. */
export function cmdQuote(a) {
  if (/["%!\r\n\0]/.test(a)) throw new Error(`Pfad enthält Zeichen, die unter Windows nicht sicher übergeben werden können: ${a}`);
  return `"${a}"`;
}

/** Startbefehl: .bat/.cmd laufen über cmd.exe mit vollständig gequoteter Zeile, alles andere ohne Shell. */
export function spawnSpec(exe, args, platform = process.platform) {
  if (/\.(bat|cmd)$/i.test(exe)) {
    if (platform !== 'win32') return { file: exe, args, options: {} };
    const line = [exe, ...args].map(cmdQuote).join(' ');
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true } };
  }
  return { file: exe, args, options: {} };
}

/** Prozess samt Kindern beenden (unter Windows startet die .bat ein java.exe). */
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
  } else {
    child.kill('SIGTERM');
  }
}

/** Ein Aufruf. Liefert den Exitcode und die Seiten, auf denen Audiveris abgestürzt ist: Seite → Ursache. */
function runOnce({ exe, args, log, onKill, onSheet }) {
  log.push(`$ ${basename(exe)} ${args.join(' ')}`);
  return new Promise((resolve, reject) => {
    let spec;
    try { spec = spawnSpec(exe, args); } catch (e) { reject(e); return; }
    const child = spawn(spec.file, spec.args, { ...spec.options, shell: false, windowsHide: true });
    let killed = false;
    const crashed = new Map();
    onKill?.(() => { killed = true; killTree(child); });
    const onData = (d) => {
      for (const line of String(d).split(/\r?\n/)) {
        if (!line.trim()) continue;
        log.push(line.length > 400 ? line.slice(0, 400) + '…' : line);
        if (log.length > 400) log.splice(1, log.length - 400);
        const m = /sheet#(\d+)/i.exec(line) || /Sheet (\d+)/.exec(line);
        if (m) onSheet?.(Number(m[1]));
        const crash = /#(\d+)\].*Error processing stub\s+(.*)/.exec(line);
        if (crash) crashed.set(Number(crash[1]), crash[2].replace(/^(?:[\w.$]+(?:Exception|Error): )+/, '').slice(0, 200));
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, killed, crashed }));
  });
}

/**
 * Stürzt Audiveris auf einer Seite ab, liest es die übrigen noch, exportiert aber nichts. Sein Buch (.omr) liegt dann mit
 * allen fertigen Schritten im Ausgabeordner. Ein zweiter Aufruf auf dieses Buch macht an der Absturzstelle weiter. Weil
 * er die Seite frisch lädt, kommt er meist darüber hinweg.
 * @param {{pdfPath:string, outDir:string, exe:string|null, font?:string|null, switches?:Record<string,boolean>|null, log?:string[], onKill?:Function, onSheet?:Function}} o
 */
export async function runAudiveris({ pdfPath, outDir, exe, font, switches, log = [], onKill, onSheet }) {
  if (!exe) throw Object.assign(new Error('Audiveris wurde nicht gefunden. Installieren (github.com/Audiveris/audiveris/releases) oder den Pfad in den Werkstatt-Einstellungen eintragen.'), { status: 503 });
  const args = ['-batch', '-transcribe', '-export', '-output', outDir];
  if (font) args.push('-constant', `org.audiveris.omr.ui.symbol.MusicFont.defaultMusicFamily=${font}`);
  args.push(...switchArgs(switches), '--');
  const run = (input) => runOnce({ exe, args: [...args, input], log, onKill, onSheet });
  let r = await run(pdfPath);
  const book = join(outDir, `${basename(pdfPath, extname(pdfPath))}.omr`);
  if (r.code !== 0 && !r.killed && isFile(book)) {
    const pages = [...r.crashed.keys()].join(', ');
    log.push(pages ? tr`Audiveris ist auf Seite ${pages} abgestürzt. Leggio lässt es dort weitermachen.` : tr('Audiveris ist abgestürzt. Leggio lässt es dort weitermachen.'));
    r = await run(book);
  }
  if (r.code === 0) return;
  const [crash] = r.crashed;
  throw new Error(crash ? tr`Audiveris ist auf Seite ${crash[0]} abgestürzt: ${crash[1]}` : tr`Audiveris endete mit Code ${r.code}`);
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
  found.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const results = [];
  for (const p of found) {
    const bytes = new Uint8Array(await readFile(p));
    const text = bytes[0] === 0x50 && bytes[1] === 0x4b ? await extractMxl(bytes) : new TextDecoder().decode(bytes);
    results.push({ name: basename(p), musicxml: text });
  }
  return results;
}
