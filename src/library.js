/**
 * Leggio – Startseite: das Regal mit allen Stücken.
 *
 * Zuletzt geöffnet: localStorage `leggio.recent` (Name, Pfad im Noten-Ordner falls vorhanden, Zeit)
 * plus eingelesene Stücke aus IndexedDB (omr/store.js). Noten-Ordner: über die lokale API
 * (tools/library.mjs). Läuft der Python-Notbehelf statt Node, fehlt der Noten-Ordner.
 */

import { lang, locale, tr } from './i18n.js';

const RECENT_KEY = 'leggio.recent';
const RECENT_MAX = 12;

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

/** Aus „zuletzt geöffnet“ nehmen. */
export function forgetRecent(hash) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(loadRecent().filter((e) => e.hash !== hash))); } catch { /* voll */ }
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

export function revealLibrary() { return api('/api/library/reveal', { method: 'POST' }); }

export async function setLibraryDir(dir) {
  const r = await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ libraryDir: dir }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
}

const stem = (name) => name.replace(/\.[^.]+$/, '');
const when = (t) => {
  const d = new Date(t), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return tr`heute, ${d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })} Uhr`;
  if (days === 1) return tr('gestern');
  return d.toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
};

/** Die Demo steht als letzte im Regal und rückt wie jedes Stück nach vorn, wenn man sie öffnet. */
const DEMOS = [
  { key: 'demo-pdf', demo: 'pdf', name: 'Kleines Menuett in G', kind: 'pdf', file: 'samples/demo-minuet.pdf' },
  { key: 'demo-xml', demo: 'xml', name: 'Kleines Menuett in G', kind: 'score' },
];

/**
 * Alle Stücke, zuletzt geöffnete zuerst: der Noten-Ordner, was nur im Browser liegt und die Demo, jedes einmal.
 * @returns {{key:string, name:string, path?:string, score?:string, stored?:string, demo?:string, kind:string, at:number, notes:boolean, open:number}[]}
 *   notes = Leggio kennt die Noten (eingelesen oder MusicXML/MIDI), open = Stellen, die beim Prüfen offen blieben
 */
