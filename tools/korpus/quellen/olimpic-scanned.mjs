/**
 * Korpus-Quelle: OLiMPiC 1.0 – gescannte Klaviersysteme (Mayer, Straka, Hajič jr., Pecina; ICDAR 2024).
 *
 * Was drin ist: dev- und test-Teil des „OLiMPiC 1.0 – Scanned“-Datensatzes, 200 Lieder aus dem
 * OpenScore-Lieder-Korpus. Je Lied liegen die Klaviersysteme (Klammer + zwei Systeme, ohne
 * Singstimme) als Ausschnitt aus dem echten IMSLP-Scan vor, von Hand umrandet, dazu je System die
 * MusicXML des Klavierparts (aus der OpenScore-Transkription genau dieser Ausgabe, mit denselben
 * Zeilen- und Seitenumbrüchen) – insgesamt 2931 Systeme, 11 515 Takte.
 *
 * Was der Adapter daraus macht (ein Stück je Lied, basis „olimpic-<musescore-id>“):
 *   - MusicXML: die Systeme in Seiten-/Systemreihenfolge aneinandergehängt (ein Part, Takte wie in
 *     der Quelle nummeriert, an jedem Systemanfang <print new-system/new-page>).
 *   - PDF: je Originalseite eine A4-Seite, auf der die Systemausschnitte dieser Seite untereinander
 *     stehen (Pixel unverändert; die breiteste Zeile wird auf 17 cm gesetzt, damit Audiveris beim
 *     Rendern mit 300 dpi eine übliche Notengröße sieht). Die Singstimme fehlt also; Liedtext-Reste
 *     am Rand der Ausschnitte bleiben stehen. Ohne pdf-lib (optionale Abhängigkeit) kommen statt
 *     der PDF die Systembilder (je System eine Seite).
 *
 * Downloads (nur in ctx.cache): das Archiv von GitHub-Releases (225 MB, SHA-256 geprüft, entpackt
 * rund 340 MB) und die Metadaten-Datei des OpenScore-Lieder-Korpus (380 kB, fester Commit) für
 * Titel, Komponist und IMSLP-Link. Das Archiv wird nur mit eigenem Tar-Leser gelesen; es wird
 * nichts daraus ausgeführt und nur Dateien mit erwartetem Namen (Muster ERLAUBT) werden geschrieben.
 *
 * Lizenz: Datensatz CC BY-SA 4.0 (LICENSE im Archiv, README des Repos), Notentext OpenScore Lieder
 * CC0 1.0, Scans von gemeinfreien IMSLP-Ausgaben. Weitergabe nur mit Namensnennung und unter
 * gleicher Lizenz – darum nur lokal als Testdaten, nicht ins Repository.
 */

import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const quelle = {
  id: 'olimpic-scanned',
  titel: 'OLiMPiC 1.0, gescannte Klaviersysteme (OpenScore Lieder / IMSLP)',
  kurz: 'OLiMPiC, IMSLP-Scan',
  url: 'https://github.com/ufal/olimpic-icdar24',
  lizenz: 'CC BY-SA 4.0',
  lizenzUrl: 'https://github.com/ufal/olimpic-icdar24#licenses',
  lizenzGeprueft: '17.12.2026: LICENSE und README.md im Archiv olimpic-1.0-scanned.2024-02-12.tar.gz '
    + '(„Attribution-ShareAlike 4.0 International“, voller Text) und Abschnitt „Licenses“ im README des '
    + 'Repos ufal/olimpic-icdar24; Notentext: OpenScore/Lieder LICENSE.txt (CC0 1.0 Universal)',
  standard: true,
  stil: 'scan',
  hinweis: '200 Lieder (OLiMPiC dev+test), nur Klavierpart: echte IMSLP-Scans, je Originalseite die '
    + 'handumrandeten Klaviersysteme untereinander montiert (Singstimme fehlt, Liedtext-Reste am Rand). '
    + 'Referenz = OpenScore-Transkription derselben Ausgabe, systemweise aneinandergehängt. '
    + 'Auflösung schwankt stark (Systembreite ca. 600–5700 px, Median 2900 px); manche Ausschnitte '
    + 'enthalten Reste der Nachbar-Singstimme. 225 MB Download, entpackt 325 MB, PDFs aller 200 Lieder 252 MB.',
};

