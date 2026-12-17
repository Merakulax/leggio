/**
 * Leggio-Hill-Climb – die Einlese-Kette als Funktion eines Rezepts (tools/bench/rezept.mjs).
 *
 *   Erkennung (Audiveris mit Schaltern, homr)  →  Basis  →  Konsens  →  Auto-Fixes  →  Verdacht
 *   →  Schiedsrichter (KI)  →  Korrektur je Takt (KI)  →  fertige MusicXML  →  Bewertung
 *
 * Jede Stufe ersetzt nur den Inhalt einzelner Takte (tools/bench/takt.mjs), Takte werden nie
 * eingefügt oder gelöscht. Darum bleiben Takt-Indizes über alle Stufen gleich, und die Bewertung
 * kann für jede Stufe sagen, welche Takte sie repariert oder kaputt gemacht hat.
 *
 * Erkennungen werden wie im Benchmark unter <ordner>/laeufe/ zwischengespeichert (Audiveris je
 * Schalter-Satz als aud-<hash>/, ältere Benchmark-Läufe A/B-alle/… werden wiederverwendet, wenn die
 * Schalter gleich sind; homr unter homr/). KI-Antworten gehen durch den Zwischenspeicher
 * (tools/bench/llmcache.mjs). Die Referenz wird nur in bewerte() gelesen.
 */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractMxl } from '../../src/score/musicxml.js';
import { extractNotes } from '../../src/omr/notes.js';
import { applyEdits, shiftStep } from '../../src/omr/edit.js';
import { checkRhythm } from '../../src/score/rhythmcheck.js';
import { renderPdf, cropMeasure, prescanBands, pagePng } from './render.mjs';
import { ruleDetector, pixelDetector, homrDiffDetector, kiDetector, ARBITER_SCHEMA, headerEnd, mergeFindings, priceOf } from './detectors.mjs';
import { fullSwitches, runAudiverisBench, PIANO_SWITCHES } from './audiveris-run.mjs';
import { cutPdf } from './startset.mjs';
import { scoreCandidate } from './metrics.mjs';
import { readingFromMeasure, readingToText, applyReading, replaceMeasure, validateReading } from './takt.mjs';
import { KORREKTUR_SCHEMA, KORREKTUR_SYSTEM, korrekturPrompt, schiedsrichterPrompt, parseSuggest, diatonicDistance } from './korrektur.mjs';
import { STYLE_HINTS } from '../prompts.mjs';
import { hashOf } from './rezept.mjs';

const LEGACY_FOLDERS = ['A', 'B-alle', 'B-vorabscan', 'B-orakel'];
/** Denk-Token wachsen mit dem Effort; zu knapp → Abbruch „max_tokens erreicht“. */
const MAX_TOKENS_SCHIEDSRICHTER = { low: 4000, medium: 8000, high: 16000 };

/** Atomar schreiben (tmp + rename): parallele Kandidaten lesen nie eine halbe Datei. */
async function writeAtomic(file, text) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, text);
  try { await rename(tmp, file); } catch (e) {
    // Windows: Ziel kurz gesperrt (Virenscanner) – existiert es inzwischen, ist es dasselbe Ergebnis
    await rm(tmp, { force: true }).catch(() => {});
    if (!existsSync(file)) throw e;
  }
}

async function readScoreFile(file) {
  const bytes = await readFile(file);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return extractMxl(new Uint8Array(bytes));
  return bytes.toString('utf8');
}

// ---------------------------------------------------------------------------------------------
// Stück vorbereiten (PDF schneiden, Seiten rendern – einmal je Lauf)

/**
 * @param {string} dir   Benchmark-Ordner (mit stuecke/ und laeufe/)
 * @param {{slug:string, pdf:string, ref:string|null, meta:object}} piece  aus collectPieces
 */
