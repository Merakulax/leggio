// Noten mit dem Tablet fotografieren: Blatt finden, geradeziehen, PDF daraus, einen Takt genauer scannen, was der Tablet-Server annimmt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { imagePdf, jpegSize } from '../src/scan/imagepdf.js';
import { edgesAround, findPage, flatten } from '../src/scan/flatten.js';
import { barFrom, compareBar, prepareBar, putBar } from '../src/scan/refine.js';
import { currentReading } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';
import { analyzePage, toGray } from '../src/omr/staffdetect.js';
import { LAGEN, photograph } from '../tools/fotosim.mjs';
import { ANALYSIS_WIDTH, loadRenderLibs, renderAvailable, renderPdf } from '../tools/bench/render.mjs';
import { createServer } from '../tools/serve.mjs';
import { createScanLog } from '../tools/scanlog.mjs';
import { freshScans } from '../src/library.js';
import { apart, changedBars } from '../tools/testscans.mjs';

const canRender = await renderAvailable(), skip = canRender ? false : 'pdfjs-dist/@napi-rs/canvas nicht installiert';
const pdf = () => readFile(new URL('../samples/frei/petzold-menuett-g-dur.pdf', import.meta.url));

/** So viel JPEG, wie der Server ansieht: Kopf mit Größe. */
const jpeg = (width = 40, height = 60) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9]);

test('JPEG-Kopf: Größe, Graubild, Fremdes', () => {
  assert.deepEqual(jpegSize(jpeg(2448, 3264)), { width: 2448, height: 3264, parts: 3 });
  assert.equal(jpegSize(Buffer.from('%PDF-1.4 und noch etwas')), null);
  assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0xff])), null);
  assert.equal(jpegSize(jpeg(0, 60)), null);
});

test('Fotos werden eine PDF mit einer Seite je Foto', { skip }, async () => {
  const { canvas } = await loadRenderLibs(), photo = (w, h) => { const cv = canvas.createCanvas(w, h), c = cv.getContext('2d'); c.fillStyle = 'white'; c.fillRect(0, 0, w, h); c.fillStyle = 'black'; c.fillRect(0, 0, w, h / 2); return cv.toBuffer('image/jpeg'); };
  const pages = await renderPdf(imagePdf([photo(200, 300), photo(300, 200)]), { width: 400 });
  assert.deepEqual(pages.map((p) => [p.gray.width, p.gray.height]), [[400, 600], [400, 267]]);
  const at = (p, y) => p.gray.data[Math.round(p.gray.height * y) * 400 + 200];
  assert.ok(at(pages[0], 0.25) < 20 && at(pages[0], 0.75) > 235, 'steht richtig herum');
  assert.throws(() => imagePdf([Buffer.from('kein Foto')]));
});

test('Blatt im Foto finden: schräg, dunkel, verrauscht; ohne Rand lieber das ganze Foto', { skip }, async () => {
  const [page] = await renderPdf(await pdf(), { width: 1300 });
  for (const [lage, noise, sure] of [['ruhig', 4, true], ['schraeg', 12, true], ['buch', 20, true], ['randlos', 5, false]]) {
    const photo = photograph(page.gray, { ...LAGEN[lage], noise }, { seed: 5, width: 1000, height: 1333 }), found = findPage(photo);
    assert.equal(found.sure, sure, lage);
    if (!sure) { assert.deepEqual(found.quad, [[0, 0], [1000, 0], [1000, 1333], [0, 1333]]); continue; }
    const off = Math.max(...found.quad.map((c, i) => Math.hypot(c[0] - photo.corners[i][0], c[1] - photo.corners[i][1])));
    assert.ok(off < 40, `${lage}: Ecke ${off.toFixed(0)} Pixel daneben`);
  }
});