export const ARCHIV = {
  name: 'olimpic-1.0-scanned.2024-02-12.tar.gz',
  url: 'https://github.com/ufal/olimpic-icdar24/releases/download/datasets/olimpic-1.0-scanned.2024-02-12.tar.gz',
  bytes: 225607163,
  sha256: 'a84091b50154251b66d37b50806f98d8a6d758b4195d2aa9805d1b9cb78e6993',
  wurzel: 'olimpic-1.0-scanned',
};

/** Metadaten des OpenScore-Lieder-Korpus, fester Stand (git ls-remote am 17.12.2026). */
export const LIEDER = {
  commit: '38c5db510224d9facdc4b08d741fc788cfb58ea8',
  get url() { return `https://raw.githubusercontent.com/OpenScore/Lieder/${this.commit}/data/scores.yaml`; },
};

/**
 * IMSLP-Datei, wo OLiMPiC (corpus_to_imslp/<id>.yaml im Quellen-Archiv, am 17.12.2026 per
 * Teil-Download gelesen) eine andere Datei benutzt als scores.yaml von OpenScore Lieder.
 */
const IMSLP_ABWEICHUNG = { 5069066: '97708' };

/** Nur diese Archiv-Einträge werden geschrieben (alles andere wird übersprungen). */
export const ERLAUBT = /^olimpic-1\.0-scanned\/(README\.md|LICENSE|samples\.(dev|test)\.txt|samples\/\d{1,12}\/p\d{1,3}-s\d{1,3}\.(png|musicxml))$/;

const FERTIG = '.vollstaendig';

// ---------------------------------------------------------------------------------------------
// Tar lesen (ustar/GNU/PAX, nur so viel wie nötig)
// ---------------------------------------------------------------------------------------------

function cstr(buf, off, len) {
  const s = buf.subarray(off, off + len);
  const z = s.indexOf(0);
  return (z < 0 ? s : s.subarray(0, z)).toString('utf8');
}

function octal(buf, off, len) {
  if (buf[off] & 0x80) throw new Error('Tar: Größenangabe im Binärformat wird nicht unterstützt');
  const s = cstr(buf, off, len).trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) throw new Error(`Tar: kaputter Kopf (Zahl „${s}“)`);
  return parseInt(s, 8);
}

function paxPfad(data) {
  // Datensätze "<länge> <schlüssel>=<wert>\n"
  let i = 0, pfad = null;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i);
    if (sp < 0) break;
    const len = parseInt(data.subarray(i, sp).toString('ascii'), 10);
    if (!Number.isFinite(len) || len <= 0 || i + len > data.length) break;
    const rec = data.subarray(sp + 1, i + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq > 0 && rec.slice(0, eq) === 'path') pfad = rec.slice(eq + 1);
    i += len;
  }
  return pfad;
}

/**
 * Einträge eines (entpackten) Tar-Datenstroms. Liefert { name, typ: 'datei'|'ordner'|'anderes', daten }.
 * Dateien werden ganz in den Speicher gelesen (hier höchstens wenige MB je Datei).
 * @param {AsyncIterable<Buffer|Uint8Array>|Iterable<Buffer|Uint8Array>} stream
 */
