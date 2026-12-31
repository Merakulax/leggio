/**
 * Leggio – Stücke nebenbei einlesen, während man spielt oder andere Stücke prüft.
 *
 * Die Liste steht in localStorage, denn sie soll den Wechsel zwischen Regal und „Noten einlesen“ und einen Neustart
 * überstehen. Abgearbeitet wird sie von genau einem offenen Leggio-Fenster (Web Locks), schließt man es, übernimmt das nächste.
 *
 * Je Stück zwei kurze Arbeiten im Browser: Seiten ansehen und den Auftrag geben, später das Ergebnis mit der PDF abgleichen
 * und speichern. Beides macht „Noten einlesen“ selbst, in einem unsichtbaren Rahmen (studio.js, ASIDE), so kommt dasselbe
 * heraus wie von Hand. Das lange Lesen dazwischen läuft im Server (tools/api.mjs, `auftrag`), auch wenn Leggio zu ist.
 *
 * Eintrag: { key, name, path?, stored?, state, job?, sheet?, say? }
 *   by: wer liest; first: Bewertung der gespeicherten ersten Lesung, während homr dasselbe Stück liest (secondreader.js)
 *   key: Hash der PDF; path: Ort im Noten-Ordner; stored: Hash, wenn sie nur im Browser liegt
 *   single: sicher nur ein Stück, auch wenn eine Seite wie ein neuer Anfang aussieht (Fotos vom Tablet)
 *   state: new → wait → read → ready → done, oder look (braucht einen Menschen) oder error; say: warum, auf Deutsch
 */

import { marked } from '../i18n.js';

const KEY = 'leggio.nebenbei', LOCK = 'leggio.nebenbei';
const POLL_MS = 3000, QUIET_MS = 1200, QUIET_LONG_MS = 8000, STUCK_MS = 5 * 60e3;
const OPEN = ['new', 'wait', 'read', 'ready'];

export function loadQueue(store = localStorage) {
  try { const v = JSON.parse(store.getItem(KEY)); return Array.isArray(v) ? v : []; } catch { return []; }
}
const save = (list, store) => store.setItem(KEY, JSON.stringify(list));
/** Noch zu tun? */
export const isOpen = (item) => OPEN.includes(item?.state);

/** Stücke hinten anstellen. Was schon wartet, bleibt; was gescheitert oder fertig ist, kommt neu dran. */
export function enqueue(items, store = localStorage) {
  const old = loadQueue(store), waiting = new Set(old.filter(isOpen).map((i) => i.key));
  const add = items.filter((i, n) => !waiting.has(i.key) && items.findIndex((x) => x.key === i.key) === n);
  const again = new Set(add.map((i) => i.key));
  // Ist von der letzten Runde nichts mehr offen, zählt die Anzeige von vorn
  const kept = old.filter((i) => !again.has(i.key) && (waiting.size || i.state !== 'done'));
  save([...kept, ...add.map(({ key, name, path, stored, single }) => ({ key, name, path, stored, single, state: 'new' }))], store);
  return add.length;
}
/** @returns {boolean} false: Das Stück steht nicht mehr in der Liste */
function patch(key, change, store) {
  const list = loadQueue(store), at = list.findIndex((i) => i.key === key);
  if (at < 0) return false;
  list[at] = { ...list[at], ...change };
  save(list, store);
  return true;
}
export function dropQueued(keys, store = localStorage) {
  save(loadQueue(store).filter((i) => !keys.includes(i.key)), store);
}

/**
 * Was als Nächstes dran ist: Fertiges zuerst, damit man es bald hat, dann neue Aufträge.
 * @param {boolean} [long]  darf das Fenster sekundenlang rechnen? Sonst wartet Fertiges
 */
export const nextTask = (list, long = true) => (long && list.find((i) => i.state === 'ready')) || list.find((i) => i.state === 'new') || null;

