/**
 * Leggio – Ablage der Werkstatt-Ergebnisse im Browser (IndexedDB), Schlüssel = SHA-256 der PDF.
 * So findet die Hauptansicht beim Öffnen derselben PDF die geprüfte MusicXML und die
 * Seitenzuordnung von selbst.
 *
 * Eintrag: { hash, name, pdf: Blob?, xml: string, source, pageMap, review, updated }
 * Aus einer großen PDF geholte Stücke (picker.js) haben dazu libPath (Pfad im Noten-Ordner) und
 * origin: { hash, name, libPath?, first, last, from, to }: aus welcher PDF, welche Seiten, von welcher bis zu welcher Zeile.
 * Noten ohne PDF (src/edit/page.js): Schlüssel = SHA-256 der Notendatei, original = ihr Text, xml = Fassung mit den Änderungen,
 * fehlt ohne Änderungen; libPath wie oben, demo wie in app.js.
 */

const DB = 'leggio-omr';
const STORE = 'scores';

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB nicht verfügbar')); return; }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'hash' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally { db.close(); }
}

export async function getEntry(hash) {
  try { return (await tx('readonly', (s) => s.get(hash))) || null; } catch { return null; }
}

export async function putEntry(entry) {
  const prev = await getEntry(entry.hash);
  const next = { ...(prev || {}), ...entry, updated: Date.now() };
  await tx('readwrite', (s) => s.put(next));
  return next;
}

export async function listEntries() {
  try {
    const all = (await tx('readonly', (s) => s.getAll())) || [];
    return all.map(({ pdf, xml, original, ...meta }) => ({ ...meta, hasPdf: !!pdf, xmlSize: xml?.length || 0 })).sort((a, b) => b.updated - a.updated);
  } catch { return []; }
}

export async function deleteEntry(hash) {
  await tx('readwrite', (s) => s.delete(hash));
}
