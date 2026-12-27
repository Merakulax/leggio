#!/usr/bin/env node
/**
 * Leggio – Scanprobe: Wie viele Takte echter Scans stehen nach dem Einlesen fehlerfrei da, und welche Fehler sind am häufigsten?
 *
 * Geht denselben Weg wie „Noten einlesen“ bei einem Scan, nur ohne Browser: Seiten rendern, homr, auffällige Zeilen nachlesen,
 * Seiten verbinden, am Bild berichtigen. Verglichen wird mit der geprüften MusicXML neben der PDF.
 *
 *   npm run scanprobe                       Trainings-Scans aus .leggio/korpus (docs/KORPUS.md)
 *   npm run scanprobe -- --ordner <ordner>  eigene Paare <name>.pdf + <name>.musicxml
 *   … --nur <text>    nur Stücke, deren Name den Text enthält
 *   … --fehler        zu jedem falschen Takt eine Zeile
 *   … --ohne          ohne die Berichtigung am Bild
 *   … --gruppe zeigen|kontrolle   Kontrollgruppe: Davon nur Summen ansehen, nie einzelne Takte
 *
 * homr braucht je Seite rund eine halbe Minute. Seine Antworten liegen darum je Bild in .leggio/scanprobe/homr; nach einer
 * Änderung an Leggio dauert die Probe nur noch Sekunden je Stück.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { scoreCandidate } from './bench/metrics.mjs';
import { pagePng, renderPdf } from './bench/render.mjs';
import { homrCommand, mergePages, runHomr } from './homr.mjs';
import { rereadLines } from './reread.mjs';
import { extractMxl } from '../src/score/musicxml.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { assignMeasures, layoutNotes, refineAssignment } from '../src/omr/geometry.js';
import { extractNotes } from '../src/omr/notes.js';
import { restoreTriplets } from '../src/omr/scanfix.js';
import { restoreMarks } from '../src/omr/scanmarks.js';

const CACHE = resolve('.leggio/scanprobe/homr');
const hash = (s) => createHash('sha256').update(s).digest('hex');
/** Ein Drittel der Stücke ist Kontrollgruppe, fest nach Namen. */
export const isControl = (name) => parseInt(hash(`kontrolle|${name}`).slice(0, 8), 16) % 3 === 0;

/** homr mit Gedächtnis: dasselbe Bild wird nur einmal gelesen, auch ein Scheitern. */
export async function readImage(path) {
  const key = hash(await readFile(path)).slice(0, 32), file = join(CACHE, `${key}.json`);
  let known = await readFile(file, 'utf8').then(JSON.parse, () => null);
  if (!known) {
    try { known = { xml: await runHomr({ imagePath: path, outDir: join(CACHE, 'lauf', key), cmd: homrCommand() }) }; } catch (e) { known = { error: e.message }; }
    if (!known.error || /keine Notenzeilen/.test(known.error)) await writeFile(file, JSON.stringify(known));
  }
  if (known.error) throw new Error(known.error);
  return known.xml;
}

/** Wie der Server (tools/api.mjs, startHomr). @returns {Promise<string>} MusicXML des ganzen Stücks */
export async function readScan(pages, name) {
  const texts = [], dir = join(CACHE, 'bilder', name);
  await mkdir(dir, { recursive: true });
  for (const pg of pages) {
    const png = await pagePng(pg), image = join(dir, `seite-${pg.num}.png`);
    await writeFile(image, png);
    let xml;
    try { xml = await readImage(image); } catch (e) { if (!pg.analysis.systems.length) continue; throw e; }
    const systems = pg.analysis.systems.map(({ top, bottom, spacing, measures, staffIdx }) => ({ top, bottom, spacing, measures: measures.length, staves: staffIdx.length }));
    const own = join(dir, String(pg.num));
    await mkdir(own, { recursive: true });
    texts.push((await rereadLines({ xml, png, systems, dir: own, read: readImage })).xml);
  }
  return mergePages(texts);
}

