#!/usr/bin/env node
/**
 * Leggio – A/B/C-Benchmark der Notenerkennung mit einem Befehl.
 *
 *   npm run benchmark                     (= node tools/benchmark.mjs)
 *   node tools/benchmark.mjs [ordner] [Optionen]
 *   node tools/benchmark.mjs --vorbereiten  empfohlene Stücke anlegen (Referenzen + <slug>.json + PDFS-HOLEN.md)
 *   node tools/benchmark.mjs --demo       Selbsttest ohne Audiveris und ohne KI-Kosten
 *   node tools/benchmark.mjs --demo --homr  dazu echtes homr auf den Demo-Seiten (prüft dessen Installation)
 *
 * Fragen, die der Lauf beantwortet:
 *   A  Wie gut ist Audiveris mit Werkseinstellungen?
 *   B  Wird es mit den Erkennungsschaltern aus PR 7 besser (Vorschlagsnoten, Fingersatz …)?
 *      B-orakel    Schalter aus <slug>.json „merkmale“, sonst aus der Referenz abgeleitet (= perfekter Vorabscan)
 *      B-vorabscan Schalter aus dem Claude-Vorabscan (braucht tools/prescan.mjs aus PR 7)
 *      B-alle      smallHeads, smallBeams, fingerings, tremolos immer an (Obergrenze / Nebenwirkungen)
 *   C  Wie viele der echten Audiveris-Fehler finden die Prüfungen – und wie oft melden sie Unsinn?
 *      Regel (Taktlängen), Pixel, KI wie in der App; optional KI gezielt, homr-Abgleich, Schiedsrichter
 *
 * Ordner (Standard .leggio/benchmark/, liegt nicht im Repository):
 *   stuecke/<slug>.pdf            die Noten
 *   stuecke/<slug>.musicxml|.mxl  geprüfte Referenz (sonst .leggio/pruefstand/referenz/<slug>.*)
 *   stuecke/<slug>.json           optional: {"kategorie":"scan","stil":"scan","merkmale":["small_noteheads"],"notiz":"…",
 *                                 "quelle":"heft.pdf","seiten":"12-13"}  (Sammel-PDF in stuecke/ oder quellen/, Seiten werden geschnitten)
 *   laeufe/<variante>/…           Zwischenergebnisse (werden wiederverwendet, --neu erzwingt Neulauf)
 *   berichte/<zeit>/bericht.html  Ergebnis (dazu bericht.md und ergebnis.json)
 *
 * Optionen:
 *   --varianten A,B-orakel,B-vorabscan,B-alle,homr   (Standard: alle; homr nur, wenn installiert)
 *   --nur slug1,slug2         nur diese Stücke
 *   --ki <modell|aus>         Modell für die KI-Prüfung in C (Standard claude-sonnet-5-5;
 *                             andere Anbieter z. B. gemini:<modell>, openai:<modell>, siehe tools/llm/providers.mjs)
 *   --ki-modus alle|verdaechtig  alle Systeme (misst den echten Recall) oder nur verdächtige wie in der App
 *   --ki-gezielt [modell]     zusätzlich: verdächtige Takte mit Takt-Ausschnitt + Befunden im Prompt
 *   --schiedsrichter [modell] zusätzlich: bei homr-Abweichung entscheidet ein Vision-Modell
 *   --vorabscan-modell <m>    Standard claude-haiku-5-5
 *   --c-auf A                 auf welche Variante(n) Teil C angewandt wird (Komma-Liste)
 *   --max-kosten 5            Obergrenze in $ für alle KI-Schritte zusammen
 *   --neu                     Audiveris/homr/Vorabscan neu laufen lassen statt Zwischenergebnisse zu nutzen
 *   --ohne-audiveris          nur vorhandene Zwischenergebnisse verwenden
 *   --timeout 30              Minuten je Audiveris-Lauf
 */

import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, mutate } from './pruefstand.mjs';
import { findAudiveris } from './audiveris.mjs';
import { configDir, loadConfig } from './config.mjs';
import { extractMxl, parseXML } from '../src/score/musicxml.js';
import { serializeXML } from '../src/omr/edit.js';
import { renderPdf, prescanBands, pagePng, renderAvailable } from './bench/render.mjs';
import { loadSwitches, fullSwitches, switchesForFeatures, runAudiverisBench, PIANO_SWITCHES } from './bench/audiveris-run.mjs';
import { scoreCandidate, evaluateDetector, sumEvaluations, featuresFromReference } from './bench/metrics.mjs';
import { ruleDetector, pixelDetector, suspicionDetector, kiDetector, kiTargetedDetector, homrDiffDetector, arbiterDetector, createBudget, kiSystemJobs, priceOf, mergeFindings } from './bench/detectors.mjs';
import { prepareStartSet, resolveSource, cutPdf } from './bench/startset.mjs';
import { toMarkdown, toHtml, fmtPct, fmtNum, fmtUsd, fmtDelta } from './bench/report.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALL_VARIANTS = ['A', 'B-orakel', 'B-vorabscan', 'B-alle', 'homr'];
const VARIANT_TEXT = {
  A: 'Audiveris, Werkseinstellungen',
  'B-orakel': 'Audiveris + Schalter laut <slug>.json (perfekter Vorabscan)',
  'B-vorabscan': 'Audiveris + Schalter aus dem Claude-Vorabscan (PR 7)',
  'B-alle': 'Audiveris + Vorschlags-/Fingersatz-/Tremolo-Schalter immer an',
  homr: 'homr (zweite Notenerkennung, nur zum Vergleich)',
};
const DEFAULT_KI = 'claude-sonnet-5-5';
const DEFAULT_PRESCAN = 'claude-haiku-5-5';
// Grobe Token-Schätzung je Anfrage (wie runCheck in studio.js)
const EST = { ki: [2600, 900], targeted: [2200, 500], arbiter: [1500, 200] };

// ---------------------------------------------------------------------------------------------
// Dateien

async function readScore(file) {
  const bytes = await readFile(file);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return extractMxl(new Uint8Array(bytes));
  return bytes.toString('utf8');
}

function findRef(dir, slug) {
  for (const d of [dir, join(ROOT, '.leggio', 'pruefstand', 'referenz')]) {
    for (const ext of ['.musicxml', '.xml', '.mxl']) {
      const p = join(d, slug + ext);
      if (existsSync(p)) return p;
    }
  }
  return null;
}

/**
 * Stücke im Ordner stuecke/ finden: jede <slug>.pdf, außerdem jede <slug>.json mit „quelle“
 * (Sammel-PDF in stuecke/ oder quellen/, Seiten über „seiten“). Quell-PDFs, auf die eine .json
 * zeigt, gelten nicht selbst als Stück.
 */
