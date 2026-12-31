/**
 * Leggio – Tablet-Seite: bekommt Stück, Position und Annotationen vom Laptop. Gezeichnet, gescrollt und
 * geblättert wird hier auf dem Tablet, mit denselben Ansichten wie am Laptop.
 */

import { Link, randomId } from './link.js';
import { DocSync, TABLET_FIELDS } from './docsync.js';
import { keepAwake } from './awake.js';
import { AHEAD_MS, SoundPlayer } from './sound.js';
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
 * @param {(on:boolean) => void} app.onShelf        darf dieses Tablet Stücke öffnen? (Schalter am Laptop)
 * @param {(list:object[]) => void} app.onPieces   Titel aus dem Regal des Laptops
 * @param {(id:string) => void} app.onOpenFailed
 * @param {(id:string) => void} app.onCover        ein Vorschaubild liegt bereit
 * @param {(on:boolean, keep:boolean) => void} app.onAdding  darf dieses Tablet Fotos schicken, und werden sie zum Auswerten aufgehoben? (Schalter am Laptop)
 * @param {(m:object) => void} app.onScan           Antwort zu einem Foto, siehe ui/kamera.js
 * @param {object|null} app.synth                  src/input/synth.js
 * @param {(connected:boolean) => void} app.onConnection
 * @param {(msg:string, o?:object) => void} app.toast
 */
export function createTablet(app) {
  const sync = new DocSync(randomId(), TABLET_FIELDS);
  let piece = null, ready = false, jump = null, connected = false, lastState = null;
  let late = false, busyAt = Date.now();
  const player = app.synth && new SoundPlayer(app.synth);
  let sounding = false, hushTimer = 0;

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
    // Kurze Aussetzer überbrückt der Vorrat; kommt nichts nach, soll kein Ton hängen bleiben
    clearTimeout(hushTimer);
    if (!on) hushTimer = setTimeout(() => player?.silence(), AHEAD_MS);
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
      player?.resetClock();
      setConnected(m.host);
      app.onShelf(!!m.shelf); app.onAdding(!!m.adding, !!m.keep);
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
    else if (m.t === 'shelf') app.onShelf(m.on);
    else if (m.t === 'pieces') app.onPieces(m.list);
    else if (m.t === 'cover') app.onCover(m.id);
    else if (m.t === 'adding') app.onAdding(m.on, !!m.keep);
    else if (m.t === 'scanned' || m.t === 'bar') app.onScan(m);
    else if (m.t === 'openfail') { app.onOpenFailed(m.id); app.onScan(m); }
    else if (m.t === 'state') { player?.heard(m.at); state(m); }
    else if (m.t === 'notes') { if (sounding) player?.take(m); }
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
    setSounding(!!m.sound);
    if (!ready) return;
    const jumped = jump !== null ? m.jump !== jump : !!m.st;
    jump = m.jump;
    if (m.listening) stayOn();
    const wasLate = late;
    late = false;
    app.onState(m, jumped, wasLate);
  }

  /** Browser geben erst nach einer Berührung der Seite Ton aus, nach jedem Neuladen wieder. */
  async function unlock() {
    if (!sounding || !player) return;
    try { await app.synth.resumeSynth(); } catch (e) { app.toast(tr`Kein Ton: ${said(e)}`, { error: true }); }
  }
  function setSounding(on) {
    if (sounding === on) return;
    sounding = on;
    if (!on) { player?.silence(); return; }
    unlock();
    setTimeout(() => { if (sounding && player && !app.synth.canSound()) app.toast(tr('Einmal auf die Noten tippen, dann kommt der Ton aus diesem Tablet.'), { ms: 8000 }); }, 600);
  }
  const onTouch = () => { if (sounding && player && !app.synth.canSound()) unlock(); };

  function stayOn() { busyAt = Date.now(); keepAwake(true); }
  const onShow = () => { if (document.visibilityState === 'visible') { late = true; stayOn(); } };
  const restTimer = setInterval(() => { if (Date.now() - busyAt > REST_MS) keepAwake(false); }, 60e3);
  document.addEventListener('visibilitychange', onShow);
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, stayOn, { passive: true, capture: true });

  for (const type of ['pointerup', 'click', 'keydown']) document.addEventListener(type, onTouch, { passive: true, capture: true });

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
    /** Ton aus dem Tablet an/aus; es gilt, was der Laptop danach meldet. */
    sound(on) { return connected && link.send({ t: 'sound', on }); },
    /** Hier klickt ein Metronom: Der Laptop soll es beim Zuhören überhören. */
    metro(on) { if (connected) link.send({ t: 'metro', on }, 'metro'); },
    /** play: vorspielen statt zuhören */
    listen(on, play = false) { return connected && link.send({ t: 'listen', on, play }); },
    /** Fotos: openscan, takebar */
    scan(m) { return connected && link.send(m); },
    get pieceId() { return ready ? piece.id : null; },
    list() { return connected && link.send({ t: 'list' }); },
    /** @param {{act?:'play'|'practice', place?:number[]}} [o]  womit es losgeht; place: diese schwere Stelle üben */
    openPiece(id, { act, place } = {}) { return connected && link.send({ t: 'open', id, act, place }); },
    cover(id) { return connected && link.send({ t: 'cover', id }); },
    /** perfIndex gilt nur für denselben Ablauf, daher `skip` (ohne Wiederholungen) dazu */
    jump(perfIndex, skip) { return !!piece && connected && link.send({ t: 'jump', piece: piece.id, perfIndex, skip: !!skip }); },
    /** Hier klingt gleich etwas: Das Mikrofon am Laptop soll es so lange nicht für Klavierspiel halten. */
    hush(ms) { return !!piece && connected && link.send({ t: 'hush', piece: piece.id, ms }); },
    /** Mithören einstellen: { mode } | { range } | { drill } | { recount } | { refuse }, im Kurs { again } | { passed } */
    follow(m) { return !!piece && connected && link.send({ t: 'follow', piece: piece.id, ...m }); },
    /** Dieses Tablet hört selbst zu (oder hört auf damit) und ist an dieser Stelle; -1 = noch nichts gehört */
    ear(m) { if (piece && connected && (ready || !m.on)) link.send({ t: 'ear', piece: piece.id, ...m }, 'ear'); },
    /** Welche Takte hier gerade zu sehen sind; der Laptop sucht dort zuerst. */
    view(range, byHand) { if (piece && connected) link.send({ t: 'view', piece: piece.id, range, byHand }); },
    close() {
      link.close(); clearInterval(restTimer); clearTimeout(hushTimer); player?.silence(); keepAwake(false);
      for (const type of ['pointerup', 'click', 'keydown']) document.removeEventListener(type, onTouch, { capture: true });
      document.removeEventListener('visibilitychange', onShow);
      for (const type of ['pointerdown', 'keydown']) document.removeEventListener(type, stayOn, { capture: true });
    },
    get debug() { return { piece, ready, connected, outbox: sync.outbox.length }; },
  };
}
