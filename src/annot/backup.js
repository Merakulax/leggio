/**
 * Leggio – Eintragungen (Fingersätze, Notizen, Striche, Tempo, Takte) im Noten-Ordner sichern.
 *
 * Gearbeitet wird weiter auf dem Stand im Browser (annot/storage.js). Zu jedem Stück liegt eine Kopie unter
 * `<Noten-Ordner>/.leggio/eintragungen/<Hash>.json` (tools/library.mjs). `leggio.gesichert` merkt sich je Stück, bei
 * welchem Stand beide zuletzt gleich waren. Daran ist zu sehen, wer sich seitdem geändert hat:
 *   nur der Browser → in den Ordner schreiben; nur der Ordner (anderer Browser oder Rechner) → übernehmen;
 *   beide, oder unbekannt → zusammenlegen, dabei geht kein Eintrag verloren.
 */

import { marked } from '../i18n.js';
import { hashBytes } from './storage.js';
import { applyPatch, HOST_FIELDS } from '../remote/docsync.js';

const BASE_KEY = 'leggio.gesichert';
const URL_ = '/api/library/annotations';
const HASH = /^[0-9a-f]{64}$/;

const sumOf = (text) => hashBytes(new TextEncoder().encode(text));

/** Alles wie im Ordner. */
function takeAll(doc, other) {
  const ids = new Set(other.items.map((it) => it.id));
  return { set: other.items, del: doc.items.filter((it) => !ids.has(it.id)).map((it) => it.id), fields: Object.fromEntries(HOST_FIELDS.map((k) => [k, other[k] ?? null])) };
}
/** Nur, was hier fehlt; bei Widerspruch gilt der Stand im Browser, außer er ist bloß geschätzt. */
function takeMissing(doc, other) {
  const ids = new Set(doc.items.map((it) => it.id)), fields = {};
  for (const k of HOST_FIELDS) if (doc[k] === undefined && other[k] !== undefined && k !== 'pageMap' && k !== 'pageMapAuto') fields[k] = other[k];
  if (other.pageMap?.length && (!doc.pageMap?.length || (doc.pageMapAuto && !other.pageMapAuto))) { fields.pageMap = other.pageMap; fields.pageMapAuto = other.pageMapAuto ?? null; }
  return { set: other.items.filter((it) => !ids.has(it.id)), del: [], fields };
}

/** Zugriff auf den Ordner über den lokalen Server. Ohne diesen Server (Python-Notbehelf) wirft alles mit `e.quiet`. */
async function call(method, query = '', body) {
  let r;
  try { r = await fetch(URL_ + query, { method, body, headers: { 'X-Leggio': '1', 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000) }); } catch (e) {
    const late = e.name === 'TimeoutError';
    throw Object.assign(new Error(late ? marked('Der Noten-Ordner antwortet nicht.') : e.message), { quiet: !late });
  }
  const data = await r.json().catch(() => null);
  if (r.ok && data) return data;
  throw Object.assign(new Error(data?.error || `HTTP ${r.status}`), { status: r.status, quiet: !data });
}
const server = {
  sums: () => call('GET'),
  /** @returns {Promise<{sum:string|null, text?:string}>} */
  get: (hash) => call('GET', `?hash=${hash}`),
  /** Schreibt nur, wenn im Ordner noch der Stand `was` liegt, sonst Fehler mit status 409. */
  put: (hash, text, was) => call('PUT', `?hash=${hash}&was=${was || ''}`, text),
  del: (hash) => call('DELETE', `?hash=${hash}`),
};

/**
 * @param {object} h
 * @param {(hash:string) => object|null} h.load      gespeichertes Dokument, null = keins
 * @param {(doc:object) => void} h.save
 * @param {() => string[]} h.hashes                  alle Stücke mit Eintragungen im Browser
 * @param {(value:unknown, file:object) => object} h.normalize
 * @param {() => object|null} h.current              Dokument des offenen Stücks; wird an Ort und Stelle geändert
 * @param {(changed:{items:boolean, fields:string[]}) => void} h.changed  das offene Dokument hat sich geändert
 * @param {(e:Error) => void} h.failed               Sichern ging nicht (nicht, wenn es gar keinen Noten-Ordner gibt)
 * @param {object} [io]  für Tests
 */
