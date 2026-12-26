/**
 * Leggio – Tablet-Seite: bekommt Stück, Position und Annotationen vom Laptop. Gezeichnet, gescrollt und
 * geblättert wird hier auf dem Tablet, mit denselben Ansichten wie am Laptop.
 */

import { Link, randomId } from './link.js';
import { DocSync, TABLET_FIELDS } from './docsync.js';
import { keepAwake } from './awake.js';
import { said, tr } from '../i18n.js';

/** Hat der Server diese Seite fürs Tablet ausgeliefert (tools/tablet.mjs)? */
export const isTablet = () => document.querySelector('meta[name="leggio-role"]')?.content === 'tablet';

/** So lange bleibt der Bildschirm an, wenn weder jemand tippt noch der Laptop zuhört; sonst leert ein vergessenes Tablet seinen Akku. */
export const REST_MS = 30 * 60e3;

const boxKey = (hash) => `leggio.outbox.v1.${hash}`;

/**
 * @param {object} app
 * @param {(piece:object, load:(part:string)=>Promise<Uint8Array>) => Promise<void>} app.openPiece
 * @param {() => void} app.closePiece
 * @param {() => object|null} app.getDoc
 * @param {(changed:object) => void} app.onDocChanged
 * @param {(state:object, jumped:boolean, late:boolean) => void} app.onState  late: erste Meldung nach einer Pause (Bildschirm war aus, WLAN weg)
 * @param {(connected:boolean) => void} app.onConnection
 * @param {(msg:string, o?:object) => void} app.toast
 */
