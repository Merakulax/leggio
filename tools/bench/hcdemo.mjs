/**
 * Leggio-Hill-Climb – Demo ohne Audiveris, ohne homr und ohne KI-Kosten.
 *
 *   npm run hillclimb -- --demo [--runden 4] [--kandidaten 3]
 *
 * Prüft das Zusammenspiel der ganzen Schleife mit echten Bausteinen: echte PDFs (Menuett, Rondo und
 * Wiegenlied aus samples/), echtes Rendering, echte Pixel-/Regelprüfung, echter Konsens/Auto-Fix/
 * Takt-Ersatz, echter KI-Zwischenspeicher, Budget, Prüf-Teil und Bericht.
 * Damit genug „Werke“ für den Prüf-Teil da sind, liegt jedes der drei Stücke mehrfach im Demo-Korpus,
 * jede Kopie mit eigenen simulierten Fehlern.
 * Simuliert sind nur die Eingänge, die im Container fehlen:
 *   - „Audiveris“ und „homr“ = Referenz mit eingebauten Fehlern (je Stück fest, verschieden je Engine)
 *   - die Pipeline-KI (Korrektur, Schiedsrichter, Validator, Vorabscan) kennt die Referenz und liegt
 *     je nach Modell/Effort/Kontext mit fester Wahrscheinlichkeit richtig; wird dieselbe Anfrage
 *     noch einmal gestellt (Bestätigungsmessung), würfelt sie neu
 *   - der Operator schlägt Änderungen aus einer festen Liste vor
 * Kosten werden aus geschätzten Token und Listenpreisen simuliert – bezahlt wird nichts.
 * Die Zahlen sagen nichts über Audiveris oder Claude; sie zeigen nur, dass die Mechanik stimmt.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseXML } from '../../src/score/musicxml.js';
import { serializeXML } from '../../src/omr/edit.js';
import { extractNotes } from '../../src/omr/notes.js';
import { mutate } from '../pruefstand.mjs';
import { collectPieces, shiftRandomPitch } from '../benchmark.mjs';
import { loadSwitches } from './audiveris-run.mjs';
import { readingFromMeasure, readingToText } from './takt.mjs';
import { KORREKTUR_SCHEMA } from './korrektur.mjs';
import { ARBITER_SCHEMA } from './detectors.mjs';
import { requestKey } from './llmcache.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const hash32 = (s) => createHash('sha256').update(String(s)).digest().readUInt32LE(0);

/** Zufallsgenerator mit festem Startwert (mulberry32): gleicher Seed → gleiche Fehler. */
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// ---------------------------------------------------------------------------------------------
// Demo-Korpus

const DEMO_STUECKE = ['demo-minuet', 'demo-rondo', 'demo-wiegenlied'];

