// Tests für die Korpus-Quelle OpenScore Lieder (tools/korpus/quellen/openscore-lieder.mjs) – ohne Netz, ohne MuseScore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  quelle, holen, holenMit, parseCorpusList, parseScoresYaml, kandidatenPfade, rawUrl, liedSlugs, slugTeil,
  komponistName, imslpNummer, mscxInfo, pdfSeiten, mposInfo, findMscore, startVarianten, liedRef,
  holenRepoMxl, hatKlavier,
} from '../tools/korpus/quellen/openscore-lieder.mjs';
import { parseMusicXML } from '../src/score/musicxml.js';

// --- kleine Fixtures -----------------------------------------------------------------------------

const mscx = ({ klavier = true, seiten = 1 } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="3.02">
  <Score>
    <metaTag name="arranger">Transcribed by x from IMSLP #10602 Source: https://imslp.org/wiki/Special:ReverseLookup/10602</metaTag>
    <metaTag name="composer">Franz Schubert</metaTag>
    <metaTag name="copyright">OpenScore (CC0)</metaTag>
    <Part><trackName>Voice</trackName><Instrument id="voice"><instrumentId>voice.vocals</instrumentId></Instrument></Part>
    ${klavier ? '<Part><trackName>Piano</trackName><Instrument id="piano"><longName>Pianoforte</longName><instrumentId>keyboard.piano</instrumentId></Instrument></Part>' : ''}
    <Staff id="1"><Measure>${'<LayoutBreak>\n          <subtype>line</subtype>\n          </LayoutBreak>'}</Measure>
    ${Array.from({ length: seiten - 1 }, () => '<Measure><LayoutBreak>\n          <subtype>page</subtype>\n          </LayoutBreak></Measure>').join('\n')}
    </Staff>
  </Score>
</museScore>
`;

const MUSICXML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1"><work><work-title>Test</work-title></work>
<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1">
<measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note></measure>
<measure number="2"><note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note></measure>
</part></score-partwise>
`;
const MPOS = '<score><elements><element id="0" x="1" y="1" sx="1" sy="1" page="0"/><element id="1" x="2" y="1" sx="1" sy="1" page="0"/></elements></score>';
const pdf = (n) => `%PDF-1.4\n1 0 obj << /Type /Pages /Count ${n} >> endobj\n${Array.from({ length: n }, (_, i) => `${i + 2} 0 obj << /Type /Page /Parent 1 0 R >> endobj`).join('\n')}\n%%EOF\n`;

const CORPUS = [
  { in: '../scores/Schubert,_Franz/_/Die_Forelle,_Op.32,_D550d/lc100.mscx', out: 'x' },
  { in: '../scores/Hensel,_Fanny_(Mendelssohn)/3_Lieder/1_Sehnsucht/lc200.mscx', out: 'x' },
  { in: '../scores/Arne,_Thomas/_/A_Glee/lc300.mscx', out: 'x' },
  { in: '../scores/Brahms,_Johannes/_/Lang/lc400.mscx', out: 'x' },
  { in: '../scores/Abt,_Franz/_/Ohne_Klavier/lc500.mscx', out: 'x' },
  { in: '../scores/../../etc/x/lc600.mscx', out: 'x' },
];
const YAML = `100:
  path: Schubert,_Franz/_/Die_Forelle,_Op.32,_D550d
  imslp: '#10602'
200:
  path: Hensel,_Fanny_(Mendelssohn)/3_Lieder/1_Sehnsucht
  imslp: '#12345'
300:
  path: Arne,_Thomas/_/A_Glee
  instruments: Soprano, Alto, Tenor, Bass
400:
  path: Brahms,_Johannes/_/Lang
500:
  path: Abt,_Franz/_/Ohne_Klavier
`;

/** Fake-fetch über eine Tabelle Pfad → Inhalt (alles andere 404). */
function fakeFetch(files) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const prefix = 'https://raw.githubusercontent.com/OpenScore/Lieder/main/';
    const rel = url.startsWith(prefix) ? url.slice(prefix.length).split('/').map(decodeURIComponent).join('/') : null;
    const body = rel !== null ? files[rel] : undefined;
    if (body === undefined) return new Response('404: Not Found', { status: 404 });
    return new Response(body, { status: 200 });
  };
  return { fn, calls };
}