export function createBackup(h, io = server) {
  const chains = new Map(), timers = new Map();
  const bases = () => { try { return JSON.parse(localStorage.getItem(BASE_KEY)) || {}; } catch { return {}; } };
  function setBase(hash, base) {
    const all = bases();
    if (base) all[hash] = base; else delete all[hash];
    try { localStorage.setItem(BASE_KEY, JSON.stringify(all)); } catch { /* voll: dann wird das nächste Mal zusammengelegt */ }
  }

  async function run(hash) {
    for (let n = 0; n < 4; n++) {
      const there = await io.get(hash);
      const open = h.current(), live = open?.file.hash === hash ? open : null;
      const doc = live || h.load(hash);
      const text = doc && JSON.stringify(doc), sum = text && await sumOf(text), base = bases()[hash];
      if (!there.sum) {
        if (!doc) return 'none';
      } else if (sum && sum === base?.here && there.sum === base.there) return 'same';
      else if (!doc || there.sum !== base?.there) {
        // Unlesbares nie überschreiben: Der Fehler steht dann in der Meldung, die Datei bleibt liegen
        const other = h.normalize(JSON.parse(there.text), doc?.file);
        if (live && JSON.stringify(live) !== text) continue; // inzwischen weitergeschrieben
        const mine = doc || { ...other, items: [] };
        const changed = applyPatch(mine, !doc || sum === base?.here ? takeAll(mine, other) : takeMissing(mine, other));
        h.save(mine);
        if (live && (changed.items || changed.fields.length)) h.changed(changed);
        const now = JSON.stringify(mine), nowSum = await sumOf(now);
        if (!doc || sum === base?.here) { setBase(hash, { here: nowSum, there: there.sum }); return doc ? 'taken' : 'restored'; }
        if (nowSum === there.sum) { setBase(hash, { here: nowSum, there: there.sum }); return 'same'; }
        try { const r = await io.put(hash, now, there.sum); setBase(hash, { here: nowSum, there: r.sum }); return 'merged'; } catch (e) { if (e.status !== 409) throw e; continue; }
      }
      try { const r = await io.put(hash, text, there.sum); setBase(hash, { here: sum, there: r.sum }); return 'saved'; } catch (e) { if (e.status !== 409) throw e; }
    }
    return 'busy'; // beim nächsten Speichern wieder
  }

  /**
   * Ein Stück abgleichen. Wirft nie: Ohne Ordner gilt der Stand im Browser.
   * @returns {Promise<'none'|'same'|'saved'|'taken'|'merged'|'restored'|'busy'|'failed'>}
   */
  function sync(hash) {
    if (!HASH.test(hash || '')) return Promise.resolve('none');
    clearTimeout(timers.get(hash)); timers.delete(hash);
    const next = (chains.get(hash) || Promise.resolve()).then(() => run(hash)).catch((e) => { if (e.quiet) console.warn('Sicherung:', e.message); else h.failed(e); return 'failed'; });
    chains.set(hash, next);
    next.then(() => { if (chains.get(hash) === next) chains.delete(hash); });
    return next;
  }

  return {
    sync,
    /** Nach jedem Speichern im Browser: in einer Pause auch in den Ordner. */
    soon(hash) { clearTimeout(timers.get(hash)); timers.set(hash, setTimeout(() => sync(hash), 1500)); },
    /** Alles nachholen, was im Ordner noch fehlt (Eintragungen von früher, zuletzt nicht mehr gesichert). */
    async syncAll() {
      let sums;
      try { sums = await io.sums(); } catch { return; }
      for (const hash of h.hashes()) {
        const base = bases()[hash], doc = h.load(hash);
        if (!doc || (base && sums[hash] === base.there && await sumOf(JSON.stringify(doc)) === base.here)) continue;
        if (await sync(hash) === 'failed') return; // Platte voll oder Ordner weg: nicht für jedes Stück melden
      }
    },
    /** Anderer Noten-Ordner: Was dort liegt, ist mit dem Browser noch nie abgeglichen. */
    reset() { localStorage.removeItem(BASE_KEY); },
    /** Stück endgültig gelöscht. */
    async forget(hash) {
      clearTimeout(timers.get(hash)); timers.delete(hash);
      setBase(hash, null);
      if (HASH.test(hash || '')) await io.del(hash).catch((e) => console.warn('Sicherung:', e.message));
    },
  };
}
