/**
 * Leggio – Startseite: „Zuletzt geöffnet“ und Noten-Ordner.
 *
 * Zuletzt geöffnet: localStorage `leggio.recent` (Name, Pfad im Noten-Ordner falls vorhanden, Zeit)
 * plus eingelesene Stücke aus IndexedDB (omr/store.js). Noten-Ordner: über die lokale API
 * (tools/library.mjs). Läuft der Python-Notbehelf statt Node, bleibt der Ordner-Teil ausgeblendet.
 */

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
  const same = (e) => (entry.libPath && e.libPath === entry.libPath) || (entry.hash && e.hash === entry.hash) || (!entry.libPath && !entry.hash && e.name === entry.name);
  const all = loadRecent();
  const old = all.find(same);
  const list = all.filter((e) => !same(e));
  const clean = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined && v !== null));
  list.unshift({ ...(old || {}), ...clean, at: Date.now() });
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch { /* voll */ }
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

export function revealLibrary() { return api('/api/library/reveal', { method: 'POST' }); }

export async function setLibraryDir(dir) {
  const r = await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ libraryDir: dir }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
}

const fmtDate = (t) => {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return `heute ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
};
const KIND_LABEL = { pdf: 'PDF', musicxml: 'MusicXML', midi: 'MIDI' };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/**
 * Zeichnet die Startseiten-Liste.
 * @param {HTMLElement} host
 * @param {{ openLib:(f:object)=>void, openStored:(hash:string)=>void, listStored?:()=>Promise<object[]>, toast:(m:string,o?:object)=>void }} h
 */
export async function renderLibrary(host, h) {
  const [lib, stored] = await Promise.all([fetchLibrary(), h.listStored ? h.listStored().catch(() => []) : []]);
  host.textContent = '';
  const libFiles = lib?.files || [];
  const byPath = new Map(libFiles.map((f) => [f.path, f]));

  // Zuletzt geöffnet: Einträge mit Ordnerpfad (noch vorhanden) oder eingelesene Stücke im Browser
  const recent = [];
  const seen = new Set();
  for (const r of loadRecent()) {
    if ((r.libPath && seen.has(r.libPath)) || (r.hash && seen.has(r.hash))) continue;
    if (r.libPath && byPath.has(r.libPath)) recent.push({ ...byPath.get(r.libPath), at: r.at });
    else if (r.hash && stored.some((s) => s.hash === r.hash)) recent.push({ name: r.name, stored: r.hash, at: r.at });
    else continue;
    if (r.libPath) seen.add(r.libPath);
    if (r.hash) seen.add(r.hash);
  }
  for (const s of stored) if (!seen.has(s.hash) && s.hasPdf && recent.length < 8) recent.push({ name: s.name, stored: s.hash, at: s.updated, review: s.review });

  if (recent.length) {
    const sec = el('section', 'lib-sec');
    sec.append(el('h2', null, 'Zuletzt geöffnet'));
    const ul = el('ul', 'lib-list');
    for (const f of recent.slice(0, 8)) ul.append(row(f, h, true));
    sec.append(ul);
    host.append(sec);
  }

  if (lib) {
    const sec = el('section', 'lib-sec');
    const head = el('div', 'lib-head');
    const h2 = el('h2', null, 'Noten-Ordner');
    const path = el('code', 'lib-dir', lib.dir);
    path.title = 'Ordner ändern: Einstellungen (E) → Noten-Ordner';
    const reveal = el('button', 'btn small', 'Im Explorer öffnen');
    reveal.onclick = () => revealLibrary();
    head.append(h2, path, reveal);
    sec.append(head);
    const pdfs = libFiles.filter((f) => f.kind === 'pdf' || !libFiles.some((p) => p.kind === 'pdf' && p.score === f.path));
    if (!pdfs.length) {
      sec.append(el('p', 'hint small', 'Noch leer. PDFs, MusicXML oder MIDI-Dateien in diesen Ordner legen – sie erscheinen dann hier. Eingelesene Noten werden als .musicxml neben die PDF gespeichert.'));
    } else {
      const ul = el('ul', 'lib-list');
      for (const f of pdfs.slice(0, 60)) ul.append(row(f, h, false));
      sec.append(ul);
      if (pdfs.length > 60) sec.append(el('p', 'hint small', `… und ${pdfs.length - 60} weitere.`));
    }
    host.append(sec);
  }
  host.hidden = !host.childElementCount;
}

function row(f, h, showTime) {
  const li = el('li', 'lib-row');
  const main = el('button', 'lib-open');
  main.append(el('span', 'lib-name', f.name.replace(/\.[^.]+$/, '')));
  const meta = el('span', 'lib-meta');
  if (f.stored) meta.textContent = 'eingelesen';
  else {
    const parts = [KIND_LABEL[f.kind] || f.kind];
    if (f.kind === 'pdf') parts.push(f.score ? 'mit Noten' : 'nur Bild');
    if (f.path?.includes('/')) parts.push(f.path.split('/').slice(0, -1).join('/'));
    meta.textContent = parts.join(' · ');
  }
  if (showTime && f.at) meta.textContent += ` · ${fmtDate(f.at)}`;
  main.append(meta);
  main.onclick = () => (f.stored ? h.openStored(f.stored) : h.openLib(f));
  li.append(main);
  if (f.kind === 'pdf') {
    // Ohne Noten: einlesen. Mit Noten: nachbessern (bisheriger Stand wird geladen, falls im Browser gespeichert)
    const a = el('a', 'btn small lib-act', f.score ? 'nachbessern' : 'einlesen');
    a.href = `einlesen.html?lib=${encodeURIComponent(f.path)}`;
    a.title = f.score ? 'Erkannte Noten mit der PDF vergleichen und korrigieren' : 'Noten aus dieser PDF erkennen und prüfen';
    if (f.score) a.classList.add('quiet');
    li.append(a);
  }
  return li;
}