/** Was „Noten einlesen“ nach dem Lesen am Bild prüft (recompute in studio.js, ohne den Teil für exportierte PDFs). */
export function place(xmlText, pages) {
  const extracted = extractNotes(xmlText), analyses = pages.map((p) => p.analysis), images = pages.map((p) => p.gray);
  const assignment = refineAssignment(extracted, analyses, images, assignMeasures(analyses, extracted));
  return { xmlText, extracted, pages: analyses, images, assignment, placed: layoutNotes(extracted, analyses, images, assignment), rhythm: checkRhythm(xmlText) };
}

/** Am Bild berichtigen wie fixScan in studio.js. */
export async function fixAtImage(xml, pages) {
  return (await restoreMarks(place((await restoreTriplets(place(xml, pages))).xml, pages))).xml;
}

async function reference(folder, name) {
  for (const ext of ['musicxml', 'xml', 'mxl']) {
    const b = await readFile(join(folder, `${name}.${ext}`)).catch(() => null);
    if (b) return b[0] === 0x50 ? extractMxl(new Uint8Array(b)) : b.toString('utf8');
  }
  return null;
}

/** Zeilen einer Tabelle zusammenzählen. */
function total(rows) {
  const t = { ref: 0, right: 0, missing: 0, extra: 0, notes: 0, hit: 0, byType: {} };
  for (const r of rows) {
    for (const k of ['ref', 'right', 'missing', 'extra', 'notes', 'hit']) t[k] += r[k];
    for (const [k, n] of Object.entries(r.byType)) t.byType[k] = (t.byType[k] || 0) + n;
  }
  return t;
}
const pct = (a, b) => `${(b ? (100 * a) / b : 0).toFixed(1).replace('.', ',')} %`;
const line = (name, r) => `${name.padEnd(44)} ${String(r.right).padStart(4)} von ${String(r.ref).padStart(4)} Takten (${pct(r.right, r.ref)}), Töne ${pct(r.hit, r.notes)}, fehlen ${r.missing}, zu viel ${r.extra}; ${Object.entries(r.byType).filter(([k]) => k !== 'zusätzlicher Takt').map(([k, n]) => `${k} ${n}`).join(', ')}`;

async function main() {
  const { values: o } = parseArgs({ options: {
    ordner: { type: 'string', default: '.leggio/korpus/train/stuecke' }, nur: { type: 'string', default: '' }, gruppe: { type: 'string', default: '' },
    fehler: { type: 'boolean', default: false }, ohne: { type: 'boolean', default: false },
  } });
  if (!homrCommand()) throw new Error('homr wurde nicht gefunden (docs/TESTEN.md).');
  await mkdir(CACHE, { recursive: true });
  const folder = resolve(o.ordner), corpus = /korpus/.test(folder), rows = [];
  for (const file of (await readdir(folder)).filter((f) => f.endsWith('.pdf') && f.includes(o.nur) && (!corpus || f.includes('original-scan'))).sort()) {
    const name = file.slice(0, -4), control = isControl(name), ref = await reference(folder, name);
    if (!ref || (o.gruppe && (o.gruppe === 'kontrolle') !== control)) continue;
    try {
      const pages = await renderPdf(await readFile(join(folder, file))), read = await readScan(pages, name), xml = o.ohne ? read : await fixAtImage(read, pages);
      await mkdir(join(CACHE, 'ergebnis'), { recursive: true });
      await writeFile(join(CACHE, 'ergebnis', `${name}.musicxml`), xml);
      const { cmp, truth, quality } = scoreCandidate(ref, xml);
      const r = { control, ref: cmp.measures.ref, right: truth.correct.size, missing: cmp.measures.missing, extra: cmp.measures.extra, notes: quality.notes.ref, hit: cmp.notes.exact, byType: truth.byType };
      rows.push(r);
      if (control) continue;
      console.log(line(name, r));
      if (o.fehler) for (const [mi, kind] of truth.errors) console.log(`   gelesener Takt ${mi + 1}: ${kind}`);
    } catch (e) { console.log(`✗ ${name}: ${e.message}`); }
  }
  for (const [title, list] of [['Gezeigte Stücke', rows.filter((r) => !r.control)], ['Kontrollgruppe', rows.filter((r) => r.control)]]) if (list.length) console.log(line(`${title} (${list.length})`, total(list)));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
