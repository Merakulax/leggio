// Tablet im Heimnetz: Abgleich der Annotationen, Kopplung, was der zweite Port hergibt und was nicht.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../src/core/sha256.js';
import { DocSync, HOST_FIELDS, TABLET_FIELDS, applyPatch, cleanPatch } from '../src/remote/docsync.js';
import { pick } from '../src/ui/tabletregal.js';
import { createServer } from '../tools/serve.mjs';

test('SHA-256 ohne Web Crypto stimmt mit Node überein', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100003]) {
    const b = randomBytes(n);
    assert.equal(sha256Hex(new Uint8Array(b)), createHash('sha256').update(b).digest('hex'), `Länge ${n}`);
  }
});

const item = (id, value = '1') => ({ id, kind: 'finger', value, anchor: { page: 1, x: 0.1, y: 0.2 } });

/** Kleines Netz ohne HTTP: Server legt die Reihenfolge fest und schickt jeden Patch an alle. */
function net(...items) {
  const start = { items, tempo: { bpm: 100 } };
  const srv = structuredClone(start);
  const mk = (name, fields) => { const doc = structuredClone(start); const sync = new DocSync(name, fields); sync.reset(doc); return { doc, sync, inbox: [] }; };
  const L = mk('laptop', HOST_FIELDS), T = mk('tablet', TABLET_FIELDS);
  return {
    srv, L, T,
    server(p) { applyPatch(srv, p); L.inbox.push(structuredClone(p)); T.inbox.push(structuredClone(p)); },
    drain(d) { while (d.inbox.length) d.sync.remote(d.doc, d.inbox.shift()); },
  };
}

test('Abgleich: Änderungen laufen in beide Richtungen, ohne Echo', () => {
  const n = net(item('a'));
  n.T.doc.items.push(item('b', '3'));
  n.server(n.T.sync.local(n.T.doc));
  n.drain(n.L); n.drain(n.T);
  assert.deepEqual(n.L.doc, n.T.doc);
  assert.equal(n.L.sync.local(n.L.doc), null, 'Empfangenes wird nicht zurückgeschickt');
  assert.equal(n.T.sync.outbox.length, 0);
  const obj = n.T.doc.items[0];
  n.L.doc.items[0].value = '5'; n.L.doc.items.splice(1, 1); n.L.doc.tempo = { bpm: 80 };
  n.server(n.L.sync.local(n.L.doc));
  n.drain(n.T); n.drain(n.L);
  assert.deepEqual(n.T.doc, n.L.doc);
  assert.equal(n.T.doc.items[0], obj, 'Eintragsobjekt bleibt dasselbe (offene Bearbeitung hält eine Referenz)');
});

test('Abgleich: gleichzeitige Änderungen enden überall gleich', () => {
  for (const order of ['LT', 'TL']) {
    const n = net(item('a'));
    n.L.doc.items[0].value = '2'; n.T.doc.items[0].value = '4';
    const p = { L: n.L.sync.local(n.L.doc), T: n.T.sync.local(n.T.doc) };
    for (const k of order) n.server(p[k]);
    n.drain(n.L); n.drain(n.T);
    const want = order === 'LT' ? '4' : '2';
    assert.deepEqual([n.srv, n.L.doc, n.T.doc].map((d) => d.items[0].value), [want, want, want]);
  }
});

test('Abgleich: fremde Änderung überschreibt keine noch nicht verschickte eigene', () => {
  const n = net(item('a'), item('b'));
  n.T.doc.items[0].value = '4'; // noch nicht gemeldet
  n.L.doc.items[0].value = '2'; n.L.doc.items[1].value = '3';
  n.server(n.L.sync.local(n.L.doc));
  n.drain(n.T);
  assert.deepEqual(n.T.doc.items.map((i) => i.value), ['4', '3']);
  n.server(n.T.sync.local(n.T.doc));
  n.drain(n.L); n.drain(n.T);
  assert.deepEqual(n.L.doc.items.map((i) => i.value), ['4', '3']);
});

test('Abgleich nach Verbindungsabbruch: Fremdes übernehmen, Eigenes nachreichen', () => {
  const n = net(item('a'), item('b'));
  n.T.doc.items.push(item('neu')); n.T.sync.local(n.T.doc); // Patch geht verloren
  n.T.doc.items[0].value = '5'; // danach noch etwas, gar nicht erst verschickt
  n.srv.items.splice(1, 1); // am Laptop wurde b gelöscht
  n.T.sync.resync(n.T.doc, structuredClone(n.srv));
  assert.deepEqual(n.T.doc.items.map((i) => `${i.id}${i.value}`), ['a5', 'neu1']);
  for (const p of n.T.sync.outbox) applyPatch(n.srv, p);
  assert.deepEqual(n.srv.items.map((i) => `${i.id}${i.value}`), ['a5', 'neu1']);
});

