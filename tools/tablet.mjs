/**
 * Leggio – Noten aufs Tablet: zweiter, eigener Server im Heimnetz.
 *
 * Der Hauptserver (serve.mjs) bleibt unverändert nur über localhost erreichbar; dort liegen API-Schlüssel,
 * Audiveris, Noten-Ordner. Fürs Tablet lauscht – erst nach Knopfdruck auf dem Laptop – ein getrennter Port,
 * der nur das kann, was das Notenpult braucht:
 *
 *   ohne Kopplung   GET  /            Seite mit Code-Eingabe
 *                   GET  /k/<token>   Link aus dem QR-Code → koppeln
 *                   POST /pair        sechsstelliger Code → koppeln
 *   mit Kopplung    GET  /            index.html als Tablet-Ansicht; dazu ihre Stylesheets, src/, vendor/, icons/
 *                   GET  /tablet/stream                  Position, Annotationen … (eine JSON-Zeile je Nachricht)
 *                   GET  /tablet/file/<stück>/<pdf|xml>  das gerade geöffnete Stück, sonst keines
 *                   GET  /tablet/cover/<kennung>         Vorschaubild zu einem Titel aus der Liste, wenn das Regal erlaubt ist
 *                   POST /tablet/msg                     Vorspielen, Zuhören, „Hier bin ich“, Annotationen, Tempo;
 *                                                        Titel ansehen und Stück öffnen, wenn es am Laptop erlaubt ist
 *                   POST /tablet/photo?id=&n=            fotografierte Seite (JPEG) oder PDF, wenn es am Laptop erlaubt ist
 *                   POST /tablet/trace?id=&n=            Originalfoto, ohne n das Protokoll dazu (JSON), wenn Test-Scans aufgehoben werden
 *                   POST /tablet/scan                    Fotos vollständig: { id, n, name } neues Stück, { id, n:1, piece, mi } ein Takt
 *
 * Auf der Laptop-Seite (nur localhost, geprüft in serve.mjs/api.mjs) unter /api/tablet…: siehe handleLocal.
 *
 * Schutz: nur private Absenderadressen; Host muss eine eigene IP-Adresse sein (DNS-Rebinding); Kopplung per
 * Einmal-Code bzw. -Link, zehn Minuten gültig, höchstens zehn Fehlversuche; danach Cookie (HttpOnly,
 * SameSite=Strict), hier nur als Hash gespeichert. Die Übertragung selbst ist unverschlüsselt (http).
 * Fotos liegen nur im Speicher, bis das Leggio-Fenster am Laptop sie abholt. Den Namen der Datei bestimmt der Laptop, und
 * er überschreibt nichts.
 */

import http from 'node:http';
import dgram from 'node:dgram';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { readFile, rename, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { marked } from '../src/i18n.js';
import { EN } from '../src/i18n.en.js';
import { firewallVerdict, isPrivateAddress, lanAddresses, netOf, deviceAnswers, readWindows, sameNet } from './netz.mjs';
import { jpegSize } from '../src/scan/imagepdf.js';
import { loadConfig } from './config.mjs';
import { defaultLibraryDir } from './library.mjs';
import { createScanLog, LOG_BYTES, PHOTO_BYTES, PHOTOS, photoKind } from './scanlog.mjs';
import { applyPatch, cleanPatch, HOST_FIELDS, TABLET_FIELDS } from '../src/remote/docsync.js';

const COOKIE = 'leggio_tablet';
const PAIR_MS = 10 * 60e3;
const PAIR_TRIES = 10;
const PAIRED_MS = 180 * 86400e3; // so lange gilt eine Kopplung
const MAX_DEVICES = 20;
const LIST_MS = 1000, OPEN_MS = 2000; // so oft darf ein Tablet höchstens nach Titeln fragen und ein Stück öffnen
const MAX_PIECES = 5000;
const COVER_MAX = 1e6, COVERS = 400; // Vorschaubilder: Größe, so viele bleiben im Speicher
const PING_MS = 5000;
const MAX_BUFFER = 8e6;        // so viel darf sich für ein eingeschlafenes Tablet höchstens stauen
const STYLES = ['/styles.css', '/griffkarte.css', '/fallend.css']; // was index.html lädt; akkorde.css und werkstatt.css gehören zu Seiten, die es nur am Laptop gibt
// Fotos vom Tablet: je Seite, Seiten je Stück, alles zusammen, so viele Sendungen nebeneinander, so lange aufgehoben
const PHOTO_MAX = 15e6, PDF_MAX = 80e6, PHOTO_PAGES = 60, PHOTO_ALL = 300e6, SCANS = 6, SCAN_MS = 20 * 60e3;
const PARTS = { pdf: 'application/pdf', xml: 'application/xml; charset=utf-8' };

const sha = (s) => createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(sha(String(a))), y = Buffer.from(sha(String(b))); return timingSafeEqual(x, y); };