function fakeKonverter(seiten = { default: 2 }) {
  const calls = [];
  return {
    calls,
    version: 'MuseScore 3.6.2',
    async umwandeln(mscxPath, outBase) {
      const src = await readFile(mscxPath, 'utf8');
      calls.push(src.length);
      const n = /Brahms|Lang/.test(src) ? seiten.lang ?? 9 : seiten.default;
      await writeFile(`${outBase}.musicxml`, MUSICXML);
      await writeFile(`${outBase}.pdf`, pdf(n));
      await writeFile(`${outBase}.mpos`, MPOS);
    },
  };
}

// --- Tests -------------------------------------------------------------------------------------

test('Quellen-Beschreibung ist vollständig', () => {
  assert.match(quelle.id, /^[a-z0-9-]+$/);
  assert.equal(quelle.lizenz, 'CC0-1.0');
  assert.equal(quelle.standard, true);
  assert.equal(quelle.stil, 'engraved');
  for (const k of ['titel', 'url', 'lizenzUrl', 'lizenzGeprueft', 'hinweis']) assert.ok(quelle[k], k);
});

test('Verzeichnis: nur gültige Pfade, keine Ausbrüche', () => {
  const l = parseCorpusList(JSON.stringify([...CORPUS, { in: '..\\scores\\a\\b\\c\\lc1.mscx' }, { in: '../scores/a/b/c/lc7.mscz' }, { in: 42 }]));
  assert.deepEqual(l.map((e) => e.id), ['100', '200', '300', '400', '500']);
  assert.equal(l[0].pfad, 'scores/Schubert,_Franz/_/Die_Forelle,_Op.32,_D550d/lc100.mscx');
  assert.throws(() => parseCorpusList('{}'), /Liste/);
});

test('scores.yaml wird gelesen', () => {
  const m = parseScoresYaml(YAML + "700:\n  title: 'It''s \"ok\"'\n");
  assert.equal(m.get('100').imslp, '#10602');
  assert.equal(m.get('300').instruments, 'Soprano, Alto, Tenor, Bass');
  assert.equal(m.get('700').title, 'It\'s "ok"');
  assert.equal(imslpNummer(m.get('100').imslp), '10602');
  assert.equal(imslpNummer('Transcribed from IMSLP #286538 Source'), '286538');
  assert.equal(imslpNummer(undefined), null);
});

test('raw-URLs werden kodiert, Pfad-Ausbrüche abgelehnt', () => {
  assert.equal(rawUrl('main', 'scores/Schröter,_Corona/_/Lied/lc1.mscx'),
    'https://raw.githubusercontent.com/OpenScore/Lieder/main/scores/Schr%C3%B6ter%2C_Corona/_/Lied/lc1.mscx');
  assert.throws(() => rawUrl('main', 'scores/../x'), /ungültig/);
  assert.throws(() => rawUrl('main', 'scores//x'), /ungültig/);
  assert.equal(liedRef({}), 'main');
  assert.equal(liedRef({ OPENSCORE_LIEDER_REF: 'a1b2c3d' }), 'a1b2c3d');
  assert.throws(() => liedRef({ OPENSCORE_LIEDER_REF: '../x' }), /ungültig/);
});

test('Ersatzpfade für umbenannte Komponisten-Ordner', () => {
  const [, hensel] = parseCorpusList(JSON.stringify(CORPUS));
  assert.deepEqual(kandidatenPfade(hensel, 'Hensel,_Fanny_(Mendelssohn)/3_Lieder/1_Sehnsucht'), [
    'scores/Hensel,_Fanny_(Mendelssohn)/3_Lieder/1_Sehnsucht/lc200.mscx',
    'scores/Hensel,_Fanny/3_Lieder/1_Sehnsucht/lc200.mscx',
  ]);
  const barnard = { id: '9', pfad: 'scores/Barnard,_Charlotte_Alington_-_aka_Claribel/_/The_Brook/lc9.mscx' };
  assert.deepEqual(kandidatenPfade(barnard, '../../x/y'), [barnard.pfad, 'scores/Barnard,_Charlotte_Alington/_/The_Brook/lc9.mscx']);
  assert.equal(komponistName('Barnard,_Charlotte_Alington_-_aka_Claribel').name, 'Charlotte Alington Barnard');
});

