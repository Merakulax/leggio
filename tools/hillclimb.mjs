#!/usr/bin/env node
/**
 * Leggio – Hill-Climb der Einlese-Kette: Ein Operator-Modell schlägt Änderungen am Rezept vor
 * (tools/bench/rezept.mjs), jede wird auf den Trainingsstücken gemessen, nur belegte Verbesserungen
 * bleiben (tools/bench/annahme.mjs): Der Operator sieht nur den Zeige-Teil des Trainings, über die Annahme
 * entscheidet der verdeckte Prüf-Teil. Ein Holdout-Satz zeigt am Ende, ob die Verbesserungen verallgemeinern.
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
 *   --operator <modell>      Standard claude-fable-5-2; --operator-ersatz (Standard claude-opus-5-6), wenn nicht verfügbar
 *   --operator-effort <e>    Effort des Operators (Standard high, beim Ersatzmodell medium)
 *   --kandidaten 3           Operatoren je Runde, parallel, jeder mit eigenem Schwerpunkt; alle Kandidaten parallel gemessen
 *   --runden 8               höchstens so viele Runden (in diesem Aufruf)
 *   --geduld 3               Abbruch nach so vielen Runden ohne Verbesserung
 *   --min-gewinn <n>         so viele Takte mehr richtig braucht ein Kandidat im Prüf-Teil mindestens (Standard max(1, 0,5 % der Takte))
 *   --alpha 0.05             höchstens so groß darf das Risiko je Runde sein, dass ein angenommener Gewinn Zufall ist
 *   --pruef-anteil 0.5       Anteil der Trainingswerke im Prüf-Teil (--alpha und --pruef-anteil gelten für den ganzen Lauf)
 *   --max-kosten 10          Obergrenze in $ für alles (Pipeline-KI + Operator) in diesem Lauf
 *   --frage-ab 3             ist eine Runde teurer geschätzt, hält der Lauf an und wartet auf --ja
 *   --ja                     Schätzung über --frage-ab akzeptieren
 *   --holdout-modus ende|jede  Holdout nur am Anfang und Ende messen (Standard) oder nach jeder Annahme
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
import { createBudget, priceOf as priceFor } from './bench/detectors.mjs';
import { toMarkdown, toHtml, fmtPct, fmtUsd } from './bench/report.mjs';
import { START_REZEPT, PIPELINE_MODELLE, katalog, applyChanges, normalize, hashOf, diffRezept, llmSchritte } from './bench/rezept.mjs';
import { prepareContext, runPipeline, bewertePipeline, bewerte, summiere } from './bench/pipeline.mjs';
import { cachedProvider, limiter } from './bench/llmcache.mjs';
import { jeWerk, mindestWerke, teileTraining, urteil, vergleiche } from './bench/annahme.mjs';
import { DEFAULT_OPERATOR, DEFAULT_OPERATOR_ERSATZ, SCHWERPUNKTE, OPERATOR_SYSTEM, operatorPrompt, operatorSchema, askOperator } from './bench/operator.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** $ je 1 Mio Token [ein, aus]; ergänzt PRICES aus tools/llm/providers.mjs (Fable steht dort nicht). */
export const EXTRA_PRICES = { 'claude-fable-5-2': [8, 40], 'claude-sonnet-5-6': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-6': [4, 20] };
/** Geschätzte Token je Anfrage [ein, aus] (aus inkl. Denken; vorsichtig gerechnet). */
const EST = {
  vorabscan: [6000, 900], validator: [2600, 1200], schiedsrichter: [1600, 600],
  korrektur: { low: [3200, 1500], medium: [3200, 2800], high: [3200, 5500] }, overlay: 1500,
  operator: [14000, 6000],
};

export { priceFor };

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
const anteil = (v, d, name) => {
  const n = num(v, d);
  if (!(n > 0 && n < 1)) throw new Error(`--${name} braucht eine Zahl zwischen 0 und 1 (bekommen: ${v})`);
  return n;
};
const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);
const h32 = (s) => parseInt(createHash('sha256').update(String(s)).digest('hex').slice(0, 8), 16);
const pct = (x) => fmtPct(x);
const komma = (x, d = 1) => String(Number(Number(x).toFixed(d))).replace('.', ',');
const plus = (x) => `${x > 0 ? '+' : ''}${komma(x)}`;
const fmtRisiko = (p) => (p === null || p === undefined ? '–' : p < 0.001 ? '< 0,1 %' : `${komma(100 * p)} %`);

// ---------------------------------------------------------------------------------------------
// Daten