export function prepareContext(dir, piece, { canRender = true } = {}) {
  let pagesPromise = null;
  let pdfPromise = null;
  const ctx = {
    dir, slug: piece.slug, meta: piece.meta || {}, refPath: piece.ref,
    style: piece.meta?.stil || 'engraved',
    async pdfPath() {
      if (!piece.meta?.seiten) return piece.pdf;
      pdfPromise ||= (async () => {
        const out = join(dir, 'laeufe', '_pdf', `${piece.slug}.pdf`);
        const stamp = JSON.stringify({ quelle: piece.meta.quelle || null, seiten: String(piece.meta.seiten) });
        const stampFile = out.replace(/\.pdf$/, '.json');
        if (existsSync(out) && existsSync(stampFile) && (await readFile(stampFile, 'utf8')) === stamp) return out;
        const { bytes } = await cutPdf(await readFile(piece.pdf), piece.meta.seiten);
        await mkdir(dirname(out), { recursive: true });
        await writeFile(out, bytes);
        await writeFile(stampFile, stamp);
        return out;
      })();
      return pdfPromise;
    },
    async pages() {
      if (!canRender) return null;
      pagesPromise ||= (async () => { try { return await renderPdf(await readFile(await ctx.pdfPath())); } catch { return null; } })();
      return pagesPromise;
    },
    async refText() { return piece.ref ? readScoreFile(piece.ref) : null; },
  };
  return ctx;
}

// ---------------------------------------------------------------------------------------------
// Erkennung mit Zwischenspeicher

/** Schalter-Satz für ein Rezept (vorabscan fragt einmal je Stück ein Modell, Antwort im KI-Speicher). */
export async function switchesFor(ctx, rezept, env) {
  const cat = env.sw.switches;
  const e = rezept.erkennung;
  if (e.schalter === 'werk') return fullSwitches(cat);
  if (e.schalter === 'alle') return fullSwitches(cat, Object.fromEntries(PIANO_SWITCHES.filter((k) => Object.hasOwn(cat, k)).map((k) => [k, true])));
  if (e.schalter === 'liste') return fullSwitches(cat, Object.fromEntries((e.liste || []).filter((k) => Object.hasOwn(cat, k)).map((k) => [k, true])));
  if (e.schalter === 'vorabscan') {
    const m = env.sw.prescan;
    if (!m) throw new Error('Vorabscan braucht tools/prescan.mjs (PR 7)');
    const pages = await ctx.pages();
    if (!pages) throw new Error('Vorabscan braucht gerenderte Seiten');
    const bands = await prescanBands(pages);
    const content = [];
    bands.forEach((b, i) => content.push({ type: 'text', text: `Image ${i + 1}:` }, b.image));
    content.push({ type: 'text', text: m.prescanPrompt({ images: bands.length }) });
    const r = await env.ask(rezept.vorabscan.modell, { system: m.PRESCAN_SYSTEM, content, schema: m.PRESCAN_SCHEMA, maxTokens: 6000, effort: rezept.vorabscan.effort }, ctx);
    if (!r) throw new Error('Vorabscan: keine Antwort (Kostengrenze oder Fehler)');
    return fullSwitches(cat, m.switchesFromFeatures(r.data?.features || {}).switches);
  }
  throw new Error(`unbekannter Schalter-Modus ${e.schalter}`);
}

/** Audiveris-MusicXML für einen Schalter-Satz (Zwischenspeicher, sonst echter Lauf über env.audMutex). */
export async function audiverisFor(ctx, switches, env) {
  if (env.recognize) return env.recognize(ctx, { kind: 'audiveris', switches });
  const key = hashOf(switches, 8);
  const out = join(ctx.dir, 'laeufe', `aud-${key}`, `${ctx.slug}.musicxml`);
  if (existsSync(out)) return readFile(out, 'utf8');
  // ältere Benchmark-Läufe mit genau diesen Schaltern übernehmen
  for (const f of LEGACY_FOLDERS) {
    const xml = join(ctx.dir, 'laeufe', f, `${ctx.slug}.musicxml`);
    const sch = join(ctx.dir, 'laeufe', f, `${ctx.slug}.schalter.json`);
    if (!existsSync(xml)) continue;
    let same = false;
    if (existsSync(sch)) { try { same = hashOf(JSON.parse(await readFile(sch, 'utf8')), 8) === key; } catch { same = false; } }
    else if (f === 'A') same = hashOf(fullSwitches(env.sw.switches), 8) === key; // Benchmark-Demo/alte Läufe ohne schalter.json
    if (same) {
      const text = await readFile(xml, 'utf8');
      await writeAtomic(out, text);
      return text;
    }
  }
  if (!env.audiverisExe) throw new Error(`Audiveris-Ergebnis für Schalter ${key} fehlt und Audiveris ist nicht verfügbar`);
  return env.audMutex(async () => {
    if (existsSync(out)) return readFile(out, 'utf8');
    env.log(`    Audiveris läuft für ${ctx.slug} (Schalter ${key}) …`);
    await mkdir(dirname(out), { recursive: true }); // vorher, damit das Log auch beim ersten/abgestürzten Lauf landet
    const res = await runAudiverisBench({ exe: env.audiverisExe, pdfPath: await ctx.pdfPath(), switches, font: ctx.style === 'jazz' ? 'FinaleJazz' : null, timeoutMs: env.timeoutMs, logFile: out.replace(/\.musicxml$/, '.log') });
    await writeAtomic(out.replace(/\.musicxml$/, '.schalter.json'), JSON.stringify(switches, null, 2));
    await writeAtomic(out, res.musicxml);
    return res.musicxml;
  });
}

