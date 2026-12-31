/**
 * Leggio – angefangene Fotos am Tablet behalten, bis sie am Laptop sind.
 *
 * Android wirft Chrome gern aus dem Speicher, während die Kamera-App offen ist. Danach lädt die Seite neu, und ohne diese Ablage
 * wären alle Seiten davor weg. Geht IndexedDB nicht, fehlt nur dieser Schutz.
 */
const DB = 'leggio-fotos', STORE = 'fotos', LIST = 'liste';

function tx(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result, t = db.transaction(STORE, mode), r = fn(t.objectStore(STORE));
      t.oncomplete = () => { db.close(); resolve(r?.result); };
      t.onerror = t.onabort = () => { db.close(); reject(t.error); };
    };
  });
}

let last = Promise.resolve(); // eins nach dem anderen, sonst überholt ein alter Stand den neuen
const there = new Set();
const queue = (fn) => (last = last.then(fn).catch((e) => console.warn('Fotos behalten:', e?.message || e)));

/** @param {{key:string, photo:Blob, turn:number, hand?:number[][]|null}[]} pages  alle Seiten in ihrer Reihenfolge */
export function keepPhotos(pages, name) {
  const now = pages.map(({ key, photo, turn, hand }) => ({ key, photo, turn, hand }));
  return queue(() => tx('readwrite', (s) => {
    for (const { key, photo } of now) if (!there.has(key)) { s.put(photo, key); there.add(key); }
    for (const key of there) if (!now.some((p) => p.key === key)) { s.delete(key); there.delete(key); }
    s.put({ name, pages: now.map(({ photo, ...rest }) => rest) }, LIST);
  }));
}
export function forgetPhotos() { return queue(() => { there.clear(); return tx('readwrite', (s) => s.clear()); }); }

/** @returns {Promise<{name:string, pages:object[]}|null>} */
export async function keptPhotos() {
  try {
    const list = await tx('readonly', (s) => s.get(LIST));
    if (!list?.pages?.length) return null;
    const pages = [];
    for (const p of list.pages) { const photo = await tx('readonly', (s) => s.get(p.key)); if (photo) { there.add(p.key); pages.push({ ...p, photo }); } }
    return pages.length ? { name: list.name || '', pages } : null;
  } catch { return null; }
}
