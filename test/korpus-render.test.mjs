// Tests für den Korpus-Renderer (tools/korpus/render.mjs, tools/korpus/stoerung.mjs) – ohne Netz.
// Was Verovio, @napi-rs/canvas oder pdf-lib braucht, wird übersprungen, wenn das Paket fehlt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import {
  PROFILE, hashSeed, makeRng, resolveProfile, sampleParams, breakThinLines, gaussBlur, warp, degradeGray,
} from '../tools/korpus/stoerung.mjs';
import {
  renderAvailable, renderMusicXml, degrade, checkFidelity, prepareMusicXml, layoutFor, GRUNDLAYOUT, grayToPng, TREUE_SCHWELLEN,
} from '../tools/korpus/render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sample = (name) => readFile(join(ROOT, 'samples', name), 'utf8');
const avail = await renderAvailable();
const ohneVerovio = avail.verovio ? false : `verovio fehlt (${avail.grund || 'optional'})`;
const ohneRaster = avail.verovio && avail.raster && avail.pdf ? false : `Rendern nicht möglich (${avail.grund || 'optional'})`;

function score(measures, { fifths = 0, divisions = 1 } = {}) {
  const body = measures.map((m, i) => `<measure number="${i + 1}">${i === 0 ? `<attributes><divisions>${divisions}</divisions><key><fifths>${fifths}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>` : ''}${m}</measure>`).join('');
  return `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`;
}
const N = (step, oct, { alter = null, dur = 1, type = 'quarter', chord = false, beam = null, acc = null } = {}) =>
  `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step>${alter !== null ? `<alter>${alter}</alter>` : ''}<octave>${oct}</octave></pitch><duration>${dur}</duration><voice>1</voice><type>${type}</type>`
  + `${acc ? `<accidental>${acc}</accidental>` : ''}${beam ? `<beam number="1">${beam}</beam>` : ''}</note>`;

test('renderAvailable meldet die drei Bausteine', async () => {
  assert.equal(typeof avail.verovio, 'boolean');
  assert.equal(typeof avail.raster, 'boolean');
  assert.equal(typeof avail.pdf, 'boolean');
  if (!(avail.verovio && avail.raster && avail.pdf)) assert.equal(typeof avail.grund, 'string');
});

test('Profile: vier benannte, eingefroren; Parameter je Seed und Seite reproduzierbar und im Rahmen', () => {
  assert.deepEqual(Object.keys(PROFILE), ['sauber', 'leicht', 'mittel', 'stark']);
  assert.ok(Object.isFrozen(PROFILE.stark));
  assert.throws(() => resolveProfile('gibtsnicht'), /Unbekanntes Störprofil/);
  const a = sampleParams('mittel', { seed: 7, page: 2 });
  assert.deepEqual(sampleParams('mittel', { seed: 7, page: 2 }), a);
  assert.notDeepEqual(sampleParams('mittel', { seed: 8, page: 2 }), a);
  assert.notDeepEqual(sampleParams('mittel', { seed: 7, page: 3 }), a);
  for (let seed = 1; seed <= 30; seed++) {
    const s = sampleParams('stark', { seed });
    assert.ok(Math.abs(s.schraeg) >= 1.2 && Math.abs(s.schraeg) <= 2.0, `schraeg ${s.schraeg}`);
    assert.ok(s.jpeg >= 46 && s.jpeg <= 58);
    const l = sampleParams('leicht', { seed });
    assert.ok(Math.abs(l.schraeg) >= 0.3 && Math.abs(l.schraeg) <= 0.6);
  }
  const sauber = sampleParams('sauber', { seed: 3 });
  assert.equal(sauber.schraeg, 0);
  assert.equal(sauber.rauschen, 0);
  assert.equal(sauber.binaer, false);
  // Längen skalieren mit der Auflösung
  assert.ok(Math.abs(sampleParams('stark', { seed: 1, dpi: 300 }).unschaerfe / sampleParams('stark', { seed: 1, dpi: 200 }).unschaerfe - 1.5) < 1e-9);
  // eigenes Profil: fehlende Werte wie „sauber“
  assert.equal(resolveProfile({ rauschen: 5 }).schraeg, 0);
  assert.equal(hashSeed('a', 1), hashSeed('a', 1));
  assert.notEqual(hashSeed('a', 1), hashSeed('a', 2));
  const r1 = makeRng(5), r2 = makeRng(5);
  for (let i = 0; i < 5; i++) assert.equal(r1(), r2());
});

/** Weißes Testbild mit einer 2 px dünnen Linie (y 20–21) und einem 20×20-Block. */
function testbild() {
  const width = 200, height = 100;
  const img = new Uint8Array(width * height).fill(255);
  for (let x = 10; x < 190; x++) { img[20 * width + x] = 0; img[21 * width + x] = 0; }
  for (let y = 50; y < 70; y++) for (let x = 50; x < 70; x++) img[y * width + x] = 0;
  return { img, width, height };
}

