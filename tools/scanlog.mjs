/**
 * Leggio – Scans vom Tablet zum Auswerten aufheben: im Noten-Ordner unter .leggio/scans/<Zeit>_<Kennung>/, ein Ordner je Scan.
 *
 * Was darin liegt, steht in docs/FOTOS.md („Test-Scans“). Alles bleibt auf diesem Rechner. Vom Tablet kommen nur Originalfotos und
 * ein Protokoll, ihre Namen bestimmt dieses Modul; die übrigen Dateien schreibt das Leggio-Fenster am Laptop.
 */
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { jpegSize } from '../src/scan/imagepdf.js';

const ALL_MAX = 5e9;      // mehr hebt Leggio nicht auf, älteres löscht es aber nicht von selbst
const SCAN_ALL = 800e6;   // je Scan
export const PHOTOS = 100, PHOTO_BYTES = 40e6, LOG_BYTES = 2e6;

/** Art eines Fotos am Inhalt erkennen; null: kein Foto. */
export function photoKind(b) {
  if (jpegSize(b)) return 'jpg';
  const at = (from, to) => Buffer.from(b.subarray(from, to)).toString('latin1');
  if (at(1, 4) === 'PNG') return 'png';
  if (at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP') return 'webp';
  if (at(4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1|avif)$/.test(at(8, 12))) return at(8, 12) === 'avif' ? 'avif' : 'heic';
  return null;
}

async function sizeOf(dir) {
  let sum = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) if (e.isFile()) sum += (await stat(join(e.parentPath, e.name)).catch(() => null))?.size || 0;
  return sum;
}

/** @param {() => Promise<string>} library  Noten-Ordner */
export function createScanLog(library, { most = ALL_MAX } = {}) {
  const open = new Map(); // Kennung → { dir, bytes }
  let total = null;

  function folder(id) {
    if (!/^[\w-]{8,40}$/.test(id)) throw new Error('Kennung fehlt');
    if (!open.has(id)) open.set(id, (async () => {
      const root = join(await library(), '.leggio', 'scans');
      await mkdir(root, { recursive: true });
      // Leggio kann zwischendurch neu gestartet haben: dann im selben Ordner weiter
      const old = (await readdir(root)).find((n) => n.slice(20) === id), now = new Date(), two = (n) => String(n).padStart(2, '0');
      const name = old || `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}_${id}`;
      total ??= sizeOf(root);
      const dir = join(root, name);
      await mkdir(dir, { recursive: true });
      return { dir, bytes: await sizeOf(dir) };
    })().catch((e) => { open.delete(id); throw e; }));
    return open.get(id);
  }

  return {
    /** @returns {Promise<boolean>} false: kein Platz mehr vorgesehen */
    async save(id, file, bytes) {
      if (!/^[a-z0-9-]{1,40}\.(json|jpg|png|webp|heic|avif|pdf|musicxml)$/.test(file)) throw new Error('Dateiname');
      const at = await folder(id), size = Buffer.byteLength(bytes);
      if (at.bytes + size > SCAN_ALL || (await total) + size > most) return false;
      at.bytes += size; total = Promise.resolve((await total) + size);
      await writeFile(join(at.dir, file), bytes);
      return true;
    },
  };
}