test('Abgleich nach Verbindungsabbruch: entfernte Felder verschwinden, eigene Änderungen daran bleiben', () => {
  const n = net(item('a'));
  n.T.doc.pageMapAuto = true;
  delete n.srv.tempo;
  const ch = n.T.sync.resync(n.T.doc, structuredClone(n.srv));
  assert.ok(!('tempo' in n.T.doc) && !('pageMapAuto' in n.T.doc));
  assert.deepEqual(ch.fields.sort(), ['pageMapAuto', 'tempo']);
  assert.deepEqual(n.T.sync.resync(n.T.doc, structuredClone(n.srv)).fields, [], 'beim zweiten Mal ändert sich nichts');
  n.T.doc.tempo = { bpm: 70 };
  n.T.sync.resync(n.T.doc, structuredClone(n.srv));
  assert.deepEqual(n.T.doc.tempo, { bpm: 70 });
});

test('Tablet: neuer Gesamtstand während des Ladens ersetzt ältere Patches', async (t) => {
  const old = Object.fromEntries(['document', 'window', 'fetch', 'localStorage'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const nop = () => {};
  put('document', { visibilityState: 'hidden', addEventListener: nop, removeEventListener: nop });
  put('window', { addEventListener: nop, removeEventListener: nop });
  put('localStorage', { getItem: () => null, setItem: nop, removeItem: nop });
  let out;
  put('fetch', async () => new Response(new ReadableStream({ start(c) { out = c; } })));
  const { createTablet } = await import('../src/remote/tablet.js');
  let tablet;
  t.after(() => {
    tablet.close();
    for (const [k, d] of Object.entries(old)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  });
  let doc = null, loaded;
  tablet = createTablet({
    openPiece: async (p) => { await new Promise((r) => { loaded = r; }); doc = structuredClone(p.doc); },
    closePiece: nop, getDoc: () => doc, onDocChanged: nop, onState: nop, onShelf: nop, onAdding: nop, onConnection: nop, toast: nop,
  });
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const say = async (m) => { out.enqueue(new TextEncoder().encode(JSON.stringify(m) + '\n')); await tick(); };
  const hello = (...items) => ({ t: 'hello', host: true, piece: { id: 'p', kind: 'pdf', files: { pdf: { hash: 'h' } }, doc: { items } } });
  const patch = (n, it) => ({ t: 'doc', piece: 'p', patch: { from: 'laptop', n, set: [it], del: [] } });
  await tick();
  await say(hello(item('a', '1')));
  await say(patch(1, item('a', '2')));     // älter als der folgende Gesamtstand
  await say(hello(item('a', '3')));
  await say(patch(3, item('b', '4')));     // jünger, muss ankommen
  loaded();
  await tick();
  assert.deepEqual(doc.items.map((i) => i.id + i.value), ['a3', 'b4']);
});

/** Browser-Umgebung für src/remote/ ohne Browser; liefert den Strom, über den der Server spricht. */
function fakeBrowser(t, { onPost = () => ({}) } = {}) {
  const names = ['document', 'window', 'fetch', 'localStorage', 'navigator'];
  const old = Object.fromEntries(names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const nop = () => {}, store = new Map(), els = new Map();
  const el = () => ({ dataset: {}, classList: { add: nop, toggle: nop }, getClientRects: () => [] });
  put('document', { visibilityState: 'hidden', addEventListener: nop, removeEventListener: nop, body: el(), querySelector: (s) => { if (!els.has(s)) els.set(s, el()); return els.get(s); } });
  put('window', { addEventListener: nop, removeEventListener: nop });
  put('navigator', {});
  put('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
  let out;
  put('fetch', async (url, o = {}) => (/\/stream/.test(url) ? new Response(new ReadableStream({ start(c) { out = c; o.signal?.addEventListener('abort', () => c.error(new Error('zu'))); } })) : Response.json(await onPost(url, o) ?? {})));
  const last = []; // vor dem Wiederherstellen: Verbindungen schließen
  t.after(async () => { for (const f of last) await f(); for (const [k, d] of Object.entries(old)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
  const tick = () => new Promise((r) => setTimeout(r, 5));
  return { store, tick, last, say: async (m) => { out.enqueue(new TextEncoder().encode(JSON.stringify(m) + '\n')); await tick(); } };
}

test('Laptop: Eintragung vom Tablet während des Stückwechsels kommt ins alte Stück', async (t) => {
  const sent = [];
  const { say, tick, last } = fakeBrowser(t, { onPost: (url, o) => { if (/\/msg/.test(url)) sent.push(JSON.parse(o.body)); return { running: true }; } });
  const { createHost } = await import('../src/remote/host.js');
  const nop = () => {}, piece = (hash) => ({ kind: 'xml', title: hash, files: {}, xmlText: '<x/>', doc: { file: { hash }, items: [] } });
  let cur = piece('alt');
  const late = [];
  const host = createHost({
    getPiece: () => cur, getState: () => ({}), onDocChanged: nop, onOtherDoc: (hash, patch) => late.push([hash, patch.set[0].id]),
    settings: {}, saveSettings: nop, onListen: nop, onJump: (pi) => late.push(['sprung', pi]), onFollow: nop, onTabletView: nop, onSound: nop, onTablets: nop, toast: nop,
  });
  last.push(() => say({ t: 'replaced' })); // beendet die Verbindung
  await tick();
  await say({ t: 'hello', running: true, tablets: 1, piece: null });
  await tick();
  const pid = sent.find((m) => m.t === 'piece').piece.id;
  const patch = (id, from = 'tablet') => ({ t: 'doc', piece: pid, patch: { from, n: 1, set: [item(id, '1')], del: [] } });
  const alt = cur;
  await say(patch('offen'));
  assert.deepEqual(alt.doc.items.map((i) => i.id), ['offen'], 'offenes Stück wie bisher');

  cur = null;                         // Dateien schon neu, Dokument noch nicht geladen
  await say(patch('frueh'));
  cur = piece('neu');                 // Dokument schon neu, dem Tablet noch nicht gemeldet
  await say(patch('spaet'));
  await say({ t: 'jump', piece: pid, perfIndex: 7 });
  host.docChanged();
  assert.ok(!sent.some((m) => m.t === 'doc' && m.piece === pid && m.patch.del.length), 'der neue Stand geht nicht unter der alten Kennung hinaus');
  host.publish(); await tick();
  await say(patch('danach'));
  await say(patch('echo', host.debug.id));
  assert.deepEqual(cur.doc.items, [], 'nichts im neuen Stück');
  assert.deepEqual(late, [['alt', 'frueh'], ['alt', 'spaet'], ['alt', 'danach']]);

  cur = alt; host.publish(); await tick(); // dasselbe Stück wieder offen, unter neuer Kennung
  await say(patch('wieder'));
  assert.deepEqual(alt.doc.items.map((i) => i.id), ['offen', 'wieder']);
});

test('Tablet: Eintragung kurz vor dem Stückwechsel geht nicht verloren', async (t) => {
  const { say, tick, store, last } = fakeBrowser(t);
  const { createTablet } = await import('../src/remote/tablet.js');
  const nop = () => {};
  let doc = null;
  const tablet = createTablet({
    openPiece: async (p) => { doc = structuredClone(p.doc); }, closePiece: () => { doc = null; },
    getDoc: () => doc, onDocChanged: nop, onState: nop, onShelf: nop, onAdding: nop, onConnection: nop, toast: nop,
  });
  last.push(() => tablet.close());
  const hello = (id, hash) => ({ t: 'hello', host: true, piece: { id, kind: 'pdf', files: { pdf: { hash } }, doc: { items: [] } } });
  await tick();
  await say(hello('1', 'a'));
  doc.items.push(item('eben', '3')); // noch nicht gespeichert, das passiert erst nach einer Pause
  await say(hello('2', 'b'));
  assert.deepEqual(doc.items, []);
  assert.ok([...store.values()].some((v) => v.includes('"eben"')), 'wartet im Ausgang');
  await say(hello('3', 'a'));
  assert.deepEqual(doc.items.map((i) => i.id), ['eben']);
  doc.items.push(item('zu', '4'));
  await say({ t: 'hello', host: true, piece: null });
  await say(hello('4', 'a'));
  assert.deepEqual(doc.items.map((i) => i.id), ['eben', 'zu'], 'auch beim Schließen');
});

test('Tablet-Server: Kopplung gilt 180 Tage, auch wenn das Cookie länger lebt', async (t) => {
  const cfgDir = await mkdtemp(join(tmpdir(), 'leggio-tab-')), port = await freePort(), day = 86400e3;
  const [alt, frisch] = ['a'.repeat(43), 'b'.repeat(43)];
  const row = (secret, days) => ({ hash: createHash('sha256').update(secret).digest('hex'), added: Date.now() - days * day });
  await writeFile(join(cfgDir, 'tablets.json'), JSON.stringify([row(alt, 181), row(frisch, 179)]));
  const srv = createServer(resolve(fileURLToPath(new URL('..', import.meta.url))), port, { cfgDir, lanPort: await freePort(), addresses: () => [{ address: '127.0.0.1', name: 'Test' }] });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  t.after(() => { t.mock.timers.reset(); srv.close(); srv.closeAllConnections(); });
  const st = await (await fetch(`http://localhost:${port}/api/tablet/start`, { method: 'POST', headers: { 'X-Leggio': '1' } })).json();
  assert.equal(st.paired, 1, 'abgelaufene zählen nicht mehr');
  const get = async (secret) => (await fetch(`${st.urls[0].url}styles.css`, { headers: { Cookie: `leggio_tablet=${secret}` } })).status;
  assert.deepEqual([await get(alt), await get(frisch)], [401, 200]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * day });
  assert.equal(await get(frisch), 401, 'läuft auch ab, während Leggio offen ist');
});

test('Patches aus dem Netz werden geprüft, unbekannte Arten bleiben', () => {
  assert.equal(cleanPatch(null), null);
  assert.equal(cleanPatch({ set: [{ id: 5, kind: 'x', anchor: {} }, { id: 'a', anchor: {} }] }), null);
  const p = cleanPatch({ set: [{ id: 's', kind: 'ink', anchor: { page: 1 }, points: [1, 2] }], fields: { tempo: { bpm: 90 }, layout: {}, pageMap: [], __proto__: 1 } }, TABLET_FIELDS);
  assert.deepEqual(p.set[0].points, [1, 2]);
  assert.deepEqual(Object.keys(p.fields), ['tempo'], 'Layout und Seitenzuordnung kommen nur vom Laptop');
});

const freePort = () => new Promise((r) => { const s = createNetServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/** Liest JSON-Zeilen aus einem offenen Strom. */
async function stream(url, headers) {
  const ac = new AbortController();
  const res = await fetch(url, { headers, signal: ac.signal });
  assert.equal(res.status, 200);
  const rd = res.body.getReader(), dec = new TextDecoder();
  let buf = '';
  return {
    close: () => ac.abort(),
    async next(t) {
      for (;;) {
        const i = buf.indexOf('\n');
        if (i >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.t === t || t === '*') return m; continue; }
        const { value, done } = await rd.read();
        assert.ok(!done, 'Strom endete');
        buf += dec.decode(value, { stream: true });
      }
    },
  };
}

test('Tablet-Server: Freigabe, Kopplung, Umfang, Nachrichten', { timeout: 20000 }, async (t) => {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const cfgDir = await mkdtemp(join(tmpdir(), 'leggio-tab-'));
  const port = await freePort();
  const srv = createServer(root, port, { cfgDir, lanPort: await freePort(), addresses: () => [{ address: '127.0.0.1', name: 'Test' }] });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  t.after(() => { srv.close(); srv.closeAllConnections(); });
  const H = { 'X-Leggio': '1' };
  const local = (path, opt = {}) => fetch(`http://localhost:${port}/api/tablet${path}`, { ...opt, headers: { ...H, ...opt.headers } });
  const post = (path, body) => local(path, { method: 'POST', body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body) });

  // Aus, bis jemand auf dem Laptop freigibt
  let st = await (await local('')).json();
  assert.deepEqual([st.running, st.urls, st.pairing], [false, [], null]);
  assert.equal((await fetch(`http://localhost:${port}/api/tablet/start`, { method: 'POST' })).status, 403, 'ohne Kopf X-Leggio');
  st = await (await post('/start')).json();
  assert.ok(st.running && /^\d{6}$/.test(st.pairing.code));
  const lan = st.urls[0].url.slice(0, -1);
  const get = (path, headers = {}) => fetch(lan + path, { headers });
  const pair = (code, headers = H) => fetch(`${lan}/pair`, { method: 'POST', headers, body: JSON.stringify({ code }) });

  // Hilfe beim Verbinden: nur Heimnetz-Adressen, und nur vom Laptop aus
  assert.deepEqual([st.knock, st.urls[0].kind], [null, 'kabel']);
  for (const ip of ['8.8.8.8', '127.0.0.1', '-n 1', '192.168.1.1 & calc']) assert.equal((await local(`/reach?ip=${encodeURIComponent(ip)}`)).status, 400, ip);
  const far = await (await local('/reach?ip=192.168.254.253')).json();
  assert.ok(far.via === null && [true, false, null].includes(far.answers), JSON.stringify(far));
  assert.equal((await post('/check')).status, 200);

  // Ungekoppelt: nur die Code-Seite
  assert.match(await (await get('/')).text(), /Code/);
  for (const p of ['/src/app.js', '/styles.css', '/tablet/stream', '/einlesen.html', '/api/status']) assert.equal((await get(p, H)).status, 401, p);
  const badHost = await new Promise((r) => { const u = new URL(lan); httpGet({ host: '127.0.0.1', port: u.port, path: '/', headers: { Host: `evil.com:${u.port}` } }, (res) => { res.resume(); r(res.statusCode); }); });
  assert.equal(badHost, 421);
  const wrong = st.pairing.code === '000000' ? '000001' : '000000';
  assert.equal((await pair(wrong)).status, 403);
  assert.equal((await pair(st.pairing.code, {})).status, 403, 'ohne Kopf X-Leggio');
  assert.equal((await pair(st.pairing.code, { ...H, Origin: 'http://evil.com' })).status, 403);

  // Koppeln per Code; Code und Link gelten nur einmal
  const ok = await pair(st.pairing.code);
  assert.equal(ok.status, 200);
  const setCookie = ok.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
  const C = { Cookie: setCookie.split(';')[0], ...H };
  assert.equal((await pair(st.pairing.code)).status, 403);
  assert.equal((await get('/' + st.pairing.path)).status, 403);
  assert.ok(!(await readFile(join(cfgDir, 'tablets.json'), 'utf8')).includes(setCookie.split(/[=;]/)[1]), 'nur der Hash wird gespeichert');
  // … und per Link aus dem QR-Code
  st = await (await local('')).json();
  assert.match((await get('/' + st.pairing.path)).headers.get('set-cookie') || '', /leggio_tablet=/);

  // Gekoppelt: Tablet-Ansicht und Programmdateien, aber weder API noch Einstellungen noch andere Seiten
  assert.match(await (await get('/', C)).text(), /<meta name="leggio-role" content="tablet">/);
  // … und zwar alles, was die Seite lädt: Stylesheets, Schriften, Module und was diese nachladen
  const seen = new Set(), want = [new URL(lan + '/')];
  for (let u; (u = want.pop());) {
    if (seen.has(u.pathname)) continue;
    seen.add(u.pathname);
    const r = await get(u.pathname, C);
    assert.equal(r.status, 200, `Das Tablet bekommt ${u.pathname} nicht (Freigabe in tools/tablet.mjs)`);
    if (!/html|css|javascript/.test(r.headers.get('content-type')) || u.pathname.startsWith('/vendor/')) continue;
    const text = await r.text();
    const found = u.pathname === '/' ? [...text.matchAll(/<(?:link|script|img)\b[^>]*?(?:href|src)="([^"]+)"/g)]
      : u.pathname.endsWith('.css') ? [...text.matchAll(/url\("?([^")]+)"?\)/g)]
      : [...text.matchAll(/\bfrom '(\.[^']+)'|(?<!\{)\bimport\('(\.[^']+)'\)|new URL\('(\.[^']+)', import\.meta\.url\)/g)];
    for (const m of found) { const ref = m[1] || m[2] || m[3]; if (!/^(data:|#)/.test(ref)) want.push(new URL(ref, u)); }
  }
  for (const p of ['/styles.css', '/src/app.js', '/src/view/pdfhost.worker.js']) assert.ok(seen.has(p), p);
  for (const p of ['/api/status', '/api/library', '/api/tablet', '/api/config', '/einlesen.html', '/akkorde.html', '/akkorde.css', '/bearbeiten.html', '/bearbeiten.css', '/werkstatt.css', '/package.json', '/tools/api.mjs', '/.git/HEAD', '/src/..%2ftools/api.mjs', '/src/%2e%2e/package.json', '/samples/demo-minuet.pdf']) {
    assert.ok([403, 404].includes((await get(p, C)).status), p);
  }
  assert.equal((await fetch(`${lan}/api/config`, { method: 'POST', headers: C, body: '{}' })).status, 404);

  // Stück anmelden, Position und Annotationen in beide Richtungen
  const tab = await stream(`${lan}/tablet/stream`, C);
  assert.equal((await tab.next('hello')).host, false);
  const host = await stream(`http://localhost:${port}/api/tablet/stream?host=h1`, H);
  assert.equal((await host.next('hello')).tablets, 1);
  assert.equal((await post('/msg?host=h1', { t: 'piece', piece: { id: 'p1', kind: 'pdf', doc: { items: [] } } })).status, 400, 'ohne Dateien');
  await post('/file?piece=p1&part=pdf', '%PDF-test');
  assert.equal((await post('/msg?host=h1', { t: 'piece', piece: { id: 'p1', kind: 'pdf', title: 'Test', files: { pdf: { name: 'a.pdf', hash: 'x' } }, doc: { items: [item('a')] } } })).status, 200);
  const hello = await tab.next('hello');
  assert.equal(hello.piece.doc.items.length, 1);
  assert.equal(await (await get('/tablet/file/p1/pdf', C)).text(), '%PDF-test');
  assert.equal((await get('/tablet/file/p0/pdf', C)).status, 404);
  await post('/msg?host=h1', { t: 'state', piece: 'p1', jump: 0, listening: true, st: { perfIndex: 3 } });
  assert.equal((await tab.next('state')).st.perfIndex, 3);
  assert.equal((await post('/msg?host=anderes', { t: 'state' })).status, 409);
  const send = (m, headers = C) => fetch(`${lan}/tablet/msg`, { method: 'POST', headers, body: JSON.stringify(m) });
  assert.equal((await send({ t: 'listen', on: true }, { Cookie: C.Cookie })).status, 403, 'ohne Kopf X-Leggio');
  await send({ t: 'config', apiKey: 'x' }); // unbekannt: verfällt
  await send({ t: 'jump', piece: 'p1', perfIndex: 7, skip: true });
  const j = await host.next('jump');
  assert.deepEqual([j.perfIndex, j.skip], [7, true]);
  await send({ t: 'jump', piece: 'p1', perfIndex: -4 });
  await send({ t: 'hush', piece: 'p1', ms: 1e9 });
  await send({ t: 'hush', piece: 'p1', ms: 2500, extra: 1 });
  assert.deepEqual(await host.next('hush'), { t: 'hush', piece: 'p1', ms: 2500 }, 'höchstens zehn Sekunden');
  await send({ t: 'listen', on: true });
  assert.equal((await host.next('listen')).on, true);
  await send({ t: 'sound', on: 'ja', extra: 1 });
  assert.deepEqual(await host.next('sound'), { t: 'sound', on: false });
  await send({ t: 'metro', on: true, extra: 1 });
  assert.deepEqual(await host.next('metro'), { t: 'metro', on: true });
  await send({ t: 'notes', run: 'x', ev: [] }); // Töne kommen nur vom Laptop
  await send({ t: 'follow', piece: 'p1', mode: 'boese', range: [8, 3], extra: 1 });
  assert.deepEqual(await host.next('follow'), { t: 'follow', piece: 'p1', range: null }, 'nur bekannte Stufen, nur gültige Bereiche');
  await send({ t: 'follow', piece: 'p1', mode: 'hier', range: [3, 8] });
  assert.deepEqual(await host.next('follow'), { t: 'follow', piece: 'p1', mode: 'hier', range: [3, 8] });
  await send({ t: 'follow', piece: 'p1', drill: [4, 5], recount: 1 });
  assert.deepEqual(await host.next('follow'), { t: 'follow', piece: 'p1', drill: [4, 5] });
  await send({ t: 'follow', piece: 'p1', drill: ['4', 5], recount: true });
  assert.deepEqual(await host.next('follow'), { t: 'follow', piece: 'p1', drill: null, recount: true });
  await send({ t: 'view', piece: 'p1', range: [0, 11], byHand: true });
  assert.deepEqual(await host.next('view'), { t: 'view', piece: 'p1', range: [0, 11], byHand: true });
  await send({ t: 'ear', piece: 'p1', on: true, perfIndex: 'x' });
  await send({ t: 'ear', piece: 'p1', on: true, perfIndex: 5, extra: 1 });
  assert.deepEqual(await host.next('ear'), { t: 'ear', piece: 'p1', on: true, perfIndex: 5, skip: false });
  await send({ t: 'doc', piece: 'p1', patch: { from: 't', n: 1, set: [item('b')], fields: { layout: { boese: 1 } } } });
  const d = await host.next('doc');
  assert.deepEqual([d.patch.set[0].id, d.patch.fields], ['b', undefined]);
  assert.equal((await tab.next('doc')).patch.n, 1, 'Echo als Bestätigung');
  // Regal: erst wenn der Laptop es erlaubt, nur Titel, nur Kennungen aus der Liste
  const shelf = (on) => post('/msg?host=h1', { t: 'shelf', on });
  await send({ t: 'list' }); await send({ t: 'open', id: 'k1' }); // Schalter aus: verfällt
  await send({ t: 'shelf', on: true });                          // einschalten kann ihn nur der Laptop
  await post('/msg?host=h1', { t: 'pieces', list: [{ id: 'k1', name: 'Verboten' }] });
  await shelf(true);
  assert.equal((await tab.next('shelf')).on, true);
  await send({ t: 'open', id: 'k1' });
  await send({ t: 'list' });
  await post('/msg?host=h1', { t: 'pieces', list: [{ id: 'k2', name: 'Menuett', folder: 'Bach', kind: 'score', last: 1, at: 7, path: 'Bach/Menuett.pdf', hash: 'x', ref: '../x', done: 'ja', hard: [{ from: 3, to: 4, a: '3', b: '4', broke: 2, slow: 0, wrong: 0, score: 9 }, { from: 'x', to: 1 }] }] });
  assert.deepEqual((await tab.next('pieces')).list, [{ id: 'k2', name: 'Menuett', folder: 'Bach', kind: 'score', last: 1, at: 7, hard: [{ from: 3, to: 4, a: '3', b: '4', broke: 2, slow: 0, wrong: 0 }] }], 'nur diese Felder');
  // Vorschaubild: der Laptop liefert es auf Anfrage, nur zu Titeln aus der Liste und nur gekoppelten Tablets
  await send({ t: 'cover', id: 'fremd' }); await send({ t: 'cover', id: 'k2' });
  const asked = [];
  for (let m; (m = await host.next('*')).t !== 'cover';) if (m.t !== 'ping') asked.push(m);
  assert.deepEqual(asked, [{ t: 'list' }]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 7, 1, 1, 0x11, 0, 0xff, 0xd9]);
  const bring = (id, body) => fetch(`http://localhost:${port}/api/tablet/cover?id=${id}`, { method: 'POST', headers: H, body });
  assert.deepEqual([(await bring('fremd', jpeg)).status, (await bring('k2', 'kein Bild')).status, (await bring('k2', jpeg)).status], [400, 400, 200]);
  assert.equal((await tab.next('cover')).id, 'k2');
  assert.equal((await get('/tablet/cover/k2', C)).status, 200);
  assert.equal((await get('/tablet/cover/k2')).status, 401);
  await send({ t: 'follow', piece: 'p1', again: true, passed: 'erfunden' });
  assert.deepEqual(await host.next('follow'), { t: 'follow', piece: 'p1', again: true });
  await send({ t: 'open', id: 'Bach/Menuett.pdf' });
  await send({ t: 'open', id: 'k2', path: 'C:/geheim.pdf', act: 'loeschen', place: [3, 4] });
  await send({ t: 'open', id: 'k2' }); // zu schnell danach
  await send({ t: 'listen', on: true, play: true });
  const seenByHost = [];
  for (let m; (m = await host.next('*')).t !== 'listen';) if (m.t !== 'ping') seenByHost.push(m);
  assert.deepEqual(seenByHost, [{ t: 'open', id: 'k2', place: [3, 4] }]);
  await shelf(false);
  assert.equal((await tab.next('shelf')).on, false);
  await shelf(true); await tab.next('shelf');

  host.close();
  assert.equal((await tab.next('host')).online, false);

  // Kopplungen aufheben sperrt sofort aus; Freigabe beenden schließt den Port
  await post('/unpair');
  assert.equal((await get('/src/app.js', C)).status, 401);
  const host2 = await stream(`http://localhost:${port}/api/tablet/stream?host=h2`, H);
  assert.equal((await host2.next('hello')).piece.id, 'p1');
  await post('/stop');
  await assert.rejects(get('/'));
  await assert.rejects(host2.next('nie'), /Strom endete/, 'auch andere Leggio-Fenster erfahren davon');
  const host3 = await stream(`http://localhost:${port}/api/tablet/stream?host=h3`, H);
  const h3 = await host3.next('hello');
  assert.deepEqual([h3.running, h3.piece, h3.state], [false, null, null], 'Noten bleiben nicht im Speicher');
  host3.close();
});

test('Tablet-Server: nach zehn Fehlversuchen ist der Code verbraucht', async (t) => {
  const port = await freePort();
  const srv = createServer(resolve(fileURLToPath(new URL('..', import.meta.url))), port, { cfgDir: await mkdtemp(join(tmpdir(), 'leggio-tab-')), lanPort: await freePort(), addresses: () => [{ address: '127.0.0.1', name: 'Test' }] });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  t.after(() => { srv.close(); srv.closeAllConnections(); });
  const st = await (await fetch(`http://localhost:${port}/api/tablet/start`, { method: 'POST', headers: { 'X-Leggio': '1' } })).json();
  const pair = async (code) => (await fetch(`${st.urls[0].url}pair`, { method: 'POST', headers: { 'X-Leggio': '1' }, body: JSON.stringify({ code }) })).status;
  const wrong = st.pairing.code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 10; i++) assert.equal(await pair(wrong), 403);
  assert.equal(await pair(st.pairing.code), 410);
});

test('Laptop: Regal fürs Tablet nur mit Schalter, ohne Pfade, und nur Angebotenes geht auf', async (t) => {
  const sent = [];
  const { say, tick, last } = fakeBrowser(t, { onPost: (url, o) => { if (/\/msg/.test(url)) sent.push(JSON.parse(o.body)); return { running: true }; } });
  const { createHost } = await import('../src/remote/host.js');
  const nop = () => {}, settings = { tabletShelf: false }, opened = [];
  createHost({
    settings, saveSettings: nop, getPiece: () => null, getState: () => ({}), onTabletView: nop, onEar: nop, onTablets: nop, toast: nop,
    listPieces: async () => [
      { key: 'hashwert-1', piece: { path: 'Bach/Menuett.pdf' }, name: 'Menuett', folder: 'Bach', kind: 'score', at: 5 },
      { key: 'hashwert-2', piece: { path: 'Lied.pdf' }, name: 'Lied', folder: '', kind: 'image', at: 9 },
    ],
    openPiece: async (p) => { opened.push(p.path); return p.path !== 'Lied.pdf'; },
  });
  last.push(() => say({ t: 'replaced' }));
  await tick();
  await say({ t: 'hello', running: true, tablets: 1, piece: null });
  await say({ t: 'list' });
  assert.deepEqual(sent.filter((m) => m.t === 'shelf').map((m) => m.on), [false]);
  assert.ok(!sent.some((m) => m.t === 'pieces'), 'Schalter aus: keine Titel');
  settings.tabletShelf = true;
  await say({ t: 'list' }); await tick();
  const { list } = sent.find((m) => m.t === 'pieces');
  assert.deepEqual(list.map(({ id, ...p }) => p), [{ name: 'Menuett', folder: 'Bach', kind: 'score', last: 2, at: 5 }, { name: 'Lied', folder: '', kind: 'image', last: 1, at: 9 }]);
  assert.ok(!JSON.stringify(list).match(/\.pdf|hashwert/), 'weder Pfad noch Hash');
  await say({ t: 'open', id: 'Bach/Menuett.pdf' });
  await say({ t: 'open', id: list[0].id }); await tick();
  await say({ t: 'open', id: list[1].id }); await tick();
  assert.deepEqual(opened, ['Bach/Menuett.pdf', 'Lied.pdf']);
  assert.deepEqual(sent.filter((m) => m.t === 'openfail').map((m) => m.id), [list[1].id]);
  await say({ t: 'list' }); await tick();
  assert.equal(sent.filter((m) => m.t === 'pieces').at(-1).list[0].id, list[0].id, 'Kennungen bleiben, solange das Fenster offen ist');
  settings.tabletShelf = false;
  await say({ t: 'open', id: list[0].id });
  assert.equal(opened.length, 2, 'Schalter wieder aus');
});

test('Regal am Tablet: Suche, Mappe, Demos hinten', () => {
  const list = [['Zug', 'B'], ['Kleines Menuett', '', 'demo-pdf'], ['Arie 10', 'A'], ['Arie 2', 'A']].map(([name, folder, kind = 'score']) => ({ name, folder, kind }));
  const names = (...a) => pick(list, ...a).map((p) => p.name);
  assert.deepEqual(names([]), ['Arie 2', 'Arie 10', 'Zug', 'Kleines Menuett']);
  assert.deepEqual(names([], 'A'), ['Arie 2', 'Arie 10']);
  assert.deepEqual(pick([{ name: 'A', folder: '', kind: 'score', at: 1 }, { name: 'B', folder: '', kind: 'score', at: 2 }, { name: 'C', folder: '', kind: 'free', at: 3 }, { name: 'D', folder: '', kind: 'lesson' }], [], null, 'last').map((p) => p.name), ['B', 'A'], 'Zuletzt zuerst; Freies und der Kurs haben eigene Seiten');
  assert.deepEqual(names(['arie', '10'], 'B'), ['Arie 10'], 'Suche geht über alle Mappen');
});