test('breakThinLines bricht dünne Linien, lässt dicke Formen ganz', () => {
  const { img, width, height } = testbild();
  breakThinLines(img, width, height, { anteil: 0.3, laenge: 4, dicke: 2 }, makeRng(1));
  let weissInLinie = 0;
  for (let x = 10; x < 190; x++) if (img[20 * width + x] > 128) weissInLinie++;
  assert.ok(weissInLinie > 5, `Linie nicht gebrochen (${weissInLinie} weiße Pixel)`);
  assert.ok(weissInLinie < 170, 'Linie ganz verschwunden');
  for (let y = 52; y < 68; y++) for (let x = 52; x < 68; x++) assert.ok(img[y * width + x] < 128, 'Block beschädigt');
});

test('gaussBlur erhält den Mittelwert, warp ohne Lageänderung ist die Identität', () => {
  const { img, width, height } = testbild();
  const mittel = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const vorher = mittel(img);
  const b = new Uint8Array(img);
  gaussBlur(b, width, height, 1.2);
  assert.ok(Math.abs(mittel(b) - vorher) < 1, `${mittel(b)} vs ${vorher}`);
  assert.ok(b[20 * width + 100] > 0, 'nichts weichgezeichnet');
  const s = sampleParams('sauber');
  assert.equal(warp(img, width, height, s), img);
  // gedreht: anderes Bild, gleiche Größe
  const w = warp(img, width, height, { ...s, schraeg: 2 });
  assert.equal(w.length, img.length);
  assert.notDeepEqual(w, img);
});

test('degradeGray: gleiche Eingabe und Seed → gleiche Pixel, anderer Seed → andere', () => {
  const { img, width, height } = testbild();
  const s1 = sampleParams('stark', { seed: 1 });
  const a = degradeGray({ data: img, width, height }, s1, { seed: 1 });
  const b = degradeGray({ data: img, width, height }, s1, { seed: 1 });
  assert.deepEqual(a.data, b.data);
  const c = degradeGray({ data: img, width, height }, sampleParams('stark', { seed: 2 }), { seed: 2 });
  assert.notDeepEqual(a.data, c.data);
  assert.equal(img[0], 255, 'Eingabe verändert');
  // sauber: Bild unverändert
  assert.deepEqual(degradeGray({ data: img, width, height }, sampleParams('sauber'), { seed: 1 }).data, img);
});

test('grayToPng schreibt ein lesbares 8-Bit-Graustufen-PNG', () => {
  const { img, width, height } = testbild();
  const png = grayToPng({ data: img, width, height });
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), width);
  assert.equal(png.readUInt32BE(20), height);
  assert.equal(png[25], 0, 'Farbtyp Graustufen');
});

test('prepareMusicXml ergänzt fehlende Versetzungszeichen, aber nur wo nötig', () => {
  // G-Dur: F♯ aus der Tonart braucht kein Zeichen; C♯ braucht eins, das zweite C♯ im Takt nicht mehr;
  // im nächsten Takt wieder.
  const xml = score([
    N('F', 4, { alter: 1 }) + N('C', 5, { alter: 1 }) + N('C', 5, { alter: 1 }) + N('C', 5),
    N('C', 5, { alter: 1 }) + N('D', 5) + N('E', 5) + N('F', 5, { alter: 1 }),
  ], { fifths: 1 });
  const p = prepareMusicXml(xml);
  assert.equal(p.vorzeichen, 3, JSON.stringify(p)); // C♯, Auflöser C♮, C♯ im zweiten Takt
  const acc = [...p.xml.matchAll(/<accidental>(\w+)<\/accidental>/g)].map((m) => m[1]);
  assert.deepEqual(acc, ['sharp', 'natural', 'sharp']);
  // nichts sonst verändert
  assert.equal(p.xml.replace(/<accidental>\w+<\/accidental>/g, ''), xml);
  assert.equal(prepareMusicXml(xml, { vorzeichen: false }).xml, xml);
  // vorhandene Zeichen bleiben, werden nicht verdoppelt
  const mitZeichen = score([N('C', 5, { alter: 1, acc: 'sharp' }) + N('D', 5) + N('E', 5) + N('F', 5)]);
  assert.equal(prepareMusicXml(mitZeichen).vorzeichen, 0);
});

test('prepareMusicXml entfernt Balken an Akkord-Nebennoten und typisiert Pausen', () => {
  const xml = score([
    N('C', 4, { dur: 1, type: 'eighth', beam: 'begin' }) + N('E', 4, { dur: 1, type: 'eighth', chord: true, beam: 'begin' })
    + N('D', 4, { dur: 1, type: 'eighth', beam: 'end' }) + N('F', 4, { dur: 1, type: 'eighth', chord: true, beam: 'end' })
    + '<note><rest/><duration>2</duration><voice>1</voice></note>' + N('G', 4, { dur: 4, type: 'half' }),
  ], { divisions: 2 });
  const p = prepareMusicXml(xml);
  assert.equal(p.akkordBalken, 2);
  assert.equal((p.xml.match(/<beam /g) || []).length, 2);
  assert.equal(p.pausen, 1);
  assert.match(p.xml, /<rest\/><duration>2<\/duration><voice>1<\/voice><type>quarter<\/type><\/note>/);
});