test('Slugs: ASCII, eindeutig, unabhängig von der Auswahl', () => {
  assert.equal(slugTeil('Gretchen_am_Spinnrade,_D.118'), 'gretchen-am-spinnrade-d-118');
  assert.equal(slugTeil('Die_schöne_Müllerin'), 'die-schoene-muellerin');
  assert.equal(slugTeil('L’âme_évaporée'), 'lame-evaporee');
  const e = parseCorpusList(JSON.stringify([
    { in: '../scores/Schubert,_Franz/_/Die_Forelle,_Op.32,_D550d/lc1.mscx' },
    { in: '../scores/Schubert,_Franz/Winterreise,_D.911/01_Gute_Nacht/lc2.mscx' },
    { in: '../scores/Schubert,_Franz/Other_Set/01_Gute_Nacht/lc3.mscx' },
    { in: '../scores/Schubert,_Franz/Set/1_Lied/lc4.mscx' },
    { in: '../scores/Schubert,_Franz/Set/1_Lied!/lc5.mscx' },
  ]));
  const s = liedSlugs(e);
  assert.equal(s.get('1'), 'lieder-schubert-die-forelle-op-32-d550d');
  assert.equal(s.get('2'), 'lieder-schubert-winterreise-d-911-01-gute-nacht');
  assert.equal(s.get('3'), 'lieder-schubert-other-set-01-gute-nacht');
  assert.equal(s.get('4'), 'lieder-schubert-set-1-lied-4');
  assert.equal(s.get('5'), 'lieder-schubert-set-1-lied-5');
  for (const v of s.values()) assert.match(v, /^[a-z0-9-]+$/);
});

test('.mscx: Klavier und Seitenumbrüche erkennen', () => {
  const a = mscxInfo(mscx({ seiten: 3 }));
  assert.equal(a.klavier, true);
  assert.equal(a.seitenumbrueche, 2);
  assert.equal(a.zeilenumbrueche, 1);
  assert.equal(a.meta.copyright, 'OpenScore (CC0)');
  assert.equal(mscxInfo(mscx({ klavier: false })).klavier, false);
  assert.throws(() => mscxInfo('<html>'), /keine MuseScore-Datei/);
});

test('PDF-Seiten und Taktpositionen zählen', () => {
  assert.equal(pdfSeiten(new TextEncoder().encode(pdf(3))), 3);
  assert.equal(pdfSeiten(new TextEncoder().encode('kein pdf')), 0);
  assert.deepEqual(mposInfo(MPOS), { takte: 2, seiten: 1 });
});