/** Welche eigene Adresse führt ins Netz? connect() auf UDP verschickt nichts, fragt nur die Routen ab. */
function outboundAddress() {
  return new Promise((res) => {
    const s = dgram.createSocket('udp4');
    const done = (v) => { try { s.close(); } catch { /* schon zu */ } res(v); };
    s.once('error', () => done(null));
    try { s.connect(53, '192.0.2.1', () => { try { done(s.address().address); } catch { done(null); } }); } catch { done(null); }
  });
}

/**
 * @param {{root:string, cfgDir:string, port:number, serveStatic:Function, readBody:Function, addresses?:Function, windows?:Function}} o
 *   port: Wunschport im Heimnetz (belegt → die nächsten werden probiert); addresses, windows: für Tests
 */
export function createTabletShare({ root, cfgDir, port, serveStatic, readBody, addresses = null, windows = readWindows }) {
  const deviceFile = join(cfgDir, 'tablets.json');
  let server = null, lanPort = 0, starting = null, preferred = null;
  let devices = [];                 // [{ hash, added }]
  let pairing = null;               // { code, token, until, tries }
  let piece = null;                 // { id, meta, doc, files: {pdf?,xml?} }
  let staged = null;                // Dateien, deren Stück noch angemeldet wird: { id, files }
  let lastState = null;
  let shelf = null;                 // null = Tablet darf keine Stücke öffnen, sonst { list, ids, listed, opened, covers: Map<id, JPEG> }
  let adding = false;               // darf das Tablet Fotos schicken?
  let keeping = false;              // Scans zum Auswerten aufheben?
  const traces = new Map();         // Kennung → Gerät, das sie zuerst benutzt hat
  const log = createScanLog(async () => (await loadConfig(cfgDir)).libraryDir || defaultLibraryDir());
  const scans = new Map();          // Kennung vom Tablet → { device, pages: Map<n, bytes>, at, sent, ready }
  let host = null;                  // { id, res, piece }
  const tablets = new Set();        // { res, device }
  let pinger = 0, openedScan = 0;
  let win = null, checking = null;  // was Windows über Netze und Firewall sagt, siehe netz.mjs
  let knock = null;                 // { from, to }: zuletzt angekommenes Gerät, ob gekoppelt oder nicht

  const ready = readFile(deviceFile, 'utf8').then((t) => {
    const v = JSON.parse(t);
    if (Array.isArray(v)) devices = v.filter((d) => d && /^[0-9a-f]{64}$/.test(d.hash) && Date.now() - d.added < PAIRED_MS).slice(-MAX_DEVICES);
  }).catch(() => {});

  async function saveDevices() {
    await mkdir(cfgDir, { recursive: true, mode: 0o700 });
    await writeFile(deviceFile + '.tmp', JSON.stringify(devices), { mode: 0o600 });
    await rename(deviceFile + '.tmp', deviceFile);
  }

  const myAddresses = () => (addresses ? addresses() : lanAddresses(networkInterfaces(), preferred, win?.adapters));

  // ---------------------------------------------------------------- Nachrichten

  const line = (m) => JSON.stringify(m) + '\n';
  function write(res, text) {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > MAX_BUFFER) { res.destroy(); return; }
    res.write(text);
  }
  const toTablets = (m) => { const l = line(m); for (const t of tablets) write(t.res, l); };
  const toHost = (m) => { if (host) write(host.res, line(m)); };
  const snapshot = () => ({ t: 'hello', host: !!host, piece: piece ? { id: piece.id, ...piece.meta, doc: piece.doc } : null, state: lastState, shelf: !!shelf, adding, keep: keeping });
  const tellCount = () => toHost({ t: 'tablets', n: tablets.size });

  function ping() {
    if (!host && !tablets.size) { clearInterval(pinger); pinger = 0; return; }
    toHost({ t: 'ping' }); toTablets({ t: 'ping' });
  }

  function openStream(res) {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.socket?.setNoDelay(true);
    res.on('error', () => {});
    if (!pinger) { pinger = setInterval(ping, PING_MS); pinger.unref?.(); }
  }

  function allowShelf(on) {
    if (on === !!shelf) return;
    shelf = on ? { list: null, ids: new Set(), listed: 0, opened: 0, covers: new Map() } : null;
    toTablets({ t: 'shelf', on });
  }
  /** Kurs, freie Stücke und schwere Stellen: ref = Name des Schritts oder Stücks in Leggio, done = Stand */
  function learned(p) {
    const out = {}, count = (v) => Math.max(0, Math.min(999, Number(v) || 0)), short = (v) => String(v ?? '').slice(0, 12);
    if (/^[\w-]{1,60}$/.test(p?.ref || '')) out.ref = p.ref;
    if (['done', 'smooth'].includes(p?.done)) out.done = p.done;
    const hard = (Array.isArray(p?.hard) ? p.hard : []).slice(0, 5).filter((h) => cleanRange([h?.from, h?.to]));
    if (hard.length) out.hard = hard.map((h) => ({ from: h.from, to: h.to, a: short(h.a), b: short(h.b), broke: count(h.broke), slow: count(h.slow), wrong: count(h.wrong) }));
    return out;
  }
  /** Titel fürs Tablet. Nur diese Felder gehen hinaus, keine Pfade, keine Hashes. */
  function offer(list) {
    if (!shelf || !Array.isArray(list)) return;
    const text = (v) => String(v ?? '').slice(0, 300);
    shelf.list = list.slice(0, MAX_PIECES).map((p) => ({ id: text(p?.id), name: text(p?.name), folder: text(p?.folder), kind: text(p?.kind), last: Number(p?.last) || 0, at: Number(p?.at) || 0, ...learned(p) }));
    shelf.ids = new Set(shelf.list.map((p) => p.id));
    toTablets({ t: 'pieces', list: shelf.list });
  }

  // ---- Fotos vom Tablet ----

  function allowAdding(on, keep = false) {
    if (on === adding && keep === keeping) return;
    adding = on; keeping = on && keep;
    toTablets({ t: 'adding', on, keep: keeping });
  }
  /** Am Laptop ist jetzt ein anderes Fenster zuständig: Was das vorige nicht zu Ende gebracht hat, bekommt dieses. */
  function handOver() {
    for (const [id, s] of scans) if (s.scan && (s.piece || s.pages.size)) toHost({ ...s.scan, ...(s.piece ? { piece: s.piece, over: s.over } : {}) });
  }
  /** Für die Auswertung mitschreiben. Das darf einen Scan nie aufhalten. */
  const jot = (id, file, bytes) => { if (keeping) log.save(id, file, bytes).catch((e) => console.warn('Test-Scan:', e.message)); };
  async function takeTrace(req, q, device) {
    const id = String(q.get('id') || ''), n = q.get('n');
    if (!keeping) throw httpError(403, 'Verboten');
    if (!/^[\w-]{8,40}$/.test(id)) throw httpError(400, 'Kennung fehlt');
    const mine = scans.get(id)?.device ?? traces.get(id);
    if (mine && mine !== device) throw httpError(403, 'Verboten');
    traces.set(id, device);
    if (n === null) {
      const o = await readObj(req, LOG_BYTES);
      await log.save(id, 'tablet.json', JSON.stringify(o, null, 1));
      return;
    }
    if (!/^\d+$/.test(n) || Number(n) >= PHOTOS) throw httpError(400, 'Seite fehlt');
    const bytes = await readBody(req, PHOTO_BYTES), kind = photoKind(bytes);
    if (!kind) throw httpError(415, marked('Das ist weder ein Foto noch eine PDF.'));
    if (!await log.save(id, `foto-${Number(n) + 1}.${kind}`, bytes)) throw httpError(507, 'Kein Platz für Test-Scans');
  }
  /** Vergessen, was zu lange liegt; die Kennung bleibt noch für „Öffnen“. */
  function tidyScans() {
    for (const [id, s] of scans) if (Date.now() - s.at > SCAN_MS) { if (s.ready) s.pages.clear(); else scans.delete(id); }
  }
  const scanBytes = () => [...scans.values()].reduce((sum, s) => sum + [...s.pages.values()].reduce((a, b) => a + b.length, 0), 0);
  function scanOf(id, device) {
    if (!adding) throw httpError(403, marked('Das Hinzufügen vom Tablet ist am Laptop ausgeschaltet.'));
    if (!host) throw httpError(409, marked('Leggio ist am Laptop gerade nicht offen.'));
    if (!/^[\w-]{8,40}$/.test(id)) throw httpError(400, 'Kennung fehlt');
    const s = scans.get(id);
    if (s && s.device !== device) throw httpError(403, 'Verboten');
    return s;
  }
  async function takePhoto(req, q, device) {
    tidyScans();
    const id = String(q.get('id') || ''), n = Number(q.get('n'));
    let s = scanOf(id, device);
    if (!/^\d+$/.test(q.get('n') || '') || n >= PHOTO_PAGES) throw httpError(400, 'Seite fehlt');
    if (s?.sent) throw httpError(409, 'Schon abgeschickt');
    if (Number(req.headers['content-length']) > PDF_MAX) throw httpError(413, marked('Die Datei ist zu groß.'));
    const bytes = await readBody(req, PDF_MAX), pdf = n === 0 && bytes.subarray(0, 5).toString('latin1') === '%PDF-';
    if (!pdf && !jpegSize(bytes)) throw httpError(415, marked('Das ist weder ein Foto noch eine PDF.'));
    if (!pdf && bytes.length > PHOTO_MAX) throw httpError(413, marked('Die Datei ist zu groß.'));
    s = scanOf(id, device); // während des Hochladens kann der Schalter ausgegangen sein
    if (!s) {
      const mine = [...scans].filter(([, x]) => !x.sent);
      if (mine.length >= SCANS) scans.delete(mine[0][0]); // abgebrochene Sendung
      scans.set(id, (s = { device, pages: new Map(), at: 0, sent: false, ready: false }));
    }
    if (scanBytes() + bytes.length > PHOTO_ALL) throw httpError(507, marked('Zu viele Fotos auf einmal. Schick das Stück in Teilen.'));
    s.at = Date.now(); s.pages.set(n, bytes);
    const of = Number(q.get('of'));
    if (Number.isInteger(of) && of >= s.pages.size && of <= PHOTO_PAGES) toHost({ t: 'coming', n: s.pages.size, of });
  }
  function sendScan(m, device) {
    const s = scanOf(String(m.id || ''), device), n = m.n;
    if (!s || !Number.isInteger(n) || n < 1 || s.pages.size !== n || ![...Array(n).keys()].every((i) => s.pages.has(i))) throw httpError(409, marked('Es fehlen Seiten. Bitte noch einmal schicken.'));
    const kind = s.pages.get(0).subarray(0, 4).toString('latin1') === '%PDF' ? 'pdf' : 'jpg';
    if (kind === 'pdf' && n > 1) throw httpError(400, 'Eine PDF kommt allein');
    if (s.sent) return; // die Antwort ging verloren, das Tablet fragt noch einmal
    if (m.mi !== undefined) {
      if (n !== 1 || kind !== 'jpg' || !piece || m.piece !== piece.id || !Number.isInteger(m.mi) || m.mi < 0) throw httpError(409, marked('Dieses Stück ist am Laptop nicht mehr offen.'));
      toHost({ t: 'barscan', id: m.id, piece: piece.id, mi: m.mi });
    } else { s.scan = { t: 'scan', id: m.id, n, kind, name: String(m.name || '').slice(0, 120) }; toHost(s.scan); }
    s.sent = true; s.at = Date.now();
    for (const [i, bytes] of s.pages) jot(m.id, kind === 'pdf' ? 'datei.pdf' : `gerade-${i + 1}.jpg`, bytes);
  }

  function applyDoc(msg, fields) {
    const patch = cleanPatch(msg.patch, fields);
    if (!patch || !piece || msg.piece !== piece.id) return null;
    applyPatch(piece.doc, patch);
    return { t: 'doc', piece: piece.id, patch };
  }

  // ---------------------------------------------------------------- Laptop-Seite (localhost)

  function openPairing() {
    pairing = { code: String(randomInt(0, 1e6)).padStart(6, '0'), token: randomBytes(16).toString('base64url'), until: Date.now() + PAIR_MS, tries: 0 };
  }
  const pairingOpen = () => !!pairing && Date.now() < pairing.until && pairing.tries < PAIR_TRIES;

  function status() {
    const on = !!server;
    const mine = on ? myAddresses() : [];
    return {
      running: on, port: lanPort, tablets: tablets.size, paired: devices.length, host: host?.id || null,
      urls: mine.map((a) => ({ url: `http://${a.address}:${lanPort}/`, address: a.address, name: a.name, kind: a.kind || 'kabel', ...windowsSays(a) })),
      // Nach einem Netzwechsel sagt ein alter Besuch nichts mehr
      knock: knock && mine.some((a) => a.address === knock.to) ? knock.from : null,
      checking: !!checking, exe: process.execPath,
      pairing: on && pairingOpen() ? { code: pairing.code, path: `k/${pairing.token}`, until: pairing.until } : null,
    };
  }

  function windowsSays({ name }) {
    if (!win) return { net: '', profile: null, firewall: null };
    const { net, profile } = netOf(win, name);
    return { net, profile, firewall: firewallVerdict(win, { exe: process.execPath, port: lanPort, profile }) };
  }

  /** Netz und Firewall neu ansehen; dauert unter Windows ein, zwei Sekunden, deshalb nebenher. */
  let checkedFor = '';
  const netsNow = () => myAddresses().map((a) => a.address).sort().join();
  function check() {
    checkedFor = netsNow();
    checking ||= (async () => { win = await windows(); })().catch(() => { win = null; }).finally(() => { checking = null; });
    return checking;
  }

  /** Kommt der Laptop an das Tablet heran? `via`: eigene Adresse im selben Netz, null = anderes Netz */
  async function reach(ip) {
    const own = myAddresses();
    const answers = await deviceAnswers(ip);
    return { ip, via: own.find((a) => sameNet(ip, a.address, a.netmask))?.address || null, answers };
  }

  function onKnock(socket) {
    const plain = (a) => String(a || '').replace(/^::ffff:/i, '');
    const from = plain(socket.remoteAddress), to = plain(socket.localAddress);
    if (isPrivateAddress(from) && !myAddresses().some((a) => a.address === from)) knock = { from, to };
  }

  async function start() {
    if (server) return;
    if (starting) return starting;
    starting = (async () => {
      await ready;
      preferred = await outboundAddress();
      for (let p = port; ; p++) {
        const s = http.createServer(handleLan);
        try {
          await new Promise((ok, bad) => { s.once('error', bad); s.listen(p, '0.0.0.0', () => { s.off('error', bad); ok(); }); });
          s.on('error', (e) => console.error('Tablet-Server:', e.message));
          s.on('connection', onKnock);
          server = s; lanPort = s.address().port; knock = null;
          return;
        } catch (e) {
          if (e.code !== 'EADDRINUSE' || p >= port + 9) throw httpError(500, `Freigabe im Heimnetz nicht möglich: ${e.message}`);
        }
      }
    })().finally(() => { starting = null; });
    return starting;
  }

  async function stop() {
    shelf = null; adding = false; keeping = false; scans.clear(); traces.clear();
    pairing = null; piece = null; staged = null; lastState = null; // Noten nicht länger im Speicher halten
    clearInterval(pinger); pinger = 0;
    host?.res.end(); // auch ein anderes Leggio-Fenster soll merken, dass die Freigabe aus ist
    const s = server;
    server = null; lanPort = 0;
    if (!s) return;
    for (const t of tablets) t.res.end();
    await new Promise((r) => { s.close(() => r()); s.closeAllConnections(); });
  }

  /**
   * GET  /api/tablet                       Zustand (Adressen, Code, Zahl der Tablets)
   * POST /api/tablet/start|pair|stop|unpair Freigabe an / neuer Code / aus / alle Kopplungen vergessen
   * POST /api/tablet/check                 Netz und Firewall neu prüfen
   * GET  /api/tablet/reach?ip=             Erreicht der Laptop dieses Gerät?
   * GET  /api/tablet/stream?host=<id>      Nachrichten der Tablets an dieses Leggio-Fenster
   * POST /api/tablet/file?piece=&part=     Datei des Stücks hinterlegen (Rohbytes)
   * GET  /api/tablet/photo?id=&n=          Foto vom Tablet abholen (Rohbytes)
   * POST /api/tablet/trace?id=&file=       etwas zu einem Test-Scan ablegen (tools/scanlog.mjs)
   * POST /api/tablet/msg?host=<id>         { t:'piece'|'state'|'doc'|'note'|'notes'|'shelf'|'pieces'|'openfail'|'adding'|'scanned'|'bar', … } an die Tablets
   */
  async function handleLocal(req, res, url, sendJson) {
    await ready;
    const act = url.pathname.slice('/api/tablet'.length);
    const q = url.searchParams;
    if (req.method === 'GET' && act === '') {
      if (server) { // der Laptop kann inzwischen in einem anderen WLAN sein
        preferred = await outboundAddress();
        if (netsNow() !== checkedFor) check();
      }
      return sendJson(res, 200, status());
    }
    if (req.method === 'GET' && act === '/reach') {
      const ip = String(q.get('ip') || '').trim();
      if (!isPrivateAddress(ip) || /^127\.|:/.test(ip)) throw httpError(400, 'Das ist keine Adresse aus einem Heimnetz. Sie sieht etwa so aus: 192.168.178.40');
      if (myAddresses().some((a) => a.address === ip)) throw httpError(400, 'Das ist die Adresse des Laptops, gebraucht wird die des Tablets.');
      return sendJson(res, 200, await reach(ip));
    }
    if (req.method === 'GET' && act === '/photo') {
      const bytes = scans.get(String(q.get('id')))?.pages.get(Number(q.get('n')));
      if (!bytes) throw httpError(404, 'Foto nicht mehr da');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(bytes);
      return true;
    }
    if (req.method === 'GET' && act === '/stream') {
      const id = String(q.get('host') || '');
      if (!id) throw httpError(400, 'host fehlt');
      if (host && host.id !== id) { write(host.res, line({ t: 'replaced' })); host.res.end(); }
      openStream(res);
      if (host?.id !== id) { allowShelf(false); allowAdding(false); } // ein anderes Fenster hat andere Kennungen und meldet seinen Schalter gleich
      const fresh = host?.id !== id, me = (host = { id, res, piece: q.get('piece') || null, fresh });
      res.on('close', () => { if (host === me) { host = null; toTablets({ t: 'host', online: false }); } });
      toHost({ ...snapshot(), running: !!server, tablets: tablets.size });
      // Kennt das Fenster den Stand schon, dürfen Tablets jetzt Offenes nachreichen. Sonst meldet es gleich
      // sein Stück an, und das löst dieselbe Nachricht aus.
      if (piece && host.piece === piece.id) toTablets(snapshot());
      return true;
    }
    if (req.method !== 'POST') throw httpError(404, 'Unbekannter Endpunkt');
    if (act === '/check') { await check(); return sendJson(res, 200, status()); }
    if (act === '/start') { await start(); check(); openPairing(); return sendJson(res, 200, status()); }
    if (act === '/pair') { if (!server) throw httpError(409, 'Freigabe ist aus'); openPairing(); return sendJson(res, 200, status()); }
    if (act === '/stop') { await stop(); return sendJson(res, 200, status()); }
    if (act === '/unpair') {
      devices = []; await saveDevices();
      for (const t of tablets) t.res.end();
      return sendJson(res, 200, status());
    }
    if (act === '/file') {
      const id = String(q.get('piece') || ''), part = q.get('part');
      if (!id || !Object.hasOwn(PARTS, part)) throw httpError(400, 'Stück oder Teil fehlt');
      const bytes = await readBody(req, 200e6);
      if (staged?.id !== id) staged = { id, files: {} };
      staged.files[part] = bytes;
      return sendJson(res, 200, { ok: true });
    }
    if (act === '/cover') {
      const id = String(q.get('id') || ''), bytes = await readBody(req, COVER_MAX);
      if (!shelf?.ids.has(id) || !jpegSize(bytes)) throw httpError(400, 'Kein Vorschaubild');
      if (shelf.covers.size >= COVERS) shelf.covers.delete(shelf.covers.keys().next().value);
      shelf.covers.set(id, bytes);
      toTablets({ t: 'cover', id });
      return sendJson(res, 200, { ok: true });
    }
    if (act === '/trace') {
      const bytes = await readBody(req, 200e6);
      return sendJson(res, 200, { ok: keeping && await log.save(String(q.get('id') || ''), String(q.get('file') || ''), bytes) });
    }
    if (act === '/msg') {
      const m = await readObj(req, 30e6);
      if (!host || host.id !== q.get('host')) throw httpError(409, 'Ein anderes Leggio-Fenster versorgt gerade das Tablet');
      if (m.t === 'piece') {
        const p = m.piece;
        if (p) {
          const files = staged?.id === p.id ? staged.files : piece?.id === p.id ? piece.files : {};
          if (!p.id || (p.kind === 'pdf' && !files.pdf) || (p.kind === 'xml' && !files.xml)) throw httpError(400, 'Dateien zum Stück fehlen');
          const doc = p.doc && typeof p.doc === 'object' ? p.doc : {};
          if (!Array.isArray(doc.items)) doc.items = [];
          piece = { id: String(p.id), meta: { kind: p.kind, title: String(p.title || ''), files: p.files || {} }, doc, files };
        } else piece = null;
        staged = null;
        host.piece = piece?.id || null;
        lastState = m.state || null;
        toTablets(snapshot());
      } else if (m.t === 'state') { lastState = m; toTablets(m); }
      else if (m.t === 'notes') toTablets(m); // Ton aus dem Tablet, src/remote/sound.js
      else if (m.t === 'shelf') allowShelf(m.on === true);
      else if (m.t === 'adding') {
        allowAdding(m.on === true, m.keep === true);
        if (!m.on) scans.clear(); else if (host.fresh) handOver();
        host.fresh = false;
      }
      else if (m.t === 'scanned' || m.t === 'bar') {
        const s = scans.get(String(m.id));
        if (s && m.state !== 'busy') s.pages.clear(); // abgeholt oder gescheitert
        if (s && m.t === 'scanned') {
          if (['stored', 'done'].includes(m.state)) s.ready = true;
          if (m.piece) s.piece = m.piece;
          if (m.state !== 'stored') s.over = true;
        }
        const { piece: _, ...rest } = m; // Pfad und Hash gehen das Tablet nichts an
        toTablets(rest);
      } else if (m.t === 'pieces') offer(m.list);
      else if (m.t === 'openfail') toTablets({ t: 'openfail', id: String(m.id) });
      else if (m.t === 'note') toTablets({ t: 'note', text: String(m.text || '').slice(0, 500), error: !!m.error });
      else if (m.t === 'doc') { const out = applyDoc(m, HOST_FIELDS); if (out) { toTablets(out); toHost(out); } }
      else throw httpError(400, 'Unbekannte Nachricht');
      return sendJson(res, 200, { ok: true });
    }
    throw httpError(404, 'Unbekannter Endpunkt');
  }

  // ---------------------------------------------------------------- Heimnetz-Seite

  const hostOk = (h) => myAddresses().some((a) => h === `${a.address}:${lanPort}`);

  function deviceOf(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{20,})`).exec(req.headers.cookie || '');
    if (!m) return null;
    const h = sha(m[1]);
    return devices.find((d) => d.hash === h && Date.now() - d.added < PAIRED_MS) || null; // das Cookie allein läuft nur im Browser ab
  }

  async function pairDevice() {
    const secret = randomBytes(32).toString('base64url');
    devices = [...devices, { hash: sha(secret), added: Date.now() }].slice(-MAX_DEVICES);
    openPairing(); // Code und Link gelten nur einmal
    await saveDevices();
    toHost({ t: 'paired' });
    return `${COOKIE}=${secret}; Path=/; Max-Age=${PAIRED_MS / 1000}; HttpOnly; SameSite=Strict`;
  }

  async function handleLan(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const text = (code, t, h = {}) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...h }).end(t); };
    const html = (code, t, h = {}) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...h }).end(t); };
    const json = (code, o, h = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...h }).end(JSON.stringify(o)); };
    const say = sayFor(req);
    try {
      if (!isPrivateAddress(req.socket.remoteAddress)) { req.socket.destroy(); return; }
      if (!hostOk(req.headers.host)) { text(421, say('Unbekannte Adresse')); return; }
      const path = new URL(req.url, 'http://x').pathname;
      const isGet = req.method === 'GET' || req.method === 'HEAD';
      // Schreibende Anfragen: nur von unserer eigenen Seite
      if (!isGet && (req.headers['x-leggio'] !== '1' || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`))) { text(403, say('Verboten')); return; }

      if (req.method === 'GET' && path.startsWith('/k/')) {
        if (deviceOf(req)) { html(200, goHome(say)); return; }
        if (!pairingOpen()) { html(410, pairPage(say, marked('Dieser Link ist abgelaufen. Bitte den neuen QR-Code scannen.'))); return; }
        if (!safeEq(path.slice(3), pairing.token)) { pairing.tries++; html(403, pairPage(say, marked('Dieser Link gilt nicht mehr. Bitte den aktuellen QR-Code scannen.'))); return; }
        // Kein Redirect, sondern eine Zwischenseite: so steht der Link nicht im Verlauf
        html(200, goHome(say), { 'Set-Cookie': await pairDevice() });
        return;
      }
      if (req.method === 'POST' && path === '/pair') {
        const { code } = await readObj(req, 1000);
        if (!pairingOpen()) { json(410, { error: say('Der Code ist abgelaufen. Auf dem Laptop „Tablet verbinden“ öffnen, dort steht ein neuer.') }); return; }
        if (!safeEq(String(code || '').replace(/\D/g, ''), pairing.code)) { pairing.tries++; json(403, { error: say('Falscher Code.') }); return; }
        json(200, { ok: true }, { 'Set-Cookie': await pairDevice() });
        return;
      }
      const device = deviceOf(req);
      if (!device) {
        if (req.method === 'GET' && (path === '/' || path === '/index.html')) html(200, pairPage(say));
        else text(401, say('Nicht gekoppelt'));
        return;
      }
      if (req.method === 'GET' && path === '/tablet/stream') {
        if (req.headers['x-leggio'] !== '1') { text(403, say('Verboten')); return; }
        openStream(res);
        const me = { res, device };
        tablets.add(me);
        res.on('close', () => { tablets.delete(me); tellCount(); });
        write(res, line(snapshot()));
        tellCount();
        return;
      }
      if (req.method === 'POST' && path === '/tablet/msg') { fromTablet(await readObj(req, 5e6)); json(202, { ok: true }); return; }
      if (req.method === 'POST' && path === '/tablet/trace') { await takeTrace(req, new URL(req.url, 'http://x').searchParams, device); json(202, { ok: true }); return; }
      if (req.method === 'POST' && (path === '/tablet/photo' || path === '/tablet/scan')) {
        if (path === '/tablet/photo') await takePhoto(req, new URL(req.url, 'http://x').searchParams, device); else sendScan(await readObj(req, 5000), device);
        json(202, { ok: true });
        return;
      }
      const cv = /^\/tablet\/cover\/([\w-]+)$/.exec(path);
      if (isGet && cv) {
        const bytes = shelf?.covers.get(cv[1]);
        if (!bytes) { text(404, say('Nicht gefunden')); return; }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': bytes.length, 'Cache-Control': 'private, max-age=3600' }).end(req.method === 'HEAD' ? undefined : bytes);
        return;
      }
      const fm = /^\/tablet\/file\/([\w-]+)\/(pdf|xml)$/.exec(path);
      if (isGet && fm) {
        const bytes = piece?.id === fm[1] ? piece.files[fm[2]] : null;
        if (!bytes) { text(404, say('Stück ist nicht mehr geöffnet')); return; }
        res.writeHead(200, { 'Content-Type': PARTS[fm[2]], 'Content-Length': bytes.length, 'Cache-Control': 'no-store' }).end(req.method === 'HEAD' ? undefined : bytes);
        return;
      }
      if (isGet && (path === '/' || path === '/index.html')) {
        const page = await readFile(join(root, 'index.html'), 'utf8');
        html(200, page.replace('<head>', '<head>\n  <meta name="leggio-role" content="tablet">'));
        return;
      }
      if (isGet && (STYLES.includes(path) || /^\/(src|vendor|icons)\//.test(path)) && !/%|\\|\.\./.test(path)) { await serveStatic(root, req, res, path); return; }
      text(404, say('Nicht gefunden'));
    } catch (e) {
      if (!res.headersSent) text(e.status || 500, say(e.status ? e.message : marked('Fehler'))); else res.destroy();
      if (!e.status) console.error('Tablet-Server:', e);
    }
  }

  const cleanRange = (r) => (Array.isArray(r) && r.length === 2 && r.every((x) => Number.isInteger(x) && x >= 0) && r[0] <= r[1] ? [r[0], r[1]] : null);

  /** Nur diese Dinge darf ein Tablet auslösen. */
  function fromTablet(m) {
    if (m.t === 'listen') toHost({ t: 'listen', on: m.on === true, play: m.play === true });
    else if (m.t === 'list' && shelf) {
      const mine = shelf, early = LIST_MS - (Date.now() - mine.listed), ask = () => { mine.listed = Date.now(); mine.later = 0; if (shelf === mine) toHost({ t: 'list' }); };
      if (early <= 0) ask();
      else { // zu früh: erst die alte Liste, gleich darauf die neue
        if (mine.list) toTablets({ t: 'pieces', list: mine.list });
        if (!mine.later) { mine.later = setTimeout(ask, early); mine.later.unref(); }
      }
    } else if (m.t === 'open' && shelf?.ids.has(m.id) && Date.now() - shelf.opened >= OPEN_MS) {
      shelf.opened = Date.now();
      toHost({ t: 'open', id: m.id, ...(['play', 'practice'].includes(m.act) && { act: m.act }), ...(cleanRange(m.place) && { place: cleanRange(m.place) }) });
    } else if (m.t === 'cover' && shelf?.ids.has(m.id)) { if (shelf.covers.has(m.id)) toTablets({ t: 'cover', id: m.id }); else toHost({ t: 'cover', id: m.id }); }
    else if (m.t === 'openscan' && adding && scans.get(m.id)?.ready && Date.now() - openedScan >= OPEN_MS) { openedScan = Date.now(); toHost({ t: 'openscan', id: m.id }); }
    else if (m.t === 'takebar' && adding && scans.get(m.id)?.sent && typeof m.on === 'boolean') toHost({ t: 'takebar', id: m.id, on: m.on });
    else if (m.t === 'sound') toHost({ t: 'sound', on: m.on === true });
    else if (m.t === 'jump' && piece && m.piece === piece.id && Number.isInteger(m.perfIndex) && m.perfIndex >= 0) toHost({ t: 'jump', piece: piece.id, perfIndex: m.perfIndex, skip: m.skip === true });
    else if (m.t === 'hush' && piece && m.piece === piece.id && Number.isInteger(m.ms) && m.ms >= 0 && m.ms <= 10000) toHost({ t: 'hush', piece: piece.id, ms: m.ms });
    else if (m.t === 'follow' && piece && m.piece === piece.id) {
      const out = { t: 'follow', piece: piece.id };
      if (['hier', 'ueben', 'frei'].includes(m.mode)) out.mode = m.mode;
      if (m.range !== undefined) out.range = cleanRange(m.range);
      if (m.drill !== undefined) out.drill = cleanRange(m.drill);
      if (m.refuse === true) out.refuse = true;
      if (m.recount === true) out.recount = true;
      if (m.again === true) out.again = true;
      if (['done', 'smooth'].includes(m.passed)) out.passed = m.passed;
      toHost(out);
    } else if (m.t === 'view' && piece && m.piece === piece.id) toHost({ t: 'view', piece: piece.id, range: cleanRange(m.range), byHand: m.byHand === true });
    else if (m.t === 'ear' && piece && m.piece === piece.id && Number.isInteger(m.perfIndex) && m.perfIndex >= -1) toHost({ t: 'ear', piece: piece.id, on: m.on === true, perfIndex: m.perfIndex, skip: m.skip === true });
    else if (m.t === 'doc') {
      // Ohne Laptop nicht annehmen: das Tablet behält die Änderung und schickt sie später erneut
      const out = host && piece && host.piece === piece.id && applyDoc(m, TABLET_FIELDS);
      if (out) { toHost(out); toTablets(out); }
    }
  }

  async function readObj(req, limit) {
    let v;
    try { v = JSON.parse((await readBody(req, limit)).toString('utf8')); } catch (e) { throw e.status ? e : httpError(400, 'Ungültiges JSON'); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw httpError(400, 'JSON-Objekt erwartet');
    return v;
  }

  return { handleLocal, start, stop, status };
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

const STYLE = 'body{font:18px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0d0c;color:#f0ebdf}main{max-width:26rem;padding:24px;text-align:center}h1{font:400 34px/1.2 "Times New Roman",Times,serif;margin:0 0 12px}input{font:600 34px/1.2 ui-monospace,monospace;letter-spacing:.3em;width:7.5em;padding:10px 0 10px .3em;text-align:center;border:1px solid #575044;border-radius:4px;margin:12px 0;background:#15120d;color:inherit}button{font:600 18px system-ui;padding:12px 28px;border:0;border-radius:4px;background:#f2b54b;color:#15120d}.err{color:#ff8a75;min-height:1.5em}';
/** Kopplungsseite in der Sprache des Tablets; die App selbst übersetzt sich im Browser (src/i18n.js). */
function sayFor(req) {
  const first = /^\s*([a-z]{2})\b/i.exec(req.headers['accept-language'] || '')?.[1].toLowerCase();
  return first && first !== 'de' ? Object.assign((text) => EN[text] ?? text, { lang: 'en' }) : Object.assign((text) => text, { lang: 'de' });
}
const goHome = (say) => `<!DOCTYPE html><html lang="${say.lang}"><meta charset="utf-8"><title>Leggio</title><script>location.replace('/')</script><a href="/">${say('Weiter zu Leggio')}</a></html>`;
const pairPage = (say, msg = '') => `<!DOCTYPE html>
<html lang="${say.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${say('Leggio koppeln')}</title><style>${STYLE}</style></head>
<body><main><h1>Leggio</h1><p>${say('Tippe am Laptop auf „Tablet verbinden“ und gib den Code von dort ein. Oder scanne den QR-Code mit der Kamera.')}</p>
<form><input name="code" inputmode="numeric" autocomplete="off" maxlength="7" aria-label="Code" autofocus><br><button>${say('Koppeln')}</button></form><p class="err" role="alert">${msg && say(msg)}</p></main>
<script>
document.querySelector('form').onsubmit = async (e) => {
  e.preventDefault();
  const err = document.querySelector('.err'); err.textContent = '';
  try {
    const r = await fetch('/pair', { method: 'POST', headers: { 'X-Leggio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ code: e.target.code.value }) });
    if (r.ok) { location.replace('/'); return; }
    err.textContent = (await r.json()).error;
  } catch { err.textContent = ${JSON.stringify(say('Laptop nicht erreichbar.'))}; }
};
</script></body></html>`;