test('layoutFor: Seed 1 = Grundlayout, andere Seeds reproduzierbar, Vorgaben gewinnen', () => {
  assert.deepEqual(layoutFor(1), { ...GRUNDLAYOUT });
  assert.deepEqual(layoutFor(5), layoutFor(5));
  assert.equal(layoutFor(5, { unit: 7 }).unit, 7);
  assert.equal(layoutFor(9).pageWidth, 2100);
});

test('checkFidelity: Menuett nur mit Vorbereitung treu (fehlende ♯-Zeichen werden erkannt)', { skip: ohneVerovio }, async () => {
  const xml = await sample('demo-minuet.musicxml');
  const roh = await checkFidelity(xml, { vorbereiten: false });
  assert.equal(roh.ok, false);
  assert.equal(roh.missing, 3);
  assert.match(roh.grund, /Noten-F1/);
  assert.match(roh.grund, /T\.20/);
  assert.ok(roh.f1 < TREUE_SCHWELLEN.noten);
  const gut = await checkFidelity(xml);
  assert.equal(gut.ok, true, gut.grund);
  assert.equal(gut.f1, 1);
  assert.equal(gut.missing, 0);
  assert.equal(gut.extra, 0);
  assert.equal(gut.details.vorbereitung.vorzeichen, 2);
});

test('checkFidelity: Wiegenlied treu, auch ohne Vorbereitung', { skip: ohneVerovio }, async () => {
  const r = await checkFidelity(await sample('demo-wiegenlied.musicxml'), { vorbereiten: false });
  assert.equal(r.ok, true, r.grund);
  assert.equal(r.f1, 1);
});

test('checkFidelity: Kleinstfall – C♯ ohne <accidental> wird ohne Vorbereitung als C gesetzt', { skip: ohneVerovio }, async () => {
  const xml = score([N('C', 5, { alter: 1 }) + N('D', 5) + N('E', 5) + N('F', 5)]);
  const roh = await checkFidelity(xml, { vorbereiten: false });
  assert.equal(roh.ok, false);
  assert.equal(roh.missing, 1);
  const gut = await checkFidelity(xml);
  assert.equal(gut.ok, true, gut.grund);
});

test('renderMusicXml + degrade: A4-PDF, Seiten passen, Störung reproduzierbar je Seed', { skip: ohneRaster }, async () => {
  const xml = await sample('demo-wiegenlied.musicxml');
  const r = await renderMusicXml(xml, { dpi: 100 });
  assert.ok(r.pages >= 1);
  assert.equal(r.svgs.length, r.pages);
  assert.equal(Buffer.from(r.pdf.subarray(0, 5)).toString('latin1'), '%PDF-');
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(r.pdf);
  assert.equal(doc.getPageCount(), r.pages);
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(Math.abs(width - 595.28) < 1 && Math.abs(height - 841.89) < 1, `${width}×${height}`);
  // gleiches Rendern → gleiche Bytes
  assert.deepEqual((await renderMusicXml(xml, { dpi: 100 })).pdf, r.pdf);

  const a = await degrade({ svgs: r.svgs }, 'mittel', { seed: 1, dpi: 100 });
  const b = await degrade({ svgs: r.svgs }, 'mittel', { seed: 1, dpi: 100 });
  const c = await degrade({ svgs: r.svgs }, 'mittel', { seed: 2, dpi: 100 });
  assert.equal(a.pages, r.pages);
  assert.equal(a.parameter.length, r.pages);
  assert.equal(a.parameter[0].profil, 'mittel');
  assert.deepEqual(a.pdf, b.pdf);
  assert.notDeepEqual(a.pdf, c.pdf);
  const da = await PDFDocument.load(a.pdf);
  assert.equal(da.getPageCount(), r.pages);
});

test('degrade nimmt auch ein PDF (pdf.js rastert)', { skip: ohneRaster }, async () => {
  let pdfjs = true;
  try { await import('pdfjs-dist/legacy/build/pdf.mjs'); } catch { pdfjs = false; }
  if (!pdfjs) return;
  const r = await renderMusicXml(await sample('demo-wiegenlied.musicxml'), { dpi: 100 });
  const d = await degrade({ pdf: r.pdf }, 'leicht', { seed: 3, dpi: 100 });
  assert.equal(d.pages, r.pages);
  assert.equal(Buffer.from(d.pdf.subarray(0, 5)).toString('latin1'), '%PDF-');
  await assert.rejects(() => degrade({}, 'leicht'), /svgs/);
});
