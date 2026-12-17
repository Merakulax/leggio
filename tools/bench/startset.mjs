/**
 * Leggio-Benchmark – Startsatz vorbereiten und Seiten aus Sammel-PDFs schneiden.
 *
 *   node tools/benchmark.mjs --vorbereiten
 *
 * legt in .leggio/benchmark/stuecke/ für eine empfohlene Auswahl (Druck, IMSLP-Scan, Vorschlagsnoten,
 * Fingersatz, Triolen) je Stück die geprüfte Referenz-MusicXML (MirrorMind Public Shelf) und eine
 * <slug>.json an und schreibt PDFS-HOLEN.md: welche PDF von wo, welche Seiten. Vorhandene Dateien
 * werden nicht überschrieben (eigene Einträge in einer .json bleiben erhalten).
 *
 * Sammel-PDFs: Eine IMSLP-Datei enthält meist das ganze Heft. Statt Seiten von Hand herauszutrennen,
 * stehen in <slug>.json  "quelle": "<datei>.pdf"  (im Ordner stuecke/ oder quellen/) und
 * "seiten": "12-13" – der Benchmark schneidet die Seiten selbst (pdf-lib, optionale Abhängigkeit).
 *
 * Referenzen gehören AICoevolution (ohne Lizenzdatei, Bitte um Nennung): nur lokal als Testdaten,
 * nicht ins Repository (der Ordner .leggio/ ist in .gitignore).
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { safeTarget, safeUrlPath } from '../pruefstand.mjs';

const RAW = 'https://raw.githubusercontent.com/AICoevolution/mirrormind-public-shelf/main';

/**
 * Empfohlene Auswahl. Merkmal-Zahlen (Vorschläge g, Fingersätze f, Triolen-Noten t) am 17.12.2026 aus
 * den Referenzen gezählt. „druck“-Stücke: derselbe Notentext, sauber gesetzt (OSMD-PDF aus der
 * Referenz, liegt in den Projektdateien unter leggio/benchmark-druck/) – so lässt sich Scan gegen
 * Druck beim selben Stück vergleichen.
 */
export const START_SET = [
  { slug: 'la-candeur-op-100-no-1', kategorie: 'Scan (IMSLP)', stil: 'scan', warum: 'viel Fingersatz (78), einfacher Satz', imslp: '57501' },
  { slug: 'pastorale-op-100-no-3', kategorie: 'Scan (IMSLP)', stil: 'scan', warum: 'Vorschlagsnoten (9), 6/8', imslp: '57501' },
  { slug: 'courant-limpide-op-100-no-7', kategorie: 'Scan (IMSLP)', stil: 'scan', warum: 'durchgehend Triolen/Sextolen', imslp: '57501' },
  { slug: 'traeumerei-op-15-no-7', kategorie: 'Scan (IMSLP)', stil: 'scan', warum: 'Vorschläge (8), Mehrstimmigkeit', imslp: '289791' },
  { slug: 'volksweise-op-12-no-5', kategorie: 'Scan (IMSLP)', stil: 'scan', warum: 'viele Vorschläge (30), Triolen', imslp: '27335' },
  { slug: 'confidence-op-19-no-4', kategorie: 'Scan (IMSLP)', stil: 'scan', warum: 'sehr viel Fingersatz (182), Begleitfiguren', imslp: '305606' },
  { slug: 'pastorale-op-100-no-3-druck', ref: 'pastorale-op-100-no-3', kategorie: 'Druck', stil: 'engraved', warum: 'wie Pastorale, sauber gesetzt', druck: true },
  { slug: 'la-candeur-op-100-no-1-druck', ref: 'la-candeur-op-100-no-1', kategorie: 'Druck', stil: 'engraved', warum: 'wie La candeur, sauber gesetzt', druck: true },
  { slug: 'courant-limpide-op-100-no-7-druck', ref: 'courant-limpide-op-100-no-7', kategorie: 'Druck', stil: 'engraved', warum: 'wie Courant limpide, sauber gesetzt', druck: true },
];

/**
 * Seitenangabe „3“, „3-4“, „3,5-6“ → 0-basierte Seitenindizes (geprüft gegen die Seitenzahl).
 * @returns {number[]}
 */
export function parsePageRange(spec, numPages) {
  const s = String(spec ?? '').replace(/\s+/g, '');
  if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(s)) throw new Error(`„seiten“ unverständlich: ${JSON.stringify(spec)} (Beispiel: "12-13" oder "4,6")`);
  const out = [];
  for (const part of s.split(',')) {
    const [a, b = a] = part.split('-').map(Number);
    if (a < 1 || b < a || b > numPages) throw new Error(`„seiten“ ${part} passt nicht zur PDF (${numPages} Seiten)`);
    for (let p = a; p <= b; p++) out.push(p - 1);
  }
  return out;
}

/** Pfad aus <slug>.json („quelle“) sicher im Benchmark-Ordner auflösen. */
export function resolveSource(dir, name) {
  if (typeof name !== 'string' || !name || /[\\/]/.test(name) || name.includes('..') || !/\.pdf$/i.test(name)) {
    throw new Error(`„quelle“ muss ein PDF-Dateiname ohne Ordner sein (bekommen: ${JSON.stringify(name)})`);
  }
  for (const sub of ['stuecke', 'quellen']) {
    const p = resolve(dir, sub, name);
    if (p.startsWith(resolve(dir) + sep) && existsSync(p)) return p;
  }
  throw new Error(`Quell-PDF „${name}“ weder in stuecke/ noch in quellen/ gefunden`);
}