/** Werk bzw. Basis-Slug: Varianten eines Stücks (-druck, -scan) und dasselbe Werk aus zwei Quellen teilen ihn (Korpus: werk, basis). */
export function basisOf(piece) {
  if (piece.meta?.werk) return String(piece.meta.werk);
  if (piece.meta?.basis) return String(piece.meta.basis);
  if (piece.meta?.herkunft && typeof piece.meta.herkunft === 'string') return piece.meta.herkunft.replace(/\.(musicxml|mxl|xml)$/i, '');
  return piece.slug.replace(/(-(druck|scan))+$/i, '');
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
  /** salt: eigener Zwischenspeicher für Wiederholungsmessungen (dieselbe Anfrage wird dann neu gestellt). */
  async function getProvider(spec, salt = '') {
    const key = `${salt}|${spec}`;
    if (providers.has(key)) return providers.get(key);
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
    const cached = cachedProvider(limited, cacheDir, { salt, stats: cacheStats, costOf: (r) => costOf({ model: base.model }, r, false) });
    const p = { provider: base.provider, model: base.model, prices, stats: cacheStats, ask: (req) => cached.ask(req) };
    providers.set(key, p);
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
  const askMit = (salt) => async (spec, req) => {
    if (budget.stopped || budget.spentUsd >= budget.limitUsd) { budget.stopGrund ||= 'Kostengrenze erreicht'; budget.stopped = true; budget.skipped++; return null; }
    try {
      const p = await getProvider(spec, salt);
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
  };
  /** Provider-Hülle für kiDetector (zählt die Kosten je Stück mit; schon gebuchte Kosten gibt sie als 0 weiter, sonst bucht kiDetector sie doppelt). */
  const providerMit = (salt) => (spec, _ctx, kosten) => ({
    model: spec, prices,
    async ask(req) {
      const p = await getProvider(spec, salt);
      const r = await p.ask(req);
      const c = costOf(p, r);
      if (kosten) kosten.usd += c;
      return { ...r, costUsd: r.gebucht ? 0 : c };
    },
  });
  // deps.ask/deps.provider umhüllen die echten Funktionen (Demo/Tests), Budget und Zwischenspeicher bleiben aktiv
  const ki = (salt) => ({
    ask: deps.ask ? deps.ask(askMit(salt)) : askMit(salt),
    provider: deps.provider ? deps.provider(providerMit(salt)) : providerMit(salt),
  });
  let homr = deps.homr !== undefined ? deps.homr : null;
  if (deps.homr === undefined) {
    try { const m = await import('./bench/homr.mjs'); const cmd = await m.homrCommand?.(); homr = cmd ? { ...m, cmd } : null; } catch { homr = null; }
  }
  const audiverisExe = deps.audiverisExe !== undefined ? deps.audiverisExe : findAudiveris(config.audiverisPath);
  const env = {
    log, sw, budget, prices, cacheStats, getProvider, audiverisExe, homr,
    audMutex: limiter(1), timeoutMs: num(opts.timeout, 30) * 60e3,
    ...ki(''), recognize: deps.recognize || null,
  };
  /**
   * Dieselbe Umgebung, aber mit einem zweiten Satz KI-Antworten (misst die Streuung des Modells mit).
   * Der Salt ist absichtlich fest: Beide Rezepte eines Vergleichs sollen sich auch die zweiten Antworten teilen, und
   * nach einem Abbruch soll nichts doppelt bezahlt werden. Folge: Eine Anfrage, die schon eine frühere
   * Bestätigung (auch in einem anderen Lauf) gestellt hat, kommt aus dem Zwischenspeicher und wird nicht noch
   * einmal gestellt. Ausgewählt wird nur nach dem ersten Satz, der zweite bleibt also eine Gegenprobe.
   */
  env.wiederholung = () => ({ ...env, ...ki('wiederholung') });
  return env;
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
    b.werk = ctx.werk ?? ctx.slug;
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
export function schaetzung(rezept, bewertungen, prices, { operatorSpec = DEFAULT_OPERATOR, K = 3, runden = 8, wiederholShare = 0, holdShare = 0, holdoutModus = 'ende' } = {}) {
  const opP = priceFor(operatorSpec, prices);
  const opUsd = opP ? (EST.operator[0] * opP[0] + EST.operator[1] * opP[1]) / 1e6 : null;
  const varianten = [
    ['KI-Korrektur Haiku (low)', { korrektur: { an: true, modell: 'claude-haiku-5-5', effort: 'low' } }],
    ['KI-Korrektur Sonnet (medium)', { korrektur: { an: true } }],
    ['KI-Korrektur Opus (medium)', { korrektur: { an: true, modell: 'claude-opus-5-6' } }],
    ['Schiedsrichter Sonnet', { schiedsrichter: { an: true } }],
    ['KI-Prüfung aller Systeme (Sonnet)', { verdacht: { ki: 'alle' } }],
  ];
  const merge = (a, b) => { const o = JSON.parse(JSON.stringify(a)); for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...o[k], ...v } : v; return o; };
  const je = varianten.map(([name, patch]) => ({ name, ...estimateCost(normalize(merge(rezept, patch)), bewertungen, prices) }));
  const n = bewertungen.length;
  const teuerste = Math.max(...je.map((x) => x.usd));
  const rundeMax = teuerste * (K * (1 + wiederholShare) + (holdoutModus === 'jede' ? holdShare : 0)) + (opUsd || 0) * K;
  const laufMax = rundeMax * runden + (holdoutModus === 'jede' ? 0 : teuerste * holdShare);
  const zeilen = [
    `\nKostenschätzung (ohne Zwischenspeicher-Treffer, eher zu hoch) für ${n} Trainingsstücke:`,
    ...je.map((x) => `  ${x.name}: ≈ ${fmtUsd(x.usd)} je Messung (${x.calls} Anfragen)`),
    `  Operator ${operatorSpec}: ${opUsd === null ? 'Preis unbekannt' : `≈ ${fmtUsd(opUsd)} je Vorschlag`}`,
    `  Eine Runde mit ${K} Kandidaten kostet höchstens ≈ ${fmtUsd(rundeMax)} (alle mit der teuersten Variante, Bestätigungsmessungen eingerechnet);`,
    `  ${runden} Runden mit Holdout also höchstens ≈ ${fmtUsd(laufMax)}. Kostenlose Kandidaten (Schalter, Konsens, Auto-Fix) kosten nur den Operator.`,
  ];
  const unbekannt = [...new Set(je.flatMap((x) => x.unbekannt))];
  if (unbekannt.length) zeilen.push(`  Achtung: kein Preis für ${unbekannt.join(', ')} – als 0 $ gerechnet; Kandidaten damit warten immer auf --ja.`);
  return { stuecke: n, operatorUsd: opUsd, varianten: je.map(({ name, usd, calls }) => ({ name, usd, calls })), rundeMaxUsd: rundeMax, laufMaxUsd: laufMax, zeilen };
}

// ---------------------------------------------------------------------------------------------
// Bericht

/** Zweiter Vergleich: eigene Wiederholungsmessung oder (Kandidat ohne KI) nur das bisherige Rezept zum zweiten Mal. */
const zweitName = (w) => (w.neu === false ? 'gegen die zweite Messung des bisherigen Rezepts' : 'Wiederholung');

function statusRows(state) {
  const teil = (t) => (t ? `${t.korrekt}/${t.nenner} (${pct(t.taktGenau)})` : '–');
  const rows = [['0', 'Start', teil(state.start.zeige), '–', '–', '–', state.start.holdout ? pct(state.start.holdout.taktGenau) : '–', fmtUsd(state.start.train.kostenUsd), '–', 'Start']];
  for (const h of state.historie) {
    const d = h.entscheid, w = h.bestaetigung; // Vergleiche auf dem Teil, der entscheidet
    rows.push([`${h.runde}.${h.kandidat}`, h.aenderung, teil(h.zeige), Number.isFinite(h.delta) ? plus(h.delta) : '–',
      d ? `${plus(d.delta)} (${d.besser} Werke besser, ${d.schlechter} schlechter)${w ? `; ${zweitName(w)} ${plus(w.delta)} (${w.besser}, ${w.schlechter})` : ''}` : '–',
      `${fmtRisiko(d?.risiko)}${w ? `; ${fmtRisiko(w.risiko)}` : ''}`,
      h.holdout ? pct(h.holdout.taktGenau) : '', h.kiUsd === undefined ? '–' : fmtUsd(h.kiUsd), h.operatorModell || '', h.angenommen ? '**angenommen**' : (h.grund || 'verworfen')]);
  }
  return rows;
}

/** Satz zur Annahme-Regel des Laufs (Bericht, Log). */
function regelText(a, minGewinn) {
  const ki = 'Bei Rezepten mit KI-Schritten muss der Gewinn zweimal bestehen, beim zweiten Mal mit einem zweiten Satz KI-Antworten.';
  if (a.modus === 'pruefteil') return `Annahme: Der Operator sieht ${a.werke.zeige} Trainingswerke, über die Annahme entscheiden ${a.werke.pruef} andere. Dort braucht ein Kandidat mindestens ${minGewinn} Takt(e) mehr und ein Zufallsrisiko von höchstens ${komma(100 * a.alpha)} % je Runde. ${ki}`;
  return `Annahme ohne Absicherung über Werke: ${a.werke.zeige} Trainingswerke sind zu wenige für einen verdeckten Prüf-Teil (nötig: ${a.mindestWerke + 2}). Es zählt nur die Schwelle von ${minGewinn} Takt(en) auf dem ganzen Training; Gewinne können Zufall oder Überanpassung sein. ${ki}`;
}

export function buildReport(state, kat) {
  const B = [];
  B.push({ h: 1, text: 'Leggio – Hill-Climb der Einlese-Kette' });
  if (state.demo) B.push({ p: '**Demo-Lauf:** Erkennungen sind die Referenz mit eingebauten Fehlern, KI und Operator sind simuliert, Kosten nur aus geschätzten Token × Listenpreis berechnet (bezahlt wurde nichts). Der Lauf prüft nur das Zusammenspiel – die Zahlen sagen nichts über Audiveris oder Claude.' });
  const s0 = state.start, cur = state.aktuell;
  const ho0 = s0.holdout, ho1 = cur.holdout;
  B.push({ p: `**Holdout (vom Operator nie gesehen):** ${ho0 ? `${pct(ho0.taktGenau)} (${ho0.korrekt}/${ho0.nenner} Takte)` : '–'} beim Start → ${ho1 ? `${pct(ho1.taktGenau)} (${ho1.korrekt}/${ho1.nenner})` : 'noch nicht gemessen'} mit dem aktuellen Rezept${ho1?.rezeptHash && ho1.rezeptHash !== cur.hash ? ' (Messung gehört zu einem älteren Rezept)' : ''}.` });
  if (ho0?.werke && ho1?.werke && ho1.rezeptHash !== s0.hash) {
    const v = vergleiche(ho0.werke, ho1.werke);
    B.push({ p: `Holdout-Differenz: ${plus(v.delta)} Takte; ${v.besser} Werke besser, ${v.schlechter} schlechter, Zufallsrisiko ${fmtRisiko(v.p)}.` });
  }
  if (state.annahme.modus === 'pruefteil') B.push({ p: `**Prüf-Teil des Trainings (vom Operator nicht gesehen, entscheidet über die Annahme):** ${komma(s0.basis.korrekt)} → ${komma(cur.basis.korrekt)} von ${cur.basis.nenner} Takten.` });
  B.push({ p: `**Training gesamt:** ${pct(s0.train.taktGenau)} → ${pct(cur.train.taktGenau)} (${s0.train.korrekt} → ${cur.train.korrekt} von ${cur.train.nenner} Takten). Ø Noten-F1 ${s0.train.notenF1.toFixed(3)} → ${cur.train.notenF1.toFixed(3)}.` });
  B.push({ list: [
    `Stücke: ${state.split.train.length} Training, ${state.split.holdout.length} Holdout (${state.splitHinweis})`,
    `Operator: ${state.operator}${state.operatorErsatzGenutzt ? ` (Ersatz genutzt: ${state.operatorErsatzGenutzt})` : ''}; ${state.kandidaten} Kandidaten je Runde parallel`,
    `Kosten bisher${state.demo ? ' (simuliert)' : ''}: ${fmtUsd(state.kosten.gesamtUsd)} (Pipeline-KI ${fmtUsd(state.kosten.pipelineUsd)}, Operator ${fmtUsd(state.kosten.operatorUsd)}); Zwischenspeicher: ${state.kosten.cacheHits || 0} Treffer, ${fmtUsd(state.kosten.gespartUsd || 0)} gespart`,
    regelText(state.annahme, state.minGewinn),
    `Status: ${state.status}`,
  ] });
  if (state.hinweise?.length) { B.push({ h: 2, text: 'Hinweise' }); B.push({ list: state.hinweise.slice(-20) }); }
  B.push({ h: 2, text: 'Runden' });
  B.push({ table: { head: ['Runde', 'Änderung', `${state.annahme.modus === 'pruefteil' ? 'Zeige-Teil' : 'Training'} richtig`, 'Δ Takte', 'Entscheidung: Δ Takte', 'Zufallsrisiko', 'Holdout', 'KI-Kosten', 'Operator', 'Ergebnis'], rows: statusRows(state) },
    note: 'Δ = Takte mehr richtig als das bis dahin beste Rezept. „Entscheidung“ ist der Vergleich, der über die Annahme entscheidet (Prüf-Teil, bei zu wenigen Werken das ganze Training); „–“ heißt, schon im sichtbaren Teil kein Gewinn. Zufallsrisiko: So oft käme ein solcher Gewinn auch ohne echte Wirkung heraus, mal Zahl der geprüften Kandidaten dieser Runde.' });
  const d = diffRezept(normalize(s0.rezept || START_REZEPT), cur.rezept, kat);
  B.push({ h: 2, text: 'Aktuelles Rezept gegenüber dem Start' });
  B.push({ list: d.length ? d : ['(unverändert)'] });
  const st = cur.train.stufen || {};
  if (Object.keys(st).length) {
    B.push({ h: 3, text: 'Wirkung der Stufen (Training gesamt, aktuelles Rezept)' });
    B.push({ table: { head: ['Stufe', 'danach richtig', 'geändert', 'falsch → richtig', 'richtig → falsch', 'falsch geblieben'], rows: Object.entries(st).map(([n, v]) => [n, v.nenner ? `${v.korrekt}/${v.nenner}` : '–', ...(n === 'erkennung' ? ['–', '–', '–', '–'] : [String(v.geaendert), String(v.repariert), String(v.verschlechtert), String(v.falschGeblieben)])]) } });
  }
  if (state.jeKategorie?.length) {
    B.push({ h: 3, text: `Je Kategorie (${state.annahme.modus === 'pruefteil' ? 'Zeige-Teil' : 'Training'}, aktuelles Rezept)` });
    B.push({ table: { head: ['Kategorie', 'Stücke', 'Taktgenauigkeit'], rows: state.jeKategorie.map((k) => [k.kategorie, String(k.stuecke), `${pct(k.taktGenau)} (${k.korrekt}/${k.nenner})`]) } });
  }
  B.push({ h: 2, text: 'Wie lesen?' });
  B.push({ list: [
    'Entscheidend ist der Holdout: Steigt nur das Training, hat der Operator sich an die Trainingsstücke angepasst (Überanpassung).',
    'Das Zufallsrisiko gilt je Runde. Über viele Runden kann trotzdem einmal ein Glückstreffer durchrutschen; darum entscheidet am Ende der Holdout.',
    'KI-Antworten werden zwischengespeichert; dieselbe Anfrage kostet nur einmal. Die Bestätigungsmessung vor einer Annahme nutzt einen zweiten Satz Antworten, damit eine glückliche Antwort allein nicht reicht. Auch dieser Satz wird gespeichert und von späteren Runden und Läufen wiederverwendet.',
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

/** Fassung von _state.json; 2 = mit Zeige-/Prüf-Teil. */
const STATE_VERSION = 2;

/** Messung eines Teils für den Zustand: Summen und richtige Takte je Werk. */
const teilStand = (ev) => ({ ...slim(ev.summe), werke: jeWerk(ev.bewertungen) });

/** Messung eines Rezepts auf dem Training: gesamt, je Teil und als Vergleichsbasis für die nächste Annahme. */
function stand(zeige, pruef) {
  const z = teilStand(zeige), p = pruef ? teilStand(pruef) : null;
  const { korrekt, nenner, werke } = p || z;
  // basis.messungen: richtige Takte je Werk, eine Messung oder (nach einer Bestätigung) zwei
  return { train: slim(summiere([...zeige.bewertungen, ...(pruef?.bewertungen || [])])), zeige: z, pruef: p, basis: { korrekt, nenner, messungen: [werke] } };
}

/** Trainingsstücke nach dem im Zustand festgehaltenen Schnitt teilen: [Zeige-Teil, Prüf-Teil]. */
function teilen(state, ctxs) {
  const pruef = new Set(state.annahme.pruef);
  return [ctxs.filter((c) => !pruef.has(c.slug)), ctxs.filter((c) => pruef.has(c.slug))];
}

/** KI-Kosten aller Messungen eines Kandidaten. */
const kiUsd = (g) => [g.zeige, g.pruef, g.wdh].reduce((a, ev) => a + (ev?.summe.kostenUsd || 0), 0);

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
  const operatorEffort = opts['operator-effort'] && opts['operator-effort'] !== true ? String(opts['operator-effort']) : null;
  const K = Math.min(SCHWERPUNKTE.length, int(opts.kandidaten, 3, 1, 'kandidaten'));
  if (num(opts.kandidaten, 3) > K) log(`Hinweis: höchstens ${SCHWERPUNKTE.length} Kandidaten je Runde (so viele Schwerpunkte gibt es).`);
  const holdoutModus = opts['holdout-modus'] === 'jede' ? 'jede' : 'ende';

  const mk = (x) => { const c = prepareContext(x.dir, x.piece, { canRender }); c.werk = basisOf(x.piece); return c; };
  const trainCtx = sets.train.map(mk), holdCtx = sets.holdout.map(mk);
  for (const c of [...trainCtx, ...holdCtx]) {
    const ref = await c.refText();
    c.refNenner = bewerte(ref, ref).nenner;
  }
  log(`Hill-Climb: ${trainCtx.length} Trainings-, ${holdCtx.length} Holdout-Stücke (${sets.hinweis}). Operator ${operatorSpec}, ${K} Kandidaten je Runde. Ordner: ${laufDir}`);

  let state;
  if (existsSync(stateFile)) {
    state = JSON.parse(await readFile(stateFile, 'utf8'));
    if (state.version !== STATE_VERSION) throw new Error(`Der Lauf in ${laufDir} stammt von einer älteren Fassung ohne Prüf-Teil und lässt sich nicht fortsetzen – neuen Lauf mit --lauf <name> starten (Erkennungen und KI-Antworten bleiben im Zwischenspeicher).`);
    log(`Lauf wird fortgesetzt (Runde ${state.runde}, bestes Rezept ${state.aktuell.hash}).`);
    const same = JSON.stringify(state.split.train) === JSON.stringify(trainCtx.map((c) => c.slug)) && JSON.stringify(state.split.holdout) === JSON.stringify(holdCtx.map((c) => c.slug));
    if (!same) throw new Error('Die Stückauswahl hat sich seit Beginn des Laufs geändert – neuen Lauf mit --lauf <name> starten, sonst sind die Zahlen nicht vergleichbar.');
    state.status = 'läuft';
    if (state.annahme.modus === 'pruefteil' && state.annahme.werke.pruef < mindestWerke(K, state.annahme.alpha)) log(`Hinweis: Mit ${K} Kandidaten je Runde sind ${state.annahme.werke.pruef} Werke im Prüf-Teil knapp – eine Annahme gelingt nur, wenn wenige davon bis zum Prüf-Teil kommen.`);
  } else {
    const alpha = anteil(opts.alpha, 0.05, 'alpha');
    const noetig = mindestWerke(K, alpha);
    const teile = teileTraining(trainCtx.map((c) => ({ werk: c.werk, kategorie: c.meta.kategorie || '' })), { anteil: anteil(opts['pruef-anteil'], 0.5, 'pruef-anteil'), mindestens: noetig });
    const start = normalize(opts.start ? JSON.parse(await readFile(resolve(String(opts.start)), 'utf8')) : START_REZEPT);
    state = {
      version: STATE_VERSION, lauf, demo: !!deps.demo, erstellt: new Date().toISOString(), operator: operatorSpec, operatorErsatz: ersatzSpec, kandidaten: K,
      split: { train: trainCtx.map((c) => c.slug), holdout: holdCtx.map((c) => c.slug) }, splitHinweis: sets.hinweis,
      runde: 0, historie: [], hinweise: [], kosten: { pipelineUsd: 0, operatorUsd: 0, gesamtUsd: 0 }, status: 'Start wird gemessen',
      start: null, aktuell: null, minGewinn: null,
      annahme: {
        modus: teile ? 'pruefteil' : 'einfach', alpha, mindestWerke: noetig,
        werke: { zeige: teile ? teile.zeige.size : new Set(trainCtx.map((c) => c.werk)).size, pruef: teile ? teile.pruef.size : 0 },
        pruef: teile ? trainCtx.filter((c) => teile.pruef.has(c.werk)).map((c) => c.slug) : [],
      },
    };
    log('\nRunde 0: Start-Rezept messen …');
    const [zeigeCtx, pruefCtx] = teilen(state, trainCtx);
    const outDir = join(laufDir, 'ausgaben', hashOf(start), 'train');
    // Eine angebrochene Start-Messung wäre für den ganzen Lauf ein zu niedriger Ausgangswert: lieber gar nicht anfangen.
    const skipped = env.budget.skipped, errs = env.budget.errors.length;
    const messen = async (ctxs, o) => {
      const ev = await evaluate(start, ctxs, env, o);
      if (abgebrochen(env.budget, skipped)) throw new Error(`Start-Messung unvollständig (${stopGrund(env.budget)}) – der Lauf wurde nicht angelegt. Mit höherem --max-kosten bzw. gültigem KI-Zugang noch einmal starten; bezahlte Antworten (${fmtUsd(env.budget.spentUsd)}) kommen dann aus dem Zwischenspeicher.`);
      return ev;
    };
    const ze = await messen(zeigeCtx, { beispiele: true, ausgabeDir: outDir });
    const pr = pruefCtx.length ? await messen(pruefCtx, { ausgabeDir: outDir }) : null;
    const ho = holdCtx.length ? await messen(holdCtx, { ausgabeDir: join(laufDir, 'ausgaben', hashOf(start), 'holdout') }) : null;
    fehlerMelden(state, env.budget, errs, 'Runde 0', log);
    state.status = 'läuft';
    state.start = { rezept: start, hash: hashOf(start), ...stand(ze, pr), holdout: ho ? { ...teilStand(ho), rezeptHash: hashOf(start) } : null };
    state.aktuell = { ...state.start, runde: 0 };
    state.jeKategorie = ze.jeKategorie;
    state.minGewinn = opts['min-gewinn'] !== undefined ? int(opts['min-gewinn'], 1, 0, 'min-gewinn') : Math.max(1, Math.ceil(0.005 * state.start.basis.nenner));
    state._bew = { zeige: ze.bewertungen, pruef: pr?.bewertungen || [] }; // nur im Speicher
    await writeFile(join(laufDir, 'start-bewertung.json'), JSON.stringify(state._bew, null, 2));
    log(`  Training: ${pct(state.start.train.taktGenau)} (${state.start.train.korrekt}/${state.start.train.nenner} Takte), Holdout: ${ho ? pct(ho.summe.taktGenau) : '–'}`);
    if (!teile) state.hinweise.push(regelText(state.annahme, state.minGewinn));
    log(`  ${teile ? '' : 'ACHTUNG: '}${regelText(state.annahme, state.minGewinn)}`);
  }
  const aktuellFile = join(laufDir, 'aktuell-bewertung.json');
  let curBew = state._bew || JSON.parse(await readFile(existsSync(aktuellFile) ? aktuellFile : join(laufDir, 'start-bewertung.json'), 'utf8'));
  delete state._bew;
  const [zeigeCtx, pruefCtx] = teilen(state, trainCtx);
  const streng = state.annahme.modus === 'pruefteil';
  // Kosten früherer Aufrufe dieses Laufs (das Budget --max-kosten gilt je Aufruf)
  const vorher = { pipeline: state.kosten.pipelineUsd || 0, operator: state.kosten.operatorUsd || 0, hits: state.kosten.cacheHits || 0, gespart: state.kosten.gespartUsd || 0 };
  let operatorJetzt = 0;
  const save = async () => {
    state.kosten.operatorUsd = vorher.operator + operatorJetzt;
    state.kosten.pipelineUsd = vorher.pipeline + Math.max(0, env.budget.spentUsd - operatorJetzt);
    state.kosten.gesamtUsd = state.kosten.operatorUsd + state.kosten.pipelineUsd;
    state.kosten.cacheHits = vorher.hits + env.cacheStats.hits; state.kosten.gespartUsd = vorher.gespart + env.cacheStats.savedUsd;
    await writeFile(stateFile, JSON.stringify(state, null, 2));
    await writeFile(aktuellFile, JSON.stringify(curBew, null, 2));
    await writeFile(join(laufDir, 'bestes-rezept.json'), JSON.stringify(state.aktuell.rezept, null, 2));
    await writeReport(laufDir, state, kat);
  };
  await save();

  if (opts['nur-schaetzen']) {
    state.schaetzung = schaetzung(state.aktuell.rezept, [...curBew.zeige, ...curBew.pruef], env.prices, { operatorSpec, K, runden: num(opts.runden, 8), holdoutModus, holdShare: holdCtx.length / trainCtx.length, wiederholShare: (streng ? pruefCtx.length : zeigeCtx.length) / trainCtx.length });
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
    if (abgebrochen(env.budget, skipped)) {
      state.hinweise.push(`${wann}: Holdout-Messung unvollständig (${stopGrund(env.budget)}) – nicht gewertet, wird beim Fortsetzen nachgeholt.`);
      log(`  Holdout unvollständig (${stopGrund(env.budget)}) – nicht gewertet`);
      return null;
    }
    return { ...teilStand(hev), rezeptHash: hash };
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
    const beispiele = roundRobin(curBew.zeige.map((b) => b.beispiele || []), 30);
    const historieText = state.historie.map((h) => ({ runde: h.runde, kandidat: h.kandidat, aenderung: h.aenderung, ergebnis: h.ergebnisText }));
    const vorschlaege = await Promise.all(Array.from({ length: K }, async (_, k) => {
      const fokus = SCHWERPUNKTE[(runde - 1 + k) % SCHWERPUNKTE.length];
      const prompt = operatorPrompt({ rezept: state.aktuell.rezept, kat, stand: state.aktuell.zeige, jeKategorie: state.jeKategorie, beispiele, historie: historieText, fokus, kostenGrenzeProStueck: num(opts['kosten-je-stueck'], 0.5), runde });
      const req = { system: OPERATOR_SYSTEM, content: [{ type: 'text', text: prompt }], schema: operatorSchema(Object.keys(kat)), maxTokens: 32000, effort: operatorEffort || 'high' };
      try {
        let r;
        if (operatorFactory) r = await operatorFactory({ runde, k, fokus, prompt, rezept: state.aktuell.rezept });
        else {
          if (env.budget.spentUsd >= env.budget.limitUsd) throw budgetStop();
          r = await askOperator(env.getProvider, operatorSpec, ersatzSpec, req, log, { ersatzEffort: operatorEffort || 'medium' });
          const p = await env.getProvider(r.ersatz ? ersatzSpec : operatorSpec);
          const c = r.costUsd ?? ((r.usage?.input || 0) * (priceFor(p.model, env.prices)?.[0] || 0) + (r.usage?.output || 0) * (priceFor(p.model, env.prices)?.[1] || 0)) / 1e6;
          if (!r.gebucht) env.budget.spentUsd += c;
          operatorJetzt += c;
          if (r.ersatz) state.operatorErsatzGenutzt = r.ersatz;
        }
        await writeFile(join(rdir, `operator-${k}.json`), JSON.stringify({ fokus, prompt, antwort: r.data, modell: r.model }, null, 2));
        return { k, fokus, data: r.data, modell: r.model };
      } catch (e) {
        const abbruch = e?.budgetStop ? 'Kostengrenze erreicht' : isAuthError(e) ? `KI-Zugang fehlt: ${String(e.message).slice(0, 160)}` : null;
        return { k, fokus, fehler: e.message || String(e), abbruch };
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
      // Obergrenze: Zeige- und Prüf-Teil, dazu die Bestätigungsmessung auf dem Teil, der entscheidet
      const est = estimateCost(rezept, [...curBew.zeige, ...curBew.pruef], env.prices);
      est.usd += estimateCost(rezept, streng ? curBew.pruef : curBew.zeige, env.prices).usd;
      kandidaten.push({ h: { ...h, aenderung, rezeptHash: hash }, rezept, est });
      await writeFile(join(rdir, `kandidat-${v.k}.rezept.json`), JSON.stringify(rezept, null, 2));
    }
    if (!kandidaten.length) {
      state.runde = runde;
      const abbruch = vorschlaege.find((v) => v.abbruch)?.abbruch;
      if (abbruch || vorschlaege.every((v) => v.fehler)) {
        // Nicht gefragt ist nicht erfolglos: Die Runde zählt nicht fürs Plateau, auch nicht beim Fortsetzen (countTail).
        for (const h of state.historie) if (h.runde === runde && h.ergebnisText === 'Operator-Fehler') h.unvollstaendig = true;
        const grund = abbruch || `Operator nicht erreichbar: ${vorschlaege[0].fehler.slice(0, 160)}`;
        state.hinweise.push(`Runde ${runde}: ${grund} – kein Vorschlag, nicht gewertet.`);
        log(`  kein Vorschlag (${grund}) – Runde nicht gewertet`);
        if (abbruch) { state.status = abbruch; await save(); break; }
      } else { ohneGewinn++; log('  keine gültigen neuen Kandidaten'); }
      await save();
      continue;
    }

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
    const gekappt = () => abgebrochen(env.budget, failedBefore);
    const cur = state.aktuell;
    const gemessen = await Promise.all(kandidaten.map(async (c) => ({ ...c, zeige: await evaluate(c.rezept, zeigeCtx, env, { beispiele: true }) })));
    for (const g of gemessen) {
      g.h.zeige = slim(g.zeige.summe);
      g.h.delta = g.zeige.summe.korrekt - cur.zeige.korrekt;
      g.heil = g.zeige.summe.fehlerhafteLaeufe <= cur.zeige.fehlerhafteLaeufe;
    }
    // Nur was schon im sichtbaren Teil gewinnt, kommt vor den Prüf-Teil: spart Kosten und Versuche.
    const vorne = gemessen.filter((g) => g.heil && g.h.delta > 0);
    if (streng && !gekappt()) {
      await Promise.all(vorne.map(async (g) => {
        g.pruef = await evaluate(g.rezept, pruefCtx, env);
        g.heil = g.pruef.summe.fehlerhafteLaeufe <= cur.pruef.fehlerhafteLaeufe;
      }));
    }
    const alt = cur.basis.messungen;
    const pruefe = (g, i, feld, tests) => {
      const v = vergleiche(alt[i] || alt[0], g.messungen[i]);
      const u = urteil(v, { minGewinn: state.minGewinn, alpha: streng ? state.annahme.alpha : null, tests });
      g.h[feld] = { delta: v.delta, besser: v.besser, schlechter: v.schlechter, risiko: u.risiko };
      if (feld === 'bestaetigung') g.h[feld].neu = !!g.wdh;
      if (!u.ok) g.grund = feld !== 'bestaetigung' ? u.grund : `${g.wdh ? 'mit dem zweiten Satz KI-Antworten nicht bestätigt' : 'gegen die zweite Messung des bisherigen Rezepts nicht belegt'}: ${u.grund}`;
      return u.ok;
    };
    // Erste Hürde. Verglichen wird mit der ersten Messung des bisherigen Rezepts: Beide teilen sich dieselben
    // gespeicherten KI-Antworten, der Unterschied kommt also von der Änderung.
    for (const g of vorne) if (g.heil && !gekappt()) { g.messungen = [jeWerk((g.pruef || g.zeige).bewertungen)]; g.ok = pruefe(g, 0, 'entscheid', vorne.length); }
    // Der beste belegte Kandidat gewinnt. Sind KI-Schritte im Spiel, erst wenn der Gewinn auch mit anderen Antworten
    // besteht: Die erste Messung wurde ja ausgewählt, weil sie gut war, und kann Glück mit den Antworten sein.
    let best = null;
    for (const g of vorne.filter((x) => x.ok).sort((a, b) => b.h.entscheid.delta - a.h.entscheid.delta || kiUsd(a) - kiUsd(b))) {
      const mitKi = llmSchritte(g.rezept).length > 0;
      if (mitKi) {
        log(`  [${g.h.kandidat}] Bestätigung mit einem zweiten Satz KI-Antworten messen …`);
        g.wdh = await evaluate(g.rezept, streng ? pruefCtx : zeigeCtx, env.wiederholung());
        if (gekappt()) break;
        g.heil = g.wdh.summe.fehlerhafteLaeufe <= (streng ? cur.pruef : cur.zeige).fehlerhafteLaeufe;
        if (!g.heil) continue;
      }
      if (mitKi || alt.length > 1) {
        g.messungen.push(g.wdh ? jeWerk(g.wdh.bewertungen) : g.messungen[0]);
        if (!pruefe(g, 1, 'bestaetigung', 1)) continue;
      }
      best = g;
      break;
    }
    const budgetCut = gekappt();
    fehlerMelden(state, env.budget, errBefore, `Runde ${runde}`, log);
    const accept = !!best && !budgetCut;
    for (const g of gemessen) {
      await writeFile(join(rdir, `kandidat-${g.h.kandidat}.bewertung.json`), JSON.stringify({ zeige: g.zeige.bewertungen, pruef: g.pruef?.bewertungen || null, wiederholung: g.wdh?.bewertungen || null }, null, 2));
      const ang = accept && g === best;
      g.h.angenommen = ang;
      g.h.kiUsd = kiUsd(g);
      g.h.grund = ang ? 'angenommen' : budgetCut ? `unvollständig (${stopGrund(env.budget)})` : !g.heil ? 'mehr Pipeline-Fehler' : g.grund || (g.h.delta > 0 ? 'schlechter als der beste Kandidat' : 'kein Gewinn');
      if (budgetCut) g.h.unvollstaendig = true;
      // Das liest der Operator: Zahlen nur aus dem sichtbaren Teil, vom Prüf-Teil nur das Urteil
      const verdeckt = streng && !budgetCut && g.heil && g.grund ? 'auf den verdeckten Prüfstücken nicht belegt' : g.h.grund;
      g.h.ergebnisText = `${plus(g.h.delta)} Takte, KI ${fmtUsd(g.zeige.summe.kostenUsd)} → ${ang ? 'angenommen' : `verworfen (${verdeckt})`}`;
      state.historie.push(g.h);
      const e = g.h.entscheid, w = g.h.bestaetigung;
      log(`  [${g.h.kandidat}] ${g.h.aenderung}: ${plus(g.h.delta)} Takte${streng ? ' im Zeige-Teil' : ''}${streng && e ? `, ${plus(e.delta)} im Prüf-Teil (Zufallsrisiko ${fmtRisiko(e.risiko)})` : ''}${w ? `, ${zweitName(w)} ${plus(w.delta)}${streng ? ` (${fmtRisiko(w.risiko)})` : ''}` : ''}, KI ${fmtUsd(g.h.kiUsd)} → ${ang ? 'angenommen' : `verworfen (${g.h.grund})`}`);
    }
    if (accept) {
      ohneGewinn = 0;
      let ho = null;
      if (holdCtx.length && holdoutModus === 'jede') {
        ho = await measureHoldout(best.rezept, best.h.rezeptHash, `Runde ${runde}`);
        if (ho) {
          best.h.holdout = ho;
          const d0 = ho.korrekt - (state.aktuell.holdout?.korrekt ?? ho.korrekt);
          if (d0 < 0) state.hinweise.push(`Runde ${runde}: Training ${plus(best.h.entscheid.delta)}, aber Holdout ${d0} Takte – mögliche Überanpassung (${best.h.aenderung}).`);
          log(`  Holdout: ${pct(ho.taktGenau)} (${ho.korrekt}/${ho.nenner})`);
        }
      }
      const neu = stand(best.zeige, best.pruef);
      // Bei zwei Messungen steht im Bericht das Mittel; die erste allein wäre durch die Auswahl geschönt.
      const summen = best.messungen.map((m) => Object.values(m).reduce((a, b) => a + b, 0));
      neu.basis = { ...neu.basis, korrekt: summen.reduce((a, b) => a + b, 0) / summen.length, messungen: best.messungen };
      state.aktuell = { rezept: best.rezept, hash: best.h.rezeptHash, ...neu, holdout: ho || state.aktuell.holdout, runde };
      state.jeKategorie = best.zeige.jeKategorie;
      curBew = { zeige: best.zeige.bewertungen, pruef: best.pruef?.bewertungen || [] };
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
    if (ho) {
      state.aktuell.holdout = ho;
      const v = vergleiche(state.start.holdout.werke, ho.werke);
      if (v.delta <= 0) state.hinweise.push(`Abschluss: Auf dem Holdout ist das neue Rezept nicht besser als der Start (${plus(v.delta)} Takte) – die Gewinne aus dem Training verallgemeinern nicht.`);
    }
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

/** Sind seit `vorher` (= budget.skipped davor) KI-Antworten ausgefallen, weil Geld oder Zugang fehlt? Ein 401 zählt selbst nicht als ausgelassen, stoppt aber alles. */
const abgebrochen = (budget, vorher) => budget.stopped || budget.skipped > vorher;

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
