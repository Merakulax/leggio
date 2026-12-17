// Tests für die Korpus-Quelle OLiMPiC (tools/korpus/quellen/olimpic-scanned.mjs) – ohne Netz, mit
// einer winzigen, hier erzeugten Fixture (zwei Systeme auf zwei Seiten, Tar-Archiv mit bösen Namen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';
import {
  quelle, holen, entpacken, tarEintraege, systemeVerbinden, liederMetadaten, namenAusPfad,
  pngGroesse, pngRohdaten, liedAlsStueck, LIEDER, ARCHIV,
} from '../tools/korpus/quellen/olimpic-scanned.mjs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { compareScores } from '../src/score/compare.js';

let PDFDocument = null;
try { ({ PDFDocument } = await import('pdf-lib')); } catch { /* optional */ }

// --- Fixture-Bausteine -------------------------------------------------------------------------

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(typ, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(typ, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** Graues 8-bit-PNG w×h mit einer schwarzen Linie in der Mitte (tiefe 1: Schwarzweiß-PNG). */
function png(w, h, tiefe = 8) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = tiefe; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const zeile = tiefe === 8 ? w : Math.ceil(w / 8);
  const roh = Buffer.alloc((zeile + 1) * h, 0xff);
  for (let y = 0; y < h; y++) roh[y * (zeile + 1)] = 0; // Filter „None“
  if (tiefe === 8) roh.fill(0, (h >> 1) * (w + 1) + 1, (h >> 1) * (w + 1) + 1 + w);
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(roh)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

/** Ein System wie im Datensatz: score-partwise, ein Part „P2“, Takte ab `ab`, erste Note `ton`. */
function systemXml(ab, anzahl, ton) {
  const takte = [];
  for (let i = 0; i < anzahl; i++) {
    takte.push(`<measure number="${ab + i}" width="300">${i === 0 ? `
      <print><staff-layout number="2"><staff-distance>65</staff-distance></staff-layout></print>
      <attributes><divisions>12</divisions><key><fifths>0</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time>
        <staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>` : ''}
      <note><pitch><step>${ton}</step><octave>4</octave></pitch><duration>24</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <backup><duration>24</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>24</duration><voice>5</voice><type>half</type><staff>2</staff></note>
    </measure>`);
  }
  return `<?xml version='1.0' encoding='utf-8'?>
<score-partwise version="3.1"><part-list><score-part id="P2"><part-name>Piano</part-name></score-part></part-list><part id="P2">${takte.join('\n')}</part></score-partwise>`;
}

/** Tar (ustar) aus [{name, daten, typ?}] bauen; Name > 100 Zeichen über GNU-„L“-Eintrag. */
function tar(eintraege) {
  const bloecke = [];
  const kopf = (name, size, flag) => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 99), 0, 'utf8');
    h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(size.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write(flag, 156);
    h.write('ustar\0', 257); h.write('00', 263);
    h.fill(32, 148, 156);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
  };
  const daten = (d) => [d, Buffer.alloc((512 - (d.length % 512)) % 512)];
  for (const e of eintraege) {
    const d = Buffer.from(e.daten ?? '');
    if (Buffer.byteLength(e.name) > 99) {
      const n = Buffer.from(`${e.name}\0`);
      bloecke.push(kopf('././@LongLink', n.length, 'L'), ...daten(n));
    }
    bloecke.push(kopf(e.name, d.length, e.typ ?? '0'), ...daten(d));
  }
  bloecke.push(Buffer.alloc(1024));
  return Buffer.concat(bloecke);
}

const W = ARCHIV.wurzel;
const SCORES_YAML = `4242:
  path: Brahms,_Johannes/9_Lieder_und_Gesänge,_Op.32/03_Ich_schleich_umher_betrübt
  imslp: '#09751'
  set_id: 1
5069066:
  path: Abbott,_Jane_Bingham/_/Just_for_Today
  imslp: '#97709'
`;

async function datensatzOrdner(dir) {
  const w = join(dir, W);
  await mkdir(join(w, 'samples', '4242'), { recursive: true });
  await writeFile(join(w, 'samples.test.txt'), 'samples/4242/p2-s1\nsamples/4242/p1-s1\n');
  await writeFile(join(w, 'samples.dev.txt'), '');
  await writeFile(join(w, 'samples', '4242', 'p1-s1.musicxml'), systemXml(1, 2, 'E'));
  await writeFile(join(w, 'samples', '4242', 'p1-s1.png'), png(40, 12));
  await writeFile(join(w, 'samples', '4242', 'p2-s1.musicxml'), systemXml(3, 3, 'G'));
  await writeFile(join(w, 'samples', '4242', 'p2-s1.png'), png(30, 10));
  return w;
}

// --- Tests -------------------------------------------------------------------------------------