/** Seiten aus einer PDF in eine neue PDF kopieren (pdf-lib). */
export async function cutPdf(srcBytes, spec) {
  let PDFDocument;
  try { ({ PDFDocument } = await import('pdf-lib')); } catch {
    throw new Error('Zum Schneiden von Seiten fehlt das Paket pdf-lib – einmal „npm install“ im Leggio-Ordner ausführen');
  }
  const src = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const idx = parsePageRange(spec, src.getPageCount());
  const out = await PDFDocument.create();
  for (const p of await out.copyPages(src, idx)) out.addPage(p);
  return { bytes: await out.save(), pages: idx.length };
}

/**
 * Startsatz anlegen. Lädt Katalog + Referenzen (raw.githubusercontent.com), schreibt <slug>.json
 * (nur wenn noch nicht vorhanden) und PDFS-HOLEN.md.
 * @returns {Promise<{written:string[], kept:string[], failed:string[], guide:string}>}
 */
export async function prepareStartSet(dir, { fetchImpl = globalThis.fetch, log = console.log } = {}) {
  const sdir = join(dir, 'stuecke');
  await mkdir(sdir, { recursive: true });
  await mkdir(join(dir, 'quellen'), { recursive: true });
  const get = async (url) => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`${res.status} für ${url}`);
    return res;
  };
  const cat = await (await get(`${RAW}/CATALOG.json`)).json();
  const bySlug = new Map((cat.scores || []).map((s) => [s.slug, s]));
  const written = [], kept = [], failed = [];
  const rows = [];
  for (const e of START_SET) {
    const refSlug = e.ref || e.slug;
    const s = bySlug.get(refSlug);
    try {
      if (!s) throw new Error('nicht im Katalog');
      const refPath = safeTarget(sdir, e.slug, '.musicxml');
      if (!existsSync(refPath)) {
        const res = await get(`${RAW}/${safeUrlPath(s.score_path)}`);
        await writeFile(refPath, Buffer.from(await res.arrayBuffer()));
        written.push(`${e.slug}.musicxml`);
      } else kept.push(`${e.slug}.musicxml`);
      const jsonPath = safeTarget(sdir, e.slug, '.json');
      const quelle = e.druck ? null : `imslp-${e.imslp}.pdf`;
      if (!existsSync(jsonPath)) {
        const meta = { kategorie: e.kategorie, stil: e.stil, notiz: `${s.title} – ${s.composer}. ${e.warum}.` };
        if (quelle) Object.assign(meta, { quelle, seiten: '' });
        await writeFile(jsonPath, JSON.stringify(meta, null, 2) + '\n');
        written.push(`${e.slug}.json`);
      } else kept.push(`${e.slug}.json`);
      rows.push({ e, s, quelle });
    } catch (err) {
      failed.push(`${e.slug}: ${err.message}`);
      log(`✗ ${e.slug}: ${err.message}`);
    }
  }
  const lines = [
    '# PDFs für den Benchmark holen',
    '',
    'Referenzen und <slug>.json liegen schon in `stuecke/`. Es fehlen nur die PDFs.',
    '',
    '## 1. IMSLP-Scans (Ordner `quellen/`)',
    '',
    'Jeder Link führt zu genau der Ausgabe, gegen die die Referenz geprüft wurde. Ganze Datei laden',
    '(nicht neu setzen, nicht ausdrucken), unter dem genannten Namen in `quellen/` speichern und in der',
    '<slug>.json bei `"seiten"` die PDF-Seiten des Stücks eintragen (Seitenzahl im PDF-Betrachter, nicht',
    'die gedruckte Seitenzahl), z. B. `"seiten": "12-13"`. Mehrere Stücke dürfen dieselbe Datei nutzen.',
    '',
    '| Stück | Datei in quellen/ | IMSLP | warum |',
    '| --- | --- | --- | --- |',
    ...rows.filter((r) => r.quelle).map((r) => `| ${r.s.title} (${r.s.composer}) – \`${r.e.slug}.json\` | ${r.quelle} | https://imslp.org/wiki/Special:ReverseLookup/${r.e.imslp} | ${r.e.warum} |`),
    '',
    '## 2. Sauberer Druck (Ordner `stuecke/`)',
    '',
    'Die PDFs liegen in den Leggio-Projektdateien unter `leggio/benchmark-druck/` (aus der Referenz',
    'gesetzt). Herunterladen und unter genau diesem Namen nach `stuecke/` legen:',
    '',
    ...rows.filter((r) => r.e.druck).map((r) => `- \`${r.e.slug}.pdf\` – ${r.e.warum}`),
    '',
    'Alternativ: die Referenz `<slug>.musicxml` in MuseScore öffnen und als PDF mit demselben Namen exportieren.',
    '',
    '## 3. Eigene Stücke (optional)',
    '',
    'Ohne geprüfte Referenz kann der Benchmark nicht sagen, was richtig ist. Eigene PDFs nur, wenn',
    'du eine korrekte MusicXML dazu hast (z. B. selbst in Leggio geprüft): `<slug>.pdf` +',
    '`<slug>.musicxml` in `stuecke/`.',
    '',
    'Danach: `npm run benchmark` (Anleitung: docs/BENCHMARK.md).',
    '',
    'Referenznoten: AICoevolution Public Shelf – nur lokal nutzen, nicht weitergeben.',
  ];
  const guide = join(dir, 'PDFS-HOLEN.md');
  await writeFile(guide, lines.join('\n') + '\n');
  return { written, kept, failed, guide };
}
