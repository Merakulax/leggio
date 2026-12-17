/**
 * Leggio-Benchmark – Audiveris mit ausdrücklich gesetzten Erkennungsschaltern aufrufen.
 *
 * Eigener kleiner Runner (statt runAudiveris aus tools/audiveris.mjs), damit der Benchmark auf main
 * läuft, egal ob PR 7 (Schalter in runAudiveris) schon gemergt ist. Gemeinsam genutzt werden
 * spawnSpec (sicheres Starten unter Windows) und collectOutput.
 *
 * Schalter: -constant org.audiveris.omr.sheet.ProcessingSwitches.<name>=true|false
 * (geprüft am Audiveris-Quelltext, siehe tools/prescan.mjs in PR 7). Für einen fairen Vergleich setzt
 * jede Variante ALLE bekannten Schalter ausdrücklich – auch A („Standard“) bekommt die Werkswerte,
 * damit eine in der Audiveris-Oberfläche geänderte Voreinstellung das Ergebnis nicht verfälscht.
 */

import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawnSpec, collectOutput } from '../audiveris.mjs';

export const SWITCH_PREFIX = 'org.audiveris.omr.sheet.ProcessingSwitches.';

/** Ersatzliste, falls tools/prescan.mjs (PR 7) fehlt: Name → Werkswert in Audiveris, auslösendes Merkmal. */
const LOCAL_SWITCHES = {
  smallHeads: { audiveris: false, feature: 'small_noteheads', label: 'Kleine Notenköpfe (Vorschläge)' },
  smallBeams: { audiveris: false, feature: 'small_beams', label: 'Kleine Balken' },
  fingerings: { audiveris: false, feature: 'fingerings', label: 'Fingersatz' },
  tremolos: { audiveris: false, feature: 'tremolos', label: 'Tremolo' },
  crossHeads: { audiveris: false, feature: 'cross_noteheads', label: 'Kreuz-Notenköpfe' },
  chordNames: { audiveris: false, feature: 'chord_symbols', label: 'Akkordsymbole' },
  lyrics: { audiveris: true, feature: 'lyrics', label: 'Liedtext' },
  implicitTuplets: { audiveris: false, feature: 'implicit_tuplets', label: 'Triolen ohne „3“' },
  sixStringTablatures: { audiveris: false, feature: 'guitar_tablature', label: 'Gitarren-Tabulatur' },
  fourStringTablatures: { audiveris: false, feature: 'bass_tablature', label: 'Bass-Tabulatur' },
  oneLineStaves: { audiveris: false, feature: 'one_line_percussion', label: 'Einlinien-Systeme' },
  drumNotation: { audiveris: false, feature: 'drum_notation', label: 'Schlagzeug' },
};

/** Die für Klavier relevanten Schalter, die Variante „B-alle“ einschaltet. */
export const PIANO_SWITCHES = ['smallHeads', 'smallBeams', 'fingerings', 'tremolos'];

let switchCatalog = null;
/** Schalterkatalog: aus tools/prescan.mjs (PR 7), sonst die lokale Liste. */
export async function loadSwitches() {
  if (switchCatalog) return switchCatalog;
  try {
    const m = await import('../prescan.mjs');
    if (m.SWITCHES && Object.keys(m.SWITCHES).length) switchCatalog = { switches: m.SWITCHES, source: 'tools/prescan.mjs', prescan: m };
  } catch { /* PR 7 nicht gemergt */ }
  if (!switchCatalog) switchCatalog = { switches: LOCAL_SWITCHES, source: 'lokale Liste (PR 7 nicht gefunden)', prescan: null };
  return switchCatalog;
}

/** Alle bekannten Schalter mit Werkswert, überschrieben durch `on` (Record<name,boolean>). */
export function fullSwitches(catalog, on = {}) {
  const out = {};
  for (const [k, v] of Object.entries(catalog)) out[k] = Object.hasOwn(on, k) ? !!on[k] : !!v.audiveris;
  return out;
}

/** Schalter aus einer Merkmalsliste (z. B. <slug>.json „merkmale“) – wie switchesFromFeatures in PR 7. */
export function switchesForFeatures(catalog, features = []) {
  const set = new Set(features);
  const on = {};
  for (const [k, v] of Object.entries(catalog)) if (v.feature && set.has(v.feature)) on[k] = true;
  // gebalkte Vorschläge brauchen beides (wie in PR 7)
  if (on.smallBeams && Object.hasOwn(catalog, 'smallHeads')) on.smallHeads = true;
  return on;
}

export function switchArgList(switches) {
  const args = [];
  for (const [k, v] of Object.entries(switches)) {
    if (!/^[A-Za-z]+$/.test(k)) throw new Error(`ungültiger Schaltername: ${k}`);
    args.push('-constant', `${SWITCH_PREFIX}${k}=${v ? 'true' : 'false'}`);
  }
  return args;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
  else child.kill('SIGTERM');
}

/**
 * PDF mit Audiveris erkennen. Die PDF wird unter festem Namen in einen Temp-Ordner kopiert
 * (Sonderzeichen im Dateinamen gelangen nie in eine Befehlszeile).
 * @param {{exe:string, pdfPath:string, switches:Record<string,boolean>, font?:string|null, timeoutMs?:number, logFile?:string}} o
 * @returns {Promise<{musicxml:string, parts:number, seconds:number, log:string[]}>}
 */
export async function runAudiverisBench({ exe, pdfPath, switches = {}, font = null, timeoutMs = 30 * 60e3, logFile = null }) {
  if (!exe) throw new Error('Audiveris nicht gefunden');
  const dir = await mkdtemp(join(tmpdir(), 'leggio-bench-'));
  const log = [];
  const t0 = Date.now();
  try {
    const input = join(dir, 'input.pdf');
    await copyFile(pdfPath, input);
    const outDir = join(dir, 'out');
    await mkdir(outDir);
    const args = ['-batch', '-transcribe', '-export', '-output', outDir];
    if (font) args.push('-constant', `org.audiveris.omr.ui.symbol.MusicFont.defaultMusicFamily=${font}`);
    args.push(...switchArgList(switches), '--', input);
    log.push(`$ ${basename(exe)} ${args.join(' ')}`);
    await new Promise((resolve, reject) => {
      const spec = spawnSpec(exe, args);
      const child = spawn(spec.file, spec.args, { ...spec.options, shell: false, windowsHide: true });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
      const onData = (d) => { for (const line of String(d).split(/\r?\n/)) if (line.trim()) log.push(line.length > 400 ? line.slice(0, 400) + '…' : line); };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) reject(new Error(`Zeitlimit ${Math.round(timeoutMs / 60e3)} min überschritten`));
        else if (code === 0) resolve();
        else reject(new Error(`Audiveris endete mit Code ${code}`));
      });
    });
    const res = await collectOutput(outDir);
    if (!res.length) throw new Error('Audiveris hat keine MusicXML exportiert');
    // Warnungen zu unbekannten Konstanten sichtbar machen (Schalter wirkungslos?)
    const unknown = log.filter((l) => /unknown|unbekannt|no such constant|not found/i.test(l) && /ProcessingSwitches|constant/i.test(l));
    if (unknown.length) log.push(`!! Audiveris meldet Probleme mit Schaltern: ${unknown.slice(0, 3).join(' | ')}`);
    return { musicxml: res[0].musicxml, parts: res.length, seconds: Math.round((Date.now() - t0) / 1000), log };
  } finally {
    if (logFile) await writeFile(logFile, log.join('\n') + '\n').catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