export async function* tarEintraege(stream) {
  const it = stream[Symbol.asyncIterator] ? stream[Symbol.asyncIterator]() : stream[Symbol.iterator]();
  const chunks = [];
  let have = 0, ende = false;
  const fill = async (n) => {
    while (have < n && !ende) {
      const r = await it.next();
      if (r.done) { ende = true; break; }
      const c = Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value);
      if (c.length) { chunks.push(c); have += c.length; }
    }
    return have >= n;
  };
  const take = (n) => {
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const c = chunks[0];
      const k = Math.min(c.length, n - off);
      c.copy(out, off, 0, k);
      off += k;
      if (k === c.length) chunks.shift(); else chunks[0] = c.subarray(k);
    }
    have -= n;
    return out;
  };
  const read = async (n) => {
    if (!(await fill(n))) throw new Error('Tar: Archiv endet mitten in einem Eintrag (Download unvollständig?)');
    return take(n);
  };
  let langName = null, paxName = null;
  for (;;) {
    if (!(await fill(512))) {
      if (have === 0) return;
      throw new Error('Tar: Archiv endet mitten in einem Kopf');
    }
    const h = take(512);
    if (h.every((b) => b === 0)) return; // Archivende
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== octal(h, 148, 8)) throw new Error('Tar: Prüfsumme eines Kopfes stimmt nicht');
    const size = octal(h, 124, 12);
    const flag = String.fromCharCode(h[156] || 48);
    const ustar = cstr(h, 257, 6).startsWith('ustar');
    const prefix = ustar ? cstr(h, 345, 155) : '';
    const daten = await read(size);
    const pad = (512 - (size % 512)) % 512;
    if (pad) await read(pad);
    if (flag === 'L') { langName = cstr(daten, 0, daten.length); continue; }
    if (flag === 'x') { paxName = paxPfad(daten); continue; }
    if (flag === 'g') continue;
    const name = paxName ?? langName ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    langName = paxName = null;
    const typ = flag === '0' || flag === '7' ? 'datei' : flag === '5' ? 'ordner' : 'anderes';
    yield { name, typ, daten };
  }
}

/**
 * .tar.gz in einen eigenen, frischen Ordner entpacken – nur Dateien, deren Name auf `erlaubt` passt.
 * Erst in <ziel>.teil, am Ende umbenennen; der Ordner bekommt eine Markierung, wenn alles da ist.
 * @returns {Promise<{dateien:number, uebersprungen:number}>}
 */
export async function entpacken(archiv, ziel, erlaubt = ERLAUBT) {
  const teil = `${ziel}.teil`;
  await rm(teil, { recursive: true, force: true });
  await mkdir(teil, { recursive: true });
  const src = createReadStream(archiv);
  const gz = createGunzip();
  src.on('error', (e) => gz.destroy(e));
  src.pipe(gz);
  let dateien = 0, uebersprungen = 0;
  for await (const e of tarEintraege(gz)) {
    if (e.typ !== 'datei') continue;
    if (!erlaubt.test(e.name)) { uebersprungen++; continue; }
    const p = join(teil, ...e.name.split('/'));
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, e.daten);
    dateien++;
  }
  await writeFile(join(teil, FERTIG), `${dateien}\n`);
  await rm(ziel, { recursive: true, force: true });
  await rename(teil, ziel);
  return { dateien, uebersprungen };
}

// ---------------------------------------------------------------------------------------------
// Download (mit Größen- und SHA-256-Prüfung)
// ---------------------------------------------------------------------------------------------

async function sha256Datei(pfad) {
  const h = createHash('sha256');
  for await (const c of createReadStream(pfad)) h.update(c);
  return h.digest('hex');
}

