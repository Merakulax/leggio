/**
 * Leggio – Abgleich des Annotationsdokuments zwischen Laptop und Tablet (rein rechnend, auch in Node).
 *
 * Verschickt werden kleine Änderungen („Patches“) statt ganzer Dokumente:
 *   { from, n, set: [Eintrag …], del: [id …], fields: { tempo?, steadyTempo?, swing?, skipRepeats?, voices?, layout?, pageMap?, pageMapAuto?, practice?, words?, crop? } }
 * Der Server legt die Reihenfolge fest und schickt jeden Patch an alle, auch an den Absender. Damit
 * enden alle Geräte beim selben Stand: Es gilt der Patch, der beim Server zuletzt ankam. Solange ein
 * eigener Patch zu einem Eintrag unterwegs ist, werden fremde Änderungen daran übergangen – der eigene
 * kommt später dran und gewinnt ohnehin (so flackert nichts).
 */

/** Felder neben den Einträgen; das Tablet ändert davon nur Tempo, Spielweise, Stimmen, „ohne Wiederholungen“, den Zuschnitt der Seiten und, wenn es selbst zuhört, das beim Üben Gezählte. */
export const HOST_FIELDS = ['tempo', 'steadyTempo', 'swing', 'skipRepeats', 'voices', 'layout', 'pageMap', 'pageMapAuto', 'chords', 'practice', 'words', 'crop'];
export const TABLET_FIELDS = ['tempo', 'steadyTempo', 'swing', 'skipRepeats', 'voices', 'practice', 'crop'];
const MAX_ITEMS = 20000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const goodId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 80;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** Prüft einen Patch aus dem Netz; null = unbrauchbar. Unbekannte Eintragsarten bleiben erhalten. */
export function cleanPatch(p, fields = HOST_FIELDS) {
  if (!isObj(p)) return null;
  const set = (Array.isArray(p.set) ? p.set : []).filter((it) => isObj(it) && goodId(it.id) && typeof it.kind === 'string' && it.kind && isObj(it.anchor)).slice(0, MAX_ITEMS);
  const del = (Array.isArray(p.del) ? p.del : []).filter(goodId).slice(0, MAX_ITEMS);
  const out = { from: String(p.from || '').slice(0, 40), n: Number(p.n) || 0, set, del };
  if (isObj(p.fields)) {
    const f = {};
    for (const k of fields) if (has(p.fields, k)) f[k] = p.fields[k];
    if (Object.keys(f).length) out.fields = f;
  }
  return set.length || del.length || out.fields ? out : null;
}

/**
 * Patch auf ein Dokument anwenden (ändert es an Ort und Stelle, Eintragsobjekte bleiben dieselben).
 * @param {(key:string)=>boolean} [skip]  Einträge (id) bzw. Felder ('#tempo') auslassen
 */
export function applyPatch(doc, patch, skip = () => false) {
  const changed = { items: false, fields: [] };
  const items = doc.items || (doc.items = []);
  const at = new Map(items.map((it, i) => [it.id, i]));
  for (const it of patch.set || []) {
    if (skip(it.id)) continue;
    const i = at.get(it.id);
    if (i === undefined) { at.set(it.id, items.length); items.push(structuredClone(it)); changed.items = true; continue; }
    const cur = items[i];
    if (JSON.stringify(cur) === JSON.stringify(it)) continue;
    for (const k of Object.keys(cur)) if (!has(it, k)) delete cur[k];
    Object.assign(cur, structuredClone(it));
    changed.items = true;
  }
  const gone = new Set((patch.del || []).filter((id) => at.has(id) && !skip(id)));
  if (gone.size) {
    for (let i = items.length - 1; i >= 0; i--) if (gone.has(items[i].id)) items.splice(i, 1);
    changed.items = true;
  }
  for (const [k, v] of Object.entries(patch.fields || {})) {
    if (skip('#' + k) || JSON.stringify(doc[k]) === JSON.stringify(v)) continue;
    if (v == null) delete doc[k]; else doc[k] = structuredClone(v);
    changed.fields.push(k);
  }
  return changed;
}