test('Quelle: Pflichtfelder und klare Lizenz', () => {
  assert.match(quelle.id, /^[a-z0-9-]+$/);
  assert.equal(quelle.lizenz, 'CC BY-SA 4.0');
  assert.match(quelle.lizenzUrl, /^https:\/\//);
  assert.match(quelle.url, /^https:\/\/github\.com\/ufal\/olimpic-icdar24$/);
  assert.equal(quelle.stil, 'scan');
  assert.equal(quelle.standard, true);
  assert.match(quelle.lizenzGeprueft, /^\d{1,2}\.\d{1,2}\.\d{4}: /);
  assert.match(ARCHIV.url, /^https:\/\/github\.com\/ufal\/olimpic-icdar24\/releases\/download\//);
  assert.match(ARCHIV.sha256, /^[0-9a-f]{64}$/);
  assert.match(LIEDER.url, /^https:\/\/raw\.githubusercontent\.com\/OpenScore\/Lieder\/[0-9a-f]{40}\//);
});

test('Tar lesen: Dateien, Ordner, lange Namen; Prüfsumme wird geprüft', async () => {
  const lang = `${W}/samples/1/${'x'.repeat(120)}.txt`;
  const t = tar([{ name: `${W}/`, typ: '5' }, { name: `${W}/README.md`, daten: 'hallo' }, { name: lang, daten: 'lang' }]);
  const liste = [];
  for await (const e of tarEintraege([t.subarray(0, 700), t.subarray(700)])) liste.push([e.name, e.typ, e.daten.toString()]);
  assert.deepEqual(liste, [[`${W}/`, 'ordner', ''], [`${W}/README.md`, 'datei', 'hallo'], [lang, 'datei', 'lang']]);
  const kaputt = Buffer.from(t); kaputt[0] ^= 1;
  await assert.rejects(async () => { for await (const _ of tarEintraege([kaputt])) { /* */ } }, /Prüfsumme/);
  await assert.rejects(async () => { for await (const _ of tarEintraege([t.subarray(0, 600)])) { /* */ } }, /endet mitten/);
});

test('Entpacken schreibt nur erwartete Namen in einen eigenen Ordner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-olimpic-'));
  try {
    const archiv = join(dir, 'a.tar.gz');
    await writeFile(archiv, gzipSync(tar([
      { name: `${W}/LICENSE`, daten: 'Attribution-ShareAlike 4.0 International' },
      { name: `${W}/samples/7/p1-s1.musicxml`, daten: '<x/>' },
      { name: `${W}/samples/7/p1-s1.lmx`, daten: 'measure' },
      { name: `${W}/../../boese.txt`, daten: 'nein' },
      { name: '/tmp/absolut.txt', daten: 'nein' },
      { name: `${W}/samples/7/p1-s1.png`, daten: 'link', typ: '2' },
      { name: `${W}/samples/7/skript.sh`, daten: 'rm -rf /' },
    ])));
    const ziel = join(dir, 'cache', 'entpackt');
    const r = await entpacken(archiv, ziel);
    assert.deepEqual(r, { dateien: 2, uebersprungen: 4 });
    assert.ok(existsSync(join(ziel, '.vollstaendig')));
    assert.deepEqual((await readdir(join(ziel, W, 'samples', '7'))).sort(), ['p1-s1.musicxml']);
    assert.ok(!existsSync(join(dir, 'boese.txt')) && !existsSync(join(dir, 'cache', 'boese.txt')));
    assert.ok(!existsSync(`${ziel}.teil`));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Systeme werden in Reihenfolge zu einer lesbaren Partitur verbunden', () => {
  const xml = systemeVerbinden([
    { seite: 1, system: 1, xml: systemXml(1, 2, 'E') },
    { seite: 1, system: 2, xml: systemXml(3, 1, 'F') },
    { seite: 2, system: 1, xml: systemXml(4, 3, 'G') },
  ], { titel: 'Lied & Satz', komponist: 'A <B>' });
  const sc = parseMusicXML(xml);
  assert.equal(sc.measures.length, 6);
  assert.deepEqual(sc.measures.map((m) => m.number), ['1', '2', '3', '4', '5', '6']);
  assert.equal(sc.title, 'Lied & Satz');
  assert.equal((xml.match(/<print new-system="yes">/g) || []).length, 1);
  assert.equal((xml.match(/<print new-page="yes">/g) || []).length, 1);
  assert.equal((xml.match(/<part id=/g) || []).length, 1);
  assert.match(xml, /<creator type="composer">A &lt;B&gt;<\/creator>/);
  assert.equal(compareScores(xml, xml).notes.f1, 1);
  // System ohne <print> am Anfang bekommt eines
  const ohne = systemXml(9, 1, 'A').replace(/<print>[\s\S]*?<\/print>/, '');
  assert.match(systemeVerbinden([{ seite: 1, system: 1, xml: systemXml(1, 1, 'C') }, { seite: 1, system: 2, xml: ohne }]),
    /<measure number="9" width="300"><print new-system="yes"\/>/);
  assert.throws(() => systemeVerbinden([]), /keine Systeme/);
  assert.throws(() => systemeVerbinden([{ seite: 1, system: 1, xml: '<score-partwise/>' }]), /kein <part-list>/);
});

test('Metadaten aus OpenScore Lieder: Titel, Komponist, IMSLP', () => {
  const m = liederMetadaten(SCORES_YAML);
  assert.equal(m.get('4242').imslp, '#09751');
  assert.deepEqual(namenAusPfad(m.get('4242').path), { titel: 'Ich schleich umher betrübt (9 Lieder und Gesänge, Op.32, Nr. 3)', komponist: 'Johannes Brahms' });
  assert.deepEqual(namenAusPfad('Abbott,_Jane_Bingham/_/Just_for_Today'), { titel: 'Just for Today', komponist: 'Jane Bingham Abbott' });
  assert.equal(namenAusPfad('kaputt'), null);
});

test('PNG-Kopf lesen; 8-bit-Grau wird ohne Umkodieren übernommen, anderes nicht', () => {
  assert.deepEqual(pngGroesse(png(40, 12)), { w: 40, h: 12 });
  const roh = pngRohdaten(png(40, 12));
  assert.equal(roh.farben, 1);
  assert.equal(roh.w, 40);
  assert.equal(pngRohdaten(png(16, 4, 1)), null);
  assert.throws(() => pngGroesse(new Uint8Array(30)), /kein PNG/);
});

test('Ein Lied wird ein Stück: MusicXML aller Systeme, je Originalseite eine PDF-Seite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-olimpic-'));
  try {
    const w = await datensatzOrdner(dir);
    const s = await liedAlsStueck(w, '4242', { meta: liederMetadaten(SCORES_YAML) });
    assert.equal(s.basis, 'olimpic-4242');
    assert.equal(s.variante, 'original-scan');
    assert.equal(s.komponist, 'Johannes Brahms');
    assert.equal(s.url, 'https://imslp.org/wiki/Special:ReverseLookup/9751');
    assert.equal(parseMusicXML(s.musicxml).measures.length, 5);
    if (PDFDocument) {
      const doc = await PDFDocument.load(s.pdf);
      assert.equal(doc.getPageCount(), 2);
      assert.equal(Math.round(doc.getPage(0).getWidth()), 595);
      assert.equal(s.bilder, undefined);
      // gleiche Eingabe → gleiche PDF
      const s2 = await liedAlsStueck(w, '4242', { meta: liederMetadaten(SCORES_YAML) });
      assert.deepEqual(Buffer.from(s2.pdf), Buffer.from(s.pdf));
    } else {
      assert.equal(s.bilder.length, 2);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('holen() nutzt den Cache ohne Netz und beachtet max', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-olimpic-'));
  try {
    const cache = join(dir, 'cache');
    await datensatzOrdner(join(cache, 'entpackt'));
    await writeFile(join(cache, 'entpackt', '.vollstaendig'), '1\n');
    await writeFile(join(cache, `lieder-scores-${LIEDER.commit.slice(0, 12)}.yaml`), SCORES_YAML);
    const fetch = async () => { throw new Error('kein Netz im Test'); };
    const log = [];
    const alle = [];
    for await (const s of holen({ cache, tmp: dir, fetch, log: (m) => log.push(m), max: 5 })) alle.push(s);
    assert.equal(alle.length, 1);
    assert.equal(alle[0].titel, 'Ich schleich umher betrübt (9 Lieder und Gesänge, Op.32, Nr. 3)');
    const ohneGrenze = [];
    for await (const s of holen({ cache, fetch, log: () => {} })) ohneGrenze.push(s);
    assert.equal(ohneGrenze.length, 1);
    for await (const _ of holen({ cache: join(dir, 'leer'), fetch, log: () => {}, max: 0 })) assert.fail('max 0 liefert nichts');
    assert.ok(!existsSync(join(dir, 'leer')), 'max 0 lädt nichts');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Falscher Download wird verworfen (Größe/SHA-256)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-olimpic-'));
  try {
    const cache = join(dir, 'cache');
    const urls = [];
    const fetch = async (url) => { urls.push(url); return new Response('nicht das Archiv'); };
    await assert.rejects(async () => { for await (const _ of holen({ cache, fetch, log: () => {} })) { /* */ } }, /passt nicht zur erwarteten Datei/);
    assert.deepEqual(urls, [ARCHIV.url]);
    assert.deepEqual(await readdir(cache), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