/** homr-MusicXML (Zwischenspeicher laeufe/homr/, sonst echter Lauf). null, wenn homr fehlt. */
export async function homrFor(ctx, env) {
  if (env.recognize) return env.recognize(ctx, { kind: 'homr' });
  const out = join(ctx.dir, 'laeufe', 'homr', `${ctx.slug}.musicxml`);
  if (existsSync(out)) return readFile(out, 'utf8');
  if (!env.homr) return null;
  const pages = await ctx.pages();
  if (!pages) return null;
  return env.audMutex(async () => {
    if (existsSync(out)) return readFile(out, 'utf8');
    env.log(`    homr läuft für ${ctx.slug} …`);
    await mkdir(dirname(out), { recursive: true }); // vorher, damit das Log immer geschrieben werden kann
    const tmp = await mkdtemp(join(tmpdir(), 'leggio-homr-'));
    const logLines = [];
    try {
      const texts = [];
      for (const pg of pages) {
        // Auch Seiten, auf denen die App keine Systeme findet (z. B. schräge Scans): homr hat eine eigene Liniensuche.
        const img = join(tmp, `seite-${pg.num}.png`);
        await writeFile(img, await pagePng(pg));
        const od = join(tmp, `out-${pg.num}`);
        await mkdir(od, { recursive: true });
        try {
          texts.push(await env.homr.runHomr({ imagePath: img, outDir: od, cmd: env.homr.cmd, log: logLines, timeoutMs: env.timeoutMs }));
        } catch (e) {
          logLines.push(`Seite ${pg.num}: ${e.message || e}`);
          if (pg.analysis.systems.length) throw e; // Seite mit Noten: echter Fehler; sonst (leer/Titel) überspringen
        }
      }
      if (!texts.length) return null;
      const text = texts.length === 1 ? texts[0] : env.homr.mergePages(texts);
      await writeAtomic(out, text);
      return text;
    } finally {
      await writeFile(out.replace(/\.musicxml$/, '.log'), logLines.join('\n') + '\n').catch(() => {});
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Bewertung (einzige Stelle, die die Referenz liest)

/**
 * @returns {{korrekt:number, nenner:number, taktGenau:number, fehlend:number, extra:number, fehler:Map<number,string>,
 *   korrekteTakte:Set<number>, notenF1:number, recall:number, precision:number, vorschlag:object, fingersatz:object, byType:object, cmp:object}}
 */
export function bewerte(refText, text) {
  const sc = scoreCandidate(refText, text);
  const extra = sc.cmp.measures.extra;
  const nenner = sc.cmp.measures.ref + extra;
  const korrekt = sc.truth.correct.size;
  return {
    korrekt, nenner, taktGenau: nenner ? korrekt / nenner : 1, fehlend: sc.truth.missingRef, extra,
    fehler: sc.truth.errors, korrekteTakte: sc.truth.correct, byType: sc.truth.byType,
    notenF1: sc.quality.notes.f1, recall: sc.quality.notes.recall, precision: sc.quality.notes.precision,
    vorschlag: sc.quality.grace, fingersatz: sc.quality.fingering, cmp: sc.cmp,
  };
}

// ---------------------------------------------------------------------------------------------
// Hilfen

const countPixel = (px, mi) => (px?.findings?.get(mi) || []).filter((f) => /^Pixel: Zeile/.test(f)).length;

function addSource(map, mi, src) { if (!map.has(mi)) map.set(mi, new Set()); map.get(mi).add(src); }

async function measureCtx(text) {
  try { return extractNotes(text); } catch { return null; }
}

function safeText(text, mi) {
  try { return readingToText(readingFromMeasure(text, mi)); } catch (e) { return `(nicht lesbar: ${e.message})`; }
}

// ---------------------------------------------------------------------------------------------
// Pipeline

/**
 * Ein Rezept auf ein Stück anwenden.
 * @param {object} ctx  aus prepareContext
 * @param {object} rezept  normalisiertes Rezept
 * @param {object} env  { sw, audiverisExe, homr, audMutex, ask(spec, req, ctx) → r|null, provider(spec) → provider (für den Validator), budget, log, timeoutMs, recognize? }
 * @returns {Promise<{slug, text:string|null, stufen:Array<{name:string, text:string, geaendert:number[], info?:object}>, kostenUsd:number, hinweise:string[], fehler?:string}>}
 */
export async function runPipeline(ctx, rezept, env) {
  const hinweise = [];
  const stufen = [];
  const kosten = { usd: 0 };
  const pieceEnv = { ...env, ask: async (spec, req) => { const r = await env.ask(spec, req, ctx); if (r) kosten.usd += r.costUsd || 0; return r; } };
  const res = { slug: ctx.slug, text: null, stufen, hinweise, kostenUsd: 0 };
  try {
    // 1. Erkennung
    const switches = await switchesFor(ctx, rezept, pieceEnv);
    const aud = await audiverisFor(ctx, switches, pieceEnv);
    const homrText = await homrFor(ctx, pieceEnv).catch((e) => { hinweise.push(`homr: ${e.message}`); return null; });
    let base, second;
    if (rezept.basis === 'homr') {
      if (!homrText) throw new Error('Basis homr gewählt, aber keine homr-Erkennung vorhanden');
      base = homrText; second = aud;
    } else { base = aud; second = homrText; }
    let cur = base;
    stufen.push({ name: 'erkennung', text: cur, geaendert: [], info: { schalter: Object.entries(switches).filter(([k, v]) => v !== !!env.sw.switches[k]?.audiveris).map(([k, v]) => `${k}=${v}`) } });
    const pages = await ctx.pages();

    // 2. Konsens mit der zweiten Erkennung
    let diff = null;
    if (second) { try { diff = homrDiffDetector(cur, second); } catch (e) { hinweise.push(`Abgleich: ${e.message}`); } }
    if (rezept.konsens.modus !== 'aus' && diff) {
      const changed = [];
      const kandidaten = [...diff.flagged].filter((mi) => diff.pairs.has(mi));
      let wahl = [];
      if (rezept.konsens.modus === 'zweite-immer') wahl = kandidaten;
      else {
        const rb = ruleDetector(cur).flagged;
        const rs = ruleDetector(second).flagged;
        wahl = kandidaten.filter((mi) => rb.has(mi) && !rs.has(diff.pairs.get(mi)));
        if (rezept.konsens.modus === 'regel+pixel' && pages) {
          const gleich = kandidaten.filter((mi) => !rb.has(mi) && !rs.has(diff.pairs.get(mi)));
          if (gleich.length) {
            let probe = cur;
            for (const mi of gleich) { try { probe = replaceMeasure(probe, mi, second, diff.pairs.get(mi)); } catch { /* bleibt */ } }
            try {
              const pxA = pixelDetector(cur, pages), pxB = pixelDetector(probe, pages);
              for (const mi of gleich) if (countPixel(pxB, mi) < countPixel(pxA, mi)) wahl.push(mi);
            } catch (e) { hinweise.push(`Konsens Pixel: ${e.message}`); }
          }
        }
      }
      for (const mi of wahl.sort((a, b) => a - b)) {
        try { cur = replaceMeasure(cur, mi, second, diff.pairs.get(mi)); changed.push(mi); } catch (e) { hinweise.push(`Konsens T.${mi + 1}: ${e.message}`); }
      }
      stufen.push({ name: 'konsens', text: cur, geaendert: changed, info: { widersprueche: kandidaten.length } });
    }

    // 3. Auto-Fixes
    if (rezept.autofix.pixelTonhoehe && pages) {
      const changed = [];
      try {
        const px = pixelDetector(cur, pages);
        const perMeasure = new Map();
        for (const pm of px.placed) for (const n of pm.notes || []) {
          if (n.check !== 'offstep' || !n.suggest || n.rest || n.note?.grace) continue;
          // Ohne Positionsangabe der Erkennung (default-x) schätzt die Pixelprüfung die Spalte nur – dann ist „eine
          // Stufe daneben“ oft der Kopf einer Nachbarnote (gemessen an Verovio-Sätzen ohne default-x: 15 Fehlalarme auf 708 Noten).
          if (!n.fromSource) continue;
          // Kopf an der erkannten Stelle deutlich sichtbar (Schwelle wie „ok“ in geometry.js) → eher Nachbarton als Fehler
          if (rezept.autofix.nurOhneKopf && (n.evidence ?? 0) >= 0.38) continue;
          if (!perMeasure.has(pm.measureIndex)) perMeasure.set(pm.measureIndex, []);
          perMeasure.get(pm.measureIndex).push(n);
        }
        const edits = [];
        for (const [mi, list] of perMeasure) {
          if (list.length > rezept.autofix.maxProTakt) continue;
          const fifths = px.extracted.measures[mi]?.keyFifths || 0;
          for (const n of list) {
            const to = parseSuggest(n.suggest);
            if (!to || !n.note.step) continue;
            const d = diatonicDistance({ step: n.note.step, octave: n.note.octave }, to);
            if (!d || Math.abs(d) > 1) continue;
            const p = shiftStep({ step: n.note.step, octave: n.note.octave }, d, fifths);
            edits.push({ id: n.note.id, op: 'pitch', step: p.step, alter: p.alter, octave: p.octave });
            changed.push(mi);
          }
        }
        if (edits.length) cur = applyEdits(cur, edits);
      } catch (e) { hinweise.push(`Auto-Fix Pixel: ${e.message}`); }
      stufen.push({ name: 'autofix', text: cur, geaendert: [...new Set(changed)].sort((a, b) => a - b) });
    }

    // 4. Verdacht
    const quellen = new Map(); // mi → Set(Quelle)
    let px = null, befundListen = [];
    if (rezept.verdacht.regel) { try { const r = ruleDetector(cur); for (const mi of r.flagged) addSource(quellen, mi, 'regel'); befundListen.push(r.findings); } catch (e) { hinweise.push(`Regel: ${e.message}`); } }
    if (pages) { try { px = pixelDetector(cur, pages); } catch (e) { hinweise.push(`Pixel: ${e.message}`); } }
    if (rezept.verdacht.pixel && px) { for (const mi of px.flagged) addSource(quellen, mi, 'pixel'); befundListen.push(px.findings); }
    let diffNow = null;
    if (second) { try { diffNow = homrDiffDetector(cur, second); } catch { /* ohne */ } }
    if (rezept.verdacht.homr && diffNow) { for (const mi of diffNow.flagged) addSource(quellen, mi, 'homr'); befundListen.push(diffNow.findings); }
    if (rezept.verdacht.ki !== 'aus' && px && pages) {
      const prov = env.provider(rezept.validator.modell, ctx, kosten);
      const onlySuspect = rezept.verdacht.ki === 'verdaechtig' ? new Set(quellen.keys()) : null;
      try {
        const k = await kiDetector({ provider: prov, pages, px, style: ctx.style, budget: env.budget, onlySuspect });
        for (const mi of k.flagged) addSource(quellen, mi, 'ki');
        befundListen.push(k.findings);
      } catch (e) { hinweise.push(`KI-Prüfung: ${e.message}`); }
    }
    const befunde = mergeFindings(...befundListen);
    res.verdacht = Object.fromEntries([...quellen].map(([mi, s]) => [mi, [...s].sort()]));

    // 5. Schiedsrichter: noch bestehende Widersprüche zur zweiten Erkennung
    if (rezept.schiedsrichter.an && diffNow && px && pages) {
      const changed = [];
      const urteile = {};
      const jobs = [...diffNow.flagged].filter((mi) => diffNow.pairs.has(mi)).map((mi) => ({ mi, pm: px.placed.find((p) => p.measureIndex === mi) })).filter((j) => j.pm?.box);
      const results = await Promise.all(jobs.map(async (j) => {
        const pg = pages.find((p) => p.num === j.pm.page);
        const sys = pg.analysis.systems[j.pm.system];
        const crop = await cropMeasure(pg, sys, j.pm.box, { headerX1: headerEnd(px, j.pm) });
        const textA = safeText(cur, j.mi), textB = safeText(second, diffNow.pairs.get(j.mi));
        const r = await pieceEnv.ask(rezept.schiedsrichter.modell, { system: STYLE_HINTS.system, content: [crop.image, { type: 'text', text: schiedsrichterPrompt(textA, textB, ctx.style, rezept.schiedsrichter.promptZusatz) }], schema: ARBITER_SCHEMA, maxTokens: MAX_TOKENS_SCHIEDSRICHTER[rezept.schiedsrichter.effort] || 8000, effort: rezept.schiedsrichter.effort });
        return { ...j, verdict: r?.data?.verdict || null };
      }));
      for (const j of results.sort((a, b) => a.mi - b.mi)) {
        if (!j.verdict) continue;
        urteile[j.verdict] = (urteile[j.verdict] || 0) + 1;
        let geklaert = j.verdict === 'A' || j.verdict === 'both_right';
        if (j.verdict === 'B') {
          try { cur = replaceMeasure(cur, j.mi, second, diffNow.pairs.get(j.mi)); changed.push(j.mi); geklaert = true; } catch (e) { hinweise.push(`Schiedsrichter T.${j.mi + 1}: ${e.message}`); }
        }
        if (geklaert) quellen.get(j.mi)?.delete('homr');
      }
      stufen.push({ name: 'schiedsrichter', text: cur, geaendert: changed, info: { gefragt: jobs.length, urteile } });
    }

    // 6. KI-Korrektur verdächtiger Takte
    if (rezept.korrektur.an && pages) {
      const k = rezept.korrektur;
      let pxK = px;
      if (stufen.at(-1)?.name === 'schiedsrichter' && stufen.at(-1).geaendert.length) {
        try {
          pxK = pixelDetector(cur, pages);
          const regelJetzt = ruleDetector(cur);
          // ersetzte Takte: Pixel-Verdacht und Befunde auf den neuen Stand bringen (alte homr-/KI-Befunde gelten nicht mehr)
          for (const mi of stufen.at(-1).geaendert) {
            const s = quellen.get(mi);
            if (!s) continue;
            if (pxK.flagged.has(mi)) { if (rezept.verdacht.pixel) s.add('pixel'); } else s.delete('pixel');
            befunde.set(mi, [...(regelJetzt.findings.get(mi) || []), ...(pxK.findings.get(mi) || [])]);
          }
        } catch { /* alter Stand */ }
      }
      // Regel neu prüfen (Schiedsrichter kann Takte repariert haben)
      if (rezept.verdacht.regel) {
        try { const r = ruleDetector(cur); for (const [mi, s] of quellen) if (s.has('regel') && !r.flagged.has(mi)) s.delete('regel'); } catch { /* */ }
      }
      const kandidaten = [...quellen].filter(([, s]) => s.size >= k.minQuellen)
        .sort((a, b) => b[1].size - a[1].size || a[0] - b[0]).slice(0, k.maxTakteProStueck).map(([mi]) => mi);
      const ex = await measureCtx(cur);
      const exSecond = second && k.kontext.homr ? await measureCtx(second) : null;
      const jobs = kandidaten.map((mi) => ({ mi, pm: pxK?.placed.find((p) => p.measureIndex === mi) })).filter((j) => j.pm?.box && ex?.measures[j.mi]);
      const before = cur;
      const antworten = await Promise.all(jobs.map(async (j) => {
        const pg = pages.find((p) => p.num === j.pm.page);
        const sys = pg.analysis.systems[j.pm.system];
        const headerX1 = headerEnd(pxK, j.pm);
        const crop = await cropMeasure(pg, sys, j.pm.box, { headerX1 });
        const m = ex.measures[j.mi];
        const content = [{ type: 'text', text: 'Image 1:' }, crop.image];
        if (k.kontext.overlay) {
          const over = await cropMeasure(pg, sys, j.pm.box, { headerX1, placed: [j.pm] });
          content.push({ type: 'text', text: 'Image 2:' }, over.image);
        }
        const ri = diffNow?.pairs.get(j.mi);
        content.push({ type: 'text', text: korrekturPrompt({
          style: ctx.style, number: m.number, timeSig: m.timeSig, keyFifths: m.keyFifths, clefs: m.clefs,
          current: safeText(before, j.mi),
          second: exSecond && ri !== undefined ? safeText(second, ri) : null,
          befunde: k.kontext.befunde ? (befunde.get(j.mi) || []).slice(0, 8) : [],
          prev: k.kontext.nachbarn && j.mi > 0 ? safeText(before, j.mi - 1) : null,
          next: k.kontext.nachbarn && ex.measures[j.mi + 1] ? safeText(before, j.mi + 1) : null,
          overlay: k.kontext.overlay, zusatz: k.promptZusatz,
        }) });
        const r = await pieceEnv.ask(k.modell, { system: KORREKTUR_SYSTEM, content, schema: KORREKTUR_SCHEMA, maxTokens: 16000, effort: k.effort });
        return { ...j, r };
      }));
      const changed = [], lesarten = new Map(), abgelehnt = { regel: 0, pixel: 0, unsicher: 0, ungueltig: 0, unveraendert: 0, ohneAntwort: 0 };
      for (const a of antworten.sort((x, y) => x.mi - y.mi)) {
        const d = a.r?.data;
        if (!d) { abgelehnt.ohneAntwort++; continue; }
        if (d.unchanged) { abgelehnt.unveraendert++; continue; }
        if (k.nurSicher && d.confidence === 'low') { abgelehnt.unsicher++; continue; }
        let next, lesart;
        try { lesart = validateReading(d.reading); next = applyReading(cur, a.mi, lesart, { missingStaves: 'empty' }); } catch { abgelehnt.ungueltig++; continue; }
        if (k.annahme !== 'immer') {
          try {
            const issues = checkRhythm(next).issues.filter((i) => i.measureIndex === a.mi && i.severity !== 'low');
            if (issues.length) { abgelehnt.regel++; continue; }
          } catch { abgelehnt.ungueltig++; continue; }
        }
        cur = next;
        changed.push(a.mi);
        lesarten.set(a.mi, lesart);
      }
      if (k.annahme === 'regel+pixel' && changed.length) {
        try {
          const pxA = pixelDetector(before, pages), pxB = pixelDetector(cur, pages);
          const verworfen = changed.filter((mi) => countPixel(pxB, mi) > countPixel(pxA, mi));
          if (verworfen.length) {
            // Die übrigen Lesarten neu auf den Stand vor der Korrektur anwenden: verworfene Takte bleiben so exakt
            // wie vorher (mit default-x, Fingersätzen, Bögen), statt aus der geänderten Fassung zurückgelesen zu werden.
            let neu = before;
            for (const mi of changed) if (!verworfen.includes(mi)) neu = applyReading(neu, mi, lesarten.get(mi), { missingStaves: 'empty' });
            cur = neu;
            for (const mi of verworfen) changed.splice(changed.indexOf(mi), 1);
            abgelehnt.pixel += verworfen.length;
          }
        } catch (e) { hinweise.push(`Korrektur Pixel-Annahme: ${e.message}`); }
      }
      stufen.push({ name: 'korrektur', text: cur, geaendert: changed, info: { gefragt: jobs.length, kandidaten: kandidaten.length, abgelehnt } });
    } else if (rezept.korrektur.an && !pages) hinweise.push('Korrektur übersprungen: keine gerenderten Seiten');

    res.text = cur;
  } catch (e) {
    res.fehler = e.message || String(e);
  }
  res.kostenUsd = kosten.usd;
  return res;
}

/**
 * Ergebnis einer Pipeline gegen die Referenz bewerten: Endstand und Wirkung jeder Stufe
 * (wie viele Takte sie von falsch nach richtig und umgekehrt gebracht hat).
 * @param {boolean} beispiele  Fehlerbeispiele mit Referenz-Lesart (nur für Trainingsstücke!)
 */
export function bewertePipeline(refText, res, { beispiele = false, maxBeispiele = 8 } = {}) {
  if (!res.text) return { slug: res.slug, fehler: res.fehler || 'keine Ausgabe', kostenUsd: res.kostenUsd };
  const end = bewerte(refText, res.text);
  const stufen = [];
  let prev = null;
  for (const s of res.stufen) {
    const b = s === res.stufen.at(-1) ? end : bewerte(refText, s.text);
    const eintrag = { name: s.name, korrekt: b.korrekt, nenner: b.nenner, geaendert: s.geaendert.length, info: s.info };
    if (prev) {
      let gut = 0, schlecht = 0, falschBleibt = 0;
      for (const mi of s.geaendert) {
        const vor = prev.korrekteTakte.has(mi), nach = b.korrekteTakte.has(mi);
        if (!vor && nach) gut++; else if (vor && !nach) schlecht++; else if (!vor && !nach) falschBleibt++;
      }
      Object.assign(eintrag, { repariert: gut, verschlechtert: schlecht, falschGeblieben: falschBleibt });
    }
    stufen.push(eintrag);
    prev = b;
  }
  const out = {
    slug: res.slug, korrekt: end.korrekt, nenner: end.nenner, taktGenau: end.taktGenau, fehlend: end.fehlend, extra: end.extra,
    notenF1: end.notenF1, vorschlag: end.vorschlag, fingersatz: end.fingersatz, byType: end.byType, stufen,
    kostenUsd: res.kostenUsd, hinweise: res.hinweise,
  };
  // Verdacht gegen Wahrheit: wie gut zeigen die Quellen auf die Fehler im Endstand?
  if (res.verdacht) {
    const q = {};
    for (const [mi, srcs] of Object.entries(res.verdacht)) for (const s of srcs) {
      q[s] ||= { markiert: 0, davonFalschImEndstand: 0 };
      q[s].markiert++;
      if (end.fehler.has(Number(mi))) q[s].davonFalschImEndstand++;
    }
    out.verdacht = q;
    let unentdeckt = 0;
    for (const mi of end.fehler.keys()) if (!res.verdacht[mi]) unentdeckt++;
    out.fehlerOhneVerdacht = unentdeckt;
  }
  if (beispiele) {
    const byCand = new Map(end.cmp.perMeasure.filter((p) => p.candIndex !== null).map((p) => [p.candIndex, p]));
    out.beispiele = [...end.fehler].slice(0, maxBeispiele).map(([mi, art]) => {
      const pm = byCand.get(mi);
      return {
        takt: pm?.cand ?? String(mi + 1), art, verdacht: res.verdacht?.[mi] || [],
        stufen: res.stufen.filter((s) => s.geaendert.includes(mi)).map((s) => s.name),
        erkannt: safeText(res.text, mi),
        referenz: pm?.refIndex !== null && pm?.refIndex !== undefined ? refSafeText(refText, pm.refIndex) : '(Takt nicht in der Referenz)',
      };
    });
  }
  return out;
}

function refSafeText(refText, ri) { return safeText(refText, ri); }

/** Summen über mehrere Stücke (Mikro-Mittel über Takte). */
export function summiere(bewertungen) {
  const ok = bewertungen.filter((b) => !b.fehler);
  const s = { stuecke: bewertungen.length, fehlerhafteLaeufe: bewertungen.length - ok.length, korrekt: 0, nenner: 0, fehlend: 0, extra: 0, kostenUsd: 0, vorschlagHit: 0, vorschlagRef: 0, byType: {}, stufen: {}, verdacht: {}, fehlerOhneVerdacht: 0 };
  let f1 = 0;
  for (const b of bewertungen) s.kostenUsd += b.kostenUsd || 0;
  for (const b of ok) {
    s.korrekt += b.korrekt; s.nenner += b.nenner; s.fehlend += b.fehlend; s.extra += b.extra;
    s.vorschlagHit += b.vorschlag?.hit || 0; s.vorschlagRef += b.vorschlag?.ref || 0;
    f1 += b.notenF1;
    for (const [k, v] of Object.entries(b.byType || {})) s.byType[k] = (s.byType[k] || 0) + v;
    for (const st of b.stufen || []) {
      const t = (s.stufen[st.name] ||= { korrekt: 0, nenner: 0, geaendert: 0, repariert: 0, verschlechtert: 0, falschGeblieben: 0 });
      t.korrekt += st.korrekt || 0; t.nenner += st.nenner || 0;
      t.geaendert += st.geaendert; t.repariert += st.repariert || 0; t.verschlechtert += st.verschlechtert || 0; t.falschGeblieben += st.falschGeblieben || 0;
    }
    for (const [k, v] of Object.entries(b.verdacht || {})) {
      const t = (s.verdacht[k] ||= { markiert: 0, davonFalschImEndstand: 0 });
      t.markiert += v.markiert; t.davonFalschImEndstand += v.davonFalschImEndstand;
    }
    s.fehlerOhneVerdacht += b.fehlerOhneVerdacht || 0;
  }
  // Stücke, deren Pipeline scheiterte, zählen mit 0 korrekten Takten (sonst würde ein Rezept, das abstürzt, gewinnen)
  for (const b of bewertungen.filter((x) => x.fehler)) s.nenner += b.nennerFallback || 0;
  s.taktGenau = s.nenner ? s.korrekt / s.nenner : 0;
  s.notenF1 = ok.length ? f1 / ok.length : 0;
  return s;
}

export { priceOf };
