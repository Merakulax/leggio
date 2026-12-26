/**
 * Leggio – Noten-Ordner („Bibliothek“) auf diesem Rechner.
 *
 * Ein normaler Ordner (Standard: Dokumente\Leggio), in dem PDFs, MusicXML, capella-Dateien und MIDI liegen.
 * Die Startseite listet ihn auf; „Noten einlesen“ legt die geprüfte MusicXML als
 * `<name>.musicxml` neben die PDF. So liegt alles an einem Ort und ist auch ohne Leggio lesbar.
 *
 * Sicherheit: Es werden nur Dateien mit Noten-Endungen gelesen und nur `.musicxml` und neue
 * Noten-Dateien geschrieben. Umbenennen, Verschieben und Löschen (Papierkorb) betreffen nur Noten-Dateien,
 * jeweils nur innerhalb des Ordners (kein `..`, keine versteckten Teile, Symlinks dürfen nicht hinaus).
 * Leggios eigene Ablage liegt versteckt daneben in `.leggio/` (Papierkorb, Eintragungen).
 */

import { mkdir, open, readdir, readFile, realpath, rm, rmdir, stat, rename, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { extname, join, relative, resolve, sep, basename, parse } from 'node:path';
import { spawn } from 'node:child_process';

const KINDS = { '.pdf': 'pdf', '.musicxml': 'musicxml', '.xml': 'musicxml', '.mxl': 'musicxml', '.capx': 'musicxml', '.mid': 'midi', '.midi': 'midi' };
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

// Eine PDF erkennt Leggio an ihrem Inhalt (SHA-256, wie im Browser), so übersteht sie Umbenennen im Explorer.
const hashes = new Map(); // hashKey → hex, solange der Server läuft
const hashKey = (abs, { size, mtime }) => `${abs}|${size}|${mtime}`;

/** Fehlende Hashes nachrechnen; getrennt von der Liste, damit das Regal nicht auf große Ordner wartet. @returns {Promise<Record<string,string>>} Pfad → Hash */
export async function libraryHashes(dir) {
  const { dir: root, files } = await listLibrary(dir);
  const out = {};
  for (const f of files) {
    if (f.kind !== 'pdf') continue;
    const abs = join(root, f.path), key = hashKey(abs, f);
    if (!hashes.has(key)) {
      const bytes = await readFile(abs).catch(() => null); // gerade gelöscht oder gesperrt
      if (!bytes) continue;
      hashes.set(key, createHash('sha256').update(bytes).digest('hex'));
    }
    out[f.path] = hashes.get(key);
  }
  return out;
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
  // Zu jeder PDF die passende Notendatei: .musicxml (so speichert Leggio) vor .mxl, .xml und .capx (capella)
  const rank = (p) => (/\.musicxml$/i.test(p) ? 0 : /\.mxl$/i.test(p) ? 1 : /\.xml$/i.test(p) ? 2 : 3);
  const scores = new Map();
  for (const f of out) {
    if (f.kind !== 'musicxml') continue;
    const k = stemOf(f.path), cur = scores.get(k);
    if (!cur || rank(f.path) < rank(cur)) scores.set(k, f.path);
  }
  const beside = Map.groupBy(out.filter((f) => f.kind === 'musicxml'), (f) => stemOf(f.path));
  for (const f of out) {
    if (f.kind !== 'pdf') continue;
    f.score = scores.get(stemOf(f.path)) || null;
    f.beside = (beside.get(stemOf(f.path)) || []).map((x) => x.path); // alles, was mit der PDF umzieht
    f.hash = hashes.get(hashKey(join(root, f.path), f)) || null;      // sonst erst nach libraryHashes()
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return { dir: root, files: out };
}

export async function readLibraryFile(dir, rel) {
  const file = await resolveInLibrary(dir, rel);
  if (!file || !KINDS[extname(file).toLowerCase()]) return null;
  return readFile(file);
}

/**
 * Unter Windows lässt sich eine Datei nicht ersetzen, solange ein anderer sie gerade liest: Leggio selbst, der Virenscanner,
 * die Cloud-Ablage. Das dauert meist nur Augenblicke, darum bis zu einer guten Sekunde lang noch einmal versuchen.
 */
export async function patiently(step, waits = [20, 50, 100, 200, 400, 600]) {
  for (const ms of waits) {
    try { return await step(); } catch (e) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; }
    await new Promise((done) => { setTimeout(done, ms); });
  }
  return step();
}

/** Datei ganz oder gar nicht ersetzen: erst daneben schreiben, dann umbenennen. */
async function replaceFile(target, text) {
  // Zufälliger Temp-Name, exklusiv angelegt (wx): ein dort liegender Link wird nie beschrieben
  const tmp = join(parse(target).dir, `.${parse(target).name}.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await open(tmp, 'wx', 0o644);
  try {
    try { await fh.writeFile(text, 'utf8'); } finally { await fh.close(); }
    await patiently(() => rename(tmp, target));
  } catch (e) { await rm(tmp, { force: true }); throw e; }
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
  await replaceFile(target, xmlText);
  return relative(await realpath(dir), target).split(sep).join('/');
}

/** Text → Name für Datei oder Ordner, den auch Windows annimmt; leer, wenn nichts übrig bleibt. */
function safeName(text) {
  const s = String(text ?? '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').slice(0, 90).replace(/^[. ]+|[. ]+$/g, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}

/** Unterordner (Teile des Pfads) anlegen, falls es ihn nicht gibt. @returns {Promise<string|null>} null, wenn er nach draußen führt */
async function openFolder(root, segs) {
  let at = root;
  for (const seg of segs.map(safeName).filter(Boolean).slice(0, MAX_DEPTH)) {
    // Stück für Stück, damit kein Link nach draußen führt
    await mkdir(join(at, seg)).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    at = await realpath(join(at, seg));
    if (!inside(root, at)) return null;
  }
  return at;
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
  const taken = ext === '.pdf' ? ['.pdf', '.musicxml', '.mxl', '.xml', '.capx'] : [ext];
  const raw = String(folder ?? '').split(/[\\/]+/).filter(Boolean);
  if (!stem || raw.some((s) => /^\.+$/.test(s))) return null;
  await mkdir(dir, { recursive: true });
  const root = await realpath(dir);
  const at = await openFolder(root, raw);
  if (!at) return null;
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

/** Ein Stück = seine Datei und, bei einer PDF, jede gleichnamige MusicXML daneben. @returns {Promise<string[]|null>} volle Pfade, die Datei zuerst */
async function pieceFiles(dir, rel) {
  const file = await resolveInLibrary(dir, rel);
  const ext = file && extname(file).toLowerCase();
  if (!file || !Object.hasOwn(KINDS, ext) || !(await stat(file)).isFile()) return null;
  if (ext !== '.pdf') return [file];
  const { dir: at, name } = parse(file);
  const more = (await readdir(at, { withFileTypes: true })).filter((e) => e.isFile() && KINDS[extname(e.name).toLowerCase()] === 'musicxml' && parse(e.name).name.toLowerCase() === name.toLowerCase());
  return [file, ...more.map((e) => join(at, e.name))];
}

/** Alle oder keine: Klemmt eine Datei (unter Windows, weil sie woanders offen ist), kommen die anderen zurück. */
async function moveAll(pairs) {
  const done = [];
  try {
    for (const [from, to] of pairs) { if (from === to) continue; await rename(from, to); done.push([from, to]); }
  } catch (e) {
    for (const [from, to] of done.reverse()) await rename(to, from).catch(() => {});
    throw e;
  }
}

/** Freier Name für ein Stück in `at`; `own`: Dateien, die gerade umziehen, stehen sich nicht selbst im Weg. */
async function freeStem(at, stem, exts, own = []) {
  const mine = new Set(own.map((f) => f.toLowerCase()));
  const there = new Set((await readdir(at)).map((f) => f.toLowerCase()).filter((f) => !mine.has(join(at, f).toLowerCase())));
  // Neben einer PDF zählt jede Notendatei, sonst gehörte eine fremde plötzlich dazu
  const taken = exts.includes('.pdf') ? ['.pdf', '.musicxml', '.mxl', '.xml', '.capx'] : exts;
  for (let n = 1; n < 1000; n++) {
    const base = n === 1 ? stem : `${stem} (${n})`;
    if (!taken.some((e) => there.has((base + e).toLowerCase()))) return base;
  }
  return null;
}

/**
 * Stück umbenennen und/oder in einen anderen Unterordner legen. Überschreibt nie: Ist der Name vergeben, heißt es „Name (2)“.
 * @param {{folder?:string, name?:string}} to  name ohne Endung; was fehlt, bleibt
 * @returns {Promise<string|null>} neuer Pfad, null bei ungültigen Angaben
 */
export async function movePiece(dir, rel, { folder, name }) {
  const files = await pieceFiles(dir, rel);
  if (!files) return null;
  const root = await realpath(dir), stem = name === undefined ? parse(files[0]).name : safeName(name);
  const segs = folder === undefined ? null : String(folder).split(/[\\/]+/).filter(Boolean);
  if (!stem || segs?.some((s) => /^\.+$/.test(s))) return null;
  const at = segs ? await openFolder(root, segs) : parse(files[0]).dir;
  if (!at) return null;
  const base = await freeStem(at, stem, files.map((f) => extname(f).toLowerCase()), files);
  if (!base) return null;
  const pairs = files.map((f) => [f, join(at, base + extname(f))]);
  await moveAll(pairs);
  return relative(root, pairs[0][1]).split(sep).join('/');
}

// ---- Papierkorb: <Noten-Ordner>/.leggio/papierkorb/<id>/ mit den Dateien und info.json ----

const TRASH_ID = /^\d{13}-[0-9a-f]{8}$/;
/** Unterordner von `.leggio/`; null, wenn es ihn nicht gibt oder er nach draußen führt. */
async function ownDir(dir, name, create = false) {
  const root = await realpath(dir), at = join(root, '.leggio', name);
  if (create) await mkdir(at, { recursive: true });
  const real = await realpath(at).catch(() => null);
  return real && inside(root, real) ? real : null;
}

const trashDir = (dir, create) => ownDir(dir, 'papierkorb', create);

/** Stück in den Papierkorb legen. @returns {Promise<object|null>} Eintrag wie in listTrash */
export async function trashPiece(dir, rel) {
  const files = await pieceFiles(dir, rel);
  if (!files) return null;
  const trash = await trashDir(dir, true);
  if (!trash) return null;
  const root = await realpath(dir), at = Date.now();
  const hash = extname(files[0]).toLowerCase() === '.pdf' ? createHash('sha256').update(await readFile(files[0])).digest('hex') : null;
  const info = { id: `${at}-${randomBytes(4).toString('hex')}`, at, hash, files: files.map((f) => relative(root, f).split(sep).join('/')) };
  const into = join(trash, info.id);
  await mkdir(into);
  try {
    await writeFile(join(into, 'info.json'), JSON.stringify(info, null, 2));
    await moveAll(files.map((f) => [f, join(into, basename(f))]));
  } catch (e) { await rm(into, { recursive: true, force: true }); throw e; }
  return info;
}

async function trashInfo(trash, id) {
  if (!trash || !TRASH_ID.test(id || '')) return null;
  try {
    const info = JSON.parse(await readFile(join(trash, id, 'info.json'), 'utf8'));
    return Array.isArray(info.files) && info.files.length && info.files.every((f) => typeof f === 'string' && Object.hasOwn(KINDS, extname(f).toLowerCase())) ? { ...info, id } : null;
  } catch { return null; }
}

/** @returns {Promise<{id:string, at:number, hash:string|null, files:string[]}[]>} zuletzt Gelöschtes zuerst; files: wo es lag */
export async function listTrash(dir) {
  const trash = await trashDir(dir).catch(() => null);
  if (!trash) return [];
  const all = await Promise.all((await readdir(trash)).map((id) => trashInfo(trash, id)));
  return all.filter(Boolean).sort((a, b) => b.at - a.at);
}

/** Zurück an den alten Platz (ist er vergeben, als „Name (2)“). @returns {Promise<string|null>} Pfad */
export async function restorePiece(dir, id) {
  const trash = await trashDir(dir), info = await trashInfo(trash, id);
  if (!info) return null;
  const root = await realpath(dir), segs = info.files[0].split('/').slice(0, -1);
  if (segs.some((s) => /^\.+$/.test(s))) return null;
  const at = await openFolder(root, segs), { name } = parse(info.files[0]);
  const base = at && await freeStem(at, name, info.files.map((f) => extname(f).toLowerCase()));
  if (!base) return null;
  const pairs = info.files.map((f) => [join(trash, id, basename(f)), join(at, base + extname(f))]);
  await moveAll(pairs);
  await rm(join(trash, id, 'info.json'));
  await rmdir(join(trash, id)).catch(() => {}); // liegt noch etwas darin, bleibt es
  return relative(root, pairs[0][1]).split(sep).join('/');
}

/** Endgültig löschen: nur, was schon im Papierkorb liegt. */
export async function purgePiece(dir, id) {
  const trash = await trashDir(dir), info = await trashInfo(trash, id);
  if (!info) return false;
  await rm(join(trash, id), { recursive: true });
  return true;
}

// ---- Eintragungen: <Noten-Ordner>/.leggio/eintragungen/<SHA-256 der Noten>.json, Abgleich in src/annot/backup.js ----

const NOTES_FILE = /^([0-9a-f]{64})\.json$/;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** @returns {Promise<Record<string,string>>} Hash der Noten → Prüfsumme der Eintragungen */
export async function listAnnotations(dir) {
  await mkdir(dir, { recursive: true });
  const at = await ownDir(dir, 'eintragungen');
  const out = {};
  for (const f of at ? await readdir(at) : []) {
    const hash = NOTES_FILE.exec(f)?.[1], bytes = hash && await readFile(join(at, f)).catch(() => null);
    if (bytes) out[hash] = sha256(bytes);
  }
  return out;
}

/** @returns {Promise<{sum:string|null, text?:string}|null>} sum null: noch nichts gesichert; null: ungültiger Hash */
export async function readAnnotations(dir, hash) {
  if (!NOTES_FILE.test(`${hash}.json`)) return null;
  await mkdir(dir, { recursive: true });
  const at = await ownDir(dir, 'eintragungen');
  if (!at) return { sum: null };
  try {
    const bytes = await readFile(join(at, `${hash}.json`));
    return { sum: sha256(bytes), text: bytes.toString('utf8') };
  } catch (e) { if (e.code === 'ENOENT') return { sum: null }; throw e; }
}

/** Nur, wenn dort noch der Stand `was` liegt ('' = nichts). @returns {Promise<string|null>} neue Prüfsumme, null: inzwischen anders */
export async function writeAnnotations(dir, hash, text, was = '') {
  const cur = await readAnnotations(dir, hash);
  if (!cur || (cur.sum || '') !== was) return null;
  const at = await ownDir(dir, 'eintragungen', true);
  if (!at) return null;
  await replaceFile(join(at, `${hash}.json`), text);
  return sha256(text);
}

export async function dropAnnotations(dir, hash) {
  const at = NOTES_FILE.test(`${hash}.json`) && await ownDir(dir, 'eintragungen').catch(() => null);
  if (at) await rm(join(at, `${hash}.json`), { force: true });
}

/** Ein Stück im Explorer/Finder zeigen. @returns {Promise<boolean>} false, wenn es die Datei nicht gibt */
export async function revealPiece(dir, rel, platform = process.platform) {
  const file = (await pieceFiles(dir, rel))?.[0];
  if (!file) return false;
  // Der Explorer will genau /select,"Pfad"; Windows-Dateinamen enthalten nie ein Anführungszeichen
  const [cmd, args] = platform === 'win32' ? ['explorer.exe', [`/select,"${file}"`]] : platform === 'darwin' ? ['open', ['-R', file]] : ['xdg-open', [parse(file).dir]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
  child.on('error', () => {});
  child.unref();
  return true;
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