test('MuseScore wird über MSCORE gefunden', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-mscore-'));
  try {
    const exe = join(dir, 'mscore');
    await writeFile(exe, '');
    assert.equal(findMscore({ MSCORE: exe, PATH: '' }, 'linux'), exe);
    assert.throws(() => findMscore({ MSCORE: 'mscore' }, 'linux'), /vollständiger Pfad/);
    assert.throws(() => findMscore({ MSCORE: join(dir, 'fehlt') }, 'linux'), /keine Datei/);
    assert.equal(findMscore({ PATH: dir }, 'linux'), exe);
    assert.equal(findMscore({ PATH: '' }, 'linux'), null);
    const pf = join(dir, 'pf');
    await mkdir(join(pf, 'MuseScore 4', 'bin'), { recursive: true });
    await writeFile(join(pf, 'MuseScore 4', 'bin', 'MuseScore4.exe'), '');
    assert.equal(findMscore({ ProgramFiles: pf, PATH: '' }, 'win32'), join(pf, 'MuseScore 4', 'bin', 'MuseScore4.exe'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Linux ohne Bildschirm: offscreen, dann xvfb-run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-xvfb-'));
  try {
    await writeFile(join(dir, 'xvfb-run'), '');
    const v = startVarianten('/opt/ms/AppRun', { PATH: dir, LANG: 'C' }, 'linux');
    assert.deepEqual(v.map((x) => x.name), ['offscreen', 'xvfb-run']);
    assert.equal(v[0].env.QT_QPA_PLATFORM, 'offscreen');
    assert.equal(v[0].env.MU_QT_QPA_PLATFORM, 'offscreen');
    assert.equal(v[0].env.LANG, 'C.UTF-8');
    assert.deepEqual(v[1].prefix, ['-a', '/opt/ms/AppRun']);
    assert.deepEqual(startVarianten('/opt/ms/AppRun', { DISPLAY: ':0', PATH: dir }, 'linux').map((x) => x.name), ['direkt']);
    assert.deepEqual(startVarianten('C:\\MS\\MuseScore4.exe', { PATH: '' }, 'win32').map((x) => x.name), ['direkt']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('holen(): Lieder mit Klavier, sortiert, begrenzt, mit Cache', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'leggio-lieder-'));
  try {
    const files = {
      'data/corpus_conversion.json': JSON.stringify(CORPUS),
      'data/scores.yaml': YAML,
      'scores/Schubert,_Franz/_/Die_Forelle,_Op.32,_D550d/lc100.mscx': mscx(),
      'scores/Hensel,_Fanny/3_Lieder/1_Sehnsucht/lc200.mscx': mscx(), // nur unter dem neuen Ordnernamen
      'scores/Arne,_Thomas/_/A_Glee/lc300.mscx': mscx({ klavier: false }),
      'scores/Brahms,_Johannes/_/Lang/lc400.mscx': mscx({ seiten: 2 }).replace('Franz Schubert', 'Brahms'),
      'scores/Abt,_Franz/_/Ohne_Klavier/lc500.mscx': mscx({ klavier: false }),
    };
    const f = fakeFetch(files);
    const k = fakeKonverter();
    const logs = [];
    const ctx = { cache, tmp: join(cache, 'tmp'), fetch: f.fn, log: (m) => logs.push(m), max: 10 };
    const got = [];
    for await (const s of holenMit(ctx, { konverter: k, env: {} })) got.push(s);

    // Arne: laut scores.yaml ohne Klavier → nicht geladen; Abt: in der Datei ohne Klavier; Brahms: 9 Seiten
    assert.deepEqual(got.map((s) => s.basis), ['lieder-hensel-1-sehnsucht', 'lieder-schubert-die-forelle-op-32-d550d']);
    assert.ok(!f.calls.some((u) => u.includes('lc300')), 'Arne nicht geladen');
    const [hensel, forelle] = got;
    assert.equal(forelle.variante, 'original-druck');
    assert.equal(forelle.komponist, 'Franz Schubert');
    assert.equal(forelle.titel, 'Die Forelle, Op.32, D550d');
    assert.equal(forelle.imslp, 'https://imslp.org/wiki/Special:ReverseLookup/10602');
    assert.match(forelle.url, /^https:\/\/raw\.githubusercontent\.com\/OpenScore\/Lieder\/main\/scores\/Schubert%2C_Franz\//);
    assert.equal(hensel.titel, '3 Lieder: 1 Sehnsucht');
    assert.match(hensel.url, /Hensel%2C_Fanny\/3_Lieder/);
    assert.ok(forelle.pdf instanceof Uint8Array && pdfSeiten(forelle.pdf) === 2);
    assert.equal(parseMusicXML(forelle.musicxml).measures.length, 2);
    assert.equal(k.calls.length, 3, 'Forelle, Hensel und Brahms umgewandelt');
    assert.ok(logs.some((l) => /2 geliefert; übersprungen: 2 ohne Klavier, 1 zu lang/.test(l)), logs.join('\n'));

    // Zweiter Lauf: alles aus dem Cache, kein Netz, kein MuseScore; max greift
    const f2 = fakeFetch({});
    const k2 = fakeKonverter();
    const again = [];
    for await (const s of holenMit({ ...ctx, fetch: f2.fn, max: 1 }, { konverter: k2, env: {} })) again.push(s.basis);
    assert.deepEqual(again, ['lieder-hensel-1-sehnsucht']);
    assert.equal(f2.calls.length, 0);
    assert.equal(k2.calls.length, 0);

    // Größeres Seitenlimit: Brahms (Vorlage 2 Seiten, gesetzt 9) kommt dazu, ohne neu umzuwandeln
    const k3 = fakeKonverter();
    const more = [];
    for await (const s of holenMit({ ...ctx, fetch: f2.fn, maxSeiten: 10 }, { konverter: k3, env: {} })) more.push(s.basis);
    assert.deepEqual(more, ['lieder-brahms-lang', 'lieder-hensel-1-sehnsucht', 'lieder-schubert-die-forelle-op-32-d550d']);
    assert.equal(k3.calls.length, 0);
  } finally { await rm(cache, { recursive: true, force: true }); }
});

test('holen() ohne MuseScore liefert nichts und sagt warum', async () => {
  const saved = { MSCORE: process.env.MSCORE };
  const cache = await mkdtemp(join(tmpdir(), 'leggio-lieder-'));
  try {
    process.env.MSCORE = join(cache, 'gibt-es-nicht.exe');
    const logs = [];
    const got = [];
    for await (const s of holen({ cache, tmp: cache, fetch: () => { throw new Error('kein Netz im Test'); }, log: (m) => logs.push(m), max: 3 })) got.push(s);
    assert.equal(got.length, 0);
    assert.match(logs.join('\n'), /MSCORE zeigt auf keine Datei/);
  } finally {
    if (saved.MSCORE === undefined) delete process.env.MSCORE; else process.env.MSCORE = saved.MSCORE;
    await rm(cache, { recursive: true, force: true });
  }
});

/** Minimaler ZIP-Schreiber (nur „stored“, CRC 0 – der Leser prüft sie nicht). */
function storedZip(entries) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name), data = enc.encode(e.text);
    const local = new Uint8Array(30 + name.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true);
    dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true); dv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true); cen.set(name, 46);
    parts.push(local, data); central.push(cen);
    offset += local.length + data.length;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, size, true); ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}