export function listPieces(files, stored, recent) {
  const belongs = new Set(files.filter((f) => f.kind === 'pdf').map((f) => f.score));
  const out = files.filter((f) => !belongs.has(f.path)).map((f) => {
    const r = recent.find((x) => x.libPath === f.path);
    const s = r?.hash && stored.find((x) => x.hash === r.hash);
    return {
      key: `${f.path}|${f.mtime}`, name: stem(f.name), path: f.path, score: f.score, kind: f.kind, at: r?.at || 0,
      notes: f.kind !== 'pdf' || !!f.score || s?.xmlSize > 0, open: s?.review?.open || 0, hash: r?.hash, saved: s?.xmlSize > 0,
    };
  });
  for (const s of stored) {
    const r = recent.find((x) => x.hash === s.hash);
    if (!s.hasPdf || r?.demo || out.some((p) => p.hash === s.hash)) continue;
    out.push({ key: s.hash, name: stem(s.name), stored: s.hash, kind: 'pdf', at: r?.at || s.updated, notes: s.xmlSize > 0, open: s.review?.open || 0, hash: s.hash, saved: s.xmlSize > 0 });
  }
  for (const d of DEMOS) out.push({ ...d, name: tr(d.name), at: recent.find((x) => x.demo === d.demo)?.at || 0, notes: true, open: 0 });
  return out.sort((a, b) => b.at - a.at || !!a.demo - !!b.demo || a.name.localeCompare(b.name, 'de'));
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
  svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const DROP_AT = 6; // an dieser Stelle steht die Karte „Noten hier hineinziehen“, sonst rutschte sie bei vielen Stücken aus dem Bild
let shown = '';

/**
 * Zeichnet das Regal: das zuletzt geöffnete Stück groß, dann alle anderen mit dem nächsten sinnvollen Schritt.
 * @param {HTMLElement} host
 * @param {object} h
 * @param {(piece:object, activity?:string) => void} h.open
 * @param {(piece:object) => void} h.read             zu „Noten einlesen“
 * @param {() => Promise<object[]>} [h.listStored]    im Browser gespeicherte Stücke
 * @param {(hash:string) => Promise<object>} [h.getStored]
 * @param {(piece:object) => void} [h.remove]         Stück löschen (nur, wenn im Browser etwas dazu liegt)
 * @param {(piece:object) => boolean} [h.removable]
 * @param {HTMLElement} h.drop                        Karte zum Hineinziehen
 * @param {HTMLElement} h.info                        Zeile unter den Tasten des Pults
 */
export async function renderLibrary(host, h) {
  const [lib, stored] = await Promise.all([fetchLibrary(), h.listStored ? h.listStored().catch(() => []) : []]);
  const pieces = listPieces(lib?.files || [], stored, loadRecent());
  const n = pieces.filter((p) => p.path).length;
  h.info.textContent = !lib ? '' : n ? (n === 1 ? tr('Ein Stück im Noten-Ordner') : tr`${n} Stücke im Noten-Ordner, zuletzt geöffnete vorn`) : tr('Dein Noten-Ordner ist noch leer.');
  h.info.title = lib?.dir || '';
  const state = JSON.stringify([lang(), pieces, pieces.map((p) => !!h.removable?.(p))]);
  if (state === shown) return; // beim Zurückkommen ins Fenster hat sich meist nichts getan
  shown = state;
  watch.disconnect();
  const cards = pieces.map((p, i) => card(p, h, i === 0 && p.at > 0));
  cards.splice(Math.min(DROP_AT, cards.length), 0, h.drop);
  host.replaceChildren(...cards);
}

function card(p, h, hero) {
  const a = el('article', hero ? 'piece hero' : 'piece');
  const cover = el('button', 'cover');
  cover.title = tr`„${p.name}“ öffnen`;
  cover.onclick = () => h.open(p);
  if (p.kind === 'pdf') { cover.append(icon('blank')); cover.classList.add('none'); preview(cover, p, h, hero); } else { cover.append(icon('score')); cover.classList.add('none'); }

  const board = el('div', 'board'), name = el('div', 'name'), meta = el('p');
  const h2 = el('h2', null, p.name);
  h2.title = p.path || p.name;
  const label = p.demo ? (p.demo === 'pdf' ? tr('Demo mit PDF') : tr('Demo als Notensatz')) : p.kind === 'midi' ? 'MIDI' : p.kind !== 'pdf' ? tr('Notensatz') : !p.notes ? tr('nur Bild') : p.open ? (p.open === 1 ? tr('eine Stelle offen') : tr`${p.open} Stellen offen`) : tr('mit Noten');
  meta.append(icon(!p.notes ? 'blank' : p.open ? 'warn' : 'score'), hero ? tr`${label}, zuletzt ${when(p.at)}` : label);
  name.append(h2, meta);
  const key = (text, cls, fn) => { const b = el('button', `key mid ${cls}`, text); b.onclick = fn; return b; };
  board.append(name);
  if (hero) {
    const acts = el('div', 'acts');
    if (p.notes) acts.append(key(tr('Spielen'), 'lit', () => h.open(p, 'play')), key(tr('Üben'), 'lift', () => h.open(p, 'practice')));
    else acts.append(key(tr('Einlesen'), 'lit', () => h.read(p)), key(tr('Ansehen'), 'lift', () => h.open(p)));
    board.append(acts);
  } else if (!p.notes) board.append(key(tr('Einlesen'), 'lift', () => h.read(p)));
  else if (p.open) board.append(key(tr('Prüfen'), 'lift', () => h.read(p)));
  else board.append(key(tr('Öffnen'), 'lift', () => h.open(p)));
  if (h.removable?.(p)) {
    const del = el('button', 'del');
    del.title = tr`„${p.name}“ löschen …`;
    del.setAttribute('aria-label', del.title);
    del.append(icon('trash'));
    del.onclick = () => h.remove(p);
    a.append(del);
  }
  a.append(cover, board);
  return a;
}

// ---- Vorschau der ersten Seite: erst wenn die Karte zu sehen ist, eine nach der anderen ----

const previews = new Map(); // key → canvas
const todo = [];
let drawing = false;
const watch = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    watch.unobserve(e.target);
    todo.push(e.target._draw);
  }
  next();
}, { rootMargin: '200px' });

function preview(cover, p, h, hero) {
  const put = (c) => { cover.classList.remove('none'); cover.replaceChildren(c); };
  const key = hero ? `${p.key}|groß` : p.key;
  const have = previews.get(key);
  if (have) { put(have); return; }
  cover._draw = async () => {
    if (!cover.isConnected) return;
    const { openPdf } = await import('./view/pdfhost.js');
    const file = p.path ? await fetchLibraryFile(p.path) : p.demo ? await fetch(p.file) : (await h.getStored(p.stored)).pdf;
    const doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
    try {
      const w = cover.clientWidth * Math.min(2, devicePixelRatio || 1);
      const bmp = await doc.render(1, Math.min(4, w / doc.sizes[0].w));
      const c = Object.assign(el('canvas'), { width: bmp.width, height: bmp.height });
      c.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
      previews.set(key, c);
      put(c);
    } finally { doc.destroy(); }
  };
  watch.observe(cover);
}
async function next() {
  if (drawing) return;
  drawing = true;
  while (todo.length) await todo.shift()().catch((e) => console.warn('Vorschau:', e.message));
  drawing = false;
}