export function createTablet(app) {
  const sync = new DocSync(randomId(), TABLET_FIELDS);
  let piece = null, ready = false, jump = null, connected = false, lastState = null;
  let late = false, busyAt = Date.now();

  const link = new Link({
    streamUrl: '/tablet/stream', sendUrl: '/tablet/msg',
    onMessage,
    onDown(status) {
      if (status === 401) { link.close(); location.reload(); return; } // Kopplung aufgehoben → Code-Eingabe
      setConnected(false);
    },
  });

  function setConnected(on) {
    if (connected === on) return;
    connected = on;
    if (!on) late = true;
    app.onConnection(on);
  }

  // Noch nicht bestätigte eigene Änderungen überstehen WLAN-Aussetzer und Neuladen der Seite
  function storeOutbox() {
    if (!piece?.hash) return;
    try {
      if (sync.outbox.length) localStorage.setItem(boxKey(piece.hash), JSON.stringify(sync.outbox));
      else localStorage.removeItem(boxKey(piece.hash));
    } catch { /* voll */ }
  }
  function storedOutbox(hash) {
    try { const v = JSON.parse(localStorage.getItem(boxKey(hash)) || '[]'); return Array.isArray(v) ? v.map((p, i) => ({ ...p, from: sync.from, n: i + 1 })) : []; } catch { return []; }
  }

  async function onMessage(m) {
    if (m.t === 'hello') {
      setConnected(m.host);
      if (!m.piece) { leave(); piece = null; ready = false; app.closePiece(); return; }
      if (piece?.id === m.piece.id) {
        if (!ready) { // lädt noch
          lateDoc = m.piece.doc;
          waiting = []; // der neue Gesamtstand enthält alle bisher eingetroffenen Patches
          lastState = m.state || lastState;
          return;
        }
        merge(m.piece.doc);
        if (m.state) state(m.state);
      } else await open(m.piece, m.state);
    } else if (m.t === 'host') setConnected(m.online);
    else if (m.t === 'state') state(m);
    else if (m.t === 'note') app.toast(m.text, { error: m.error, ms: 5000 });
    else if (m.t === 'doc' && piece && m.piece === piece.id) {
      if (!ready) { waiting.push(m.patch); return; }
      patchIn(m.patch);
    }
  }

  let waiting = [], lateDoc = null; // Patches bzw. neuer Gesamtstand, die während des Ladens eintreffen

  /** Gesamtstand vom Server übernehmen, eigene unbestätigte Änderungen behalten und nachreichen. */
  function merge(serverDoc) {
    const ch = sync.resync(app.getDoc(), serverDoc);
    app.onDocChanged(sync.outbox.length ? { items: true, fields: [...new Set([...ch.fields, ...sync.outbox.flatMap((p) => Object.keys(p.fields || {}))])] } : ch);
    storeOutbox();
    if (connected) for (const patch of sync.outbox) link.send({ t: 'doc', piece: piece.id, patch });
  }

  function patchIn(patch) {
    const ch = sync.remote(app.getDoc(), patch);
    storeOutbox();
    if (ch.items || ch.fields.length) app.onDocChanged(ch);
  }

  /** Vor dem Wechsel: Was noch nicht verschickt ist, wartet im Ausgang dieses Stücks und geht hinaus, sobald es wieder offen ist. */
  function leave() {
    if (ready && sync.local(app.getDoc())) storeOutbox();
  }

  async function open(p, firstState) {
    leave();
    const mine = (piece = { id: p.id, kind: p.kind, hash: (p.files.pdf || p.files.xml)?.hash || '' });
    ready = false; jump = null; waiting = []; lateDoc = null; lastState = firstState || null;
    const load = async (part) => {
      const r = await fetch(`/tablet/file/${p.id}/${part}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(tr`Datei vom Laptop: HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    };
    try { await app.openPiece(p, load); } catch (e) {
      // Stück bleibt „nicht offen“, damit die nächste Verbindung es erneut versucht
      if (piece === mine) { piece = null; app.toast(tr`Stück konnte nicht geladen werden: ${said(e)}`, { error: true, ms: 6000 }); }
      return;
    }
    if (piece !== mine) return; // inzwischen ein anderes Stück
    if (!app.getDoc()) { piece = null; return; }
    sync.reset(app.getDoc(), storedOutbox(piece.hash));
    ready = true;
    merge(lateDoc || structuredClone(app.getDoc()));
    for (const x of waiting.splice(0)) patchIn(x);
    if (lastState) state(lastState);
  }

  function state(m) {
    if (!piece || m.piece !== piece.id) return;
    lastState = m;
    if (!ready) return;
    const jumped = jump !== null ? m.jump !== jump : !!m.st;
    jump = m.jump;
    if (m.listening) stayOn();
    const wasLate = late;
    late = false;
    app.onState(m, jumped, wasLate);
  }

  function stayOn() { busyAt = Date.now(); keepAwake(true); }
  const onShow = () => { if (document.visibilityState === 'visible') { late = true; stayOn(); } };
  const restTimer = setInterval(() => { if (Date.now() - busyAt > REST_MS) keepAwake(false); }, 60e3);
  document.addEventListener('visibilitychange', onShow);
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, stayOn, { passive: true, capture: true });

  stayOn();
  link.open();

  return {
    get connected() { return connected; },
    docChanged() {
      if (!ready) return;
      const patch = sync.local(app.getDoc());
      if (!patch) return;
      storeOutbox();
      if (connected) link.send({ t: 'doc', piece: piece.id, patch });
    },
    listen(on) { return connected && link.send({ t: 'listen', on }); },
    /** perfIndex gilt nur für denselben Ablauf, daher `skip` (ohne Wiederholungen) dazu */
    jump(perfIndex, skip) { return !!piece && connected && link.send({ t: 'jump', piece: piece.id, perfIndex, skip: !!skip }); },
    /** Mithören einstellen: { mode } | { range } | { refuse } */
    follow(m) { return !!piece && connected && link.send({ t: 'follow', piece: piece.id, ...m }); },
    /** Welche Takte hier gerade zu sehen sind; der Laptop sucht dort zuerst. */
    view(range, byHand) { if (piece && connected) link.send({ t: 'view', piece: piece.id, range, byHand }); },
    close() {
      link.close(); clearInterval(restTimer); keepAwake(false);
      document.removeEventListener('visibilitychange', onShow);
      for (const type of ['pointerdown', 'keydown']) document.removeEventListener(type, stayOn, { capture: true });
    },
    get debug() { return { piece, ready, connected, outbox: sync.outbox.length }; },
  };
}