export async function collectPieces(dir, only = null) {
  const sdir = join(dir, 'stuecke');
  if (!existsSync(sdir)) return [];
  const files = (await readdir(sdir)).sort();
  const metas = new Map();
  for (const f of files) {
    if (extname(f).toLowerCase() !== '.json') continue;
    const slug = basename(f, extname(f));
    let meta = {};
    try { meta = JSON.parse(await readFile(join(sdir, f), 'utf8')); } catch (e) { meta = { fehler: `${f} nicht lesbar: ${e.message}` }; }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) meta = { fehler: `${f}: JSON-Objekt erwartet` };
    metas.set(slug, meta);
  }
  const sources = new Set([...metas.values()].map((m) => (typeof m.quelle === 'string' ? m.quelle.toLowerCase() : null)).filter(Boolean));
  const slugs = new Set();
  for (const f of files) {
    if (extname(f).toLowerCase() !== '.pdf') continue;
    const slug = basename(f, extname(f));
    if (sources.has(f.toLowerCase()) && !metas.has(slug)) continue;
    slugs.add(slug);
  }
  for (const [slug, m] of metas) if (m.quelle) slugs.add(slug);
  const pieces = [];
  for (const slug of [...slugs].sort()) {
    if (only && !only.includes(slug)) continue;
    const meta = metas.get(slug) || {};
    let pdf = existsSync(join(sdir, `${slug}.pdf`)) ? join(sdir, `${slug}.pdf`) : null;
    if (meta.quelle) {
      try { pdf = resolveSource(dir, meta.quelle); } catch (e) { meta.fehler = e.message; }
    }
    pieces.push({ slug, pdf, ref: findRef(sdir, slug), meta });
  }
  return pieces;
}

/** Bei „seiten“ in <slug>.json die Seiten herausschneiden (zwischengespeichert in laeufe/_pdf/). */
async function piecePdf(dir, piece) {
  if (!piece.meta.seiten) return piece.pdf;
  const out = join(dir, 'laeufe', '_pdf', `${piece.slug}.pdf`);
  const stamp = JSON.stringify({ quelle: piece.meta.quelle || null, seiten: String(piece.meta.seiten) });
  const stampFile = out.replace(/\.pdf$/, '.json');
  if (existsSync(out) && existsSync(stampFile) && (await readFile(stampFile, 'utf8')) === stamp) return out;
  const { bytes } = await cutPdf(await readFile(piece.pdf), piece.meta.seiten);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, bytes);
  await writeFile(stampFile, stamp);
  return out;
}

const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);

// ---------------------------------------------------------------------------------------------
// Anbieter (KI)

async function loadProviders() {
  try { return await import('./llm/providers.mjs'); } catch (e) { return { error: e.message }; }
}

/** Provider für ein Modell bauen; Anthropic bekommt den Schlüssel aus den Leggio-Einstellungen. */
async function makeProvider(spec, deps, config) {
  if (deps.providerFactory) return deps.providerFactory(spec);
  const mod = await loadProviders();
  if (mod.error || !mod.createProvider) throw new Error(`tools/llm/providers.mjs fehlt oder ist kaputt (${mod.error || 'createProvider fehlt'})`);
  const parsed = mod.parseModelSpec ? mod.parseModelSpec(spec) : { provider: 'anthropic' };
  const p = await mod.createProvider(spec, parsed.provider === 'anthropic' && config.apiKey ? { apiKey: config.apiKey } : {});
  if (!p.prices && mod.PRICES) p.prices = mod.PRICES;
  return p;
}

// ---------------------------------------------------------------------------------------------
// Hauptlauf

/**
 * @param {{dir:string, opts:object}} o
 * @param {{providerFactory?:(spec:string)=>object, homr?:object|null, audiverisExe?:string|null, log?:(s:string)=>void, now?:Date}} deps
 */