test('Geradegezogen: alle Zeilen sind da und die Notenlinien liegen waagerecht', { skip }, async () => {
  const [page] = await renderPdf(await pdf(), { width: 1800 });
  const photo = photograph(page.gray, LAGEN.schraeg, { seed: 5, width: 1600, height: 2133 }), flat = flatten(photo, findPage(photo).quad, { width: ANALYSIS_WIDTH });
  const seen = analyzePage({ data: toGray(flat.data, flat.width, flat.height), width: flat.width, height: flat.height });
  assert.deepEqual([seen.systems.length, seen.staves.length], [page.analysis.systems.length, page.analysis.staves.length]);
  const before = page.gray.height / page.gray.width, after = flat.height / flat.width;
  assert.ok(Math.abs(after / before - 1) < 0.06, `Seitenverhältnis ${after.toFixed(2)} statt ${before.toFixed(2)}`);
});

// ---------------------------------------------------------------- Einen Takt genauer scannen

const STEPS = 'CDEFGAB';
/** Klavierstück: je Takt vier Viertel rechts, eine Ganze links. change: vor diesem Takt wechselt links der Schlüssel. */
function score(bars, { change = -1 } = {}) {
  const note = (p, type, dur, staff, voice) => `<note><pitch><step>${p[0]}</step><octave>${p[1]}</octave></pitch><duration>${dur}</duration><voice>${voice}</voice><type>${type}</type><staff>${staff}</staff></note>`;
  return `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bars.map((notes, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'}${i === change ? '<attributes><clef number="2"><sign>G</sign><line>2</line></clef></attributes>' : ''}${notes.map((p) => note(p, 'quarter', 1, 1, 1)).join('')}<backup><duration>4</duration></backup>${note([notes[0][0], '3'], 'whole', 4, 2, 5)}</measure>`).join('')}</part></score-partwise>`;
}
const tune = Array.from({ length: 6 }, (_, i) => [0, 2, 4, 1].map((k) => `${STEPS[(i * 3 + k) % 7]}${4 + (i % 2)}`));
const swap = (at, notes) => tune.map((b, i) => (i === at ? notes : b));

test('Blattrand von den Notenzeilen aus: die nächste lange Kante, jede Seite für sich', () => {
  const width = 1200, height = 1600, data = new Uint8ClampedArray(width * height * 4).fill(255);
  const box = (x0, y0, x1, y1, c) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set(c, 4 * (y * width + x)); };
  box(0, 0, width, height, [120, 130, 150]); box(100, 0, 1000, 1500, [235, 230, 220]); // Tisch, Blatt; oben reicht es bis an den Bildrand
  const staves = [200, 500, 800, 1100].map((top) => ({ x0: 200, x1: 900, top, bottom: top + 60, spacing: 15 }));
  for (const s of staves) for (let i = 0; i < 5; i++) box(s.x0, s.top + 15 * i, s.x1, s.top + 15 * i + 2, [20, 20, 20]);
  const [left, top, right, bottom] = edgesAround({ data, width, height }, staves);
  for (const [e, want] of [[left, 100], [right, 1000], [bottom, 1500]]) assert.ok(Math.abs(e.at + e.slope * 600 - want) < 12, `${e.at} statt ${want}`);
  assert.equal(top, null);
});

test('Lesung eines Streifens: der richtige Takt, sonst lieber keiner', () => {
  const wrong = score(swap(2, ['C4', 'C4', 'C4', 'C4'])), strip = { bars: [1, 2, 3] };
  const { reading } = barFrom(score(tune.slice(1, 4)), strip, 2, wrong);
  assert.deepEqual(reading, currentReading(score(tune), extractNotes(score(tune)), 2));
  assert.equal(barFrom(score(tune.slice(1, 5)), strip, 2, wrong).problem, 'count', 'ein Takt zu viel');
  assert.equal(barFrom(score(tune.slice(2, 5)), strip, 2, wrong).problem, 'shifted', 'das sind die Takte daneben');
});

test('Vorzeichen am Zeilenanfang übersehen: Es gilt die Tonart des Stücks, außer der Anfang ist selbst auf dem Foto', () => {
  const inG = (x) => x.replace('<fifths>0', '<fifths>1'), sharp = (x) => x.replaceAll('<step>F</step>', '<step>F</step><alter>1</alter>');
  const bars = [['F4', 'G4', 'A4', 'F4'], ['G4', 'F5', 'E4', 'D4']], now = sharp(inG(score(bars))), seen = score(bars), strip = { bars: [0, 1] };
  const right = (s) => s.reading.staves[0].voices[0].map((n) => n.pitch);
  assert.deepEqual(right(barFrom(seen, strip, 1, now)), ['G4', 'F#5', 'E4', 'D4']);
  assert.deepEqual(right(barFrom(seen, { ...strip, start: true }, 1, now)), ['G4', 'F5', 'E4', 'D4']);
  const natural = seen.replace(/(<octave>5<\/octave><\/pitch><duration>1<\/duration><voice>1<\/voice><type>quarter<\/type>)/, '$1<accidental>natural</accidental>');
  assert.deepEqual(right(barFrom(natural, strip, 1, now)), ['G4', 'F5', 'E4', 'D4'], 'gedrucktes Auflösungszeichen bleibt');
});

test('Übernehmen ändert nur diesen Takt und behält das Takt-Layout', async () => {
  const wrong = score(swap(2, ['C4', 'C4', 'C4', 'C4'])), right = score(tune), reading = currentReading(right, extractNotes(right), 2);
  assert.ok(compareBar(wrong, 2, reading).lines.length);
  assert.equal(compareBar(right, 2, reading).diff.length, 0);
  const entry = { xml: wrong, layout: { measureCount: 6, scoreKey: 'alt' }, review: { edited: ['2:1', '3:1'], proposals: [[2, {}], [4, {}]], reviewed: [0] } };
  const out = await putBar(entry, 2, reading, async (x) => `neu${x.length}`, 'jetzt'), now = extractNotes(out.xml);
  for (let mi = 0; mi < 6; mi++) assert.deepEqual(currentReading(out.xml, now, mi), currentReading(right, extractNotes(right), mi), `Takt ${mi + 1}`);
  assert.deepEqual([out.layout.scoreKey, out.review.edited, out.review.proposals.map(([k]) => k), out.review.reviewed], [`neu${out.xml.length}`, ['3:1'], [4], [0, 2]]);
  assert.equal(entry.xml, wrong, 'der alte Stand bleibt');
});

test('Nahfoto: findet den Takt auf der Seite, sagt bei einem anderen Blatt nein', { skip }, async () => {
  const [page] = await renderPdf(await pdf()), [big] = await renderPdf(await pdf(), { width: 3600 }), { gray, analysis } = page, sys = analysis.systems[2], W = gray.width;
  // Sechs gleich breite Kästen genügen: Gesucht wird nach dem Bild, nicht nach den Noten
  const layout = { systems: [{ page: 1, top: sys.top / gray.height, bottom: sys.bottom / gray.height, headerX1: (sys.x0 + 90) / W }], measures: Array.from({ length: 6 }, (_, i) => ({ system: 0, x0: (sys.x0 + ((sys.x1 - sys.x0) * i) / 6) / W, x1: (sys.x0 + ((sys.x1 - sys.x0) * (i + 1)) / 6) / W })) };
  const shot = (s) => { // die rechten zwei Drittel der Zeile, leicht schräg
    const k = 2, x0 = Math.round((s.x0 + (s.x1 - s.x0) * 0.3) * k), w = Math.round((s.x1 - s.x0) * 0.74 * k), h = Math.round(w * 0.75), y0 = Math.round(((s.top + s.bottom) / 2) * k - h / 2), cut = { width: w, height: h, data: new Uint8Array(w * h).fill(255) };
    for (let y = Math.max(0, -y0); y < h && y0 + y < big.gray.height; y++) for (let x = 0; x < w && x0 + x < big.gray.width; x++) cut.data[y * w + x] = big.gray.data[(y0 + y) * big.gray.width + x0 + x];
    const f = flatten(photograph(cut, { ...LAGEN.randlos, fill: 1.05 }, { seed: 3, width: 1800, height: 1350 }), null, { width: 1800 });
    return { data: toGray(f.data, f.width, f.height), width: f.width, height: f.height };
  };
  const photo = shot(sys), got = prepareBar({ page: gray, photo, layout, mi: 4, xml: score(tune) });
  assert.equal(got.problem, undefined);
  assert.ok(got.strips[0].bars.includes(4) && got.strips[0].bars[0] > 0, 'der Zeilenanfang fehlt auf dem Foto');
  assert.deepEqual(got.strips.at(-1).bars, [4], 'zur Not der Takt allein');
  assert.ok(got.strips.every((s) => s.img.width >= 1800 && s.img.height >= 1200), 'groß genug für homr');
  // Wechselt der Schlüssel mitten in der Zeile, gehören die Takte davor mit aufs Bild
  const turned = prepareBar({ page: gray, photo, layout, mi: 4, xml: score(tune, { change: 1 }) });
  assert.deepEqual([turned.strips[0].bars[0], turned.strips.at(-1).bars], [0, [0, 1, 2, 3, 4]]);
  assert.equal(prepareBar({ page: gray, photo, layout, mi: 0, xml: score(tune) }).problem, 'cut', 'nicht mit auf dem Foto');
  assert.ok(['other', 'lines'].includes(prepareBar({ page: gray, photo: shot(analysis.systems[4]), layout, mi: 4, xml: score(tune) }).problem));
  assert.equal(prepareBar({ page: gray, photo, layout: { systems: [], measures: [] }, mi: 0, xml: score(tune) }).problem, 'page');
});

// ---------------------------------------------------------------- Server

const freePort = () => new Promise((r) => { const s = createNetServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('Tablet-Server: Fotos nur mit Schalter, nur Fotos und PDFs, nur vollständig', { timeout: 20000 }, async (t) => {
  const port = await freePort(), H = { 'X-Leggio': '1' }, cfgDir = await mkdtemp(join(tmpdir(), 'leggio-tab-')), noten = await mkdtemp(join(tmpdir(), 'leggio-noten-'));
  await writeFile(join(cfgDir, 'config.json'), JSON.stringify({ libraryDir: noten }));
  const srv = createServer(resolve(fileURLToPath(new URL('..', import.meta.url))), port, { cfgDir, lanPort: await freePort(), addresses: () => [{ address: '127.0.0.1', name: 'Test' }] });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  const ac = new AbortController();
  t.after(() => { ac.abort(); srv.close(); srv.closeAllConnections(); });
  const local = (path, body) => fetch(`http://localhost:${port}/api/tablet${path}`, { headers: H, ...(body === undefined ? {} : { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  const st = await (await local('/start', '')).json(), lan = st.urls[0].url.slice(0, -1);
  const join1 = await fetch(`${lan}/pair`, { method: 'POST', headers: H, body: JSON.stringify({ code: st.pairing.code }) });
  const C = { ...H, Cookie: join1.headers.get('set-cookie').split(';')[0] };
  const photo = async (id, n, body = jpeg(), headers = C) => (await fetch(`${lan}/tablet/photo?id=${id}&n=${n}`, { method: 'POST', headers, body })).status;
  const send = async (m) => (await fetch(`${lan}/tablet/scan`, { method: 'POST', headers: C, body: JSON.stringify(m) })).status;
  const tell = (m) => fetch(`${lan}/tablet/msg`, { method: 'POST', headers: C, body: JSON.stringify(m) });

  const res = await fetch(`http://localhost:${port}/api/tablet/stream?host=h`, { headers: H, signal: ac.signal }), rd = res.body.getReader(), dec = new TextDecoder(), heard = [];
  (async () => { let buf = ''; for (;;) { const { value, done } = await rd.read(); if (done) return; buf += dec.decode(value, { stream: true }); for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) heard.push(JSON.parse(buf.slice(0, i))); } })().catch(() => {});
  const got = async (kind) => { for (let i = 0; i < 100; i++) { const at = heard.findIndex((m) => m.t === kind); if (at >= 0) return heard.splice(at, 1)[0]; await new Promise((r) => setTimeout(r, 10)); } return null; };
  assert.equal((await got('hello')).adding, false);

  assert.equal(await photo('kennung-1', 0), 403, 'Schalter aus');
  await local('/msg?host=h', { t: 'adding', on: true });
  assert.equal(await photo('kennung-1', 0, jpeg(), H), 401, 'nicht gekoppelt');
  assert.equal(await photo('kennung-1', 0, 'Text'), 415);
  assert.equal(await photo('kennung-1', 1, '%PDF-1.4'), 415, 'eine PDF nur allein');
  for (const [id, n] of [['../x', 0], ['kennung-1', -1], ['kennung-1', 60], ['kennung-1', '']]) assert.equal(await photo(id, n), 400, `${id} ${n}`);
  assert.equal(await photo('kennung-1', 0), 202);
  assert.equal(await send({ id: 'kennung-1', n: 2, name: 'Lied' }), 409, 'Seite 2 fehlt');
  assert.equal(await photo('kennung-1', 1, jpeg(80, 90)), 202);
  assert.equal(await send({ id: 'kennung-1', n: 2, name: 'Lied', path: '../../weg' }), 202);
  assert.deepEqual(await got('scan'), { t: 'scan', id: 'kennung-1', n: 2, kind: 'jpg', name: 'Lied' }, 'nur was gebraucht wird');
  assert.equal(await photo('kennung-1', 1), 409, 'danach nicht mehr zu ändern');
  assert.deepEqual(Buffer.from(await (await local('/photo?id=kennung-1&n=1')).arrayBuffer()), jpeg(80, 90));

  await tell({ t: 'openscan', id: 'kennung-1' });
  await local('/msg?host=h', { t: 'scanned', id: 'kennung-1', state: 'stored' });
  assert.equal((await local('/photo?id=kennung-1&n=1')).status, 404, 'abgeholt, also nicht länger im Speicher');
  await tell({ t: 'openscan', id: 'kennung-1' });
  assert.equal((await got('openscan')).id, 'kennung-1');
  assert.equal(heard.some((m) => m.t === 'openscan'), false, 'vor dem Speichern gab es nichts zu öffnen');

  assert.equal(await photo('kennung-2', 0), 202);
  assert.equal(await send({ id: 'kennung-2', n: 1, piece: 'fremd', mi: 3 }), 409, 'Takt nur im offenen Stück');

  // Test-Scans: nur mit dem eigenen Schalter, Namen bestimmt der Server, Fremdes bleibt draußen
  const trace = async (q, body, headers = C) => (await fetch(`${lan}/tablet/trace?${q}`, { method: 'POST', headers, body })).status;
  assert.equal(await trace('id=kennung-3', '{}'), 403, 'Schalter aus');
  await assert.rejects(readdir(join(noten, '.leggio')), 'bisher nichts aufgehoben');
  await local('/msg?host=h', { t: 'adding', on: true, keep: true });
  assert.equal(await trace('id=kennung-3', '{}', H), 401);
  assert.equal(await trace('id=../../weg', '{}'), 400);
  assert.equal(await trace('id=kennung-3&n=../x', jpeg()), 400);
  assert.equal(await trace('id=kennung-3&n=0', '<html>'), 415);
  assert.equal(await photo('kennung-3', 0), 202);
  assert.equal(await send({ id: 'kennung-3', n: 1, name: 'Lied' }), 202);
  assert.equal(await trace('id=kennung-3', '{"photos":[]}'), 202);
  assert.equal(await trace('id=kennung-3&n=0', jpeg(300, 200)), 202);
  assert.equal((await (await local('/trace?id=kennung-3&file=laptop.json', '{}')).json()).ok, true);
  assert.notEqual((await local('/trace?id=kennung-3&file=..%2Fweg.json', '{}')).status, 200);
  const kept = join(noten, '.leggio', 'scans'), [folder, ...more] = await readdir(kept);
  assert.equal(more.length, 0, 'ein Scan, ein Ordner');
  assert.match(folder, /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_kennung-3$/);
  assert.deepEqual((await readdir(join(kept, folder))).sort(), ['foto-1.jpg', 'gerade-1.jpg', 'laptop.json', 'tablet.json']);
  await tell({ t: 'takebar', id: 'kennung-2', on: true });

  // Am Laptop übernimmt ein anderes Fenster (Seite gewechselt, neu geladen): Angefangenes geht dort weiter
  assert.equal(await photo('kennung-4', '0&of=2'), 202);
  assert.deepEqual(await got('coming'), { t: 'coming', n: 1, of: 2 });
  assert.equal(await photo('kennung-4', '1&of=2'), 202);
  assert.equal(await send({ id: 'kennung-4', n: 2, name: 'Zwei' }), 202);
  const stored = { name: 'Lied', path: 'Lied.pdf', hash: 'abc' };
  await local('/msg?host=h', { t: 'scanned', id: 'kennung-3', state: 'stored', name: 'Lied', piece: stored });
  heard.length = 0;
  const res2 = await fetch(`http://localhost:${port}/api/tablet/stream?host=neu`, { headers: H, signal: ac.signal }), rd2 = res2.body.getReader(), heard2 = [];
  (async () => { let buf = ''; for (;;) { const { value, done } = await rd2.read(); if (done) return; buf += new TextDecoder().decode(value); for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) heard2.push(JSON.parse(buf.slice(0, i))); } })().catch(() => {});
  assert.equal(await photo('kennung-5', 0), 403, 'bis das neue Fenster seinen Schalter meldet');
  await local('/msg?host=neu', { t: 'adding', on: true });
  for (let i = 0; i < 100 && heard2.filter((m) => m.t === 'scan').length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const again = Object.fromEntries(heard2.filter((m) => m.t === 'scan').map((m) => [m.id, m]));
  assert.deepEqual(again['kennung-3'].piece, stored, 'schon im Regal, nur noch mitlesen');
  assert.deepEqual([again['kennung-4'].n, again['kennung-4'].piece], [2, undefined], 'noch nicht abgeholt');
  assert.equal((await local('/photo?id=kennung-4&n=1')).status, 200);
  await local('/msg?host=neu', { t: 'adding', on: false });
  assert.equal((await local('/photo?id=kennung-4&n=1')).status, 404, 'ausgeschaltet heißt weg');
  assert.equal(await send({ id: 'kennung-2', n: 1, name: 'x' }), 403, 'Schalter wieder aus');
});