/** Demo-Stücke anlegen: jedes Beispielstück `kopien`-mal im Training und einmal im Holdout, jede Kopie zählt als eigenes Werk. */
export async function prepareDemoKorpus(dir, { kopien = 3 } = {}) {
  for (const [split, n] of [['train', kopien], ['holdout', 1]]) {
    const ziel = join(dir, split, 'stuecke');
    await mkdir(ziel, { recursive: true });
    for (const name of DEMO_STUECKE) for (let i = 1; i <= n; i++) {
      const slug = `${name}-${split}-${i}`;
      for (const ext of ['pdf', 'musicxml']) await copyFile(join(ROOT, 'samples', `${name}.${ext}`), join(ziel, `${slug}.${ext}`));
      await writeFile(join(ziel, `${slug}.json`), JSON.stringify({ stil: 'engraved', merkmale: [], notiz: 'Hill-Climb-Demo', kategorie: 'Druck (Demo)', werk: slug, split }, null, 2));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Simulierte Erkennungen

const RHYTHM = ['doppelt', 'halb', 'noteWeg', 'punktDazu'];

/** Referenz → „Erkennung“ mit festen Fehlern. extra = zusätzlicher Rhythmusfehler (z. B. fehlender Vorschlag ohne smallHeads). */
function inject(refText, seed, { rhythm, pitch, extra = 0 }) {
  const root = parseXML(refText);
  const rand = makeRng(seed);
  const hit = new Set();
  for (let k = 0; k < rhythm; k++) { const mi = mutate(root, rand, RHYTHM[k % RHYTHM.length], hit); if (mi !== null) hit.add(mi); }
  for (let k = 0; k < pitch; k++) { const mi = shiftRandomPitch(root, rand, hit); if (mi !== null) hit.add(mi); }
  const base = new Set(hit);
  const rand2 = makeRng(seed + 99);
  for (let k = 0; k < extra; k++) { const mi = mutate(root, rand2, 'noteWeg', hit); if (mi !== null) hit.add(mi); }
  return { text: serializeXML(root), fehler: base, alle: hit };
}

export function demoRecognizer(state) {
  return async (ctx, { kind, switches }) => {
    const ref = await ctx.refText();
    const M = extractNotes(ref).measures.length;
    const n = (f) => Math.max(1, Math.round(f * M));
    if (kind === 'homr') {
      const r = inject(ref, hash32(`${ctx.slug}:homr`), { rhythm: n(0.03), pitch: n(0.05) });
      state.homrFehler.set(ctx.slug, r.alle);
      return r.text;
    }
    // Audiveris: ohne smallHeads fehlt zusätzlich eine kleine Note (simuliert den Vorschlags-Fall)
    const r = inject(ref, hash32(`${ctx.slug}:aud`), { rhythm: n(0.06), pitch: n(0.06), extra: switches?.smallHeads ? 0 : 1 });
    state.audFehler.set(ctx.slug, r.alle);
    return r.text;
  };
}

// ---------------------------------------------------------------------------------------------
// Simulierte Pipeline-KI (kennt die Referenz; Trefferquote je Modell/Effort/Kontext fest)

const TREFFER = { 'claude-haiku-5-5': 0.55, 'claude-sonnet-5-6': 0.8, 'claude-opus-5-6': 0.9 };
const EFFORT = { low: -0.1, medium: 0, high: 0.05 };
const textOf = (content) => (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

/** Ref-Takt-Index zu einer Taktnummer (erster Treffer). */
function indexOfNumber(ref, number) {
  const ms = extractNotes(ref).measures;
  const i = ms.findIndex((m) => String(m.number) === String(number));
  return i >= 0 ? i : null;
}

function wrongReading(ref, mi) {
  const r = readingFromMeasure(ref, mi);
  for (const s of r.staves) for (const v of s.voices) for (const n of v) {
    if (n.pitch && n.pitch !== 'rest' && !n.grace) {
      const m = /^([A-G])(#|b|##|bb)?(-?\d)$/.exec(n.pitch);
      if (m) { const o = 'CDEFGAB'; const i = o.indexOf(m[1]); n.pitch = `${o[(i + 1) % 7]}${m[2] || ''}${i === 6 ? Number(m[3]) + 1 : m[3]}`; return r; }
    }
  }
  return r;
}

const after = (text, marker, ends) => {
  const i = text.indexOf(marker);
  if (i < 0) return null;
  let s = text.slice(i + marker.length);
  let cut = s.length;
  for (const e of ends) { const j = s.indexOf(e); if (j >= 0 && j < cut) cut = j; }
  return s.slice(0, cut).trim();
};

/** Provider-Fabrik für die Demo (wird von makeEnv mit Zwischenspeicher und Budget umhüllt). */
export function demoProviderFactory(state, refs) {
  const gestellt = new Map();
  return async (spec) => ({
    provider: 'demo', model: spec,
    async ask(req) {
      // Kommt dieselbe Anfrage noch einmal an (am Zwischenspeicher vorbei), fällt die Antwort neu aus.
      const key = requestKey(spec, req), mal = gestellt.get(key) || 0;
      gestellt.set(key, mal + 1);
      const u01 = (s) => hash32(mal ? `${s}:mal${mal}` : s) / 2 ** 32;
      const slug = req.meta?.slug;
      const ref = slug ? await refs(slug) : null;
      const text = textOf(req.content);
      const tok = (i, o) => ({ input: i, output: o });
      // Vorabscan: sieht kleine Köpfe
      if (req.schema?.properties?.features) {
        const features = Object.fromEntries(Object.keys(req.schema.properties.features.properties).map((k) => [k, { present: k === 'small_noteheads', confidence: k === 'small_noteheads' ? 'high' : 'low', evidence: k === 'small_noteheads' ? 'Demo' : '' }]));
        return { data: { features, notes: '' }, usage: tok(6000, 600), costUsd: null, model: spec };
      }
      // Schiedsrichter
      if (req.schema === ARBITER_SCHEMA || req.schema?.properties?.verdict) {
        const a = after(text, 'Reading A: ', ['\nReading B: ']), b = after(text, 'Reading B: ', ['\n\nCompare']);
        const richtig = new Set(ref ? extractNotes(ref).measures.map((_, i) => readingToText(readingFromMeasure(ref, i))) : []);
        const p = (TREFFER[spec] ?? 0.7) + (EFFORT[req.effort] ?? 0);
        const ok = u01(`arb:${spec}:${req.effort}:${a}:${b}`) < p;
        const aR = richtig.has(a), bR = richtig.has(b);
        let verdict = aR && bR ? 'both_right' : aR ? 'A' : bR ? 'B' : 'both_wrong';
        if (!ok) verdict = verdict === 'A' ? 'B' : verdict === 'B' ? 'A' : 'unclear';
        return { data: { verdict, audiveris_wrong: !aR, reason: 'Demo' }, usage: tok(1600, 400), costUsd: null, model: spec };
      }
      // Takt-Korrektur
      if (req.schema === KORREKTUR_SCHEMA || req.schema?.properties?.reading) {
        const num = /measure (\S+)\) of a piano score/.exec(text)?.[1];
        const mi = ref && num ? indexOfNumber(ref, num) : null;
        if (mi === null) return { data: { unchanged: true, confidence: 'low', reading: { staves: [] }, note: 'Demo: Takt nicht gefunden' }, usage: tok(3200, 300), costUsd: null, model: spec };
        const soll = readingFromMeasure(ref, mi);
        const current = after(text, 'Current machine transcription of this measure (may contain errors):\n', ['\n\nA second', '\n\nAutomatic checks', '\n\nPrevious measure', '\n\nNext measure', '\nTask: ']);
        const schonRichtig = current === readingToText(soll);
        let p = (TREFFER[spec] ?? 0.7) + (EFFORT[req.effort] ?? 0);
        if (text.includes('A second, independent OMR engine')) p += 0.05;
        if (text.includes('Image 2 shows the same measure')) p += 0.05;
        if (/Additional instructions/.test(text)) p += 0.02;
        const u = u01(`kor:${spec}:${req.effort}:${slug}:${mi}:${p.toFixed(3)}`);
        const tokens = tok(3200, req.effort === 'high' ? 5000 : req.effort === 'low' ? 1400 : 2600);
        if (schonRichtig) {
          if (u < 0.85 + (p - 0.7) / 2) return { data: { unchanged: true, confidence: 'high', reading: soll, note: 'Demo: passt' }, usage: tokens, costUsd: null, model: spec };
          return { data: { unchanged: false, confidence: 'low', reading: wrongReading(ref, mi), note: 'Demo: verlesen' }, usage: tokens, costUsd: null, model: spec };
        }
        if (u < p) return { data: { unchanged: false, confidence: u < p * 0.7 ? 'high' : 'medium', reading: soll, note: 'Demo: korrigiert' }, usage: tokens, costUsd: null, model: spec };
        if (u < p + 0.1) return { data: { unchanged: true, confidence: 'medium', reading: soll, note: 'Demo: Fehler übersehen' }, usage: tokens, costUsd: null, model: spec };
        return { data: { unchanged: false, confidence: u > 0.9 ? 'low' : 'medium', reading: wrongReading(ref, mi), note: 'Demo: verlesen' }, usage: tokens, costUsd: null, model: spec };
      }
      // Validator (KI-Prüfung): meldet eingebaute Audiveris-Fehler mit Modell-Trefferquote, dazu selten Fehlalarm
      const nums = [...new Set([...text.matchAll(/T\. (\S+?)(?=[ |:])/g)].map((m) => m[1]))];
      const issues = [];
      const fehler = state.audFehler.get(slug) || new Set();
      const p = (TREFFER[spec] ?? 0.7) - 0.1;
      for (const nr of nums) {
        const mi = ref ? indexOfNumber(ref, nr) : null;
        if (mi === null) continue;
        const u = u01(`val:${spec}:${slug}:${mi}`);
        if ((fehler.has(mi) && u < p) || (!fehler.has(mi) && u < 0.03)) issues.push({ measure: String(nr), staff: 1, kind: 'pitch', severity: 'high', position: -1, found: '', expected: '', description: 'Demo' });
      }
      return { data: { overall: issues.length ? 'minor' : 'ok', summary: 'Demo', issues }, usage: tok(2600, 900), costUsd: null, model: spec };
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Simulierter Operator: feste Liste plausibler Vorschläge (einer absichtlich ungültig)

export const DEMO_VORSCHLAEGE = [
  { hypothese: 'Takte mit falscher Taktlänge, die homr richtig liest: zweite Lesart übernehmen.', aenderungen: [{ pfad: 'konsens.modus', wert: '"regel"' }] },
  { hypothese: 'Köpfe eine Stufe daneben: Pixel-Auto-Fix der Tonhöhe.', aenderungen: [{ pfad: 'autofix.pixelTonhoehe', wert: 'true' }] },
  { hypothese: 'Verdächtige Takte von der KI im Bild neu lesen lassen.', aenderungen: [{ pfad: 'korrektur.an', wert: 'true' }] },
  { hypothese: 'Kleine Noten fehlen: Vorschlags-Schalter einschalten.', aenderungen: [{ pfad: 'erkennung.schalter', wert: '"alle"' }] },
  { hypothese: 'Mutig: bei jedem Widerspruch homrs Lesart nehmen.', aenderungen: [{ pfad: 'konsens.modus', wert: '"zweite-immer"' }] },
  { hypothese: 'Verbleibende Widersprüche vom Schiedsrichter entscheiden lassen.', aenderungen: [{ pfad: 'schiedsrichter.an', wert: 'true' }] },
  { hypothese: 'Günstigeres Modell für die Takt-Korrektur.', aenderungen: [{ pfad: 'korrektur.modell', wert: '"claude-sonnet-5-6"' }] },
  { hypothese: 'Unsichere Lesarten verwerfen.', aenderungen: [{ pfad: 'korrektur.nurSicher', wert: 'true' }] },
  { hypothese: 'Testfall: ungültiger Pfad (muss abgelehnt werden).', aenderungen: [{ pfad: 'korrektur.gibtEsNicht', wert: '1' }] },
  { hypothese: 'Noch billiger: Haiku für die Korrektur.', aenderungen: [{ pfad: 'korrektur.modell', wert: '"claude-haiku-5-5"' }] },
  { hypothese: 'Zweites Bild mit eingeblendeter Erkennung mitschicken.', aenderungen: [{ pfad: 'korrektur.kontext.overlay', wert: 'true' }] },
  { hypothese: 'Konsens zusätzlich nach Pixel-Befunden.', aenderungen: [{ pfad: 'konsens.modus', wert: '"regel+pixel"' }] },
];

export function demoOperator() {
  const benutzt = new Set();
  return async ({ runde, k, rezept }) => {
    const get = (o, p) => p.split('.').reduce((x, key) => (x && typeof x === 'object' ? x[key] : undefined), o);
    for (let i = 0; i < DEMO_VORSCHLAEGE.length; i++) {
      const idx = (i + (runde - 1) * 2 + k) % DEMO_VORSCHLAEGE.length;
      const v = DEMO_VORSCHLAEGE[idx];
      const key = `${runde}:${idx}`;
      if (benutzt.has(idx) && !v.aenderungen.some((a) => a.pfad.includes('gibtEsNicht'))) continue;
      const wirkt = v.aenderungen.some((a) => { try { return JSON.stringify(get(rezept, a.pfad)) !== JSON.stringify(JSON.parse(a.wert)); } catch { return true; } });
      if (!wirkt || benutzt.has(key)) continue;
      benutzt.add(idx); benutzt.add(key);
      return { data: { ...v, erwartung: 'Demo', risiko: 'Demo' }, model: 'demo-operator', costUsd: 0 };
    }
    return { data: { hypothese: 'nichts mehr', aenderungen: [], erwartung: '', risiko: '' }, model: 'demo-operator', costUsd: 0 };
  };
}

// ---------------------------------------------------------------------------------------------

/**
 * @param {object} opts  Optionen wie runHillclimb (Standard: 4 Runden, 3 Kandidaten, --ja)
 * @param {{log?:Function, dir?:string, frisch?:boolean, kopien?:number, operatorFactory?:Function}} [o]  frisch=false setzt einen vorhandenen Demo-Lauf fort (Tests)
 */
export async function runDemo(opts = {}, { log = (s) => console.log(s), dir = join(ROOT, '.leggio', 'hillclimb-demo'), frisch = true, kopien = 3, operatorFactory = null } = {}) {
  const { runHillclimb } = await import('../hillclimb.mjs');
  if (frisch) await rm(dir, { recursive: true, force: true });
  log(`Hill-Climb-Demo in ${dir} (simulierte Erkennungen, KI und Operator; es wird nichts bezahlt)`);
  if (frisch || !existsSync(join(dir, 'train'))) await prepareDemoKorpus(dir, { kopien });
  const laden = async (teil) => (await collectPieces(join(dir, teil))).filter((p) => p.ref && p.pdf).map((piece) => ({ dir: join(dir, teil), piece }));
  const train = await laden('train'), holdout = await laden('holdout');
  const refFiles = new Map([...train, ...holdout].map((x) => [x.piece.slug, x.piece.ref]));
  const refCache = new Map();
  const refs = async (slug) => { if (!refCache.has(slug)) refCache.set(slug, readFile(refFiles.get(slug), 'utf8')); return refCache.get(slug); };
  const state = { audFehler: new Map(), homrFehler: new Map() };
  const withMeta = (req, ctx) => ({ ...req, meta: { slug: ctx.slug } });
  const res = await runHillclimb({
    runden: 4, kandidaten: 3, geduld: 2, ja: true, 'max-kosten': 50, ...opts, demo: undefined,
  }, {
    log, demo: true,
    sets: { train, holdout, trainDir: join(dir, 'train'), holdDir: join(dir, 'holdout'), hinweis: 'Demo: Kopien derselben drei Stücke mit eigenen simulierten Fehlern' },
    laufDir: join(dir, 'lauf'), cacheDir: join(dir, '_ki-cache'),
    config: {}, sw: await loadSwitches(), homr: null, audiverisExe: null,
    recognize: demoRecognizer(state),
    providerFactory: demoProviderFactory(state, refs),
    ask: (real) => (spec, req, ctx) => real(spec, withMeta(req, ctx), ctx),
    provider: (real) => (spec, ctx, kosten) => { const p = real(spec, ctx, kosten); return { ...p, ask: (req) => p.ask(withMeta(req, ctx)) }; },
    operatorFactory: operatorFactory || demoOperator(),
  });
  if (!existsSync(join(res.laufDir, 'bericht.html'))) throw new Error('Demo: Bericht fehlt');
  return res;
}