const call = async (path, opts = {}) => {
  const r = await fetch(path, { ...opts, headers: { 'X-Leggio': '1' } });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Einen Auftrag auf dem Server abbrechen oder sein Ergebnis vergessen. */
export const forgetJob = (job) => (job ? call(`/api/omr/${job}`, { method: 'DELETE' }).catch(() => {}) : null);

/** Stücke aus der Liste nehmen und ihre Aufträge abbrechen. */
export async function cancelQueued(keys) {
  const jobs = loadQueue().filter((i) => keys.includes(i.key)).map((i) => i.job);
  dropQueued(keys);
  await Promise.all(jobs.map(forgetJob));
}

/**
 * „Noten einlesen“ unsichtbar mit einem Stück öffnen.
 * @param {object} item
 * @param {(long?:boolean) => Promise<void>} free  wartet, solange das Fenster gerade für Wichtigeres gebraucht wird; long: für eine Rechnung von einigen Sekunden
 * @returns {Promise<{state:string, job?:string, say?:string}|null>}  null: geht gerade nicht, später noch einmal
 */
function workOn(item, free) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    let timer = 0;
    const done = (result) => { clearTimeout(timer); frame.remove(); resolve(result); };
    const watch = () => { clearTimeout(timer); timer = setTimeout(() => done({ state: 'error', say: marked('Das Einlesen hing fest.') }), STUCK_MS); };
    frame.aside = { item, done, free: async (long) => { clearTimeout(timer); await free(long); watch(); } };
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    // Nicht display:none, sonst fehlen dem Rahmen die Maße
    frame.style.cssText = 'position:fixed;left:-3000px;top:0;width:1400px;height:900px;border:0;visibility:hidden;pointer-events:none';
    frame.src = 'einlesen.html';
    document.body.append(frame);
    watch();
  });
}

/**
 * Die Liste abarbeiten, solange dieses Fenster offen ist.
 * @param {object} o
 * @param {(long:boolean) => boolean} o.idle  darf das Fenster gerade rechnen? Beim Zuhören und Vorspielen nicht. long: Es steht
 *   dabei einige Sekunden still (Abgleich mit der PDF, gemessen 4 s bei 4 Seiten)
 * @param {(item:object) => void} [o.onDone]  ein Stück ist fertig oder gescheitert (nur im arbeitenden Fenster)
 * @param {() => void} [o.onChange]  die Liste hat sich geändert, hier oder in einem anderen Fenster
 */
export function runQueue({ idle, onDone, onChange }) {
  // Wer gerade blättert, schreibt oder zieht, soll nichts davon merken
  let touched = 0;
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) window.addEventListener(type, () => { touched = performance.now(); }, { capture: true, passive: true });
  const free = async (long = false) => { while (!idle(long) || performance.now() - touched < (long ? QUIET_LONG_MS : QUIET_MS)) await sleep(300); };
  const put = (key, change) => { const there = patch(key, change, localStorage); if (there) onChange?.(); return there; };
  window.addEventListener('storage', (e) => { if (e.key === KEY) onChange?.(); });
  if (!navigator.locks) return;

  /** Wie weit ist der Server? @returns {Promise<boolean>} false: Server weg */
  async function ask() {
    for (const i of loadQueue().filter((x) => x.job && (x.state === 'wait' || x.state === 'read'))) {
      let r;
      try { r = await call(`/api/omr/${i.job}`); } catch { return false; }
      if (r.status === 404) { put(i.key, { state: 'new', job: undefined, sheet: undefined }); continue; } // Leggio wurde neu gestartet
      if (r.status !== 200) return false;
      const { state, sheet, error } = r.data;
      if (state === 'done') put(i.key, { state: 'ready', sheet: undefined });
      else if (state === 'error' && i.first) settle(i, { state: 'done' }); // die erste Lesung ist gespeichert
      else if (state === 'error' && i.by === 'audiveris') put(i.key, { state: 'ready', sheet: undefined }); // vielleicht liest homr es (studio.js, readAside)
      else if (state === 'error') settle(i, { state: 'error', say: error });
      else if (state === 'running' && (i.state !== 'read' || i.sheet !== sheet)) put(i.key, { state: 'read', sheet });
    }
    return true;
  }
  function settle(item, result) {
    const job = result.job || item.job;
    if (result.state !== 'wait') forgetJob(job);
    if (!put(item.key, { say: undefined, sheet: undefined, ...result, job: result.state === 'wait' ? job : undefined })) forgetJob(job); // inzwischen abgebrochen
    else if (result.state !== 'wait') onDone?.({ ...item, ...result });
  }

  navigator.locks.request(LOCK, async () => {
    for (;;) {
      if (!loadQueue().some(isOpen)) { await sleep(1000); continue; }
      if (!await ask()) { await sleep(3 * POLL_MS); continue; }
      const item = nextTask(loadQueue(), idle(true));
      if (!item) { await sleep(POLL_MS); continue; }
      await free();
      if (!loadQueue().some((i) => i.key === item.key && isOpen(i))) continue;
      const result = await workOn(item, free);
      if (result) settle(item, result); else await sleep(3 * POLL_MS);
    }
  });
}
