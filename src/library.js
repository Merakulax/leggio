/**
 * Leggio – die Stücke im Regal und ihre Dateien. Gezeichnet wird das Regal in src/ui/regal.js.
 *
 * Zuletzt geöffnet: localStorage `leggio.recent` (Name, Pfad im Noten-Ordner falls vorhanden, Zeit)
 * plus eingelesene Stücke aus IndexedDB (omr/store.js). Noten-Ordner: über die lokale API
 * (tools/library.mjs). Läuft der Python-Notbehelf statt Node, fehlt der Noten-Ordner.
 */

import { tr } from './i18n.js';
import { FREE, freePiece } from './learn/free.js';

const RECENT_KEY = 'leggio.recent';
const RECENT_MAX = 1000; // auch der Weg von der Datei zu ihrem Hash, darum viel mehr, als vorn im Regal steht

/** Aus dem Regal gelöschte Stücke, die nur im Browser liegen: hash → Zeitpunkt. Die anderen hat der Server im Papierkorb. */
const TRASH_KEY = 'leggio.trash';
export const TRASH_DAYS = 30;

const api = (path, opts = {}) => fetch(path, { ...opts, headers: { 'X-Leggio': '1', ...(opts.headers || {}) } });

export function loadRecent() {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

/** Merkt sich ein geöffnetes Stück. `entry`: { name, libPath?, hash?, kind } */
export function rememberRecent(entry) {
  if (!entry?.name) return;
  // Gleiches Stück = gleicher Ordnerpfad oder gleiche PDF (Hash); einen bekannten Ordnerpfad behalten
  const same = (e) => (entry.demo ? e.demo === entry.demo : entry.libPath && e.libPath === entry.libPath) || (entry.hash && e.hash === entry.hash) || (!entry.libPath && !entry.hash && e.name === entry.name);
  const all = loadRecent();
  const old = all.find(same);
  const list = all.filter((e) => !same(e));
  const clean = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined && v !== null));
  list.unshift({ ...(old || {}), ...clean, at: Date.now() });
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch { /* voll */ }
}

/** Vom Tablet gekommene Stücke: Hash → Zeitpunkt. Sie stehen im Regal oben, bis sie einmal offen waren. */
const SCANNED_KEY = 'leggio.vomTablet';
export function loadScanned() {
  try { const v = JSON.parse(localStorage.getItem(SCANNED_KEY)); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
export function markScanned(hash) {
  const list = Object.entries({ ...loadScanned(), [hash]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, 50);
  try { localStorage.setItem(SCANNED_KEY, JSON.stringify(Object.fromEntries(list))); } catch { /* voll */ }
}
/** Davon noch nicht geöffnet, neueste zuerst. */
export function freshScans(pieces, scanned = loadScanned(), recent = loadRecent()) {
  const opened = (p) => recent.find((e) => (p.hash && e.hash === p.hash) || (p.path && e.libPath === p.path))?.at || 0;
  return pieces.filter((p) => p.hash && scanned[p.hash] > opened(p)).sort((a, b) => scanned[b.hash] - scanned[a.hash]);
}

/** Aus „zuletzt geöffnet“ nehmen. */
export function forgetRecent(hash) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(loadRecent().filter((e) => e.hash !== hash))); } catch { /* voll */ }
}

/** Nach Umbenennen oder Verschieben: die Einträge zeigen auf den neuen Ort. */
export function moveRecent(from, to) {
  const list = loadRecent().map((e) => (e.libPath === from ? { ...e, libPath: to, name: to.split('/').pop() } : e));
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* voll */ }
}