export class DocSync {
  /** @param {string} from Kennung dieses Geräts @param {string[]} fields Felder, die dieses Gerät ändern darf */
  constructor(from, fields = HOST_FIELDS) {
    this.from = from; this.fields = fields; this.n = 0;
    this.base = new Map();     // zuletzt abgeglichener Stand: id bzw. '#feld' → JSON
    this.outbox = [];          // eigene Patches, deren Echo noch fehlt
  }

  /** Neuer Ausgangsstand (Stück geladen, neu verbunden). */
  reset(doc, outbox = []) {
    this.base = this._snap(doc);
    this.outbox = [...outbox];
    this.n = Math.max(this.n, ...this.outbox.map((p) => p.n), 0);
  }

  _snap(doc) {
    const m = new Map();
    for (const it of doc?.items || []) m.set(it.id, JSON.stringify(it));
    for (const k of this.fields) if (doc?.[k] !== undefined) m.set('#' + k, JSON.stringify(doc[k]));
    return m;
  }

  /** Was hat sich hier seit dem letzten Abgleich geändert? Liefert einen Patch (und merkt ihn sich) oder null. */
  local(doc) {
    const now = this._snap(doc);
    const set = [], del = [], fields = {};
    for (const it of doc?.items || []) if (this.base.get(it.id) !== now.get(it.id)) set.push(JSON.parse(now.get(it.id)));
    for (const id of this.base.keys()) if (id[0] !== '#' && !now.has(id)) del.push(id);
    for (const k of this.fields) {
      const a = this.base.get('#' + k), b = now.get('#' + k);
      if (a !== b) fields[k] = b === undefined ? null : JSON.parse(b);
    }
    this.base = now;
    if (!set.length && !del.length && !Object.keys(fields).length) return null;
    const p = { from: this.from, n: ++this.n, set, del };
    if (Object.keys(fields).length) p.fields = fields;
    this.outbox.push(p);
    return p;
  }

  /** Patch vom Server anwenden (auch das Echo eigener Patches). */
  remote(doc, patch) {
    if (patch.from === this.from) {
      this.outbox = this.outbox.filter((p) => p.n !== patch.n);
      return { items: false, fields: [] };
    }
    const mine = new Set();
    for (const p of this.outbox) {
      for (const it of p.set) mine.add(it.id);
      for (const id of p.del) mine.add(id);
      for (const k of Object.keys(p.fields || {})) mine.add('#' + k);
    }
    // Hier geändert, aber noch nicht verschickt: ebenfalls die eigene Fassung behalten
    const now = this._snap(doc);
    const dirty = (key) => mine.has(key) || now.get(key) !== this.base.get(key);
    const changed = applyPatch(doc, patch, dirty);
    const after = this._snap(doc);
    for (const it of patch.set || []) if (!dirty(it.id)) this._rebase(it.id, after);
    for (const id of patch.del || []) if (!dirty(id)) this._rebase(id, after);
    for (const k of Object.keys(patch.fields || {})) if (!dirty('#' + k)) this._rebase('#' + k, after);
    return changed;
  }

  _rebase(key, snap) { if (snap.has(key)) this.base.set(key, snap.get(key)); else this.base.delete(key); }

  /** Gesamtstand vom Server nach (Wieder-)Verbindung: übernehmen, eigene offene Patches darüberlegen. */
  resync(doc, serverDoc) {
    const local = this.local(doc); // noch nicht verschickte Änderungen nicht verlieren
    void local;
    const ids = new Set((serverDoc.items || []).map((it) => it.id));
    const fields = {};
    for (const k of HOST_FIELDS) {
      if (has(serverDoc, k)) fields[k] = serverDoc[k];
      else if (has(doc, k)) fields[k] = null; // inzwischen entfernt
    }
    const changed = applyPatch(doc, { set: serverDoc.items || [], del: doc.items.filter((it) => !ids.has(it.id)).map((it) => it.id), fields });
    for (const p of this.outbox) applyPatch(doc, p);
    this.base = this._snap(doc);
    return changed;
  }
}