export async function runBenchmark({ dir, opts = {} }, deps = {}) {
  const log = deps.log || ((s) => console.log(s));
  const config = deps.config || (await loadConfig(configDir()).catch(() => ({})));
  const notes = []; // ehrliche Hinweise für den Bericht
  const only = list(opts.nur);
  const pieces = await collectPieces(dir, only);
  if (!pieces.length) {
    throw new Error(`Keine Stücke in ${join(dir, 'stuecke')}. Lege dort <slug>.pdf und die Referenz <slug>.musicxml ab (Anleitung: docs/BENCHMARK.md) oder probiere „node tools/benchmark.mjs --demo“.`);
  }
  let variants = list(opts.varianten) || ALL_VARIANTS.slice();
  for (const v of variants) if (!ALL_VARIANTS.includes(v)) throw new Error(`Unbekannte Variante „${v}“. Bekannt: ${ALL_VARIANTS.join(', ')}`);
  const cTargets = list(opts['c-auf']) || ['A'];
  const kiSpec = opts.ki === undefined || opts.ki === true ? DEFAULT_KI : String(opts.ki);
  const kiOn = kiSpec !== 'aus' && kiSpec !== 'off' && kiSpec !== 'false';
  const kiMode = opts['ki-modus'] === 'verdaechtig' ? 'verdaechtig' : 'alle';
  const targetedSpec = opts['ki-gezielt'] ? (opts['ki-gezielt'] === true ? kiSpec : String(opts['ki-gezielt'])) : null;
  const arbiterSpec = opts.schiedsrichter ? (opts.schiedsrichter === true ? kiSpec : String(opts.schiedsrichter)) : null;
  const prescanSpec = opts['vorabscan-modell'] ? String(opts['vorabscan-modell']) : DEFAULT_PRESCAN;
  const maxCost = opts['max-kosten'] !== undefined ? Number(opts['max-kosten']) : 5;
  if (!Number.isFinite(maxCost) || maxCost < 0) throw new Error('--max-kosten braucht eine Zahl ≥ 0');
  const timeoutMs = (Number(opts.timeout) > 0 ? Number(opts.timeout) : 30) * 60e3;
  const fresh = !!opts.neu;
  const noAud = !!opts['ohne-audiveris'];
  const budget = createBudget(maxCost);
  const prescanBudget = createBudget(Math.max(0.5, maxCost));

  // Werkzeuge
  const sw = await loadSwitches();
  if (sw.source !== 'tools/prescan.mjs' && variants.includes('B-vorabscan')) notes.push(`Schalterliste: ${sw.source}. B-vorabscan braucht PR 7 und wird übersprungen.`);
  const exe = noAud ? null : (deps.audiverisExe !== undefined ? deps.audiverisExe : findAudiveris(config.audiverisPath));
  if (!noAud && !exe) notes.push('Audiveris nicht gefunden (AUDIVERIS=<Pfad> setzen oder in „Noten einlesen“ → Einstellungen eintragen). Es werden nur vorhandene Zwischenergebnisse genutzt.');
  let homr = deps.homr !== undefined ? deps.homr : null;
  if (deps.homr === undefined && variants.includes('homr')) {
    try {
      const mod = await import('./bench/homr.mjs');
      const cmd = await mod.homrCommand?.();
      homr = cmd ? { ...mod, cmd } : null;
      if (!cmd) notes.push('homr nicht installiert – Variante homr, homr-Abgleich und Schiedsrichter übersprungen (Installation: docs/BENCHMARK.md).');
    } catch (e) { notes.push(`homr-Anbindung nicht verfügbar (${e.message}).`); }
  }
  if (!homr) variants = variants.filter((v) => v !== 'homr');
  const canRender = await renderAvailable();
  if (!canRender) notes.push('PDF-Rendering in Node nicht verfügbar (npm install fehlt?): Pixel-, KI-, Vorabscan- und homr-Schritte übersprungen.');

  const results = [];
  log(`Benchmark: ${pieces.length} Stück(e), Varianten ${variants.join(', ')}; C auf ${cTargets.join(', ')}; KI ${kiOn ? `${kiSpec} (${kiMode})` : 'aus'}; Kostengrenze ${maxCost} $`);

  // -------------------------------------------------------------------------------------------
  // Phase 1: Erkennung, Bewertung, kostenlose Prüfungen
  for (const piece of pieces) {
    const r = { slug: piece.slug, kategorie: piece.meta.kategorie || 'ohne Kategorie', stil: piece.meta.stil || 'engraved', meta: piece.meta, variants: {}, c: {}, errors: [] };
    results.push(r);
    log(`\n■ ${piece.slug} (${r.kategorie})`);
    if (piece.meta.fehler) r.errors.push(piece.meta.fehler);
    if (!piece.ref) { r.errors.push('Keine Referenz-MusicXML gefunden – Stück wird nur erkannt, nicht bewertet.'); log('  ✗ keine Referenz'); }
    let refText = null;
    try { if (piece.ref) refText = await readScore(piece.ref); } catch (e) { r.errors.push(`Referenz nicht lesbar: ${e.message}`); }
    // Merkmale für B-orakel und den Vorabscan-Abgleich: <slug>.json geht vor, sonst aus der Referenz
    if (Array.isArray(piece.meta.merkmale)) { r.merkmale = piece.meta.merkmale; r.merkmaleQuelle = 'laut <slug>.json'; }
    else if (refText) {
      try { r.merkmale = featuresFromReference(refText); r.merkmaleQuelle = 'aus der Referenz'; } catch { /* ohne */ }
    }
    if (!piece.pdf) { r.errors.push(piece.meta.fehler || 'keine PDF'); log(`  ✗ ${piece.meta.fehler || 'keine PDF'}`); continue; }
    if (piece.meta.quelle && !piece.meta.seiten) {
      r.errors.push(`„seiten“ fehlt in ${piece.slug}.json – ohne Seitenangabe würde das ganze Heft erkannt. Stück übersprungen.`);
      log('  ✗ „seiten“ fehlt'); continue;
    }
    try { piece.pdf = await piecePdf(dir, piece); } catch (e) { r.errors.push(`Seiten schneiden: ${e.message}`); log(`  ✗ ${e.message}`); continue; }
    let pages = null;
    if (canRender) {
      try {
        const t0 = Date.now();
        pages = await renderPdf(await readFile(piece.pdf));
        r.pages = pages.length;
        r.systems = pages.reduce((a, p) => a + p.analysis.systems.length, 0);
        log(`  PDF: ${pages.length} Seiten, ${r.systems} Systeme (${Date.now() - t0} ms)`);
      } catch (e) { r.errors.push(`PDF nicht renderbar: ${e.message}`); log(`  ✗ PDF: ${e.message}`); }
    }
    piece.pages = pages;

    for (const v of variants) {
      const vr = { name: v };
      r.variants[v] = vr;
      const vdir = join(dir, 'laeufe', v);
      await mkdir(vdir, { recursive: true });
      const out = join(vdir, `${piece.slug}.musicxml`);
      try {
        // Schalter bestimmen
        let switches = null;
        if (v === 'A') switches = fullSwitches(sw.switches);
        else if (v === 'B-orakel') {
          if (!Array.isArray(r.merkmale)) { vr.skipped = 'keine „merkmale“ in <slug>.json und keine Referenz'; log(`  – ${v}: übersprungen (${vr.skipped})`); continue; }
          switches = fullSwitches(sw.switches, switchesForFeatures(sw.switches, r.merkmale));
          vr.note = [vr.note, `Merkmale ${r.merkmaleQuelle}: ${r.merkmale.join(', ') || 'keine'}`].filter(Boolean).join('; ');
        } else if (v === 'B-alle') switches = fullSwitches(sw.switches, Object.fromEntries(PIANO_SWITCHES.filter((k) => Object.hasOwn(sw.switches, k)).map((k) => [k, true])));
        else if (v === 'B-vorabscan') {
          if (!sw.prescan) { vr.skipped = 'tools/prescan.mjs (PR 7) fehlt'; continue; }
          const ps = await runPrescan({ piece, pages, vdir, fresh, sw, prescanSpec, deps, config, budget: prescanBudget });
          vr.prescan = ps;
          if (ps.error) { vr.skipped = `Vorabscan fehlgeschlagen: ${ps.error}`; log(`  – ${v}: ${vr.skipped}`); continue; }
          switches = fullSwitches(sw.switches, ps.switches);
        }
        if (switches) vr.switchesOn = Object.entries(switches).filter(([k, val]) => val !== !!sw.switches[k].audiveris).map(([k, val]) => `${k}=${val}`);
        // Erkennen oder Zwischenergebnis nehmen
        if (existsSync(out) && !fresh) { vr.cached = true; }
        else if (v === 'homr') {
          if (!pages) throw new Error('ohne gerenderte Seiten kein homr');
          await runHomrPiece({ homr, pages, out, logFile: join(vdir, `${piece.slug}.log`), timeoutMs });
        } else {
          if (!exe) { vr.skipped = 'Audiveris nicht verfügbar und kein Zwischenergebnis'; log(`  – ${v}: ${vr.skipped}`); continue; }
          log(`  ${v}: Audiveris läuft …${vr.switchesOn?.length ? ` (${vr.switchesOn.join(', ')})` : ''}`);
          const res = await runAudiverisBench({ exe, pdfPath: piece.pdf, switches, font: r.stil === 'jazz' ? 'FinaleJazz' : null, timeoutMs, logFile: join(vdir, `${piece.slug}.log`) });
          await writeFile(out, res.musicxml);
          await writeFile(join(vdir, `${piece.slug}.schalter.json`), JSON.stringify(switches, null, 2));
          vr.seconds = res.seconds;
          if (res.parts > 1) vr.note = `${res.parts} Sätze exportiert, nur der erste bewertet`;
          const warn = res.log.find((l) => l.startsWith('!!'));
          if (warn) vr.note = [vr.note, warn.slice(3)].filter(Boolean).join('; ');
        }
        vr.text = await readFile(out, 'utf8');
        if (refText) {
          const sc = scoreCandidate(refText, vr.text);
          vr.quality = sc.quality; vr.truth = sc.truth;
          log(`  ${v}: Noten-F1 ${fmtNum(sc.quality.notes.f1)}, fehlerhafte Takte ${sc.truth.errors.size}/${sc.truth.candMeasures}`
            + (sc.quality.grace.ref ? `, Vorschläge ${sc.quality.grace.hit}/${sc.quality.grace.ref}` : '') + (vr.cached ? ' (Zwischenergebnis)' : ''));
        }
      } catch (e) {
        vr.error = e.message || String(e);
        r.errors.push(`${v}: ${vr.error}`);
        log(`  ✗ ${v}: ${vr.error}`);
      }
    }

    // Kostenlose Prüfungen für C
    for (const target of cTargets) {
      const vr = r.variants[target];
      if (!vr?.text || !vr.truth) continue;
      const c = { target, detectors: {}, findings: null };
      r.c[target] = c;
      try {
        const rule = ruleDetector(vr.text);
        c.detectors.regel = { flagged: rule.flagged, findings: rule.findings };
      } catch (e) { c.detectors.regel = { error: e.message }; }
      if (pages) {
        try {
          const px = pixelDetector(vr.text, pages);
          c.px = px;
          c.detectors.pixel = { flagged: px.flagged, findings: px.findings, headsFound: px.headsFound };
          if (px.log.length) c.alignLog = px.log;
          const v = suspicionDetector(vr.text, pages, px);
          c.detectors.verdacht = { flagged: v.flagged, findings: v.findings };
        } catch (e) { c.detectors.pixel = { error: e.message }; }
      }
      if (r.variants.homr?.text && target !== 'homr') {
        try {
          const d = homrDiffDetector(vr.text, r.variants.homr.text);
          c.homrDiff = d;
          c.detectors['homr-diff'] = { flagged: d.flagged, findings: d.findings, agree: d.agree };
        } catch (e) { c.detectors['homr-diff'] = { error: e.message }; }
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Phase 2: KI-Prüfungen (kosten Geld) – erst schätzen, dann bis zur Kostengrenze
  const cJobs = results.flatMap((r) => Object.values(r.c).map((c) => ({ r, c, pages: pieces.find((p) => p.slug === r.slug).pages })));
  const kiAvailable = cJobs.some((j) => j.c.px && j.pages);
  const providers = {};
  const getProvider = async (spec) => (providers[spec] ||= await makeProvider(spec, deps, config));
  const estimate = { total: 0, parts: [] };
  if (kiAvailable && (kiOn || targetedSpec || arbiterSpec)) {
    const priceFor = async (spec) => { try { const p = await getProvider(spec); return priceOf(p.model, p.prices); } catch { return null; } };
    const est = (n, spec, kind, p) => (p ? (n * (EST[kind][0] * p[0] + EST[kind][1] * p[1])) / 1e6 : null);
    if (kiOn) {
      const n = cJobs.reduce((a, j) => a + (j.c.px ? kiSystemJobs(j.pages, j.c.px).length : 0), 0);
      const e = est(n, kiSpec, 'ki', await priceFor(kiSpec));
      estimate.parts.push(`KI-Prüfung: ${n} Systeme mit ${kiSpec}${kiMode === 'verdaechtig' ? ' (höchstens, nur verdächtige)' : ''} ≈ ${fmtUsd(e)}`);
      estimate.total += e || 0;
    }
    if (targetedSpec) {
      const n = cJobs.reduce((a, j) => a + new Set([...(j.c.detectors.regel?.flagged || []), ...(j.c.detectors.pixel?.flagged || []), ...(j.c.detectors.verdacht?.flagged || []), ...(j.c.detectors['homr-diff']?.flagged || [])]).size, 0);
      const e = est(n, targetedSpec, 'targeted', await priceFor(targetedSpec));
      estimate.parts.push(`KI gezielt: ${n} Takte mit ${targetedSpec} ≈ ${fmtUsd(e)}`);
      estimate.total += e || 0;
    }
    if (arbiterSpec) {
      const n = cJobs.reduce((a, j) => a + (j.c.detectors['homr-diff']?.flagged?.size || 0), 0);
      const e = est(n, arbiterSpec, 'arbiter', await priceFor(arbiterSpec));
      estimate.parts.push(`Schiedsrichter: ${n} Takte mit ${arbiterSpec} ≈ ${fmtUsd(e)}`);
      estimate.total += e || 0;
    }
    log(`\nKosten-Schätzung: ${estimate.parts.join('; ')}; zusammen ≈ ${fmtUsd(estimate.total)} (Grenze ${maxCost} $${estimate.total > maxCost ? ' – der Lauf hört bei der Grenze auf, der Rest wird übersprungen' : ''})`);
  } else if ((kiOn || targetedSpec || arbiterSpec) && !kiAvailable) {
    notes.push('KI-Schritte übersprungen: keine gerenderten Seiten bzw. keine bewertbare Erkennung.');
  }

  for (const { r, c, pages } of cJobs) {
    if (!c.px || !pages) continue;
    const style = r.stil;
    if (kiOn) {
      try {
        const prov = await getProvider(kiSpec);
        const suspect = kiMode === 'verdaechtig' ? new Set([...(c.detectors.regel?.flagged || []), ...(c.detectors.pixel?.flagged || []), ...(c.detectors.verdacht?.flagged || [])]) : null;
        log(`  ${r.slug}: KI-Prüfung (${kiSpec}) …`);
        const k = await kiDetector({ provider: prov, pages, px: c.px, style, budget, onlySuspect: suspect });
        c.detectors.ki = !k.checked ? { error: 'keine KI-Anfrage erfolgreich' } : { flagged: k.flagged, findings: k.findings, checkedMeasures: k.checkedMeasures, systems: k.systems, checked: k.checked, unassigned: k.unassigned, model: prov.model };
      } catch (e) { c.detectors.ki = { error: e.message }; }
    }
    if (targetedSpec) {
      try {
        const prov = await getProvider(targetedSpec);
        const suspects = mergeFindings(c.detectors.regel?.findings, c.detectors.pixel?.findings, c.detectors.verdacht?.findings, c.detectors['homr-diff']?.findings);
        log(`  ${r.slug}: KI gezielt (${targetedSpec}) für ${suspects.size} Takte …`);
        const k = await kiTargetedDetector({ provider: prov, pages, px: c.px, suspects, style, budget });
        c.detectors['ki-gezielt'] = k.requested && !k.checked ? { error: 'keine KI-Anfrage erfolgreich' } : { flagged: k.flagged, findings: k.findings, requested: k.requested, checked: k.checked, model: prov.model };
      } catch (e) { c.detectors['ki-gezielt'] = { error: e.message }; }
    }
    if (arbiterSpec && c.homrDiff) {
      try {
        const prov = await getProvider(arbiterSpec);
        log(`  ${r.slug}: Schiedsrichter (${arbiterSpec}) für ${c.homrDiff.flagged.size} Takte …`);
        const k = await arbiterDetector({ provider: prov, pages, px: c.px, homrText: r.variants.homr.text, diff: c.homrDiff, style, budget });
        c.detectors.schiedsrichter = k.requested && !k.checked ? { error: 'keine KI-Anfrage erfolgreich' } : { flagged: k.flagged, findings: k.findings, requested: k.requested, checked: k.checked, verdicts: k.verdicts, model: prov.model };
      } catch (e) { c.detectors.schiedsrichter = { error: e.message }; }
    }
  }
  for (const r of results) for (const c of Object.values(r.c)) for (const [name, d] of Object.entries(c.detectors)) {
    if (d?.error) notes.push(`${r.slug}, Prüfung ${name} auf ${c.target}: ${d.error}`);
  }
  if (budget.stopped) notes.push(`Kostengrenze erreicht oder Zugang fehlt: ${budget.skipped} KI-Anfragen übersprungen. Teil C wertet die KI nur über die tatsächlich geprüften Takte aus.`);
  if (budget.failed) notes.push(`${budget.failed} KI-Anfragen fehlgeschlagen (erste Meldung: ${budget.errors[0]}).`);
  if (budget.unknownCost) notes.push(`${budget.unknownCost} KI-Anfragen ohne bekannten Preis (Kosten nicht mitgezählt).`);

  // -------------------------------------------------------------------------------------------
  // Auswertung C
  for (const r of results) {
    for (const c of Object.values(r.c)) {
      const truth = r.variants[c.target].truth;
      const d = c.detectors;
      const union = (...names) => {
        const s = new Set();
        for (const n of names) for (const mi of d[n]?.flagged || []) s.add(mi);
        return s;
      };
      const combos = {
        Regel: d.regel?.flagged ? d.regel.flagged : null,
        Pixel: d.pixel?.flagged ? d.pixel.flagged : null,
        'Regel ∪ Pixel': d.regel?.flagged && d.pixel?.flagged ? union('regel', 'pixel') : null,
        Verdacht: d.verdacht?.flagged || null,
        [`KI (${d.ki?.model || kiSpec})`]: d.ki?.flagged || null,
        'Regel ∪ Pixel ∪ KI': d.ki?.flagged && d.pixel?.flagged ? union('regel', 'pixel', 'ki') : null,
        'KI gezielt (bestätigt)': d['ki-gezielt']?.flagged || null,
        'homr-Abgleich': d['homr-diff']?.flagged || null,
        'homr → Schiedsrichter': d.schiedsrichter?.flagged || null,
      };
      c.eval = {};
      for (const [name, flagged] of Object.entries(combos)) {
        if (!flagged) continue;
        // KI, die wegen Kostengrenze nicht alles gesehen hat: nur über geprüfte Takte werten
        let t = truth;
        if (name.startsWith('KI (') && d.ki.checkedMeasures && d.ki.checkedMeasures.size < truth.candMeasures) {
          t = { errors: new Map([...truth.errors].filter(([mi]) => d.ki.checkedMeasures.has(mi))), correct: new Set([...truth.correct].filter((mi) => d.ki.checkedMeasures.has(mi))) };
          c.kiPartial = true;
        }
        c.eval[name] = evaluateDetector(t, flagged);
      }
    }
  }

  const summary = {
    budget: { limitUsd: maxCost, spentUsd: budget.spentUsd + prescanBudget.spentUsd, kiUsd: budget.spentUsd, prescanUsd: prescanBudget.spentUsd, calls: budget.calls + prescanBudget.calls, skipped: budget.skipped, failed: budget.failed + prescanBudget.failed },
    estimate, notes, variants, cTargets, kiSpec: kiOn ? kiSpec : null, kiMode, targetedSpec, arbiterSpec, prescanSpec, switchSource: sw.source,
    audiveris: exe, homr: homr ? [homr.cmd.file, ...(homr.cmd.args || [])].join(' ') : null,
  };
  const stamp = (deps.now || new Date()).toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const outDir = opts.bericht && opts.bericht !== true ? resolve(String(opts.bericht)) : join(dir, 'berichte', stamp);
  await mkdir(outDir, { recursive: true });
  const blocks = buildReport(results, summary, { demo: !!deps.demo });
  await writeFile(join(outDir, 'bericht.md'), toMarkdown(blocks));
  await writeFile(join(outDir, 'bericht.html'), toHtml(blocks, 'Leggio – Benchmark der Notenerkennung'));
  await writeFile(join(outDir, 'ergebnis.json'), JSON.stringify({ summary, results: results.map(jsonResult) }, jsonReplacer, 2));
  log(`\nBericht: ${join(outDir, 'bericht.html')}`);
  log(`Kosten KI gesamt: ${fmtUsd(summary.budget.spentUsd)}`);
  return { results, summary, outDir, blocks };
}

// ---------------------------------------------------------------------------------------------
// Vorabscan und homr

async function runPrescan({ piece, pages, vdir, fresh, sw, prescanSpec, deps, config, budget }) {
  const cache = join(vdir, `${piece.slug}.vorabscan.json`);
  if (existsSync(cache) && !fresh) {
    try { return { ...JSON.parse(await readFile(cache, 'utf8')), cached: true }; } catch { /* neu */ }
  }
  if (!pages) return { error: 'keine gerenderten Seiten' };
  const m = sw.prescan;
  try {
    const bands = await prescanBands(pages);
    const content = [];
    bands.forEach((b, i) => content.push({ type: 'text', text: `Image ${i + 1}:` }, b.image));
    content.push({ type: 'text', text: m.prescanPrompt({ images: bands.length }) });
    const prov = await makeProvider(prescanSpec, deps, config);
    if (budget.spentUsd >= budget.limitUsd) return { error: 'Kostengrenze' };
    const r = await prov.ask({ system: m.PRESCAN_SYSTEM, content, schema: m.PRESCAN_SCHEMA, maxTokens: 6000, effort: 'medium' });
    budget.calls++;
    const p = priceOf(prov.model, prov.prices);
    budget.spentUsd += r.costUsd ?? (p && r.usage ? ((r.usage.input || 0) * p[0] + (r.usage.output || 0) * p[1]) / 1e6 : 0);
    const features = r.data.features || {};
    const seen = Object.keys(features).filter((k) => features[k]?.present && features[k].confidence !== 'low');
    const { switches } = m.switchesFromFeatures(features);
    const res = { model: r.model || prov.model, bands: bands.length, seen, switches, costUsd: r.costUsd ?? null };
    await writeFile(cache, JSON.stringify(res, null, 2));
    return res;
  } catch (e) {
    budget.failed++;
    return { error: e.message || String(e) };
  }
}

async function runHomrPiece({ homr, pages, out, logFile, timeoutMs }) {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-homr-'));
  const logLines = [];
  try {
    const texts = [];
    for (const pg of pages) {
      if (!pg.analysis.systems.length) continue; // Titelseite
      const img = join(dir, `seite-${pg.num}.png`);
      await writeFile(img, await pagePng(pg));
      const outDir = join(dir, `out-${pg.num}`);
      await mkdir(outDir, { recursive: true });
      texts.push(await homr.runHomr({ imagePath: img, outDir, cmd: homr.cmd, log: logLines, timeoutMs }));
    }
    if (!texts.length) throw new Error('keine Seite mit Notenlinien');
    await writeFile(out, texts.length === 1 ? texts[0] : homr.mergePages(texts));
  } finally {
    await writeFile(logFile, logLines.join('\n') + '\n').catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Bericht

const mean = (xs) => { const v = xs.filter((x) => x !== null && x !== undefined && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const frac = (hit, all) => (all ? `${hit}/${all}` : '–');

function buildReport(results, s, { demo = false } = {}) {
  const B = [];
  const scored = results.filter((r) => Object.values(r.variants).some((v) => v.quality));
  B.push({ h: 1, text: 'Leggio – Benchmark der Notenerkennung' });
  if (demo) B.push({ p: '**Demo-Lauf:** Die „Audiveris-Ausgaben“ sind die Referenz mit absichtlich eingebauten Fehlern und die KI ist simuliert. Der Lauf prüft nur, ob alles zusammenspielt – die Zahlen sagen nichts über Audiveris oder Claude.' });
  B.push({ p: `${results.length} Stück(e), davon ${scored.length} mit Referenz bewertet. Varianten: ${s.variants.join(', ')}. KI-Kosten: ${fmtUsd(s.budget.spentUsd)} (Grenze ${fmtUsd(s.budget.limitUsd)}).` });
  B.push({ list: [
    `Audiveris: ${s.audiveris || 'nicht benutzt (nur Zwischenergebnisse)'}`,
    `Schalterliste: ${s.switchSource}`,
    `Vorabscan-Modell: ${s.prescanSpec}; KI-Prüfung: ${s.kiSpec ? `${s.kiSpec} (${s.kiMode === 'alle' ? 'alle Systeme' : 'nur verdächtige Systeme'})` : 'aus'}${s.targetedSpec ? `; KI gezielt: ${s.targetedSpec}` : ''}${s.arbiterSpec ? `; Schiedsrichter: ${s.arbiterSpec}` : ''}`,
    `homr: ${s.homr || 'nicht benutzt'}`,
  ] });
  if (s.notes.length || results.some((r) => r.errors.length)) {
    B.push({ h: 2, text: 'Was fehlt oder übersprungen wurde' });
    B.push({ list: [...s.notes, ...results.flatMap((r) => r.errors.map((e) => `${r.slug}: ${e}`))] });
  }

  // Teil A/B
  B.push({ h: 2, text: 'A/B: Wie gut erkennt Audiveris – mit und ohne Schalter?' });
  B.push({ list: Object.entries(VARIANT_TEXT).filter(([k]) => s.variants.includes(k)).map(([k, v]) => `**${k}**: ${v}`) });
  const vs = s.variants;
  const sumRows = vs.map((v) => {
    const qs = scored.map((r) => r.variants[v]?.quality).filter(Boolean);
    if (!qs.length) return [v, '0', '–', '–', '–', '–', '–', '–'];
    const sum = (f) => qs.reduce((a, q) => a + f(q), 0);
    return [v, String(qs.length), fmtNum(mean(qs.map((q) => q.notes.f1))), fmtPct(mean(qs.map((q) => q.notes.recall))), fmtPct(mean(qs.map((q) => q.notes.precision))),
      fmtPct(sum((q) => q.measureErrors) / Math.max(1, sum((q) => q.measures.cand))),
      frac(sum((q) => q.grace.hit), sum((q) => q.grace.ref)) + (sum((q) => q.grace.cand - q.grace.hit) ? ` (+${sum((q) => q.grace.cand - q.grace.hit)} falsch)` : ''),
      frac(sum((q) => q.fingering.hit), sum((q) => q.fingering.ref))];
  });
  B.push({ h: 3, text: 'Zusammenfassung' });
  B.push({ table: { head: ['Variante', 'Stücke', 'Ø Noten-F1', 'Ø gefunden', 'Ø richtig', 'fehlerhafte Takte', 'Vorschlagsnoten', 'Fingersatz'], rows: sumRows },
    note: 'Noten = Anschläge (Tonhöhe + Einsatz) wie im Prüfstand. Vorschlagsnoten und Fingersatz getrennt gezählt (Treffer/in der Referenz). Ein Durchschnitt über verschiedene Stückzahlen ist nicht direkt vergleichbar – siehe Tabelle je Stück.' });
  // B gegen A
  const deltaRows = [];
  for (const v of vs.filter((x) => x.startsWith('B'))) {
    const pairs = scored.filter((r) => r.variants.A?.quality && r.variants[v]?.quality);
    if (!pairs.length) continue;
    const dF1 = mean(pairs.map((r) => r.variants[v].quality.notes.f1 - r.variants.A.quality.notes.f1));
    const better = pairs.filter((r) => r.variants[v].quality.notes.f1 > r.variants.A.quality.notes.f1 + 1e-9).length;
    const worse = pairs.filter((r) => r.variants[v].quality.notes.f1 < r.variants.A.quality.notes.f1 - 1e-9).length;
    const gA = pairs.reduce((a, r) => a + r.variants.A.quality.grace.hit, 0), gB = pairs.reduce((a, r) => a + r.variants[v].quality.grace.hit, 0);
    const gRef = pairs.reduce((a, r) => a + r.variants[v].quality.grace.ref, 0);
    deltaRows.push([`${v} gegen A`, String(pairs.length), fmtDelta(dF1), `${better} besser, ${worse} schlechter`, gRef ? `${gA} → ${gB} von ${gRef}` : '–']);
  }
  if (deltaRows.length) {
    B.push({ h: 3, text: 'Bringen die Schalter etwas?' });
    B.push({ table: { head: ['Vergleich', 'Stücke', 'Ø Noten-F1', 'Ergebnis', 'Vorschlagsnoten gefunden'], rows: deltaRows }, note: 'Nur Stücke, die in beiden Varianten bewertet wurden. Pkt. = Prozentpunkte des F1-Werts.' });
  }
  // Kategorien
  const cats = [...new Set(scored.map((r) => r.kategorie))];
  if (cats.length > 1) {
    B.push({ h: 3, text: 'Nach Kategorie' });
    const rows = [];
    for (const cat of cats) for (const v of vs) {
      const qs = scored.filter((r) => r.kategorie === cat).map((r) => r.variants[v]?.quality).filter(Boolean);
      if (qs.length) rows.push([cat, v, String(qs.length), fmtNum(mean(qs.map((q) => q.notes.f1))), fmtPct(mean(qs.map((q) => q.measureErrorRate)))]);
    }
    B.push({ table: { head: ['Kategorie', 'Variante', 'Stücke', 'Ø Noten-F1', 'Ø fehlerhafte Takte'], rows } });
  }
  B.push({ h: 3, text: 'Je Stück' });
  const pieceRows = [];
  for (const r of results) {
    for (const v of vs) {
      const vr = r.variants[v];
      if (!vr) continue;
      if (!vr.quality) { pieceRows.push([r.slug, r.kategorie, v, vr.skipped || vr.error || (vr.text ? 'keine Referenz' : '–'), '', '', '', '', '', '']); continue; }
      const q = vr.quality;
      pieceRows.push([r.slug, r.kategorie, v, `${q.measures.ref}/${q.measures.cand}`, fmtNum(q.notes.f1), fmtPct(q.notes.recall), fmtPct(q.notes.precision),
        `${q.measureErrors} (${fmtPct(q.measureErrorRate, 0)})`, q.grace.ref || q.grace.cand ? `${q.grace.hit}/${q.grace.ref}${q.grace.cand - q.grace.hit ? ` +${q.grace.cand - q.grace.hit}` : ''}` : '–',
        q.rhythm ? String(q.rhythm.over + q.rhythm.short + q.rhythm.voice) : '–']);
    }
  }
  B.push({ table: { head: ['Stück', 'Kategorie', 'Variante', 'Takte Ref/erkannt', 'Noten-F1', 'gefunden', 'richtig', 'fehlerhafte Takte', 'Vorschläge', 'Taktlängen-Meldungen'], rows: pieceRows } });
  const switchRows = results.flatMap((r) => vs.filter((v) => r.variants[v]?.switchesOn?.length || r.variants[v]?.note).map((v) => [r.slug, v, (r.variants[v].switchesOn || []).join(', ') || '–', r.variants[v].note || '']));
  if (switchRows.length) B.push({ details: { summary: 'Gesetzte Schalter (abweichend vom Werkswert) und Hinweise', blocks: [{ table: { head: ['Stück', 'Variante', 'Schalter', 'Hinweis'], rows: switchRows } }] } });
  // Vorabscan-Treffsicherheit
  const psRows = results.filter((r) => r.variants['B-vorabscan']?.prescan && !r.variants['B-vorabscan'].prescan.error).map((r) => {
    const ps = r.variants['B-vorabscan'].prescan;
    const exp = Array.isArray(r.merkmale) ? r.merkmale : null;
    const miss = exp ? exp.filter((k) => !ps.seen.includes(k)) : [];
    const extra = exp ? ps.seen.filter((k) => !exp.includes(k)) : [];
    return [r.slug, ps.seen.join(', ') || '–', exp ? exp.join(', ') || '–' : '(nicht angegeben)', exp ? (miss.length || extra.length ? `verpasst: ${miss.join(', ') || '–'}; zu viel: ${extra.join(', ') || '–'}` : 'stimmt') : '–'];
  });
  if (psRows.length) {
    B.push({ h: 3, text: 'Vorabscan: erkannte Merkmale' });
    B.push({ table: { head: ['Stück', 'Vorabscan sieht', 'laut <slug>.json bzw. Referenz', 'Abgleich'], rows: psRows } });
  }

  // Teil C
  B.push({ h: 2, text: 'C: Wie viele echte Audiveris-Fehler finden die Prüfungen?' });
  B.push({ p: 'Ein Takt der Erkennung gilt als **fehlerhaft**, wenn seine Anschläge nicht exakt zur Referenz passen, ein Notenwert abweicht, er in der Referenz nicht vorkommt oder seine Vorschlagsnoten abweichen. **Gefunden** = Anteil der fehlerhaften Takte, die eine Prüfung markiert. **Treffsicher** = Anteil der Markierungen, die einen echten Fehler treffen. **Fehlalarm-Quote** = Anteil der korrekten Takte, die trotzdem markiert werden (das, was dich beim Durchsehen Zeit kostet).' });
  for (const target of s.cTargets) {
    const cs = results.map((r) => r.c[target]).filter((c) => c?.eval);
    if (!cs.length) { B.push({ p: `Keine Daten für Variante ${target} (nicht erkannt oder ohne Referenz).` }); continue; }
    const names = [...new Set(cs.flatMap((c) => Object.keys(c.eval)))];
    const total = Object.fromEntries(names.map((n) => [n, sumEvaluations(cs.map((c) => c.eval[n]).filter(Boolean))]));
    const errAll = cs.reduce((a, c) => a + c.eval[Object.keys(c.eval)[0]].errors, 0);
    const missing = results.reduce((a, r) => a + (r.variants[target]?.truth?.missingRef || 0), 0);
    B.push({ h: 3, text: `Prüfungen auf ${target}` });
    B.push({ p: `${errAll} fehlerhafte Takte in ${cs.length} Stück(en)${missing ? `; dazu ${missing} Referenztakte, die in der Erkennung ganz fehlen (an keinem Takt markierbar, nicht mitgezählt)` : ''}.` });
    B.push({ table: { head: ['Prüfung', 'markiert', 'davon echt', 'gefunden', 'treffsicher', 'Fehlalarm-Quote'], rows: names.map((n) => {
      const e = total[n];
      return [n, String(e.flagged), String(e.tp), `${fmtPct(e.recall)} (${e.tp}/${e.errors})`, fmtPct(e.precision), `${fmtPct(e.falseAlarmRate)} (${e.fp}/${e.correct})`];
    }) }, note: results.some((r) => r.c[target]?.kiPartial) ? 'KI-Zeile nur über die Takte, die die KI tatsächlich gesehen hat (Kostengrenze).' : 'Kosten der KI-Schritte stehen oben; Regel und Pixel sind kostenlos.' });
    const types = [...new Set(cs.flatMap((c) => [...(results.find((r) => r.c[target] === c).variants[target].truth.errors.values())]))];
    if (types.length) {
      const allTypes = {};
      for (const c of cs) for (const k of results.find((r) => r.c[target] === c).variants[target].truth.errors.values()) allTypes[k] = (allTypes[k] || 0) + 1;
      B.push({ table: { head: ['Prüfung', ...types.map((t) => `${t} (${allTypes[t]})`)], rows: names.map((n) => [n, ...types.map((t) => fmtPct((total[n].hitByType[t] || 0) / allTypes[t], 0))]) },
        note: 'Gefunden je Fehlerart. Rhythmus = Tonhöhen stimmen, Einsätze nicht; Notenzahl = Noten fehlen oder zu viel; Tonhöhe = gleiche Zahl, andere Töne; Notenwert = Einsätze stimmen, eine Dauer nicht.' });
    }
    // je Stück
    B.push({ details: { summary: `Je Stück (${target})`, blocks: [{ table: { head: ['Stück', 'fehlerhaft', ...names], rows: results.filter((r) => r.c[target]?.eval).map((r) => {
      const c = r.c[target];
      return [r.slug, `${c.eval[Object.keys(c.eval)[0]].errors}/${r.variants[target].truth.candMeasures}`, ...names.map((n) => (c.eval[n] ? `${c.eval[n].tp}/${c.eval[n].errors} gef., ${c.eval[n].fp} FA` : '–'))];
    }) } }] } });
    // Fehlerliste
    const errBlocks = [];
    for (const r of results) {
      const c = r.c[target];
      const vr = r.variants[target];
      if (!c?.eval || !vr?.truth?.errors.size) continue;
      const measures = parseMeasureNumbers(vr.text);
      const rows = [...vr.truth.errors].sort((a, b) => a[0] - b[0]).slice(0, 60).map(([mi, kind]) => {
        const by = Object.entries(c.detectors).filter(([, d]) => d.flagged?.has(mi)).map(([k]) => k);
        const f = Object.values(c.detectors).flatMap((d) => d.findings?.get(mi) || []).slice(0, 2).join(' · ');
        return [measures[mi] ?? String(mi + 1), kind, by.join(', ') || '**nicht gefunden**', f];
      });
      errBlocks.push({ h: 3, text: r.slug }, { table: { head: ['Takt', 'Fehlerart', 'gefunden von', 'Befund (Auszug)'], rows } });
    }
    if (errBlocks.length) B.push({ details: { summary: `Liste der fehlerhaften Takte (${target}) – zum Nachsehen in der PDF`, blocks: errBlocks } });
  }

  B.push({ h: 2, text: 'Wie lesen?' });
  B.push({ list: [
    'Ein großer Abstand zwischen B-orakel und B-vorabscan heißt: Der Vorabscan verpasst Merkmale. Ist B-alle nicht schlechter als B-orakel, kann man die Schalter auch einfach immer einschalten.',
    'Für den Alltag zählt bei C vor allem „Regel ∪ Pixel“ (kostenlos) und wie viel die KI darüber hinaus findet – bei welcher Fehlalarm-Quote.',
    'Kleine Stückzahlen schwanken stark. Unterschiede von wenigen Prozentpunkten bei 6–10 Stücken sind kein Beleg.',
    'Die Referenz ist eine geprüfte, aber nicht unbedingt identische Ausgabe: Abweichende Wiederholungen, Ossia oder Editionsunterschiede erscheinen als „Fehler“. Vor Schlüssen einzelne Takte in der Fehlerliste ansehen.',
  ] });
  return B;
}

function parseMeasureNumbers(text) {
  try {
    const root = parseXML(text);
    const part = root.children.find((c) => c.name === 'part');
    return part.children.filter((c) => c.name === 'measure').map((m) => m.attrs.number);
  } catch { return []; }
}

function jsonResult(r) {
  const out = { slug: r.slug, kategorie: r.kategorie, stil: r.stil, pages: r.pages, systems: r.systems, errors: r.errors, variants: {}, c: {} };
  for (const [k, v] of Object.entries(r.variants)) {
    out.variants[k] = { skipped: v.skipped, error: v.error, cached: v.cached, seconds: v.seconds, note: v.note, switchesOn: v.switchesOn, prescan: v.prescan, quality: v.quality,
      errorMeasures: v.truth ? Object.fromEntries([...v.truth.errors].map(([mi, kind]) => [mi, kind])) : undefined };
  }
  for (const [k, c] of Object.entries(r.c)) {
    out.c[k] = { eval: c.eval, flagged: Object.fromEntries(Object.entries(c.detectors).map(([n, d]) => [n, d.flagged ? [...d.flagged].sort((a, b) => a - b) : { error: d.error }])), alignLog: c.alignLog };
  }
  return out;
}
const jsonReplacer = (k, v) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : v);

// ---------------------------------------------------------------------------------------------
// Demo: Selbsttest ohne Audiveris und ohne KI-Kosten

/** Tonhöhe einer zufälligen Note (keine Pause, kein Vorschlag) um eine Stufe verschieben. */
export function shiftRandomPitch(root, rand, skip = new Set()) {
  const cands = [];
  for (const part of root.children.filter((c) => c.name === 'part')) {
    part.children.filter((c) => c.name === 'measure').forEach((m, mi) => {
      if (skip.has(mi)) return;
      for (const n of m.children) {
        if (n.name !== 'note' || n.children.some((c) => c.name === 'grace' || c.name === 'rest')) continue;
        const p = n.children.find((c) => c.name === 'pitch');
        const step = p?.children.find((c) => c.name === 'step');
        if (step) cands.push({ mi, step });
      }
    });
  }
  if (!cands.length) return null;
  const c = cands[Math.floor(rand() * cands.length)];
  const order = 'CDEFGAB';
  const i = order.indexOf(c.step.text.trim());
  c.step.text = order[(i + 1) % 7] === 'C' ? 'A' : order[(i + 1) % 7]; // B→A statt Oktavsprung
  return c.mi;
}

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** Demo-Ordner aufbauen: Menuett als PDF + Referenz; „Audiveris-Ausgaben“ = Referenz mit Fehlern. */
export async function prepareDemo(dir) {
  const sdir = join(dir, 'stuecke');
  await mkdir(sdir, { recursive: true });
  await copyFile(join(ROOT, 'samples', 'demo-minuet.pdf'), join(sdir, 'demo-minuet.pdf'));
  const ref = await readFile(join(ROOT, 'samples', 'demo-minuet.musicxml'), 'utf8');
  await writeFile(join(sdir, 'demo-minuet.musicxml'), ref);
  await writeFile(join(sdir, 'demo-minuet.json'), JSON.stringify({ kategorie: 'Druck (Demo)', stil: 'engraved', merkmale: [], notiz: 'Selbsttest' }, null, 2));
  const rand = rng(7);
  const injected = {};
  for (const [v, n] of [['A', 4], ['B-orakel', 2], ['B-alle', 3]]) {
    const root = parseXML(ref);
    const hit = new Set();
    for (let k = 0; k < n; k++) {
      const mi = mutate(root, rand, ['doppelt', 'halb', 'noteWeg', 'punktDazu'][k % 4], hit);
      if (mi !== null) hit.add(mi);
      const pm = shiftRandomPitch(root, rand, hit);
      if (pm !== null) hit.add(pm);
    }
    injected[v] = [...hit].sort((a, b) => a - b);
    await mkdir(join(dir, 'laeufe', v), { recursive: true });
    await writeFile(join(dir, 'laeufe', v, 'demo-minuet.musicxml'), serializeXML(root));
  }
  return { injected };
}

/** Simulierte KI für die Demo: meldet die Hälfte der eingebauten Fehler eines Systems und einen Fehlalarm. */
export function demoProviderFactory(injectedA) {
  let calls = 0;
  return (spec) => ({
    provider: 'demo', model: `demo:${spec}`, prices: {},
    async ask({ content }) {
      calls++;
      const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      // measureToText schreibt „T. 12 | Zeile 1: …“; beim Menuett ist Index = Nummer − 1
      const measureNums = [...new Set([...text.matchAll(/T\. (\d+)/g)].map((m) => Number(m[1])))];
      const issues = [];
      for (const num of measureNums) {
        if (injectedA.includes(num - 1) && num % 2 === 0) issues.push({ measure: String(num), staff: 1, kind: 'pitch', severity: 'high', position: -1, found: '', expected: '', description: 'simuliert' });
      }
      if (calls % 3 === 0 && measureNums.length) issues.push({ measure: String(measureNums[0]), staff: 1, kind: 'other', severity: 'low', position: -1, found: '', expected: '', description: 'simulierter Fehlalarm' });
      return { data: { overall: issues.length ? 'minor' : 'ok', summary: 'Demo', issues, verdict: 'A', audiveris_wrong: false, reason: 'Demo' }, usage: { input: 2600, output: 300 }, costUsd: 0, model: `demo:${spec}` };
    },
  });
}

// ---------------------------------------------------------------------------------------------
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  // parseArgs nimmt das erste Positionsargument als „Befehl“: hier ist es der Ordner
  const folder = args.cmd ? resolve(args.cmd) : join(ROOT, '.leggio', 'benchmark');
  (async () => {
    if (args.opts.vorbereiten) {
      const res = await prepareStartSet(folder);
      console.log(`Startsatz in ${join(folder, 'stuecke')}: ${res.written.length} Dateien neu, ${res.kept.length} schon vorhanden${res.failed.length ? `, ${res.failed.length} fehlgeschlagen` : ''}.`);
      console.log(`Nächster Schritt: PDFs holen laut ${res.guide}`);
      return;
    }
    if (args.opts.demo) {
      const dir = join(ROOT, '.leggio', 'benchmark-demo');
      await rm(dir, { recursive: true, force: true });
      const { injected } = await prepareDemo(dir);
      const kiOff = args.opts.ki === 'aus';
      // --demo --homr: zusätzlich echtes homr auf den Demo-Seiten (prüft die homr-Installation) + simulierter Schiedsrichter
      const withHomr = !!args.opts.homr;
      await runBenchmark({ dir, opts: { ...args.opts, varianten: withHomr ? 'A,B-orakel,B-alle,homr' : 'A,B-orakel,B-alle', 'ohne-audiveris': true, ki: kiOff ? 'aus' : 'demo', 'ki-gezielt': true, ...(withHomr && !kiOff ? { schiedsrichter: true } : {}) } },
        { providerFactory: demoProviderFactory(injected.A), ...(withHomr ? {} : { homr: null }), demo: true });
      return;
    }
    await runBenchmark({ dir: folder, opts: args.opts });
  })().catch((e) => { console.error(`Fehler: ${e.message || e}`); process.exit(1); });
}
