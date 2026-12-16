/**
 * Leggio – Noten-Ordner („Bibliothek“) auf diesem Rechner.
 *
 * Ein normaler Ordner (Standard: Dokumente\Leggio), in dem PDFs, MusicXML und MIDI liegen.
 * Die Startseite listet ihn auf; „Noten einlesen“ legt die geprüfte MusicXML als
 * `<name>.musicxml` neben die PDF. So liegt alles an einem Ort und ist auch ohne Leggio lesbar.
 *
 * Sicherheit: Es werden nur Dateien mit Noten-Endungen gelesen und nur `.musicxml` geschrieben,
 * jeweils nur innerhalb des Ordners (kein `..`, keine versteckten Teile, Symlinks dürfen nicht hinaus).
 */

import { mkdir, readdir, readFile, realpath, stat, writeFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join, relative, resolve, sep, basename } from 'node:path';
import { spawn } from 'node:child_process';

const KINDS = { '.pdf': 'pdf', '.musicxml': 'musicxml', '.xml': 'musicxml', '.mxl': 'musicxml', '.mid': 'midi', '.midi': 'midi' };
const MAX_DEPTH = 3;
const MAX_FILES = 2000;

export function defaultLibraryDir(env = process.env) {
  const home = env.USERPROFILE || env.HOME || homedir();
  return join(home, 'Documents', 'Leggio');
}

/** Relativer Pfad → absoluter Pfad im Ordner, sonst null. */
export async function resolveInLibrary(dir, rel, { mustExist = true } = {}) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const segs = rel.split(/[\\/]+/).filter(Boolean);
  if (!segs.length || segs.some((s) => s === '..' || s === '.' || s.startsWith('.') || s.includes(':'))) return null;
  const root = await realpath(dir).catch(() => null);
  if (!root) return null;
  const file = resolve(root, ...segs);
  if (!file.startsWith(root + sep)) return null;
  if (!mustExist) {
    const parent = await realpath(resolve(file, '..')).catch(() => null);
    return parent && (parent === root || parent.startsWith(root + sep)) ? file : null;
  }
  const real = await realpath(file).catch(() => null);
  return real && real.startsWith(root + sep) ? real : null;
}

/** Listet Noten-Dateien (bis 3 Ordner tief), neueste zuerst; markiert PDFs mit MusicXML daneben. */
export async function listLibrary(dir) {
  await mkdir(dir, { recursive: true });
  const root = await realpath(dir);
  const out = [];
  async function walk(abs, depth) {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let ents = [];
    try { ents = await readdir(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const p = join(abs, e.name);
      if (e.isDirectory()) { await walk(p, depth + 1); continue; }
      const kind = KINDS[extname(e.name).toLowerCase()];
      if (!kind || !e.isFile()) continue;
      const st = await stat(p).catch(() => null);
      if (!st) continue;
      out.push({ path: relative(root, p).split(sep).join('/'), name: e.name, kind, size: st.size, mtime: st.mtimeMs });
      if (out.length >= MAX_FILES) return;
    }
  }
  await walk(root, 0);
  const stemOf = (p) => p.replace(/\.[^./]+$/, '').toLowerCase();
  const scores = new Map(out.filter((f) => f.kind === 'musicxml').map((f) => [stemOf(f.path), f.path]));
  for (const f of out) if (f.kind === 'pdf') f.score = scores.get(stemOf(f.path)) || null;
  out.sort((a, b) => b.mtime - a.mtime);
  return { dir: root, files: out };
}

export async function readLibraryFile(dir, rel) {
  const file = await resolveInLibrary(dir, rel);
  if (!file || !KINDS[extname(file).toLowerCase()]) return null;
  return readFile(file);
}

/** Schreibt `<pdf-stamm>.musicxml` neben eine PDF im Ordner. */
export async function writeScoreBeside(dir, pdfRel, xmlText) {
  if (!/\.pdf$/i.test(pdfRel || '')) return null;
  const pdf = await resolveInLibrary(dir, pdfRel);
  if (!pdf) return null;
  const target = pdf.replace(/\.pdf$/i, '.musicxml');
  const tmp = target + '.tmp';
  await writeFile(tmp, xmlText, 'utf8');
  await rename(tmp, target);
  return relative(await realpath(dir), target).split(sep).join('/');
}

/** Öffnet den Ordner im Explorer/Finder (nur der Ordner selbst, keine Argumente vom Browser). */
export function revealLibrary(dir, platform = process.platform) {
  const cmd = platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [dir], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

export const _test = { KINDS, basename };