async function laden(url, ziel, { bytes, sha256 }, fetchImpl, log) {
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60e3) });
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen: ${res.status} für ${url}`);
  const teil = `${ziel}.part`;
  const hash = createHash('sha256');
  let n = 0, naechste = 25e6;
  const zaehler = new Transform({
    transform(c, _enc, cb) {
      hash.update(c);
      n += c.length;
      if (n >= naechste) { log(`  … ${Math.round(n / 1e6)} von ${Math.round(bytes / 1e6)} MB`); naechste += 25e6; }
      cb(null, c);
    },
  });
  const body = typeof res.body.getReader === 'function' ? Readable.fromWeb(res.body) : res.body;
  try {
    await pipeline(body, zaehler, createWriteStream(teil));
  } catch (e) {
    await rm(teil, { force: true });
    throw new Error(`Download abgebrochen (${e.message}) – nochmal starten`);
  }
  const digest = hash.digest('hex');
  if (n !== bytes || digest !== sha256) {
    await rm(teil, { force: true });
    throw new Error(`Download passt nicht zur erwarteten Datei (${n} Bytes, SHA-256 ${digest.slice(0, 12)}…) – Datei gelöscht`);
  }
  await rename(teil, ziel);
}

/** Archiv holen (falls nötig), prüfen und entpacken. @returns {Promise<string>} Datensatz-Ordner */
async function datensatzBereitstellen(ctx) {
  const ordner = join(ctx.cache, 'entpackt');
  const wurzel = join(ordner, ARCHIV.wurzel);
  if (existsSync(join(ordner, FERTIG))) return wurzel;
  await mkdir(ctx.cache, { recursive: true });
  const archiv = join(ctx.cache, ARCHIV.name);
  const fetchImpl = ctx.fetch || globalThis.fetch;
  if (existsSync(archiv)) {
    const st = await stat(archiv);
    if (st.size !== ARCHIV.bytes || (await sha256Datei(archiv)) !== ARCHIV.sha256) {
      ctx.log(`${ARCHIV.name}: vorhandene Datei passt nicht, lade neu`);
      await rm(archiv, { force: true });
    }
  }
  if (!existsSync(archiv)) {
    ctx.log(`Lade ${ARCHIV.name} (${Math.round(ARCHIV.bytes / 1e6)} MB) von GitHub …`);
    await laden(ARCHIV.url, archiv, ARCHIV, fetchImpl, ctx.log);
  }
  ctx.log(`Entpacke ${ARCHIV.name} …`);
  const r = await entpacken(archiv, ordner);
  ctx.log(`  ${r.dateien} Dateien (${r.uebersprungen} nicht gebraucht, z. B. .lmx)`);
  return wurzel;
}

// ---------------------------------------------------------------------------------------------
// Metadaten (OpenScore Lieder data/scores.yaml)
// ---------------------------------------------------------------------------------------------

function yamlWert(s) {
  s = s.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) { try { return JSON.parse(s); } catch { return s.slice(1, -1); } }
  return s;
}

/**
 * scores.yaml lesen (flaches Format: "<id>:" und darunter "  schlüssel: wert").
 * @returns {Map<string, {path?:string, imslp?:string}>}
 */
export function liederMetadaten(text) {
  const map = new Map();
  let cur = null;
  for (const zeile of String(text).split(/\r?\n/)) {
    let m = /^(\d+):\s*$/.exec(zeile);
    if (m) { cur = {}; map.set(m[1], cur); continue; }
    m = /^ {2}([A-Za-z_]+):\s(.*)$/.exec(zeile);
    if (m && cur) cur[m[1]] = yamlWert(m[2]);
  }
  return map;
}

/** "Brahms,_Johannes/9_Lieder_und_Gesänge,_Op.32/3_Ich_schleich_umher_betrübt" → Titel/Komponist. */
export function namenAusPfad(pfad) {
  const teile = String(pfad || '').split('/');
  if (teile.length !== 3) return null;
  const sp = (s) => s.replace(/_/g, ' ').trim();
  const [k, satz, lied] = teile;
  const ki = k.indexOf(',');
  const komponist = ki > 0 ? `${sp(k.slice(ki + 1))} ${sp(k.slice(0, ki))}` : sp(k);
  const m = /^(\d+[a-z]?)_(.+)$/.exec(lied);
  const name = sp(m ? m[2] : lied);
  let titel = name;
  if (satz !== '_') titel = `${name} (${sp(satz)}${m ? `, Nr. ${m[1].replace(/^0+(?=\d)/, '')}` : ''})`;
  return { titel, komponist };
}

async function metadatenLaden(ctx) {
  const datei = join(ctx.cache, `lieder-scores-${LIEDER.commit.slice(0, 12)}.yaml`);
  try {
    if (!existsSync(datei)) {
      const res = await (ctx.fetch || globalThis.fetch)(LIEDER.url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`${res.status} für ${LIEDER.url}`);
      const text = await res.text();
      if (!/^\d+:\s*$/m.test(text)) throw new Error('unerwarteter Inhalt');
      await writeFile(datei, text);
    }
    return liederMetadaten(await readFile(datei, 'utf8'));
  } catch (e) {
    ctx.log(`OpenScore-Lieder-Metadaten nicht verfügbar (${e.message}) – Titel nur mit Nummer`);
    return new Map();
  }
}

// ---------------------------------------------------------------------------------------------
// Systeme → Stück
// ---------------------------------------------------------------------------------------------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * MusicXML-Systeme (je ein score-partwise mit einem Part) in Reihenfolge zu einer Partitur verbinden.
 * @param {{seite:number, system:number, xml:string}[]} systeme sortiert
 * @param {{titel?:string, komponist?:string, quelle?:string, rechte?:string}} meta
 */
export function systemeVerbinden(systeme, meta = {}) {
  if (!systeme.length) throw new Error('keine Systeme');
  let partList = null, partId = null;
  const inhalt = [];
  systeme.forEach((s, i) => {
    const pl = /<part-list\b[\s\S]*?<\/part-list>/.exec(s.xml);
    const p = /<part\s+id="([^"]*)"\s*>([\s\S]*)<\/part>/.exec(s.xml);
    if (!pl || !p) throw new Error(`System p${s.seite}-s${s.system}: kein <part-list>/<part>`);
    if ((p[2].match(/<part\s/g) || []).length) throw new Error(`System p${s.seite}-s${s.system}: mehr als ein Part`);
    if (!partList) { partList = pl[0]; partId = p[1]; }
    let takte = p[2];
    if (i > 0) {
      const art = s.seite !== systeme[i - 1].seite ? 'new-page' : 'new-system';
      const kopf = /^\s*<measure\b[^>]*>/.exec(takte);
      if (!kopf) throw new Error(`System p${s.seite}-s${s.system}: beginnt nicht mit <measure>`);
      const rest = takte.slice(kopf[0].length);
      takte = /^\s*<print\b/.test(rest)
        ? kopf[0] + rest.replace(/<print\b/, `<print ${art}="yes"`)
        : `${kopf[0]}<print ${art}="yes"/>${rest}`;
    }
    inhalt.push(takte.trim());
  });
  const ident = [
    meta.komponist ? `<creator type="composer">${esc(meta.komponist)}</creator>` : '',
    meta.rechte ? `<rights>${esc(meta.rechte)}</rights>` : '',
    '<encoding><software>Leggio-Korpus (Quelle olimpic-scanned)</software></encoding>',
    meta.quelle ? `<source>${esc(meta.quelle)}</source>` : '',
  ].filter(Boolean).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<score-partwise version="3.1">\n'
    + (meta.titel ? `<work><work-title>${esc(meta.titel)}</work-title></work>\n` : '')
    + `<identification>${ident}</identification>\n`
    + `${partList}\n<part id="${esc(partId)}">\n${inhalt.join('\n')}\n</part>\n</score-partwise>\n`;
}

/** Breite/Höhe aus dem PNG-Kopf. */
export function pngGroesse(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') throw new Error('kein PNG');
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

const A4 = [595.28, 841.89];
const NUTZBREITE = 482; // pt ≈ 17 cm: Breite der längsten Zeile
const RAND = 56;        // pt

let pdfLib;
async function ladePdfLib() {
  if (pdfLib !== undefined) return pdfLib;
  try {
    const req = createRequire(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'package.json'));
    pdfLib = req('pdf-lib');
  } catch { pdfLib = null; }
  return pdfLib;
}

/**
 * PNG ohne Umkodieren übernehmen: 8-bit Grau/RGB, nicht interlaced → die IDAT-Daten sind schon ein
 * Flate-Strom mit PNG-Prädiktoren, den PDF direkt versteht (/DecodeParms /Predictor 15). Sonst null.
 */
export function pngRohdaten(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { w, h } = pngGroesse(bytes);
  const tiefe = b[24], farbe = b[25], interlace = b[28];
  if (tiefe !== 8 || (farbe !== 0 && farbe !== 2) || interlace !== 0) return null;
  const idat = [];
  for (let off = 8; off + 12 <= b.length;) {
    const len = b.readUInt32BE(off);
    const typ = b.toString('ascii', off + 4, off + 8);
    if (off + 12 + len > b.length) return null;
    if (typ === 'IDAT') idat.push(b.subarray(off + 8, off + 8 + len));
    if (typ === 'tRNS') return null; // Transparenz: lieber pdf-lib entscheiden lassen
    if (typ === 'IEND') break;
    off += 12 + len;
  }
  if (!idat.length) return null;
  return { w, h, farben: farbe === 0 ? 1 : 3, daten: Buffer.concat(idat) };
}

function bildEinbetten(doc, lib, png) {
  const roh = pngRohdaten(png);
  if (!roh) return null;
  const stream = doc.context.stream(roh.daten, {
    Type: 'XObject', Subtype: 'Image', Width: roh.w, Height: roh.h,
    ColorSpace: roh.farben === 1 ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8,
    Filter: 'FlateDecode',
    DecodeParms: { Predictor: 15, Colors: roh.farben, BitsPerComponent: 8, Columns: roh.w },
  });
  return doc.context.register(stream);
}

/**
 * Seiten aus Systembildern setzen: je Seite die Bilder linksbündig untereinander auf A4 (höher, falls
 * nötig). Maßstab für das ganze Stück gleich: breitestes System = NUTZBREITE.
 * @param {{w:number,h:number,png:Uint8Array}[][]} seiten
 * @param {object} lib pdf-lib
 */
export async function seitenAlsPdf(seiten, lib, titel = '') {
  const doc = await lib.PDFDocument.create({ updateMetadata: false });
  if (titel) doc.setTitle(titel);
  doc.setProducer('Leggio-Korpus (olimpic-scanned)');
  const maxW = Math.max(...seiten.flat().map((s) => s.w));
  const k = NUTZBREITE / maxW;
  const null0 = lib.degrees(0);
  for (const seite of seiten) {
    const hs = seite.map((s) => s.h).sort((a, b) => a - b);
    const luecke = Math.max(12, 0.3 * hs[Math.floor(hs.length / 2)] * k);
    const noetig = seite.reduce((a, s) => a + s.h * k, 0) + luecke * (seite.length - 1) + 2 * RAND;
    const page = doc.addPage([A4[0], Math.max(A4[1], noetig)]);
    let y = page.getHeight() - RAND;
    for (const [i, s] of seite.entries()) {
      const h = s.h * k;
      y -= h;
      const box = { x: RAND, y, width: s.w * k, height: h };
      const ref = bildEinbetten(doc, lib, s.png);
      if (ref) {
        const name = lib.PDFName.of(`System${i + 1}`); // fester Name: gleiche Eingabe → gleiche PDF
        page.node.setXObject(name, ref);
        page.pushOperators(...lib.drawImage(name, { ...box, rotate: null0, xSkew: null0, ySkew: null0 }));
      } else {
        page.drawImage(await doc.embedPng(s.png), box);
      }
      y -= luecke;
    }
  }
  return doc.save();
}

/** Lieder (Ordnername = MuseScore-ID) in der Reihenfolge test, dann dev; je Teil nach Nummer. */
async function liederListe(wurzel) {
  const ids = [];
  for (const teil of ['test', 'dev']) {
    const t = await readFile(join(wurzel, `samples.${teil}.txt`), 'utf8');
    const neu = [...new Set(t.split(/\r?\n/).map((z) => /^samples\/(\d+)\/p\d+-s\d+$/.exec(z.trim())?.[1]).filter(Boolean))];
    neu.sort((a, b) => Number(a) - Number(b));
    for (const id of neu) if (!ids.some((x) => x.id === id)) ids.push({ id, teil });
  }
  return ids;
}

/**
 * Ein Lied aus dem entpackten Datensatz als Stück. Exportiert für Tests.
 * @returns {Promise<object>} Stück wie holen() es liefert
 */
export async function liedAlsStueck(wurzel, id, { meta, teil = 'test', log = () => {} } = {}) {
  const ordner = join(wurzel, 'samples', id);
  const systeme = (await readdir(ordner))
    .map((f) => /^p(\d+)-s(\d+)\.musicxml$/.exec(f))
    .filter(Boolean)
    .map((m) => ({ seite: Number(m[1]), system: Number(m[2]), name: m[0].replace(/\.musicxml$/, '') }))
    .sort((a, b) => a.seite - b.seite || a.system - b.system);
  if (!systeme.length) throw new Error(`Lied ${id}: keine Systeme`);
  for (const s of systeme) {
    s.xml = await readFile(join(ordner, `${s.name}.musicxml`), 'utf8');
    s.png = new Uint8Array(await readFile(join(ordner, `${s.name}.png`)));
    Object.assign(s, pngGroesse(s.png));
  }
  const m = meta?.get(id);
  const namen = namenAusPfad(m?.path) || { titel: `OpenScore Lieder ${id}`, komponist: '' };
  const imslpNr = IMSLP_ABWEICHUNG[id] || /^#?(\d+)$/.exec(String(m?.imslp || '').trim())?.[1];
  const imslp = imslpNr ? String(Number(imslpNr)) : null;
  const url = imslp ? `https://imslp.org/wiki/Special:ReverseLookup/${imslp}` : `https://musescore.com/score/${id}`;
  const musicxml = systemeVerbinden(systeme, {
    titel: namen.titel,
    komponist: namen.komponist,
    rechte: 'Notentext: OpenScore Lieder (CC0 1.0); Systemausschnitte/Referenz: OLiMPiC 1.0 (CC BY-SA 4.0)',
    quelle: `OLiMPiC 1.0 Scanned (${teil}) samples/${id}; Scan: ${url}`,
  });
  const seitenNr = [...new Set(systeme.map((s) => s.seite))];
  const seiten = seitenNr.map((p) => systeme.filter((s) => s.seite === p));
  const lib = await ladePdfLib();
  const stueck = {
    basis: `olimpic-${id}`,
    werk: `openscore-lieder-${id}`, // dasselbe Lied wie im Adapter openscore-lieder → gleicher Split
    variante: 'original-scan',
    titel: namen.titel,
    komponist: namen.komponist,
    url,
    musicxml,
  };
  if (lib?.PDFDocument) stueck.pdf = await seitenAlsPdf(seiten, lib, namen.titel);
  else {
    log('pdf-lib fehlt (npm install) – liefere je System ein Bild statt montierter Seiten');
    stueck.bilder = systeme.map((s) => ({ bytes: s.png, typ: 'png' }));
  }
  return stueck;
}

/**
 * @param {{cache:string, tmp?:string, fetch?:Function, log?:Function, max?:number}} ctx
 */
export async function* holen(ctx) {
  const log = ctx.log || (() => {});
  const max = Number.isFinite(ctx.max) ? Math.max(0, Math.floor(ctx.max)) : Infinity;
  if (max === 0) return; // nichts verlangt → auch nichts laden
  const c = { ...ctx, log };
  const wurzel = await datensatzBereitstellen(c);
  const meta = await metadatenLaden(c);
  const lieder = await liederListe(wurzel);
  let n = 0;
  for (const { id, teil } of lieder) {
    if (n >= max) break;
    let stueck;
    try {
      stueck = await liedAlsStueck(wurzel, id, { meta, teil, log });
    } catch (e) {
      log(`✗ olimpic-${id}: ${e.message}`);
      continue;
    }
    n++;
    yield stueck;
  }
}