test('Test-Scans: voll ist voll, gelöscht wird nichts, nach einem Neustart geht es im selben Ordner weiter', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-noten-')), log = createScanLog(async () => dir, { most: 100 });
  assert.equal(await log.save('kennung-1', 'foto-1.jpg', Buffer.alloc(60)), true);
  assert.equal(await log.save('kennung-1', 'foto-2.jpg', Buffer.alloc(60)), false);
  const again = createScanLog(async () => dir, { most: 100 });
  assert.equal(await again.save('kennung-1', 'foto-3.jpg', Buffer.alloc(60)), false, 'zählt, was schon da liegt');
  assert.equal(await again.save('kennung-1', 'tablet.json', '{}'), true);
  const [folder, ...more] = await readdir(join(dir, '.leggio', 'scans'));
  assert.equal(more.length, 0);
  assert.deepEqual((await readdir(join(dir, '.leggio', 'scans', folder))).sort(), ['foto-1.jpg', 'tablet.json']);
});

test('Auswertung: Abstand der Ecken und seither geänderte Takte', () => {
  assert.equal(apart(null, [[0, 0], [0.9, 0], [1, 1], [0, 1]], [100, 200]).toFixed(1), '10.0');
  const before = score(tune), step = /<step>([A-G])<\/step>/.exec(before)[1];
  assert.deepEqual(changedBars(before, before), []);
  assert.deepEqual(changedBars(before, before.replace(`<step>${step}<`, `<step>${step === 'C' ? 'D' : 'C'}<`)).map((c) => c.mi), [0]);
});

test('Regal: vom Tablet Gekommenes steht oben, bis es einmal offen war', () => {
  const pieces = ['a', 'b', 'c', 'd'].map((hash) => ({ hash, path: `${hash}.pdf` }));
  const names = (recent) => freshScans(pieces, { a: 10, b: 30, c: 20 }, recent).map((p) => p.hash).join('');
  assert.equal(names([]), 'bca');
  assert.equal(names([{ hash: 'b', at: 31 }, { libPath: 'c.pdf', at: 25 }, { hash: 'a', at: 5 }]), 'a');
});
