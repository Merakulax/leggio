/**
 * Leggio – Noten-Ordner („Bibliothek“) auf diesem Rechner.
 *
 * Ein normaler Ordner (Standard: Dokumente\Leggio), in dem PDFs, MusicXML und MIDI liegen.
 * Die Startseite listet ihn auf; „Noten einlesen“ legt die geprüfte MusicXML als
 * `<name>.musicxml` neben die PDF. So liegt alles an einem Ort und ist auch ohne Leggio lesbar.
 *
 * Sicherheit: Es werden nur Dateien mit Noten-Endungen gelesen und nur `.musicxml` und neue
 * Noten-Dateien geschrieben,
 * jeweils nur innerhalb des Ordners (kein `..`, keine versteckten Teile, Symlinks dürfen nicht hinaus).
 */

import { mkdir, open, readdir, readFile, realpath, rm, stat, rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { extname, join, relative, resolve, sep, basename, parse } from 'node:path';
import { spawn } from 'node:child_process';

const KINDS = { '.pdf': 'pdf', '.musicxml': 'musicxml', '.xml': 'musicxml', '.mxl': 'musicxml', '.mid': 'midi', '.midi': 'midi' };
const MAX_DEPTH = 3;
const MAX_FILES = 2000;

export function defaultLibraryDir(env = process.env) {
  const home = env.USERPROFILE || env.HOME || homedir();
  return join(home, 'Documents', 'Leggio');
}

/** Liegt `p` innerhalb von `root` (auch wenn `root` eine Laufwerkswurzel wie C:\ oder / ist)? */
function inside(root, p) {
  const base = root.endsWith(sep) ? root : root + sep;
  return p.startsWith(base) && p.length > base.length;
}

/** Ist der Pfad ein vollständiger Ordnerpfad, der keine Programmoption sein kann? */
export function validLibraryDir(d, platform = process.platform) {
  if (typeof d !== 'string' || !d || d.includes('\0')) return false;
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(d) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(d); // C:\… oder \\server\freigabe
  return d.startsWith('/') || d === '~' || d.startsWith('~/');
}

/** Relativer Pfad → absoluter Pfad im Ordner, sonst null. */
export async function resolveInLibrary(dir, rel, { mustExist = true } = {}) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) return null;
  const segs = rel.split(/[\\/]+/).filter(Boolean);
  if (!segs.length || segs.some((s) => s === '..' || s === '.' || s.startsWith('.') || s.includes(':'))) return null;
  const root = await realpath(dir).catch(() => null);
  if (!root) return null;
  const file = resolve(root, ...segs);
  if (!inside(root, file)) return null;
  if (!mustExist) {
    const parent = await realpath(resolve(file, '..')).catch(() => null);
    return parent && (parent === root || inside(root, parent)) ? file : null;
  }
  const real = await realpath(file).catch(() => null);
  return real && inside(root, real) ? real : null;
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
  // Zu jeder PDF die passende Notendatei: .musicxml (so speichert Leggio) vor .mxl vor .xml
  const rank = (p) => (/\.musicxml$/i.test(p) ? 0 : /\.mxl$/i.test(p) ? 1 : 2);
  const scores = new Map();
  for (const f of out) {
    if (f.kind !== 'musicxml') continue;
    const k = stemOf(f.path), cur = scores.get(k);
    if (!cur || rank(f.path) < rank(cur)) scores.set(k, f.path);
  }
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
  // Ziel darf kein Link nach draußen sein
  const realTarget = await realpath(target).catch(() => null);
  if (realTarget && realTarget !== target) return null;
  // Zufälliger Temp-Name, exklusiv angelegt (wx): ein dort liegender Link wird nie beschrieben
  const tmp = join(parse(target).dir, `.${parse(target).name}.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await open(tmp, 'wx', 0o644);
  try { await fh.writeFile(xmlText, 'utf8'); } finally { await fh.close(); }
  try { await rename(tmp, target); } catch (e) { await rm(tmp, { force: true }); throw e; }
  return relative(await realpath(dir), target).split(sep).join('/');
}

/** Text → Name für Datei oder Ordner, den auch Windows annimmt; leer, wenn nichts übrig bleibt. */
function safeName(text) {
  const s = String(text ?? '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').slice(0, 90).replace(/^[. ]+|[. ]+$/g, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}

/**
 * Legt eine neue Noten-Datei in den Noten-Ordner, auf Wunsch in einen Unterordner (wird angelegt). Überschreibt nie: Gibt
 * es den Namen schon, heißt sie „Name (2).pdf“. Bei einer PDF zählt auch eine gleichnamige MusicXML, sonst gehörte die
 * plötzlich zur neuen PDF.
 * @param {string} dir
 * @param {string} folder  Unterordner, Teile mit „/“ getrennt; '' = oberste Ebene. Tiefer, als das Regal schaut, geht es nicht
 * @param {string} name  mit Endung, erlaubt sind die aus KINDS
 * @returns {Promise<string|null>} Pfad im Noten-Ordner, null bei ungültigem Ordner oder Namen
 */
export async function writeNewFile(dir, folder, name, bytes) {
  const ext = extname(String(name ?? '')).toLowerCase();
  if (!Object.hasOwn(KINDS, ext)) return null;
  const stem = safeName(String(name).slice(0, -ext.length));
  const taken = ext === '.pdf' ? ['.pdf', '.musicxml', '.mxl', '.xml'] : [ext];
  const raw = String(folder ?? '').split(/[\\/]+/).filter(Boolean);
  if (!stem || raw.some((s) => /^\.+$/.test(s))) return null;
  await mkdir(dir, { recursive: true });
  const root = await realpath(dir);
  let at = root;
  for (const seg of raw.map(safeName).filter(Boolean).slice(0, MAX_DEPTH)) {
    // Stück für Stück, damit kein Link nach draußen führt
    await mkdir(join(at, seg)).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    at = await realpath(join(at, seg));
    if (!inside(root, at)) return null;
  }
  const there = new Set((await readdir(at)).map((f) => f.toLowerCase()));
  for (let n = 1; n < 1000; n++) {
    const base = n === 1 ? stem : `${stem} (${n})`;
    if (taken.some((e) => there.has((base + e).toLowerCase()))) continue;
    const target = join(at, base + ext);
    let fh;
    try { fh = await open(target, 'wx', 0o644); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    try { await fh.writeFile(bytes); } catch (e) { await fh.close(); await rm(target, { force: true }); throw e; }
    await fh.close();
    return relative(root, target).split(sep).join('/');
  }
  return null;
}

/** Öffnet den Ordner im Explorer/Finder (nur der Ordner selbst, keine Argumente vom Browser). */
export async function revealLibrary(dir, platform = process.platform) {
  if (!validLibraryDir(dir, platform)) throw new Error('Ungültiger Ordnerpfad');
  await mkdir(dir, { recursive: true });
  const real = await realpath(dir);
  const cmd = platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [real], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

export const _test = { KINDS, basename };
