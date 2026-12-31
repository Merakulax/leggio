/**
 * Leggio – Laptop-Seite der Tablet-Anzeige: meldet Stück, Position und Annotationen an den Server und
 * nimmt Zuhören an/aus, „Hier bin ich“, Annotationen und Tempo vom Tablet entgegen.
 * Dazu der Reiter „Tablet“ hinter dem Zahnrad mit dem QR-Code.
 */

import { Link, randomId } from './link.js';
import { DocSync, HOST_FIELDS, applyPatch } from './docsync.js';
import { keepAwake } from './awake.js';
import { addressHint, addressLabel, choices, firewallText, knockText, reachText } from './netzhilfe.js';
import { createScans } from './scans.js';
import { onLang, said, tr } from '../i18n.js';

const STATE_MS = 60; // höchstens so oft wird die Position gemeldet

const api = async (path, opts = {}) => {
  const r = await fetch(`/api/tablet${path}`, { ...opts, headers: { 'X-Leggio': '1', ...(opts.headers || {}) } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
};

/**
 * @param {object} app
 * @param {() => {kind:string, title:string, files:object, doc:object, pdf:()=>Promise<Uint8Array>, xmlText:string|null}|null} app.getPiece
 * @param {() => object} app.getState             Position für das Tablet (ohne t/jump)
 * @param {(changed:{items:boolean, fields:string[]}) => void} app.onDocChanged
 * @param {(hash:string, patch:object) => void} app.onOtherDoc  Eintragung zu einem Stück, das hier nicht mehr offen ist
 * @param {(on:boolean, play:boolean) => void} app.onListen  play: vorspielen statt zuhören
 * @param {() => Promise<{key:string, piece:object, name:string, folder:string, kind:string, at:number, ref?:string, done?:string, hard?:object[]}[]>} app.listPieces  für das Regal am Tablet
 * @param {(piece:object, name:string, o:{act?:string, place?:number[]}) => Promise<boolean>} app.openPiece
 * @param {(piece:object) => Promise<Blob|null>} app.cover  Vorschaubild (JPEG)
 * @param {(perfIndex:number, skip:boolean) => void} app.onJump
 * @param {(m:{mode?:string, range?:number[]|null, drill?:number[]|null, recount?:boolean, refuse?:boolean}) => void} app.onFollow  Mithören einstellen
 * @param {(range:number[]|null, byHand:boolean) => void} app.onTabletView  was das Tablet zeigt; null = kein Tablet mehr
 * @param {(m:{on:boolean, perfIndex?:number, skip?:boolean}) => void} app.onEar  ein Tablet hört selbst zu und ist an dieser Stelle
 * @param {(on:boolean) => void} app.onMetro      am Tablet klickt ein Metronom
 * @param {(on:boolean) => void} app.onSound      Ton aus dem Tablet an/aus
 * @param {(n:number) => void} app.onTablets      so viele Tablets sind jetzt verbunden
 * @param {object} app.scans                   Fotos vom Tablet: store, open, notes, putBar, siehe scans.js
 * @param {object} app.settings               tabletShelf: Tablet darf Stücke öffnen, tabletAdd: neue Noten schicken, keepScans: Scans zum Auswerten aufheben
 * @param {() => void} app.saveSettings
 * @param {(msg:string, o?:object) => void} app.toast
 */
export function createHost(app) {
  const { settings } = app;
  const id = randomId();
  const sync = new DocSync(id, HOST_FIELDS);
  const $ = (s) => document.querySelector(s);
  let link = null, status = null, tablets = 0;
  let pieceId = null, published = false, jump = 0;
  let publishing = 0, stateTimer = 0, lastSent = 0;
  const hashOf = new Map(); // Kennung → Datei-Hash der zuletzt gemeldeten Stücke; beim Wechsel ist app.getPiece() dem Tablet voraus
  const scans = createScans({ ...app.scans, keep: () => settings.keepScans !== false, send: (m) => link?.send(m) });
  let seen = null; // was das Tablet zuletzt gezeigt hat; es meldet das nach einer Unterbrechung hier nicht von selbst neu

  /** Kein Tablet mehr da */
  const gone = () => { app.onTabletView(null, false); app.onEar({ on: false }); };

  /** Das offene Stück, falls es das ist, das unter `pid` gemeldet wurde. */
  function pieceOf(pid) {
    const p = pid && pid === pieceId ? app.getPiece() : null;
    return p && p.doc.file.hash === hashOf.get(pid) ? p : null;
  }

  // ---- Verbindung ---------------------------------------------------------

  function connect() {
    if (link) return;
    link = new Link({
      get streamUrl() { return `/api/tablet/stream?host=${id}${published && pieceId ? `&piece=${pieceId}` : ''}`; },
      sendUrl: `/api/tablet/msg?host=${id}`,
      onMessage,
      onDown: () => { if (tablets) gone(); count(0); renderChip(); },
    });
    link.open();
  }

  function disconnect() {
    link?.close(); link = null;
    if (tablets) gone();
    count(0); published = false;
    keepAwake(false, 'tablet');
    renderChip();
  }

  function onMessage(m) {
    if (m.t === 'hello') {
      if (!m.running) { disconnect(); refresh(); return; } // Server neu gestartet: Freigabe ist wieder aus
      tellShelf(); tellAdding();
      setTablets(m.tablets);
      if (published && pieceId && m.piece?.id === pieceId) {
        const p = pieceOf(pieceId);
        if (p) { app.onDocChanged(sync.resync(p.doc, m.piece.doc)); for (const patch of sync.outbox) sendPatch(patch); }
        if (tablets && seen) app.onTabletView(seen, false);
        sendState();
      } else publish();
    } else if (m.t === 'tablets') { setTablets(m.n); sendState(); }
    else if (m.t === 'paired') refresh();
    else if (m.t === 'replaced') { disconnect(); app.toast(tr('Das Tablet wird jetzt von einem anderen Leggio-Fenster versorgt.'), { ms: 5000 }); }
    else if (m.t === 'listen') app.onListen(m.on, m.play);
    else if (scans.on(m)) return;
    else if (m.t === 'list') sendPieces();
    else if (m.t === 'open') openPiece(m);
    else if (m.t === 'cover') cover(m.id);
    else if (m.t === 'sound') app.onSound(m.on);
    else if (m.t === 'metro') app.onMetro(m.on);
    else if (m.t === 'jump') { if (pieceOf(m.piece)) app.onJump(m.perfIndex, m.skip); }
    else if (m.t === 'hush') { if (pieceOf(m.piece)) app.onHush(m.ms); }
    else if (m.t === 'follow') { if (pieceOf(m.piece)) app.onFollow(m); }
    else if (m.t === 'view') { if (pieceOf(m.piece)) app.onTabletView(seen = m.range, m.byHand); }
    else if (m.t === 'ear') { if (published && pieceOf(m.piece)) app.onEar(m); }
    else if (m.t === 'doc') {
      const p = pieceOf(m.piece);
      if (!p) { lateDoc(m); return; }
      const ch = sync.remote(p.doc, m.patch);
      if (ch.items || ch.fields.length) app.onDocChanged(ch);
    }
  }

  /** Vom Tablet für ein Stück, das hier schon gewechselt hat. Der Server hat es bestätigt, das Tablet schickt es nicht noch einmal. */
  function lateDoc(m) {
    const hash = hashOf.get(m.piece);
    if (!hash || m.patch.from === id) return; // eigenes Echo: längst gespeichert
    const p = app.getPiece();
    if (p?.doc.file.hash !== hash) { app.onOtherDoc(hash, m.patch); return; }
    const ch = applyPatch(p.doc, m.patch); // dieselbe Datei, nur neu gemeldet
    if (ch.items || ch.fields.length) { app.onDocChanged(ch); docChanged(); }
  }

  // ---- Regal am Tablet: nur wenn der Schalter an ist, und nie mehr als Titel und Mappe ----

  const mayOpen = () => settings.tabletShelf === true;
  const tellShelf = () => link?.send({ t: 'shelf', on: mayOpen() });
  const tellAdding = () => link?.send({ t: 'adding', on: settings.tabletAdd !== false, keep: settings.keepScans !== false });
  const idOf = new Map(), offered = new Map(); // Stück → Kennung, nur für dieses Fenster; Kennung → { piece, name }
  let opening = false;

  async function sendPieces() {
    if (!mayOpen()) return;
    const all = await app.listPieces();
    offered.clear();
    const last = all.filter((p) => p.at).sort((a, b) => b.at - a.at).slice(0, 5);
    const list = all.map((p) => {
      if (!idOf.has(p.key)) idOf.set(p.key, randomId());
      const id = idOf.get(p.key);
      offered.set(id, { piece: p.piece, name: p.name });
      return { id, name: p.name, folder: p.folder, kind: p.kind, last: last.indexOf(p) + 1, at: p.at, ref: p.ref, done: p.done, hard: p.hard };
    });
    if (mayOpen()) link?.send({ t: 'pieces', list });
  }

  // Vorschaubilder: eines nach dem anderen, damit das Mithören flüssig bleibt
  const covers = [];
  let drawing = false;
  async function cover(id) {
    covers.push(id);
    if (drawing) return;
    drawing = true;
    for (let next; (next = covers.shift());) {
      const p = offered.get(next);
      if (!p || !mayOpen()) continue;
      try {
        const jpeg = await app.cover(p.piece);
        if (jpeg) await api(`/cover?id=${next}`, { method: 'POST', body: jpeg });
      } catch (e) { console.warn('Vorschau fürs Tablet:', e.message); }
    }
    drawing = false;
  }

  async function openPiece({ id, act, place }) {
    const p = offered.get(id);
    if (!p || !mayOpen() || opening) return;
    opening = true;
    const ok = await app.openPiece(p.piece, p.name, { act, place }).catch(() => false);
    opening = false;
    if (!ok) link?.send({ t: 'openfail', id });
  }

  function count(n) {
    if (n === tablets) return;
    tablets = n;
    app.onTablets(n);
  }

  function setTablets(n) {
    if (n > tablets) app.toast(tr('Tablet verbunden.'), { ms: 2500 });
    if (tablets && !n) gone();
    count(n || 0);
    if (!tablets) seen = null;
    keepAwake(tablets > 0, 'tablet'); // sonst geht der Laptop mitten im Stück schlafen
    renderChip(); renderPanel(); watch();
  }

  // ---- Stück, Position, Annotationen --------------------------------------

  /** Stück (neu) anmelden: nach dem Laden, nach dem Schließen, nach Neustart des Servers. */
  async function publish() {
    if (!link) return;
    const run = ++publishing;
    published = false;
    const p = app.getPiece();
    try {
      if (!p) { pieceId = null; published = link.send({ t: 'piece', piece: null }); return; }
      const newId = randomId();
      const put = (part, body) => api(`/file?piece=${newId}&part=${part}`, { method: 'POST', body });
      if (p.kind === 'pdf') await put('pdf', await p.pdf());
      if (p.xmlText) await put('xml', new TextEncoder().encode(p.xmlText));
      if (run !== publishing || !link) return; // inzwischen anderes Stück
      pieceId = newId; seen = null;
      hashOf.set(newId, p.doc.file.hash);
      if (hashOf.size > 8) hashOf.delete(hashOf.keys().next().value);
      sync.reset(p.doc);
      published = link.send({ t: 'piece', piece: { id: newId, kind: p.kind, title: p.title, files: p.files, doc: p.doc }, state: stateMsg() });
    } catch (e) {
      if (run === publishing) app.toast(tr`Tablet: Stück konnte nicht übertragen werden (${said(e)}).`, { error: true });
    }
  }

  const stateMsg = () => ({ t: 'state', piece: pieceId, jump, at: performance.now(), ...app.getState() });

  function sendState() {
    clearTimeout(stateTimer); stateTimer = 0;
    if (!link || !published || !tablets) return;
    lastSent = performance.now();
    link.send(stateMsg(), 'state');
  }

  /** Position hat sich geändert (kommt beim Zuhören etwa 20-mal je Sekunde). */
  function positionChanged() {
    if (!tablets || stateTimer) return;
    const wait = STATE_MS - (performance.now() - lastSent);
    if (wait <= 0) sendState(); else stateTimer = setTimeout(sendState, wait);
  }

  function sendPatch(patch) { link?.send({ t: 'doc', piece: pieceId, patch }); }

  /** Annotationen, Tempo, Layout oder Seitenzuordnung geändert. */
  function docChanged() {
    const p = published && pieceOf(pieceId); // beim Wechsel meldet publish() gleich den ganzen Stand
    if (!p) return;
    const patch = sync.local(p.doc);
    if (patch) sendPatch(patch);
  }

  // ---- Panel ---------------------------------------------------------------

  let qrMod = null;
  async function drawQr(url) {
    const box = $('#tabQr');
    if (box.dataset.url === url) return;
    box.dataset.url = url;
    box.textContent = '';
    qrMod ||= await import('../../vendor/qrcode/qrcode.mjs');
    if (box.dataset.url !== url) return;
    const qr = qrMod.qrcode(0, 'M');
    qr.addData(url); qr.make();
    const n = qr.getModuleCount(), q = 4; // 4 Module Ruhezone, sonst lesen manche Kameras den Code nicht
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${n + 2 * q} ${n + 2 * q}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.append(path); box.append(svg);
  }

  /** Steht der Abschnitt gerade auf dem Bildschirm? */
  const panelShown = () => $('#tabletPanel').getClientRects().length > 0;

  function renderPanel() {
    if (!panelShown()) return;
    const on = !!status?.running;
    $('#tabOff').hidden = on; $('#tabOn').hidden = !on;
    $('#tabUnpair').hidden = !status?.paired;
    if (!on) { $('#netHelp').hidden = true; return; }
    const n = tablets;
    $('#tabCount').textContent = n ? (n === 1 ? tr('Ein Tablet ist verbunden.') : tr`${n} Tablets sind verbunden.`) : tr('Noch kein Tablet verbunden.');
    $('#tabCount').classList.toggle('ok', n > 0);
    const all = choices(status.urls), urls = all.shown;
    const sel = $('#tabAddr');
    // Selbst gewählt bleibt gewählt; sonst gilt die erste, auch wenn erst später ein Hotspot dazukommt
    const news = urls[0]?.kind === 'hotspot' && !sel.dataset.labels?.includes(urls[0].url); // gerade eingeschaltet, also fürs Tablet
    if (news || !urls.some((u) => u.url === picked)) { if (picked) reached = null; picked = ''; }
    const at = urls.find((u) => u.url === picked) || urls[0];
    const cur = at?.url || '';
    const labels = JSON.stringify(urls.map((u) => [u.url, addressLabel(u)]));
    if (sel.dataset.labels !== labels) { // sonst klappt die offene Liste bei jeder Abfrage zu
      sel.dataset.labels = labels;
      sel.replaceChildren(...urls.map((u) => new Option(addressLabel(u), u.url)));
    }
    sel.value = cur;
    $('#tabAddrRow').hidden = urls.length < 2;
    $('#tabNoNet').hidden = urls.length > 0;
    renderHelp(all, at);
    const pair = status.pairing;
    $('#tabPair').hidden = !cur || !pair;
    if (cur && pair) {
      $('#tabUrl').textContent = cur.replace(/^http:\/\/|\/$/g, '');
      $('#tabCode').textContent = `${pair.code.slice(0, 3)} ${pair.code.slice(3)}`;
      drawQr(cur + pair.path);
    }
  }

  let picked = '';     // von Hand gewählte Adresse
  let reached = null;  // Ergebnis der letzten Prüfung: { ip, via, answers } | { error } | { busy }

  function renderHelp(all, at) {
    const show = (el, text) => { el.textContent = text; el.hidden = !text; };
    const wall = at && !tablets ? firewallText(at, status.exe) : null;
    show($('#tabAddrHint'), addressHint(all));
    show($('#netFirewall'), wall?.bad ? wall.text : '');
    show($('#netOk'), wall && !wall.bad ? wall.text : '');
    show($('#netKnock'), tablets ? '' : knockText(status));
    $('#netHelp').hidden = !at || tablets > 0;
    $('#netGo').disabled = !!reached?.busy;
    show($('#netReach'), !reached || !at ? '' : reached.busy ? tr('Wird geprüft …') : reached.error ? said(reached.error) : reachText(reached, at));
    show($('#netHidden'), all.hidden.length ? tr`Nicht angeboten, weil sie zu virtuellen Adaptern gehören: ${all.hidden.map((u) => `${u.address} (${u.name})`).join(', ')}` : '');
  }

  async function checkReach(ip) {
    reached = { busy: true }; renderPanel();
    try {
      [reached] = await Promise.all([api(`/reach?ip=${encodeURIComponent(ip)}`), api('/check', { method: 'POST' }).then((s) => { status = s; })]);
      // Liegt das Tablet im Netz einer anderen Adresse, gleich deren QR-Code zeigen
      const fit = choices(status.urls).shown.find((u) => u.address === reached.via);
      if (fit) picked = fit.url;
    } catch (e) { reached = { error: e }; }
    renderPanel();
  }

  function renderChip() {
    const c = $('#tabletChip');
    c.hidden = !link;
    c.dataset.on = String(tablets > 0);
    c.title = tablets ? tr('Tablet verbunden') : tr('Tablet-Freigabe an, kein Tablet verbunden');
  }

  async function refresh() {
    try { status = await api(''); } catch { status = null; }
    renderPanel();
  }

  /** Der angezeigte Code läuft ab; solange das Panel offen ist, rechtzeitig einen neuen holen. */
  let watchTimer = 0, sharing = false;
  /** Solange das Panel offen und noch kein Tablet da ist: Netzwechsel, Hotspot und Anklopfen mitbekommen. */
  function watch() {
    clearTimeout(watchTimer);
    if (!panelShown() || !status?.running || tablets) return;
    watchTimer = setTimeout(async () => { if (panelShown()) await refresh(); watch(); }, 2500);
  }

  let renewTimer = 0;
  function renew() {
    clearTimeout(renewTimer);
    if (!panelShown() || !status?.running) return;
    const left = status.pairing ? status.pairing.until - Date.now() - 20e3 : 0;
    renewTimer = setTimeout(async () => {
      if (!panelShown()) return;
      try { status = await api('/pair', { method: 'POST' }); renderPanel(); renew(); } catch { refresh(); }
    }, Math.max(0, left));
  }

  async function act(path) {
    try {
      status = await api(path, { method: 'POST' });
      if (status.running) connect(); else disconnect();
    } catch (e) { app.toast(said(e), { error: true, ms: 6000 }); }
    renderPanel(); renew(); watch();
  }

  onLang(() => { renderPanel(); renderChip(); });
  $('#chkTabletShelf').checked = mayOpen();
  $('#chkTabletShelf').onchange = (e) => { settings.tabletShelf = e.target.checked; app.saveSettings(); e.target.blur(); tellShelf(); };
  $('#chkTabletAdd').checked = settings.tabletAdd !== false;
  $('#chkTabletAdd').onchange = (e) => { settings.tabletAdd = e.target.checked; app.saveSettings(); e.target.blur(); tellAdding(); };
  $('#chkKeepScans').checked = settings.keepScans !== false;
  $('#chkKeepScans').onchange = (e) => { settings.keepScans = e.target.checked; app.saveSettings(); e.target.blur(); tellAdding(); };
  $('#tabStart').onclick = () => act('/start');
  $('#tabStop').onclick = () => act('/stop');
  $('#tabUnpair').onclick = () => { if (confirm(tr('Alle gekoppelten Tablets vergessen? Sie müssen danach neu gekoppelt werden.'))) act('/unpair'); };
  $('#tabAddr').onchange = (e) => { picked = e.target.value; e.target.blur(); renderPanel(); };
  $('#netForm').onsubmit = (e) => { e.preventDefault(); const ip = $('#netIp').value.trim(); if (ip) checkReach(ip); };

  // Nach dem Neuladen der Seite: läuft die Freigabe noch und versorgt sie kein anderes Fenster?
  // (Zweimal fragen: die Verbindung der alten Seite kann noch einen Moment als offen gelten.)
  async function resume(again) {
    try { status = await api(''); } catch { return; } // Python-Notbehelf ohne API: Menüpunkt bleibt verborgen
    document.body.classList.add('has-tablet');
    if (link || !status.running) return;
    if (!status.host) connect();
    else if (again) setTimeout(() => resume(false), 1500);
  }
  resume(true);

  return {
    publish() { if (link) publish(); else if (status?.running) connect(); },
    positionChanged,
    stateChanged: sendState,
    jumped() { jump++; sendState(); },
    docChanged,
    get tablets() { return tablets; },
    /** Wartet am Tablet jemand auf ein eben fotografiertes Stück? */
    get awaited() { return scans.waiting; },
    /** Töne für den Klang am Tablet, siehe sound.js */
    notes(m) { if (tablets) link?.send(m); },
    note(text, error = false) { if (tablets) link?.send({ t: 'note', text, error }); },
    /** „Tablet verbinden“ gedrückt: Der Reiter, der gleich aufgeht, startet die Freigabe und zeigt den QR-Code sofort. Sonst startet sie nichts von selbst. */
    share() { sharing = true; },
    /** Koppeln nur anbieten, solange das Panel wirklich zu sehen ist: jeder Code öffnet das Heimnetz für fünf Minuten. */
    async openPanel() {
      const start = sharing;
      sharing = false;
      if (!panelShown()) return;
      await refresh();
      if (!panelShown()) return;
      if (status && !status.running && start) await act('/start');
      else if (status?.running && !status.pairing) await act('/pair'); else { renderPanel(); renew(); watch(); }
    },
    get debug() { return { id, pieceId, published, tablets, outbox: sync.outbox.length }; },
  };
}