export function loadTrash() {
  try { const v = JSON.parse(localStorage.getItem(TRASH_KEY)); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
/** @param {number|null} at  null = wieder heraus */
export function markTrash(hash, at) {
  const { [hash]: _, ...rest } = loadTrash();
  localStorage.setItem(TRASH_KEY, JSON.stringify(at ? { ...rest, [hash]: at } : rest));
}

export async function fetchLibrary() {
  try {
    const r = await api('/api/library');
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

/** Datei aus dem Noten-Ordner als File-Objekt. */
export async function fetchLibraryFile(path) {
  const r = await api(`/api/library/file?path=${encodeURIComponent(path)}`);
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `HTTP ${r.status}`);
  const blob = await r.blob();
  return new File([blob], path.split('/').pop());
}

export async function saveScoreBeside(pdfPath, xmlText) {
  const r = await api(`/api/library/score?pdf=${encodeURIComponent(pdfPath)}`, { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xmlText });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data.path;
}

/** Neue Datei in den Noten-Ordner legen, vorhandene bleiben. @returns {Promise<string>} Pfad, unter dem sie jetzt liegt */
export async function saveNewFile(folder, name, bytes) {
  const r = await api(`/api/library/file?ordner=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data.path;
}

async function post(path, body) {
  const r = await api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
/** Ordner im Explorer öffnen, mit Pfad bei dieser Datei. */
export const revealLibrary = (path) => post('/api/library/reveal', { path });
/** @param {{folder?:string, name?:string}} to @returns {Promise<string>} neuer Pfad (weicht ab, wenn der Name vergeben war) */
export const movePiece = async (path, to) => (await post('/api/library/move', { path, ...to })).path;
export const trashPiece = (path) => post('/api/library/trash', { path });
export const restorePiece = async (id) => (await post('/api/library/trash', { restore: id })).path;
export const purgePiece = (id) => post('/api/library/trash', { purge: id });
/** Hashes der PDFs, die der Server noch nicht kannte, in die Liste eintragen. */
export async function fillHashes(files) {
  if (files.every((f) => f.kind !== 'pdf' || f.hash)) return files;
  try {
    const r = await api('/api/library/hashes');
    const all = r.ok ? await r.json() : {};
    return files.map((f) => (all[f.path] ? { ...f, hash: all[f.path] } : f));
  } catch { return files; }
}

const EXT = { pdf: /\.pdf$/i, midi: /\.midi?$/i, mxl: /\.mxl$/i, capx: /\.capx$/i, xml: /\.(musicxml|xml)$/i };
/**
 * Dateien in den Noten-Ordner legen. Eine PDF und eine Notendatei gehören zusammen, wenn sie gleich heißen oder allein
 * kommen. Liegt genau diese Datei schon dort, wird sie genommen, statt sie zu verdoppeln.
 * @param {{kind:string, name:string, bytes:Uint8Array}[]} items  kind: pdf | xml | mxl | capx | midi
 * @param {object[]} files  aus fetchLibrary
 * @param {(bytes:Uint8Array) => Promise<string>} hashOf
 * @param {{save?:Function, load?:Function, hashes?:Function}} [io]  für Tests
 * @returns {Promise<{path:string, hash?:string, score?:string, name:string, known:boolean, kept:boolean}[]>}
 *   known: lag schon da; kept: mitgebrachte Noten blieben draußen, weil dort andere liegen
 */
export async function storeFiles(items, files, hashOf, { save = saveNewFile, load = fetchLibraryFile, hashes = fillHashes } = {}) {
  const pdfs = items.filter((i) => i.kind === 'pdf'), rest = items.filter((i) => i.kind !== 'pdf');
  const low = (n) => stem(n).toLowerCase();
  const full = (i) => (EXT[i.kind].test(i.name) ? i.name : `${i.name}.${{ pdf: 'pdf', midi: 'mid', mxl: 'mxl', capx: 'capx', xml: 'musicxml' }[i.kind]}`);
  if (pdfs.length) files = await hashes(files);
  const out = [];
  for (const pdf of pdfs) {
    const at = rest.findIndex((i) => i.kind !== 'midi' && (low(i.name) === low(pdf.name) || (pdfs.length === 1 && rest.length === 1)));
    const score = at >= 0 ? rest.splice(at, 1)[0] : null;
    const hash = await hashOf(pdf.bytes), same = files.find((f) => f.hash === hash);
    const path = same?.path || await save('', full(pdf), pdf.bytes);
    const piece = { path, name: stem(path.split('/').pop()), hash, known: !!same, kept: false, score: same?.score || undefined };
    if (score && piece.score) piece.kept = true;
    else if (score) piece.score = await save(path.split('/').slice(0, -1).join('/'), `${piece.name}.${score.kind === 'xml' ? 'musicxml' : score.kind}`, score.bytes);
    out.push(piece);
  }
  for (const i of rest) {
    let path = null;
    for (const f of files) {
      if (path || f.kind === 'pdf' || f.size !== i.bytes.length) continue;
      const there = new Uint8Array(await (await load(f.path)).arrayBuffer());
      if (there.every((b, n) => b === i.bytes[n])) path = f.path;
    }
    const known = !!path;
    path ??= await save('', full(i), i.bytes);
    out.push({ path, name: stem(path.split('/').pop()), known, kept: false });
  }
  return out;
}

export async function setLibraryDir(dir) {
  const r = await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ libraryDir: dir }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
}

export const stem = (name) => name.replace(/\.[^.]+$/, '');
/** Die Demo steht als letzte im Regal und rückt wie jedes Stück nach vorn, wenn man sie öffnet. */
const DEMOS = [
  { key: 'demo-pdf', demo: 'pdf', name: 'Kleines Menuett in G', kind: 'pdf', file: 'samples/demo-minuet.pdf' },
  { key: 'demo-xml', demo: 'xml', name: 'Kleines Menuett in G', kind: 'score', file: 'samples/demo-minuet.musicxml' },
];

/**
 * Alle Stücke, zuletzt geöffnete zuerst: der Noten-Ordner, was nur im Browser liegt und die Demo, jedes einmal.
 * Eine PDF im Ordner wird am Pfad erkannt, nach Umbenennen oder Verschieben im Explorer an ihrem Hash.
 * @param {object[]|null} files  null: kein Noten-Ordner erreichbar
 * @param {{trash?:{hash:string|null}[], gone?:Record<string, number>}} [bin]  Papierkorb des Servers und des Browsers
 * @returns {{key:string, name:string, folder:string, path?:string, score?:string, beside?:string[], stored?:string, demo?:string, kind:string, at:number, notes:boolean, open:number, hash?:string}[]}
 *   notes = Leggio kennt die Noten (eingelesen oder MusicXML/MIDI), open = Stellen, die beim Prüfen offen blieben
 */
export function listPieces(files, stored, recent, { trash = [], gone = {} } = {}) {
  const server = !!files;
  files ||= [];
  const belongs = new Set(files.flatMap((f) => (f.kind === 'pdf' ? f.beside || [f.score] : [])));
  const out = files.filter((f) => !belongs.has(f.path)).map((f) => {
    const r = recent.find((x) => x.libPath === f.path && !(f.hash && x.hash && x.hash !== f.hash)) || (f.hash && recent.find((x) => x.hash === f.hash));
    const hash = f.hash || r?.hash, s = hash && stored.find((x) => x.hash === hash);
    return {
      key: hash || `${f.path}|${f.mtime}`, name: stem(f.name), folder: f.path.split('/').slice(0, -1).join('/'), path: f.path, score: f.score, beside: f.beside, kind: f.kind, at: r?.at || 0,
      notes: f.kind !== 'pdf' || !!f.score || s?.xmlSize > 0, open: s?.review?.open || 0, hash,
    };
  });
  for (const s of stored) {
    const r = recent.find((x) => x.hash === s.hash);
    if (!s.hasPdf || r?.demo || gone[s.hash] || out.some((p) => p.hash === s.hash) || trash.some((t) => t.hash === s.hash)) continue;
    if (server && (s.libPath || r?.libPath)) continue; // lag im Ordner und wurde dort gelöscht: ist weg, bis die PDF wiederkommt
    out.push({ key: s.hash, name: stem(s.name), folder: '', stored: s.hash, kind: 'pdf', at: r?.at || s.updated, notes: s.xmlSize > 0, open: s.review?.open || 0, hash: s.hash });
  }
  for (const d of DEMOS) out.push({ ...d, folder: '', name: tr(d.name), at: recent.find((x) => x.demo === d.demo)?.at || 0, notes: true, open: 0 });
  // Freie Stücke stehen im Regal, sobald man sie einmal offen hatte
  for (const p of FREE.map(freePiece)) { const at = recent.find((x) => x.demo === p.demo)?.at; if (at) out.push({ ...p, at }); }
  return out.sort((a, b) => b.at - a.at || !!a.demo - !!b.demo || byName(a, b));
}
/**
 * Stücke, die seit dem letzten Blick von außen in den Noten-Ordner gekommen sind. Umbenanntes und Verschobenes zählt nicht,
 * Noten neben einer PDF auch nicht.
 * @param {object[]} before  aus fetchLibrary
 * @param {object[]} now
 */
export function arrivals(before, now) {
  const old = new Set(before.map((f) => f.path)), here = new Set(now.map((f) => f.path));
  const same = (f) => `${f.size}|${f.mtime}`;
  const moved = new Set(before.filter((f) => !here.has(f.path)).map(same));
  const belongs = new Set(now.flatMap((f) => (f.kind === 'pdf' ? f.beside || [f.score] : [])));
  return now.filter((f) => !old.has(f.path) && !belongs.has(f.path) && !moved.has(same(f)));
}
export const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });
