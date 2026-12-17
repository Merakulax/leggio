#!/usr/bin/env node
/**
 * Leggio – Hill-Climb der Einlese-Kette: Ein Operator-Modell schlägt Änderungen am Rezept vor
 * (tools/bench/rezept.mjs), jede wird auf den Trainingsstücken gemessen, nur Verbesserungen bleiben.
 * Ein Holdout-Satz, den der Operator nie sieht, zeigt, ob die Verbesserungen verallgemeinern.
 *
 *   npm run hillclimb -- --demo                      Selbsttest ohne Audiveris und ohne Kosten
 *   npm run hillclimb -- --nur-schaetzen             Start messen (ohne KI) und Kosten je Runde schätzen
 *   npm run hillclimb -- --runden 8 --kandidaten 3 --max-kosten 20
 *
 * Daten: --train <ordner> und --holdout <ordner> (Benchmark-Ordner mit stuecke/, wie
 * tools/benchmark.mjs). Ohne Angabe: .leggio/korpus/train + .leggio/korpus/holdout, falls vorhanden,
 * sonst .leggio/benchmark mit festem Hash-Split (Varianten eines Stücks landen im selben Teil).
 *
 * Optionen:
 *   --lauf <name>            Ordner unter .leggio/hillclimb/ (Standard: Datum); ein vorhandener Lauf wird fortgesetzt
 *   --operator <modell>      Standard claude-fable-5-2; --operator-ersatz (Standard claude-opus-5-5), wenn nicht verfügbar
 *   --operator-effort high   Effort des Operators
 *   --kandidaten 3           Operatoren je Runde, parallel, jeder mit eigenem Schwerpunkt; alle Kandidaten parallel gemessen
 *   --runden 8               höchstens so viele Runden (in diesem Aufruf)
 *   --geduld 3               Abbruch nach so vielen Runden ohne Verbesserung
 *   --min-gewinn <n>         so viele Takte mehr richtig, damit ein Kandidat angenommen wird (Standard max(1, 0,5 % der Takte))
 *   --max-kosten 10          Obergrenze in $ für alles (Pipeline-KI + Operator) in diesem Lauf
 *   --frage-ab 3             ist eine Runde teurer geschätzt, hält der Lauf an und wartet auf --ja
 *   --ja                     Schätzung über --frage-ab akzeptieren
 *   --holdout-modus jede|ende  Holdout nach jeder Annahme messen (Standard) oder nur am Anfang und Ende
 *   --holdout-anteil 0.3     nur beim Hash-Split
 *   --max-stuecke <n>        je Teil höchstens n Stücke (stabil gewählt)
 *   --start <rezept.json>    eigenes Start-Rezept
 *   --modelle a,b,c          Modelle, die der Operator für Pipeline-Schritte wählen darf
 *   --ki-parallel 4          gleichzeitige KI-Anfragen insgesamt
 *   --nur-schaetzen          nur Start messen (ohne KI) und Kosten schätzen
 *   --timeout 30             Minuten je Audiveris-Lauf
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs } from './pruefstand.mjs';
import { collectPieces } from './benchmark.mjs';
import { findAudiveris } from './audiveris.mjs';
import { configDir, loadConfig } from './config.mjs';
import { loadSwitches } from './bench/audiveris-run.mjs';
import { renderAvailable } from './bench/render.mjs';
import { createBudget, priceOf } from './bench/detectors.mjs';
import { toMarkdown, toHtml, fmtPct, fmtUsd } from './bench/report.mjs';
import { START_REZEPT, PIPELINE_MODELLE, katalog, applyChanges, normalize, hashOf, diffRezept, llmSchritte } from './bench/rezept.mjs';
import { prepareContext, runPipeline, bewertePipeline, bewerte, summiere } from './bench/pipeline.mjs';
import { cachedProvider, limiter } from './bench/llmcache.mjs';
import { DEFAULT_OPERATOR, DEFAULT_OPERATOR_ERSATZ, SCHWERPUNKTE, OPERATOR_SYSTEM, operatorPrompt, operatorSchema, askOperator } from './bench/operator.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** $ je 1 Mio Token [ein, aus]; ergänzt PRICES aus tools/llm/providers.mjs (Fable steht dort nicht). */
export const EXTRA_PRICES = { 'claude-fable-5-2': [8, 40], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20] };
/** Geschätzte Token je Anfrage [ein, aus] (aus inkl. Denken; vorsichtig gerechnet). */
const EST = {
  vorabscan: [6000, 900], validator: [2600, 1200], schiedsrichter: [1600, 600],
  korrektur: { low: [3200, 1500], medium: [3200, 2800], high: [3200, 5500] }, overlay: 1500,
  operator: [14000, 6000],
};

/** Preis eines Modells, auch mit Anbieter-Präfix („openai:gpt-…“, „anthropic:claude-…“). */
export function priceFor(spec, prices) {
  return priceOf(String(spec || '').replace(/^(anthropic|claude|openai|gemini|google):/i, ''), prices);
}

const num = (v, d) => {
  if (v === undefined || v === true) return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Zahl erwartet, nicht „${v}“`);
  return n;
};
const int = (v, d, min, name) => {
  const n = num(v, d);
  if (!Number.isInteger(n) || n < min) throw new Error(`--${name} braucht eine ganze Zahl ≥ ${min} (bekommen: ${v === true ? 'nichts' : v})`);
  return n;
};
const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);
const h32 = (s) => parseInt(createHash('sha256').update(String(s)).digest('hex').slice(0, 8), 16);
const pct = (x) => fmtPct(x);

// ---------------------------------------------------------------------------------------------
// Daten

/** Werk bzw. Basis-Slug: Varianten eines Stücks (-druck, -synth-scan …) und dasselbe Werk aus zwei Quellen teilen ihn (Korpus: werk, basis). */
export function basisOf(piece) {
  if (piece.meta?.werk) return String(piece.meta.werk);
  if (piece.meta?.basis) return String(piece.meta.basis);
  if (piece.meta?.herkunft && typeof piece.meta.herkunft === 'string') return piece.meta.herkunft.replace(/\.(musicxml|mxl|xml)$/i, '');
  return piece.slug.replace(/(-synth)?(-(druck|scan))+$/i, '').replace(/-druck$/i, '');
}

/** Stücke laden und auf train/holdout verteilen. */
export async function loadSets(opts) {
  const korpus = join(ROOT, '.leggio', 'korpus');
  let trainDir = opts.train && opts.train !== true ? resolve(String(opts.train)) : null;
  let holdDir = opts.holdout && opts.holdout !== true ? resolve(String(opts.holdout)) : null;
  if (!trainDir && existsSync(join(korpus, 'train', 'stuecke'))) {
    trainDir = join(korpus, 'train');
    if (!holdDir && existsSync(join(korpus, 'holdout', 'stuecke'))) holdDir = join(korpus, 'holdout');
  }
  trainDir ||= join(ROOT, '.leggio', 'benchmark');
  const usable = (ps) => ps.filter((p) => p.ref && p.pdf && !p.meta?.fehler && !(p.meta?.quelle && !p.meta?.seiten));
  const tag = (dir, ps) => ps.map((p) => ({ dir, piece: p }));
  let train, holdout, hinweis;
  const all = tag(trainDir, usable(await collectPieces(trainDir)));
  if (holdDir) {
    train = all;
    holdout = tag(holdDir, usable(await collectPieces(holdDir)));
    hinweis = `Holdout aus eigenem Ordner (${holdDir})`;
  } else if (all.some((x) => x.piece.meta?.split)) {
    train = all.filter((x) => x.piece.meta.split !== 'holdout');
    holdout = all.filter((x) => x.piece.meta.split === 'holdout');
    hinweis = 'Split laut „split“ in <slug>.json';
  } else {
    const share = num(opts['holdout-anteil'], 0.3);
    const isHold = (x) => (h32(`holdout:${basisOf(x.piece)}`) % 1000) < share * 1000;
    train = all.filter((x) => !isHold(x));
    holdout = all.filter(isHold);
    // nie einen leeren Teil, wenn es mindestens zwei Basis-Stücke gibt
    const bases = [...new Set(all.map((x) => basisOf(x.piece)))];
    if (bases.length >= 2 && (!train.length || !holdout.length)) {
      const sorted = bases.sort((a, b) => h32(`holdout:${a}`) - h32(`holdout:${b}`));
      const hb = new Set(sorted.slice(0, Math.max(1, Math.round(share * bases.length))));
      train = all.filter((x) => !hb.has(basisOf(x.piece)));
      holdout = all.filter((x) => hb.has(basisOf(x.piece)));
    }
    hinweis = `Hash-Split nach Basis-Stück (${Math.round(share * 100)} % Holdout)`;
  }
  const max = opts['max-stuecke'] !== undefined ? int(opts['max-stuecke'], null, 1, 'max-stuecke') : null;
  // stabile Auswahl: „reihenfolge“ aus dem Korpus (alle Varianten eines Stücks gleich), sonst Hash des Werks
  const ord = (x) => {
    const r = x.piece.meta?.reihenfolge;
    return r !== null && r !== undefined && r !== '' && Number.isFinite(Number(r)) ? Number(r) : h32(basisOf(x.piece)) / 2 ** 32;
  };
  const pick = (xs) => { const s = xs.slice().sort((a, b) => ord(a) - ord(b) || (a.piece.slug < b.piece.slug ? -1 : 1)); return max ? s.slice(0, max) : s; };
  return { train: pick(train), holdout: pick(holdout), trainDir, holdDir, hinweis };
}

// ---------------------------------------------------------------------------------------------
// Umgebung (Erkennung, KI, Budget)

async function loadProvidersModule() {
  try { return await import('./llm/providers.mjs'); } catch (e) { return { error: e.message }; }
}

export async function makeEnv(opts, deps = {}) {
  const log = deps.log || ((s) => console.log(s));
  const config = deps.config || (await loadConfig(configDir()).catch(() => ({})));
  const sw = deps.sw || (await loadSwitches());
  const budget = createBudget(num(opts['max-kosten'], 10));
  const kiLimit = limiter(int(opts['ki-parallel'], 4, 1, 'ki-parallel'));
  const cacheDir = deps.cacheDir !== undefined ? deps.cacheDir : join(ROOT, '.leggio', 'hillclimb', '_ki-cache');
  const cacheStats = { hits: 0, misses: 0, savedUsd: 0 };
  const mod = deps.providerFactory ? null : await loadProvidersModule();
  const prices = { ...(mod?.PRICES || {}), ...EXTRA_PRICES };
  const providers = new Map();
  async function getProvider(spec) {
    if (providers.has(spec)) return providers.get(spec);
    let base;
    if (deps.providerFactory) base = await deps.providerFactory(spec);
    else {
      if (mod.error || !mod.createProvider) throw new Error(`tools/llm/providers.mjs fehlt (${mod.error || 'createProvider'})`);
      const parsed = mod.parseModelSpec(spec);
      base = mod.createProvider(spec, parsed.provider === 'anthropic' && config.apiKey ? { apiKey: config.apiKey } : {});
    }
    // Begrenzer nur um den echten Aufruf: Treffer und wartende Dubletten belegen keinen Platz. Die Kostengrenze
    // wird erst mit freiem Platz geprüft – sonst gingen alle parallel eingereihten Anfragen noch bei 0 $ durch.
    // Die Kosten werden direkt nach der Antwort gebucht (gebucht: true), damit die nächste Anfrage sie schon sieht.
    const limited = { ...base, ask: (req) => kiLimit(async () => {
      if (budget.stopped || budget.spentUsd >= budget.limitUsd) throw budgetStop();
      const r = await base.ask(req);
      const c = costOf({ model: base.model }, r);
      budget.spentUsd += c;
      return { ...r, costUsd: c, gebucht: true };
    }) };
    const cached = cachedProvider(limited, cacheDir, { stats: cacheStats, costOf: (r) => costOf({ model: base.model }, r, false) });
    const p = { provider: base.provider, model: base.model, prices, stats: cacheStats, ask: (req) => cached.ask(req) };
    providers.set(spec, p);
    return p;
  }
  const costOf = (p, r, zaehlen = true) => {
    if (r.costUsd !== null && r.costUsd !== undefined) return r.costUsd;
    const pr = priceFor(p.model, prices);
    if (pr && r.usage) return ((r.usage.input || 0) * pr[0] + (r.usage.output || 0) * pr[1]) / 1e6;
    if (zaehlen) budget.unknownCost++;
    return 0;
  };
  /** Pipeline-KI mit Budget: null bei Grenze/Fehler (die Stufe arbeitet dann ohne Antwort weiter). */
  async function ask(spec, req) {
    if (budget.stopped || budget.spentUsd >= budget.limitUsd) { budget.stopGrund ||= 'Kostengrenze erreicht'; budget.stopped = true; budget.skipped++; return null; }
    try {
      const p = await getProvider(spec);
      const r = await p.ask(req);
      budget.calls++;
      const c = costOf(p, r); // Zwischenspeicher-Treffer: 0
      if (!r.gebucht) budget.spentUsd += c;
      return { ...r, costUsd: c };
    } catch (e) {
      if (e?.budgetStop) { budget.stopGrund ||= 'Kostengrenze erreicht'; budget.stopped = true; budget.skipped++; return null; }
      budget.failed++;
      budget.errors.push(e.message || String(e));
      // Nur fehlender/ungültiger Schlüssel stoppt alles; 403 (Modell nicht freigeschaltet) trifft nur diesen Schritt
      if (isAuthError(e)) { budget.stopped = true; budget.stopGrund ||= `KI-Zugang fehlt: ${String(e.message).slice(0, 160)}`; }
      return null;
    }
  }
  /** Provider-Hülle für kiDetector (zählt die Kosten je Stück mit; schon gebuchte Kosten gibt sie als 0 weiter, sonst bucht kiDetector sie doppelt). */
  function provider(spec, _ctx, kosten) {
    return {
      model: spec, prices,
      async ask(req) {
        const p = await getProvider(spec);
        const r = await p.ask(req);
        const c = costOf(p, r);
        if (kosten) kosten.usd += c;
        return { ...r, costUsd: r.gebucht ? 0 : c };
      },
    };
  }
  let homr = deps.homr !== undefined ? deps.homr : null;
  if (deps.homr === undefined) {
    try { const m = await import('./bench/homr.mjs'); const cmd = await m.homrCommand?.(); homr = cmd ? { ...m, cmd } : null; } catch { homr = null; }
  }
  const audiverisExe = deps.audiverisExe !== undefined ? deps.audiverisExe : findAudiveris(config.audiverisPath);
  return {
    log, sw, budget, prices, cacheStats, getProvider, audiverisExe, homr,
    audMutex: limiter(1), timeoutMs: num(opts.timeout, 30) * 60e3,
    // deps.ask/deps.provider umhüllen die echten Funktionen (Demo/Tests), Budget und Zwischenspeicher bleiben aktiv
    ask: deps.ask ? deps.ask(ask) : ask, provider: deps.provider ? deps.provider(provider) : provider, recognize: deps.recognize || null,
  };
}

// ---------------------------------------------------------------------------------------------
// Messen

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

/**
 * Ein Rezept über eine Menge Stücke messen.
 * @returns {Promise<{bewertungen:object[], summe:object, jeKategorie:object[], profile:Record<string,object>}>}
 */
export async function evaluate(rezept, ctxs, env, { beispiele = false, ausgabeDir = null } = {}) {
  const bewertungen = await pool(ctxs, 2, async (ctx) => {
    const res = await runPipeline(ctx, rezept, env);
    const ref = await ctx.refText();
    const b = bewertePipeline(ref, res, { beispiele });
    b.kategorie = ctx.meta.kategorie || 'ohne Kategorie';
    if (b.fehler) b.nennerFallback = ctx.refNenner;
    if (beispiele && b.beispiele) for (const x of b.beispiele) x.stueck = ctx.slug;
    // Profil für die Kostenschätzung des nächsten Schritts
    const pages = await ctx.pages();
    const quellen = Object.values(res.verdacht || {});
    b.profil = {
      systeme: pages ? pages.reduce((a, p) => a + p.analysis.systems.length, 0) : 0,
      verdachtAb: [1, 2, 3, 4].map((k) => quellen.filter((q) => q.length >= k).length),
      widersprueche: (res.verdacht ? Object.values(res.verdacht).filter((q) => q.includes('homr')).length : 0),
    };
    if (ausgabeDir && res.text) { await mkdir(ausgabeDir, { recursive: true }); await writeFile(join(ausgabeDir, `${ctx.slug}.musicxml`), res.text); }
    return b;
  });
  const summe = summiere(bewertungen);
  const cats = [...new Set(bewertungen.map((b) => b.kategorie))];
  const jeKategorie = cats.map((kategorie) => {
    const s = summiere(bewertungen.filter((b) => b.kategorie === kategorie));
    return { kategorie, stuecke: s.stuecke, taktGenau: s.taktGenau, korrekt: s.korrekt, nenner: s.nenner };
  });
  return { bewertungen, summe, jeKategorie };
}

/** Kosten eines Rezepts auf einer Stückmenge schätzen (ohne Zwischenspeicher-Treffer, also eher zu hoch). */
export function estimateCost(rezept, bewertungen, prices) {
  let usd = 0, calls = 0;
  const parts = {};
  const unbekannt = new Set();
  const add = (name, n, model, tok) => {
    const p = priceFor(model, prices);
    if (!p && n > 0) unbekannt.add(model);
    const c = p ? (n * (tok[0] * p[0] + tok[1] * p[1])) / 1e6 : 0;
    usd += c; calls += n;
    parts[name] = (parts[name] || 0) + c;
  };
  for (const b of bewertungen) {
    const pr = b.profil || { systeme: 0, verdachtAb: [0, 0, 0, 0], widersprueche: 0 };
    for (const s of llmSchritte(rezept)) {
      if (s.schritt === 'vorabscan') add('vorabscan', 1, s.modell, EST.vorabscan);
      if (s.schritt === 'validator') add('validator', s.modus === 'alle' ? pr.systeme : Math.min(pr.systeme, pr.verdachtAb[0]), s.modell, EST.validator);
      if (s.schritt === 'schiedsrichter') add('schiedsrichter', pr.widersprueche, s.modell, EST.schiedsrichter);
      if (s.schritt === 'korrektur') {
        const k = rezept.korrektur;
        const n = Math.min(k.maxTakteProStueck, pr.verdachtAb[Math.min(3, k.minQuellen - 1)] || 0);
        const t = EST.korrektur[k.effort] || EST.korrektur.medium;
        add('korrektur', n, s.modell, [t[0] + (k.kontext.overlay ? EST.overlay : 0), t[1]]);
      }
    }
  }
  return { usd, calls, parts, unbekannt: [...unbekannt] };
}

/** Grobe Kostenschätzung für typische nächste Schritte (für --nur-schaetzen und die Freigabe-Frage). */
export function schaetzung(rezept, bewertungen, prices, { operatorSpec = DEFAULT_OPERATOR, K = 3, runden = 8, holdShare = 0 } = {}) {
  const opP = priceFor(operatorSpec, prices);
  const opUsd = opP ? (EST.operator[0] * opP[0] + EST.operator[1] * opP[1]) / 1e6 : null;
  const varianten = [
    ['KI-Korrektur Haiku (low)', { korrektur: { an: true, modell: 'claude-haiku-5-5', effort: 'low' } }],
    ['KI-Korrektur Sonnet (medium)', { korrektur: { an: true } }],
    ['KI-Korrektur Opus (medium)', { korrektur: { an: true, modell: 'claude-opus-5-5' } }],
    ['Schiedsrichter Sonnet', { schiedsrichter: { an: true } }],
    ['KI-Prüfung aller Systeme (Sonnet)', { verdacht: { ki: 'alle' } }],
  ];
  const merge = (a, b) => { const o = JSON.parse(JSON.stringify(a)); for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...o[k], ...v } : v; return o; };
  const je = varianten.map(([name, patch]) => ({ name, ...estimateCost(normalize(merge(rezept, patch)), bewertungen, prices) }));
  const n = bewertungen.length;
  const teuerste = Math.max(...je.map((x) => x.usd));
  const rundeMax = K * teuerste * (1 + holdShare) + (opUsd || 0) * K;
  const zeilen = [
    `\nKostenschätzung (ohne Zwischenspeicher-Treffer, eher zu hoch) für ${n} Trainingsstücke:`,
    ...je.map((x) => `  ${x.name}: ≈ ${fmtUsd(x.usd)} je Messung (${x.calls} Anfragen)`),
    `  Operator ${operatorSpec}: ${opUsd === null ? 'Preis unbekannt' : `≈ ${fmtUsd(opUsd)} je Vorschlag`}`,
    `  Eine Runde mit ${K} Kandidaten kostet höchstens ≈ ${fmtUsd(rundeMax)} (alle mit der teuersten Variante, Holdout eingerechnet);`,
    `  ${runden} Runden also höchstens ≈ ${fmtUsd(rundeMax * runden)}. Kostenlose Kandidaten (Schalter, Konsens, Auto-Fix) kosten nur den Operator.`,
  ];
  const unbekannt = [...new Set(je.flatMap((x) => x.unbekannt))];
  if (unbekannt.length) zeilen.push(`  Achtung: kein Preis für ${unbekannt.join(', ')} – als 0 $ gerechnet; Kandidaten damit warten immer auf --ja.`);
  return { stuecke: n, operatorUsd: opUsd, varianten: je.map(({ name, usd, calls }) => ({ name, usd, calls })), rundeMaxUsd: rundeMax, laufMaxUsd: rundeMax * runden, zeilen };
}

// ---------------------------------------------------------------------------------------------
// Bericht

function statusRows(state) {
  const rows = [['0', 'Start', `${state.start.train.korrekt}/${state.start.train.nenner} (${pct(state.start.train.taktGenau)})`, '–', state.start.holdout ? `${pct(state.start.holdout.taktGenau)}` : '–', fmtUsd(state.start.train.kostenUsd), '–', 'Start']];
  for (const h of state.historie) {
    rows.push([`${h.runde}.${h.kandidat}`, h.aenderung, h.train ? `${h.train.korrekt}/${h.train.nenner} (${pct(h.train.taktGenau)})` : '–', h.delta === null || h.delta === undefined ? '–' : `${h.delta > 0 ? '+' : ''}${h.delta}`,
      h.holdout ? pct(h.holdout.taktGenau) : '', h.train ? fmtUsd(h.train.kostenUsd) : '–', h.operatorModell || '', h.angenommen ? '**angenommen**' : (h.grund || 'verworfen')]);
  }
  return rows;
}

export function buildReport(state, kat) {
  const B = [];
  B.push({ h: 1, text: 'Leggio – Hill-Climb der Einlese-Kette' });
  if (state.demo) B.push({ p: '**Demo-Lauf:** Erkennungen sind die Referenz mit eingebauten Fehlern, KI und Operator sind simuliert, Kosten nur aus geschätzten Token × Listenpreis berechnet (bezahlt wurde nichts). Der Lauf prüft nur das Zusammenspiel – die Zahlen sagen nichts über Audiveris oder Claude.' });
  const s0 = state.start, cur = state.aktuell;
  const ho0 = s0.holdout, ho1 = cur.holdout;
  B.push({ p: `**Holdout (vom Operator nie gesehen):** ${ho0 ? `${pct(ho0.taktGenau)} (${ho0.korrekt}/${ho0.nenner} Takte)` : '–'} beim Start → ${ho1 ? `${pct(ho1.taktGenau)} (${ho1.korrekt}/${ho1.nenner})` : 'noch nicht gemessen'} mit dem aktuellen Rezept${ho1?.rezeptHash && ho1.rezeptHash !== cur.hash ? ' (Messung gehört zu einem älteren Rezept)' : ''}.` });
  B.push({ p: `**Training:** ${pct(s0.train.taktGenau)} → ${pct(cur.train.taktGenau)} (${s0.train.korrekt} → ${cur.train.korrekt} von ${cur.train.nenner} Takten). Ø Noten-F1 ${s0.train.notenF1.toFixed(3)} → ${cur.train.notenF1.toFixed(3)}.` });
  B.push({ list: [
    `Stücke: ${state.split.train.length} Training, ${state.split.holdout.length} Holdout (${state.splitHinweis})`,
    `Operator: ${state.operator}${state.operatorErsatzGenutzt ? ` (Ersatz genutzt: ${state.operatorErsatzGenutzt})` : ''}; ${state.kandidaten} Kandidaten je Runde parallel`,
    `Kosten bisher${state.demo ? ' (simuliert)' : ''}: ${fmtUsd(state.kosten.gesamtUsd)} (Pipeline-KI ${fmtUsd(state.kosten.pipelineUsd)}, Operator ${fmtUsd(state.kosten.operatorUsd)}); Zwischenspeicher: ${state.kosten.cacheHits || 0} Treffer, ${fmtUsd(state.kosten.gespartUsd || 0)} gespart`,
    `Annahme-Schwelle: mindestens ${state.minGewinn} Takt(e) mehr richtig auf dem Training`,
    `Status: ${state.status}`,
  ] });
  if (state.hinweise?.length) { B.push({ h: 2, text: 'Hinweise' }); B.push({ list: state.hinweise.slice(-20) }); }
  B.push({ h: 2, text: 'Runden' });
  B.push({ table: { head: ['Runde', 'Änderung', 'Training richtig', 'Δ Takte', 'Holdout', 'KI-Kosten Training', 'Operator', 'Ergebnis'], rows: statusRows(state) },
    note: 'Holdout steht nur bei angenommenen Kandidaten (und beim Start). Δ = Takte mehr richtig als das bis dahin beste Rezept.' });
  const d = diffRezept(normalize(s0.rezept || START_REZEPT), cur.rezept, kat);
  B.push({ h: 2, text: 'Aktuelles Rezept gegenüber dem Start' });
  B.push({ list: d.length ? d : ['(unverändert)'] });
  const st = cur.train.stufen || {};
  if (Object.keys(st).length) {
    B.push({ h: 3, text: 'Wirkung der Stufen (Training, aktuelles Rezept)' });
    B.push({ table: { head: ['Stufe', 'danach richtig', 'geändert', 'falsch → richtig', 'richtig → falsch', 'falsch geblieben'], rows: Object.entries(st).map(([n, v]) => [n, v.nenner ? `${v.korrekt}/${v.nenner}` : '–', ...(n === 'erkennung' ? ['–', '–', '–', '–'] : [String(v.geaendert), String(v.repariert), String(v.verschlechtert), String(v.falschGeblieben)])]) } });
  }
  if (state.jeKategorie?.length) {
    B.push({ h: 3, text: 'Je Kategorie (Training, aktuelles Rezept)' });
    B.push({ table: { head: ['Kategorie', 'Stücke', 'Taktgenauigkeit'], rows: state.jeKategorie.map((k) => [k.kategorie, String(k.stuecke), `${pct(k.taktGenau)} (${k.korrekt}/${k.nenner})`]) } });
  }
  B.push({ h: 2, text: 'Wie lesen?' });
  B.push({ list: [
    'Entscheidend ist der Holdout: Steigt nur das Training, hat der Operator sich an die Trainingsstücke angepasst (Überanpassung).',
    'KI-Antworten werden zwischengespeichert: Ein Rezept zweimal messen kostet nichts und ergibt dasselbe. Die Zufallsstreuung des Modells steckt einmalig in den gespeicherten Antworten – kleine Gewinne (wenige Takte) können Glück sein.',
    'Bei wenigen Stücken schwanken die Zahlen stark. Erst mit Dutzenden Stücken im Holdout ist ein Unterschied von wenigen Prozentpunkten belastbar.',
    'Die Wahrheit ist die Referenz-MusicXML. Weicht sie vom Druck ab (Editionsunterschiede, ausgeschriebene Wiederholungen), zählt das als Fehler.',
  ] });
  return B;
}

async function writeReport(laufDir, state, kat) {
  const blocks = buildReport(state, kat);
  await writeFile(join(laufDir, 'bericht.md'), toMarkdown(blocks));
  await writeFile(join(laufDir, 'bericht.html'), toHtml(blocks, 'Leggio – Hill-Climb'));
}

// ---------------------------------------------------------------------------------------------
// Hauptlauf

const slim = (s) => ({ korrekt: s.korrekt, nenner: s.nenner, taktGenau: s.taktGenau, notenF1: s.notenF1, kostenUsd: s.kostenUsd, fehlerhafteLaeufe: s.fehlerhafteLaeufe, stufen: s.stufen, verdacht: s.verdacht, byType: s.byType, fehlend: s.fehlend, extra: s.extra, vorschlagHit: s.vorschlagHit, vorschlagRef: s.vorschlagRef, fehlerOhneVerdacht: s.fehlerOhneVerdacht, stuecke: s.stuecke });

/**
 * @param {object} opts  Optionen (siehe Kopf)
 * @param {object} deps  Test-/Demo-Haken: providerFactory, operatorFactory, recognize, ask, homr, audiverisExe, log, sets, laufDir
 */
export async function runHillclimb(opts = {}, deps = {}) {
  const log = deps.log || ((s) => console.log(s));
  const sets = deps.sets || (await loadSets(opts));
  if (!sets.train.length) throw new Error(`Keine bewertbaren Stücke (PDF + Referenz) in ${sets.trainDir}/stuecke. Anleitung: docs/HILLCLIMB.md`);
  const env = await makeEnv(opts, { ...deps, log });
  const canRender = deps.canRender ?? (await renderAvailable());
  if (!canRender) log('Hinweis: PDF-Rendering fehlt (npm install) – Pixel, Korrektur und Schiedsrichter sind dann aus.');
  const modelle = list(opts.modelle) || PIPELINE_MODELLE;
  const kat = katalog({ modelle, schalter: Object.keys(env.sw.switches) });
  const lauf = opts.lauf && opts.lauf !== true ? String(opts.lauf) : new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const laufDir = deps.laufDir || join(ROOT, '.leggio', 'hillclimb', lauf);
  await mkdir(laufDir, { recursive: true });
  const stateFile = join(laufDir, '_state.json');
  const operatorSpec = opts.operator && opts.operator !== true ? String(opts.operator) : DEFAULT_OPERATOR;
  const ersatzSpec = opts['operator-ersatz'] && opts['operator-ersatz'] !== true ? String(opts['operator-ersatz']) : DEFAULT_OPERATOR_ERSATZ;
  const K = Math.min(SCHWERPUNKTE.length, int(opts.kandidaten, 3, 1, 'kandidaten'));
  if (num(opts.kandidaten, 3) > K) log(`Hinweis: höchstens ${SCHWERPUNKTE.length} Kandidaten je Runde (so viele Schwerpunkte gibt es).`);
  const holdoutModus = opts['holdout-modus'] === 'ende' ? 'ende' : 'jede';

  const mk = (x) => { const c = prepareContext(x.dir, x.piece, { canRender }); return c; };
  const trainCtx = sets.train.map(mk), holdCtx = sets.holdout.map(mk);
  for (const c of [...trainCtx, ...holdCtx]) {
    const ref = await c.refText();
    c.refNenner = bewerte(ref, ref).nenner;
  }
  log(`Hill-Climb: ${trainCtx.length} Trainings-, ${holdCtx.length} Holdout-Stücke (${sets.hinweis}). Operator ${operatorSpec}, ${K} Kandidaten je Runde. Ordner: ${laufDir}`);

  let state;
  if (existsSync(stateFile)) {
    state = JSON.parse(await readFile(stateFile, 'utf8'));
    log(`Lauf wird fortgesetzt (Runde ${state.runde}, bestes Rezept ${state.aktuell.hash}).`);
    const same = JSON.stringify(state.split.train) === JSON.stringify(trainCtx.map((c) => c.slug)) && JSON.stringify(state.split.holdout) === JSON.stringify(holdCtx.map((c) => c.slug));
    if (!same) throw new Error('Die Stückauswahl hat sich seit Beginn des Laufs geändert – neuen Lauf mit --lauf <name> starten, sonst sind die Zahlen nicht vergleichbar.');
    state.status = 'läuft';
  } else {
    const start = normalize(opts.start ? JSON.parse(await readFile(resolve(String(opts.start)), 'utf8')) : START_REZEPT);
    state = {
      version: 1, lauf, demo: !!deps.demo, erstellt: new Date().toISOString(), operator: operatorSpec, operatorErsatz: ersatzSpec, kandidaten: K,
      split: { train: trainCtx.map((c) => c.slug), holdout: holdCtx.map((c) => c.slug) }, splitHinweis: sets.hinweis,
      runde: 0, historie: [], hinweise: [], kosten: { pipelineUsd: 0, operatorUsd: 0, gesamtUsd: 0 }, status: 'Start wird gemessen',
      start: null, aktuell: null, minGewinn: null,
    };
    log('\nRunde 0: Start-Rezept messen …');
    const tr = await evaluate(start, trainCtx, env, { beispiele: true, ausgabeDir: join(laufDir, 'ausgaben', hashOf(start), 'train') });
    const ho = holdCtx.length ? await evaluate(start, holdCtx, env, { ausgabeDir: join(laufDir, 'ausgaben', hashOf(start), 'holdout') }) : null;
    state.start = { rezept: start, hash: hashOf(start), train: slim(tr.summe), holdout: ho ? { ...slim(ho.summe), rezeptHash: hashOf(start) } : null };
    state.aktuell = { rezept: start, hash: hashOf(start), train: slim(tr.summe), holdout: state.start.holdout, runde: 0 };
    state.jeKategorie = tr.jeKategorie;
    state.minGewinn = opts['min-gewinn'] !== undefined ? int(opts['min-gewinn'], 1, 0, 'min-gewinn') : Math.max(1, Math.ceil(0.005 * tr.summe.nenner));
    await writeFile(join(laufDir, 'start-bewertung.json'), JSON.stringify(tr.bewertungen, null, 2));
    state._train = tr.bewertungen; // nur im Speicher
    log(`  Training: ${pct(tr.summe.taktGenau)} (${tr.summe.korrekt}/${tr.summe.nenner} Takte), Holdout: ${ho ? pct(ho.summe.taktGenau) : '–'}`);
  }
  const currentTrain = state._train || (existsSync(join(laufDir, 'aktuell-bewertung.json')) ? JSON.parse(await readFile(join(laufDir, 'aktuell-bewertung.json'), 'utf8')) : JSON.parse(await readFile(join(laufDir, 'start-bewertung.json'), 'utf8')));
  delete state._train;
  let curTrainBew = currentTrain;
  // Kosten früherer Aufrufe dieses Laufs (das Budget --max-kosten gilt je Aufruf)
  const vorher = { pipeline: state.kosten.pipelineUsd || 0, operator: state.kosten.operatorUsd || 0, hits: state.kosten.cacheHits || 0, gespart: state.kosten.gespartUsd || 0 };
  let operatorJetzt = 0;
  const save = async () => {
    state.kosten.operatorUsd = vorher.operator + operatorJetzt;
    state.kosten.pipelineUsd = vorher.pipeline + Math.max(0, env.budget.spentUsd - operatorJetzt);
    state.kosten.gesamtUsd = state.kosten.operatorUsd + state.kosten.pipelineUsd;
    state.kosten.cacheHits = vorher.hits + env.cacheStats.hits; state.kosten.gespartUsd = vorher.gespart + env.cacheStats.savedUsd;
    await writeFile(stateFile, JSON.stringify(state, null, 2));
    await writeFile(join(laufDir, 'aktuell-bewertung.json'), JSON.stringify(curTrainBew, null, 2));
    await writeFile(join(laufDir, 'bestes-rezept.json'), JSON.stringify(state.aktuell.rezept, null, 2));
    await writeReport(laufDir, state, kat);
  };
  await save();

  if (opts['nur-schaetzen']) {
    state.schaetzung = schaetzung(state.aktuell.rezept, curTrainBew, env.prices, { operatorSpec, K, runden: num(opts.runden, 8), holdShare: holdCtx.length / Math.max(1, trainCtx.length) });
    for (const z of state.schaetzung.zeilen) log(z);
    state.status = 'nur geschätzt';
    await save();
    return { state, laufDir };
  }

  /** Holdout messen; bei Abbruch an der Kostengrenze nichts festschreiben (wird beim Fortsetzen nachgeholt). */
  async function measureHoldout(rezept, hash, wann) {
    const skipped = env.budget.skipped, errs = env.budget.errors.length;
    const hev = await evaluate(rezept, holdCtx, env, { ausgabeDir: join(laufDir, 'ausgaben', hash, 'holdout') });
    fehlerMelden(state, env.budget, errs, `${wann}, Holdout`, log);
    if (env.budget.skipped > skipped) {
      state.hinweise.push(`${wann}: Holdout-Messung unvollständig (${stopGrund(env.budget)}) – nicht gewertet, wird beim Fortsetzen nachgeholt.`);
      log(`  Holdout unvollständig (${stopGrund(env.budget)}) – nicht gewertet`);
      return null;
    }
    return { ...slim(hev.summe), rezeptHash: hash };
  }

  const maxRunden = int(opts.runden, 8, 0, 'runden');
  const geduld = int(opts.geduld, 3, 1, 'geduld');
  const frageAb = num(opts['frage-ab'], 3);
  let ohneGewinn = state.historie.length ? countTail(state) : 0;
  const operatorFactory = deps.operatorFactory || null;

  for (let r = 0; r < maxRunden; r++) {
    if (ohneGewinn >= geduld) { state.status = `Plateau: ${geduld} Runden ohne Verbesserung`; break; }
    if (env.budget.stopped || env.budget.spentUsd >= env.budget.limitUsd) { state.status = stopGrund(env.budget); break; }
    const runde = state.runde + 1;
    const rdir = join(laufDir, `runde-${String(runde).padStart(2, '0')}`);
    await mkdir(rdir, { recursive: true });
    log(`\nRunde ${runde}: ${K} Operator(en) fragen …`);

    // 1. Vorschläge (parallel, verschiedene Schwerpunkte)
    const beispiele = roundRobin(curTrainBew.map((b) => b.beispiele || []), 30);
    const historieText = state.historie.map((h) => ({ runde: h.runde, kandidat: h.kandidat, aenderung: h.aenderung, ergebnis: h.ergebnisText }));
    const vorschlaege = await Promise.all(Array.from({ length: K }, async (_, k) => {
      const fokus = SCHWERPUNKTE[(runde - 1 + k) % SCHWERPUNKTE.length];
      const prompt = operatorPrompt({ rezept: state.aktuell.rezept, kat, stand: state.aktuell.train, jeKategorie: state.jeKategorie, beispiele, historie: historieText, fokus, kostenGrenzeProStueck: num(opts['kosten-je-stueck'], 0.5), runde });
      const req = { system: OPERATOR_SYSTEM, content: [{ type: 'text', text: prompt }], schema: operatorSchema(Object.keys(kat)), maxTokens: 32000, effort: opts['operator-effort'] && opts['operator-effort'] !== true ? String(opts['operator-effort']) : 'high' };
      try {
        let r;
        if (operatorFactory) r = await operatorFactory({ runde, k, fokus, prompt, rezept: state.aktuell.rezept });
        else {
          if (env.budget.spentUsd >= env.budget.limitUsd) throw new Error('Kostengrenze');
          r = await askOperator(env.getProvider, operatorSpec, ersatzSpec, req, log);
          const p = await env.getProvider(r.ersatz ? ersatzSpec : operatorSpec);
          const c = r.costUsd ?? ((r.usage?.input || 0) * (priceFor(p.model, env.prices)?.[0] || 0) + (r.usage?.output || 0) * (priceFor(p.model, env.prices)?.[1] || 0)) / 1e6;
          if (!r.gebucht) env.budget.spentUsd += c;
          operatorJetzt += c;
          if (r.ersatz) state.operatorErsatzGenutzt = r.ersatz;
        }
        await writeFile(join(rdir, `operator-${k}.json`), JSON.stringify({ fokus, prompt, antwort: r.data, modell: r.model }, null, 2));
        return { k, fokus, data: r.data, modell: r.model };
      } catch (e) {
        return { k, fokus, fehler: e.message || String(e) };
      }
    }));

    // 2. Kandidaten bauen, prüfen, Dubletten entfernen
    // unvollständig gemessene Rezepte (Abbruch an der Kostengrenze) dürfen später neu gemessen werden
    const gesehen = new Set([state.start.hash, ...state.historie.filter((h) => !h.unvollstaendig).map((h) => h.rezeptHash).filter(Boolean)]);
    const kandidaten = [];
    for (const v of vorschlaege) {
      const h = { runde, kandidat: v.k, schwerpunkt: v.fokus, operatorModell: v.modell || null, hypothese: v.data?.hypothese || '', erwartung: v.data?.erwartung || '' };
      if (v.fehler) { state.historie.push({ ...h, aenderung: '(kein Vorschlag)', grund: `Operator-Fehler: ${v.fehler.slice(0, 120)}`, ergebnisText: 'Operator-Fehler' }); continue; }
      const { rezept, fehler, geaendert } = applyChanges(state.aktuell.rezept, v.data.aenderungen, kat);
      const aenderung = geaendert.map((g) => `${g.pfad}=${JSON.stringify(g.neu).slice(0, 80)}`).join('; ') || '(keine wirksame Änderung)';
      if (fehler.length || !geaendert.length) { state.historie.push({ ...h, aenderung, grund: `ungültig: ${(fehler.join('; ') || 'nichts geändert').slice(0, 160)}`, ergebnisText: 'ungültig' }); continue; }
      const hash = hashOf(rezept);
      if (gesehen.has(hash)) { state.historie.push({ ...h, aenderung, rezeptHash: hash, grund: 'schon gemessen', ergebnisText: 'Dublette' }); continue; }
      gesehen.add(hash);
      const est = estimateCost(rezept, curTrainBew, env.prices);
      kandidaten.push({ h: { ...h, aenderung, rezeptHash: hash }, rezept, est });
      await writeFile(join(rdir, `kandidat-${v.k}.rezept.json`), JSON.stringify(rezept, null, 2));
    }
    if (!kandidaten.length) { state.runde = runde; ohneGewinn++; log('  keine gültigen neuen Kandidaten'); await save(); continue; }

    // 3. Kostenbremse
    const holdShare = holdCtx.length && holdoutModus === 'jede' ? holdCtx.length / Math.max(1, trainCtx.length) : 0;
    const estRunde = kandidaten.reduce((a, c) => a + c.est.usd, 0) + Math.max(0, ...kandidaten.map((c) => c.est.usd)) * holdShare;
    log(`  ${kandidaten.length} Kandidat(en): ${kandidaten.map((c) => `[${c.h.kandidat}] ${c.h.aenderung} (≈ ${fmtUsd(c.est.usd)})`).join(' | ')}`);
    log(`  Geschätzte KI-Kosten dieser Runde ≈ ${fmtUsd(estRunde)} (ohne Zwischenspeicher-Treffer); bisher ${fmtUsd(env.budget.spentUsd)} von ${fmtUsd(env.budget.limitUsd)}`);
    const ohnePreis = [...new Set(kandidaten.flatMap((c) => c.est.unbekannt))];
    if ((estRunde > frageAb || ohnePreis.length) && !opts.ja) {
      state.status = ohnePreis.length
        ? `wartet auf Freigabe: Runde ${runde} nutzt ${ohnePreis.join(', ')} ohne bekannten Preis, Kosten nicht schätzbar (Rest ≈ ${fmtUsd(estRunde)}). Mit --ja fortsetzen.`
        : `wartet auf Freigabe: Runde ${runde} kostet geschätzt ${fmtUsd(estRunde)} (> --frage-ab ${frageAb} $). Mit --ja fortsetzen.`;
      // Die Runde zählt nicht: Beim Fortsetzen mit --ja stellt der Operator dieselbe Anfrage, die Antwort
      // kommt aus dem Zwischenspeicher (kostenlos, gleiche Vorschläge). Ungültige/doppelte Vorschläge dieser Runde verwerfen.
      state.historie = state.historie.filter((x) => x.runde !== runde);
      state.offeneSchaetzung = { runde, usd: estRunde, kandidaten: kandidaten.map((c) => ({ aenderung: c.h.aenderung, usd: c.est.usd })) };
      await save();
      log(`\n${state.status}`);
      return { state, laufDir, wartet: true, schaetzungUsd: estRunde };
    }
    if (env.budget.spentUsd + estRunde > env.budget.limitUsd) log('  Achtung: Schätzung über der Kostengrenze – teure Schritte enden an der Grenze, Ergebnisse dann unvollständig.');

    // 4. Alle Kandidaten parallel messen
    const failedBefore = env.budget.skipped, errBefore = env.budget.errors.length;
    const gemessen = await Promise.all(kandidaten.map(async (c) => {
      const ev = await evaluate(c.rezept, trainCtx, env, { beispiele: true });
      await writeFile(join(rdir, `kandidat-${c.h.kandidat}.bewertung.json`), JSON.stringify(ev.bewertungen, null, 2));
      return { ...c, ev };
    }));
    const budgetCut = env.budget.skipped > failedBefore;
    fehlerMelden(state, env.budget, errBefore, `Runde ${runde}`, log);
    const cur = state.aktuell.train;
    for (const g of gemessen) {
      const s = g.ev.summe;
      g.delta = s.korrekt - cur.korrekt;
      g.h.train = slim(s);
      g.h.delta = g.delta;
      g.ok = !budgetCut && s.fehlerhafteLaeufe <= cur.fehlerhafteLaeufe;
    }
    const best = gemessen.filter((g) => g.ok).sort((a, b) => b.delta - a.delta || a.ev.summe.kostenUsd - b.ev.summe.kostenUsd)[0];
    const accept = best && best.delta >= state.minGewinn;
    for (const g of gemessen) {
      const ang = !!(accept && g === best);
      g.h.angenommen = ang;
      g.h.grund = ang ? 'angenommen' : budgetCut ? `unvollständig (${stopGrund(env.budget)})` : !g.ok ? 'mehr Pipeline-Fehler' : g === best ? `zu kleiner Gewinn (< ${state.minGewinn})` : 'schlechter als der beste Kandidat';
      if (budgetCut) g.h.unvollstaendig = true;
      g.h.ergebnisText = `${g.delta > 0 ? '+' : ''}${g.delta} Takte, KI ${fmtUsd(g.ev.summe.kostenUsd)} → ${ang ? 'angenommen' : 'verworfen'}${g.h.grund && !ang ? ` (${g.h.grund})` : ''}`;
      state.historie.push(g.h);
      log(`  [${g.h.kandidat}] ${g.h.aenderung}: ${g.h.ergebnisText}`);
    }
    if (accept) {
      ohneGewinn = 0;
      let ho = null;
      if (holdCtx.length && holdoutModus === 'jede') {
        ho = await measureHoldout(best.rezept, best.h.rezeptHash, `Runde ${runde}`);
        if (ho) {
          best.h.holdout = ho;
          const d0 = ho.korrekt - (state.aktuell.holdout?.korrekt ?? ho.korrekt);
          if (d0 < 0) state.hinweise.push(`Runde ${runde}: Training +${best.delta}, aber Holdout ${d0} Takte – mögliche Überanpassung (${best.h.aenderung}).`);
          log(`  Holdout: ${pct(ho.taktGenau)} (${ho.korrekt}/${ho.nenner})`);
        }
      }
      state.aktuell = { rezept: best.rezept, hash: best.h.rezeptHash, train: best.h.train, holdout: ho || state.aktuell.holdout, runde };
      state.jeKategorie = best.ev.jeKategorie;
      curTrainBew = best.ev.bewertungen;
    } else if (!budgetCut) ohneGewinn++; // abgebrochene Runde zählt nicht fürs Plateau
    if (budgetCut) state.hinweise.push(`Runde ${runde}: ${stopGrund(env.budget)}, Messungen unvollständig – nicht gewertet.`);
    state.runde = runde;
    state.status = 'läuft';
    delete state.offeneSchaetzung;
    await save();
  }

  // Abschluss: Holdout für das beste Rezept (falls noch nicht gemessen)
  if (holdCtx.length && state.aktuell.holdout?.rezeptHash !== state.aktuell.hash && !env.budget.stopped) {
    log('\nHoldout für das beste Rezept messen …');
    const ho = await measureHoldout(state.aktuell.rezept, state.aktuell.hash, 'Abschluss');
    if (ho) state.aktuell.holdout = ho;
  }
  if (state.status === 'läuft') state.status = `beendet nach Runde ${state.runde}`;
  await save();
  const h0 = state.start.holdout, h1 = state.aktuell.holdout;
  log(`\nErgebnis: Training ${pct(state.start.train.taktGenau)} → ${pct(state.aktuell.train.taktGenau)}; Holdout ${h0 ? pct(h0.taktGenau) : '–'} → ${h1 ? pct(h1.taktGenau) : '–'}. Kosten ${fmtUsd(state.kosten.gesamtUsd)}.`);
  log(`Bericht: ${join(laufDir, 'bericht.html')}`);
  return { state, laufDir };
}

/** Runden ohne Gewinn am Ende der Historie; an der Kostengrenze abgebrochene Runden zählen nicht. */
export function countTail(state) {
  let n = 0;
  const runden = [...new Set(state.historie.map((h) => h.runde))].sort((a, b) => b - a);
  for (const r of runden) {
    const eintraege = state.historie.filter((h) => h.runde === r);
    if (eintraege.some((h) => h.angenommen)) break;
    if (eintraege.some((h) => h.unvollstaendig)) continue;
    n++;
  }
  return n;
}

function budgetStop() { const e = new Error('Kostengrenze erreicht'); e.budgetStop = true; return e; }

/** 401 bzw. fehlender Schlüssel (nicht 403: das betrifft nur ein Modell). */
export function isAuthError(e) {
  if (e?.status === 401) return true;
  if (e?.status !== undefined) return false;
  return /\b401\b|Schlüssel ungültig|Kein Claude-Zugang|api key|credential|authentication/i.test(String(e?.message));
}

function stopGrund(budget) {
  return budget.stopGrund || (budget.spentUsd >= budget.limitUsd ? 'Kostengrenze erreicht' : 'KI gestoppt');
}

/** Neue KI-Fehler seit Index `ab` ins Log und in die Hinweise (zusammengefasst). */
function fehlerMelden(state, budget, ab, wann, log) {
  const neu = budget.errors.slice(ab);
  if (!neu.length) return;
  const zaehl = new Map();
  for (const m of neu) { const k = String(m).slice(0, 200); zaehl.set(k, (zaehl.get(k) || 0) + 1); }
  const teile = [...zaehl].slice(0, 3).map(([m, n]) => `${n}× ${m}`);
  const text = `${wann}: ${neu.length} KI-Anfrage(n) fehlgeschlagen – ${teile.join(' | ')}${zaehl.size > 3 ? ' …' : ''}`;
  state.hinweise.push(text);
  log(`  ${text}`);
}

function roundRobin(lists, max) {
  const out = [];
  for (let i = 0; out.length < max; i++) {
    let any = false;
    for (const l of lists) if (l[i]) { out.push(l[i]); any = true; if (out.length >= max) break; }
    if (!any) break;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  (async () => {
    if (args.opts.demo) {
      const { runDemo } = await import('./bench/hcdemo.mjs');
      await runDemo(args.opts);
      return;
    }
    const r = await runHillclimb(args.opts);
    if (r.wartet) process.exitCode = 3;
  })().catch((e) => { console.error(`Fehler: ${e.message || e}`); process.exit(1); });
}