const mxl = (xml) => storedZip([
  { name: 'META-INF/container.xml', text: '<?xml version="1.0"?><container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>' },
  { name: 'score.xml', text: xml },
]);

test('ohne MuseScore: Repo-MusicXML (.mxl) als Referenz ohne PDF, nur mit Klavier und begrenzter Länge', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'leggio-lieder-mxl-'));
  try {
    const ohneKlavier = MUSICXML.replace('<part-name>Piano</part-name>', '<part-name>Voice</part-name>');
    const lang = MUSICXML.replace(/(<measure number="2">[\s\S]*?<\/measure>)/, (m) => Array.from({ length: 200 }, () => m).join(''));
    const f = fakeFetch({
      'data/corpus_conversion.json': JSON.stringify(CORPUS),
      'data/scores.yaml': YAML,
      'scores/Schubert,_Franz/_/Die_Forelle,_Op.32,_D550d/lc100.mxl': mxl(MUSICXML),
      'scores/Hensel,_Fanny/3_Lieder/1_Sehnsucht/lc200.mxl': mxl(ohneKlavier),
      'scores/Brahms,_Johannes/_/Lang/lc400.mxl': mxl(lang),
    });
    const got = [], logs = [];
    for await (const s of holenRepoMxl({ cache, fetch: f.fn, log: (m) => logs.push(m), max: 5, maxSeiten: 4 }, { env: {} })) got.push(s);
    assert.deepEqual(got.map((s) => s.basis), ['lieder-schubert-die-forelle-op-32-d550d']);
    const [s] = got;
    assert.equal(s.werk, 'openscore-lieder-100');
    assert.equal(s.pdf, undefined);
    assert.equal(s.variante, 'referenz');
    assert.equal(parseMusicXML(s.musicxml).measures.length, 2);
    assert.equal(s.imslp, 'https://imslp.org/wiki/Special:ReverseLookup/10602');
    assert.match(logs.join('\n'), /1 geliefert/);
    assert.ok(hatKlavier(MUSICXML));
    assert.ok(!hatKlavier(ohneKlavier));
  } finally { await rm(cache, { recursive: true, force: true }); }
});
