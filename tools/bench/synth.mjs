#!/usr/bin/env node
/**
 * Leggio-Benchmark – synthetischer Testkorpus: geprüfte Referenz-MusicXML → PDF-Seiten, die wie
 * gedruckte Noten aussehen („Druck“) oder wie ein Scan davon („Scan“), abgelegt im Stück-Format des
 * Benchmarks (stuecke/<slug>.pdf + .musicxml + .json). So lässt sich die Einlese-Kette an viel mehr
 * Stücken mit exakter Wahrheit messen (und daran verbessern) als nur an den echten Drucken.
 *
 *   node tools/bench/synth.mjs <musicxml-Dateien oder Ordner> [Optionen]
 *
 * Optionen:
 *   --ziel <ordner>        Standard .leggio/benchmark/stuecke
 *   --stil druck|scan|beide  Standard beide
 *   --seed 1               Grundwert für Zufall (Schrift, Notengröße, Scan-Fehler); gleiches Seed = gleiche Bytes
 *   --max N                höchstens N Eingabedateien
 *   --suffix synth         Name: <name>-<suffix>-druck.pdf / -scan.pdf
 *   --toleranz 0           erlaubte Abweichung der Einsätze in Vierteln (0 = exakt)
 *   --locker a,b           diese Prüfungen nur melden statt das Stück zu verwerfen
 *                          (noten, notenwerte, takte, vorschlaege, fingersatz, verzierungen,
 *                          wiederholungen, lesbarkeit, systeme)
 *   --winkel 0.03,0.1      Drehung der Scan-Seiten in Grad (mehr verträgt die Systemerkennung nicht,
 *                          siehe SCAN_WINKEL)
 *   --bilder <ordner>      zusätzlich jedes Seitenbild als PNG/JPEG ablegen (zum Ansehen)
 *   --neu                  vorhandene Ausgaben überschreiben (sonst übersprungen)
 *
 * Je Eingabe <name>.musicxml|.xml|.mxl entstehen in --ziel:
 *   <name>-<suffix>-druck.pdf | -scan.pdf   A4-Seiten, je ein Bild (300 dpi) pro Seite
 *   <name>-<suffix>-<stil>.musicxml         Wahrheit: die Referenz, Zeilen-/Seitenumbrüche wie gedruckt
 *   <name>-<suffix>-<stil>.json             {"kategorie":"Synthetisch (Druck)", "stil":"engraved", "herkunft", "generator", "seed"}
 * („quelle“ und „seiten“ werden bewusst nicht benutzt: die bedeuten in collectPieces „Seiten aus einer
 * Sammel-PDF schneiden“.) Ein Gesamtbericht steht in <ziel>/../synth-bericht.json.
 *
 * Satz: Verovio (npm-Paket „verovio“, LGPL-3.0-only, optionale Abhängigkeit in package.json – „npm install“
 * reicht) liest die MusicXML und setzt A4-Seiten mit automatischen Zeilen- und
 * Seitenumbrüchen. Die SVG-Seiten rastert @napi-rs/canvas mit 300 dpi, pdf-lib legt sie in eine PDF.
 *
 * Ehrlichkeit der Wahrheit (das Wichtigste): Verovios MusicXML-Import kann Inhalt verlieren oder
 * verändern (Stimmen, Vorschläge, Triolen, Haltebögen, Wiederholungen, Verzierungen, Vorzeichen). Darum
 * wird jedes Stück gegen das geprüft, was Verovio tatsächlich setzt:
 *   - Anschläge (Tonhöhe + Einsatz im Takt, wie src/score/compare.js) aus Verovios eigener Zeitleiste
 *     (Timemap, Wiederholungen nicht ausgeschrieben). Vorschläge nehmen in Verovios Wiedergabe den
 *     Hauptnoten Zeit weg; für die Prüfung werden sie darum aus Verovios eigener MEI entfernt und diese
 *     MEI neu geladen.
 *   - Notenwerte (wie tools/bench/metrics.mjs), Vorschlagsnoten (Tonhöhen je Takt), Fingersätze,
 *     Verzierungen (Triller, Mordent, Doppelschlag), Wiederholungszeichen und Volten, Taktzahl.
 *   - Lesbarkeit: Ergibt sich die Tonhöhe jeder Note aus dem, was gedruckt ist (Vorzeichnung,
 *     Versetzungszeichen im Takt, Oktavierungslinien)? Fehlt in der Referenz ein nötiges <accidental>,
 *     setzt Verovio keins – die Wahrheit wäre dann nicht vom Bild ablesbar.
 * Nur Stücke, die alles bestehen, werden geschrieben; sonst steht im Bericht, warum nicht.
 * Danach muss die Systemerkennung des Benchmarks (tools/bench/render.mjs → analysis.systems) auf jeder
 * Seite genau so viele Systeme finden, wie Verovio gesetzt hat.
 *
 * Scan-Stil (deterministisch aus dem Seed, eigener Zufallsgenerator): leichte Drehung und
 * Verschiebung, Druckfarbe etwas fetter oder magerer, Unschärfe, graues Papier mit ungleichmäßiger
 * Helligkeit und Schatten am Rand, Rauschen und Staub, JPEG (Qualität 55–85). Die Drehung bleibt
 * klein (0,03–0,1°), weil die Systemerkennung nicht entzerrt (siehe SCAN_WINKEL). Findet sie trotzdem
 * nicht alle Systeme, wird die Seite milder wiederholt (Drehung und Unschärfe halbiert).
 *
 * Referenzen aus dem Prüfstand gehören AICoevolution (ohne Lizenz): erzeugte Dateien nur lokal nutzen,
 * nicht ins Repository legen (.leggio/ ist in .gitignore).
 */

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from '../pruefstand.mjs';
import { parseXML, parseMusicXML, extractMxl } from '../../src/score/musicxml.js';
import { compareScores } from '../../src/score/compare.js';
import { extractNotes } from '../../src/omr/notes.js';
import { serializeXML } from '../../src/omr/edit.js';
import { toGray, analyzePage } from '../../src/omr/staffdetect.js';
import { ornamentsByMeasure } from './metrics.mjs';
import { ANALYSIS_WIDTH, renderPdf, renderAvailable } from './render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// A4 bei 300 dpi; Verovio rechnet in 1/10 mm (2100 × 2970 = A4)
export const PAGE_PX = { width: 2480, height: 3508 };
const PAGE_PT = { width: 595.28, height: 841.89 };
const PAGE_UNITS = { width: 2100, height: 2970 };
const FONTS = ['Leipzig', 'Bravura', 'Leland'];
export const CHECKS = ['takte', 'noten', 'notenwerte', 'vorschlaege', 'fingersatz', 'verzierungen', 'wiederholungen', 'lesbarkeit', 'systeme'];
const CHECK_TEXT = {
  takte: 'Taktzahl', noten: 'Anschläge (Tonhöhe + Einsatz)', notenwerte: 'Notenwerte', vorschlaege: 'Vorschlagsnoten',
  fingersatz: 'Fingersatz', verzierungen: 'Verzierungen', wiederholungen: 'Wiederholungen/Volten',
  lesbarkeit: 'Tonhöhe aus dem Druck ablesbar (Vorzeichen, Oktavierung)', systeme: 'Systemerkennung',
};

// ---------------------------------------------------------------------------------------------
// Pakete

let libs = null;
/** Verovio, Canvas und pdf-lib laden; ohne die Pakete eine klare Meldung. */
export async function loadSynthLibs() {
  if (libs) return libs;
  const req = createRequire(join(ROOT, 'package.json'));
  let vWasm, vEsm, canvas, pdfLib;
  try {
    vWasm = await import(pathToFileURL(req.resolve('verovio/wasm')).href);
    vEsm = await import(pathToFileURL(req.resolve('verovio/esm')).href);
  } catch (e) {
    throw new Error(`Paket verovio fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen (verovio ist eine optionale Abhängigkeit).`);
  }
  try { canvas = req('@napi-rs/canvas'); } catch (e) {
    throw new Error(`Paket @napi-rs/canvas fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen.`);
  }
  try { pdfLib = req('pdf-lib'); } catch (e) {
    throw new Error(`Paket pdf-lib fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen.`);
  }
  const module = await vWasm.default();
  // Meldungen nicht auf die Konsole, sondern in den Puffer (landen im Bericht)
  vEsm.enableLogToBuffer(1, module);
  vEsm.enableLog(vEsm.LOG_WARNING, module);
  const tk = new vEsm.VerovioToolkit(module);
  libs = { tk, version: tk.getVersion(), canvas, pdfLib, fonts: new Set() };
  return libs;
}

/** Sind Verovio, Canvas und pdf-lib installiert? (für Tests: sonst überspringen) */
export async function synthAvailable() {
  try { await loadSynthLibs(); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------------------------
// Zufall (deterministisch)

/** 32-Bit-Hash (FNV-1a) eines Textes, für abgeleitete Seeds. */
export function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** Kleiner Zufallsgenerator (mulberry32): gleiche Saat, gleiche Folge. */
export function makeRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  next.int = (lo, hi) => lo + Math.floor((hi - lo + 1) * next());
  next.sign = () => (next() < 0.5 ? -1 : 1);
  return next;
}

// ---------------------------------------------------------------------------------------------
// Kleine Helfer

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const STEP = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const ACCID = { s: 1, f: -1, n: 0, ss: 2, x: 2, ff: -2, xs: 3, sx: 3, ts: 3, tf: -3, nf: -1, ns: 1 };
const frac = (f) => (Array.isArray(f) ? f[0] / f[1] : Number(f));
const nameOfMidi = (m) => `${['c', 'cis', 'd', 'es', 'e', 'f', 'fis', 'g', 'gis', 'a', 'b', 'h'][((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
const beatText = (b) => String(Math.round((b + 1) * 1000) / 1000).replace('.', ',');

function textDeep(n) {
  let s = n.text || '';
  for (const c of n.children) s += textDeep(c);
  return s;
}

/** Multimenge als Map Wert → Anzahl. */
function counts(list) {
  const m = new Map();
  for (const x of list) m.set(x, (m.get(x) || 0) + 1);
  return m;
}

/** Unterschied zweier Multimengen: was in a fehlt b gegenüber und umgekehrt. */
function multisetDiff(a = [], b = []) {
  const ca = counts(a), cb = counts(b);
  const onlyA = [], onlyB = [];
  for (const [k, n] of ca) for (let i = 0; i < n - (cb.get(k) || 0); i++) onlyA.push(k);
  for (const [k, n] of cb) for (let i = 0; i < n - (ca.get(k) || 0); i++) onlyB.push(k);
  return { onlyA, onlyB };
}

/**
 * Anschläge zweier Takte paaren (je Tonhöhe, Einsätze sortiert, Fenster ±tol – wie compare.js).
 * @returns {{missing:Array<{midi,beat}>, extra:Array<{midi,beat}>}}
 */
function matchOnsets(ref, cand, tol) {
  const byPitch = (list) => {
    const m = new Map();
    for (const n of list) { if (!m.has(n.midi)) m.set(n.midi, []); m.get(n.midi).push(n.beat); }
    for (const v of m.values()) v.sort((x, y) => x - y);
    return m;
  };
  const A = byPitch(ref), B = byPitch(cand);
  const missing = [], extra = [];
  const eps = tol + 1e-6;
  for (const midi of new Set([...A.keys(), ...B.keys()])) {
    const xs = A.get(midi) || [], ys = B.get(midi) || [];
    const used = new Uint8Array(ys.length);
    let j = 0;
    for (const x of xs) {
      while (j < ys.length && (used[j] || ys[j] < x - eps)) j++;
      if (j < ys.length && ys[j] <= x + eps) { used[j] = 1; j++; } else missing.push({ midi, beat: x });
    }
    ys.forEach((y, k) => { if (!used[k]) extra.push({ midi, beat: y }); });
  }
  return { missing, extra };
}

// ---------------------------------------------------------------------------------------------
// Verovios MEI lesen: was wird gesetzt?

function parseKeySig(sig, keyAccids = []) {
  if (keyAccids.length) {
    const out = {};
    for (const ka of keyAccids) {
      const v = ACCID[ka.attrs.accid];
      if (ka.attrs.pname && v !== undefined) out[ka.attrs.pname] = v;
    }
    return out;
  }
  const m = /^(\d+)([sf])?$/.exec(String(sig ?? '0').trim());
  if (!m) return null;
  const out = {};
  const order = m[2] === 'f' ? 'beadgcf' : 'fcgdaeb';
  for (let i = 0; i < Math.min(7, Number(m[1])); i++) out[order[i]] = m[2] === 'f' ? -1 : 1;
  return out;
}

/** Vorzeichnung eines scoreDef/staffDef (Attribut key.sig oder Kind <keySig>); undefined = keine Angabe. */
function keyOfDef(def) {
  const ks = kids(def, 'keySig')[0];
  if (ks) return parseKeySig(ks.attrs.sig, kids(ks, 'keyAccid'));
  if (def.attrs['key.sig'] !== undefined) return parseKeySig(def.attrs['key.sig']);
  return undefined;
}

/**
 * Struktur der von Verovio erzeugten MEI: Takte (mit Wiederholungen/Volten), Noten (Takt, Notenzeile,
 * Vorschlag, Stichnote, Haltebogen-Fortsetzung, gedrucktes Versetzungszeichen), Fingersätze,
 * Verzierungen, Oktavierungen, Vorzeichnung je Takt.
 */
export function meiStructure(meiText) {
  const root = parseXML(meiText);
  const measures = [];
  const notes = [];
  const tieEnds = new Set();
  const fings = [], orns = [], octaves = [];
  const midLayerKey = new Set();
  let key = { default: parseKeySig('0'), staff: new Map() };
  const applyScoreDef = (def) => {
    const k = keyOfDef(def);
    if (k !== undefined) key = { default: k, staff: new Map() };
    const walkDefs = (n) => {
      for (const c of n.children) {
        if (c.name === 'staffDef') {
          const sk = keyOfDef(c);
          if (sk !== undefined) key.staff.set(String(c.attrs.n), sk);
        } else if (c.name === 'staffGrp') walkDefs(c);
      }
    };
    walkDefs(def);
  };
  let doc = 0;
  const walk = (n, ctx) => {
    switch (n.name) {
      case 'scoreDef': applyScoreDef(n); return;
      case 'staffDef': {
        const sk = keyOfDef(n);
        if (sk !== undefined) key.staff.set(String(n.attrs.n), sk);
        return;
      }
      case 'ending': {
        const label = n.attrs.n ?? n.attrs.label ?? '';
        for (const c of n.children) walk(c, { ...ctx, ending: String(label) });
        return;
      }
      case 'measure': {
        const m = {
          index: measures.length, id: n.attrs['xml:id'], n: n.attrs.n, left: n.attrs.left || '', right: n.attrs.right || '',
          ending: ctx.ending ?? null, key: { default: key.default, staff: new Map(key.staff) },
        };
        measures.push(m);
        for (const c of n.children) walk(c, { ...ctx, measure: m.index });
        return;
      }
      case 'staff': for (const c of n.children) walk(c, { ...ctx, staff: String(n.attrs.n) }); return;
      case 'layer': for (const c of n.children) walk(c, { ...ctx, layer: String(n.attrs.n), inLayer: true }); return;
      case 'graceGrp': for (const c of n.children) walk(c, { ...ctx, grace: n.attrs.grace || ctx.grace || 'unacc' }); return;
      case 'chord': {
        const sub = { ...ctx, grace: n.attrs.grace || ctx.grace, cue: ctx.cue || n.attrs.cue === 'true', staff: n.attrs.staff || ctx.staff, tie: n.attrs.tie || ctx.tie };
        for (const c of n.children) walk(c, sub);
        return;
      }
      case 'note': {
        const accidEl = kids(n, 'accid');
        const shown = n.attrs.accid ?? accidEl.map((a) => a.attrs.accid).find((v) => v !== undefined);
        const ges = n.attrs['accid.ges'] ?? accidEl.map((a) => a.attrs['accid.ges']).find((v) => v !== undefined);
        const tie = n.attrs.tie || ctx.tie || '';
        notes.push({
          id: n.attrs['xml:id'], measure: ctx.measure, staff: String(n.attrs.staff || ctx.staff), layer: ctx.layer,
          grace: !!(n.attrs.grace || ctx.grace), cue: ctx.cue || n.attrs.cue === 'true',
          pname: String(n.attrs.pname || '').toLowerCase(), oct: Number(n.attrs.oct), accid: shown, accidGes: ges,
          tieCont: /[mt]/.test(tie), doc: doc++,
        });
        return;
      }
      case 'keySig':
        if (ctx.inLayer && ctx.measure !== undefined) midLayerKey.add(ctx.measure);
        return;
      case 'tie':
        if (n.attrs.endid) tieEnds.add(n.attrs.endid.replace(/^#/, ''));
        return;
      case 'fing':
        if (ctx.measure !== undefined) fings.push({ measure: ctx.measure, text: textDeep(n).replace(/\s+/g, ' ').trim() });
        return;
      case 'trill': case 'mordent': case 'turn': case 'ornam':
        if (ctx.measure !== undefined) orns.push({ measure: ctx.measure, kind: n.name === 'ornam' ? 'ornam' : n.name });
        return;
      case 'octave': {
        const dis = Number(n.attrs.dis);
        const size = dis === 8 ? 12 : dis === 15 ? 24 : dis === 22 ? 36 : 0;
        octaves.push({
          staffs: String(n.attrs.staff || ctx.staff || '').split(/\s+/).filter(Boolean),
          startid: (n.attrs.startid || '').replace(/^#/, ''), endid: (n.attrs.endid || '').replace(/^#/, ''),
          disp: size * (n.attrs['dis.place'] === 'below' ? -1 : 1),
        });
        return;
      }
      default:
        for (const c of n.children) walk(c, ctx);
    }
  };
  walk(root, {});
  for (const nt of notes) if (tieEnds.has(nt.id)) nt.tieCont = true;
  return { root, measures, notes, fings, orns, octaves, midLayerKey };
}

/**
 * MEI ohne das, was nur Verovios Wiedergabe-Zeit verschiebt: Vorschlagsnoten (nehmen der Hauptnote
 * Zeit weg) und Arpeggien (Akkordtöne nacheinander). Leere Balken/Gruppen fallen mit weg.
 */
function stripPlayback(root) {
  const prune = (n) => {
    n.children = n.children.filter((c) => {
      if (c.name === 'graceGrp' || c.name === 'arpeg') return false;
      if ((c.name === 'note' || c.name === 'chord') && c.attrs.grace) return false;
      prune(c);
      if ((c.name === 'beam' || c.name === 'tuplet') && !c.children.length) return false;
      return true;
    });
  };
  prune(root);
  return root;
}

/** Zeitleiste aus Verovio: Einsatz/Ende je Note und Taktanfang, in Vierteln (unausgeschrieben). */
function timemapOf(tk) {
  const tm = tk.renderToTimemap({ includeMeasures: true, includeRests: true, useFractions: true });
  const on = new Map(), off = new Map(), measureStart = new Map(), restOn = new Map();
  for (const e of tm) {
    const q = e.qfrac ? frac(e.qfrac) : Number(e.qstamp);
    if (e.measureOn && !measureStart.has(e.measureOn)) measureStart.set(e.measureOn, q);
    for (const id of e.on || []) if (!on.has(id)) on.set(id, q);
    for (const id of e.off || []) if (!off.has(id)) off.set(id, q);
    for (const id of e.restsOn || []) if (!restOn.has(id)) restOn.set(id, q);
  }
  return { on, off, measureStart, restOn };
}

// ---------------------------------------------------------------------------------------------
// Prüfung: setzt Verovio, was die Referenz sagt?

/**
 * Die Referenz in Verovio laden und gegen das prüfen, was Verovio setzt.
 * @param {string} xmlText Referenz-MusicXML (Text)
 * @param {{toleranz?:number, locker?:string[]}} [o]
 * @returns {Promise<{ok:boolean, grund:string|null, fehler:string[], warnungen:string[], pruefung:object, meldungen:string[]}>}
 */
export async function verifyRendering(xmlText, { toleranz = 0, locker = [] } = {}) {
  const { tk } = await loadSynthLibs();
  const lax = new Set(locker);
  const fail = new Map(); // Prüfung → Text
  const warnungen = [];
  const pruefung = {};
  const note = (check, text) => { if (!fail.has(check)) fail.set(check, text); };
  const result = (meldungen) => {
    const hard = [...fail].filter(([k]) => !lax.has(k));
    for (const [k, t] of fail) if (lax.has(k)) warnungen.push(`${CHECK_TEXT[k]}: ${t}`);
    return {
      ok: !hard.length,
      grund: hard.length ? hard.map(([k, t]) => `${CHECK_TEXT[k]}: ${t}`).join(' | ') : null,
      fehler: hard.map(([k]) => k), warnungen, pruefung, meldungen,
    };
  };

  // Referenz
  let ref, refDur, refOrn;
  try {
    ref = parseMusicXML(xmlText);
    refOrn = ornamentsByMeasure(xmlText);
  } catch (e) { note('takte', `Referenz nicht lesbar (${e.message})`); return result([]); }
  try { refDur = extractNotes(xmlText); } catch { refDur = null; }

  // Laden 1: so, wie es gesetzt wird (Umbrüche egal, darum ein langes System – schneller)
  tk.resetOptions();
  tk.setOptions({ expandNever: true, breaks: 'none' });
  tk.resetXmlIdSeed(1);
  if (!tk.loadData(xmlText)) { note('takte', 'Verovio kann die MusicXML nicht laden'); return result(logLines(tk)); }
  const meldungen = logLines(tk);
  const meiText = tk.getMEI({});
  const mei = meiStructure(meiText);
  const tm1 = timemapOf(tk);
  const midi = new Map();
  for (const n of mei.notes) {
    const v = tk.getMIDIValuesForElement(n.id);
    if (v && Number.isFinite(v.pitch) && v.pitch >= 0) midi.set(n.id, v.pitch);
  }

  // Laden 2: dieselbe MEI ohne Vorschläge und Arpeggien, für die notierte Zeit
  const stripped = serializeXML(stripPlayback(parseXML(meiText)));
  if (!tk.loadData(stripped)) { note('noten', 'Verovio kann die eigene MEI (ohne Vorschläge) nicht laden'); return result(meldungen); }
  const tm2 = timemapOf(tk);

  // Takte
  const M = mei.measures.length;
  pruefung.takte = { referenz: ref.measures.length, verovio: M };
  if (M !== ref.measures.length) { note('takte', `Referenz ${ref.measures.length}, gesetzt ${M}`); return result(meldungen); }
  const mStart = mei.measures.map((m) => tm2.measureStart.get(m.id));
  const measureLabel = (mi) => `T. ${ref.measures[mi]?.number ?? mi + 1}`;

  // Anschläge (ohne Vorschläge, Stichnoten, Haltebogen-Fortsetzungen) und Notenwerte
  const candOn = mei.measures.map(() => []);
  const candDur = mei.measures.map(() => []);
  let unTimed = 0;
  for (const n of mei.notes) {
    if (n.grace || n.measure === undefined) continue;
    const q = tm2.on.get(n.id);
    const p = midi.get(n.id);
    if (q === undefined || p === undefined || mStart[n.measure] === undefined) { unTimed++; continue; }
    const beat = q - mStart[n.measure];
    if (!n.cue && !n.tieCont) candOn[n.measure].push({ midi: p, beat });
    const end = tm2.off.get(n.id);
    if (end !== undefined) candDur[n.measure].push(`${p}@${Math.round(beat * 48)}:${Math.round((end - q) * 48)}`);
  }
  // wie parseMusicXML: gleiche Tonhöhe zur gleichen Zeit (Einklang zweier Stimmen) zählt einmal
  for (let mi = 0; mi < M; mi++) {
    const seen = new Set();
    candOn[mi] = candOn[mi].filter((n) => { const k = `${n.midi}@${Math.round(n.beat * 5040)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  const refOn = ref.measures.map(() => []);
  for (const ev of ref.events) for (const p of ev.pitches) refOn[ev.measureIndex].push({ midi: p, beat: ev.beatInMeasure });
  let refN = 0, candN = 0, missN = 0, extraN = 0;
  const examples = [];
  for (let mi = 0; mi < M; mi++) {
    refN += refOn[mi].length; candN += candOn[mi].length;
    const { missing, extra } = matchOnsets(refOn[mi], candOn[mi], toleranz);
    missN += missing.length; extraN += extra.length;
    for (const x of missing) if (examples.length < 4) examples.push(`${measureLabel(mi)} fehlt ${nameOfMidi(x.midi)} auf ${beatText(x.beat)}`);
    for (const x of extra) if (examples.length < 4) examples.push(`${measureLabel(mi)} zusätzlich ${nameOfMidi(x.midi)} auf ${beatText(x.beat)}`);
  }
  pruefung.noten = { referenz: refN, verovio: candN, fehlen: missN, zusaetzlich: extraN, ohneZeit: unTimed };
  if (missN || extraN || unTimed) note('noten', `${missN} fehlen, ${extraN} zusätzlich${unTimed ? `, ${unTimed} ohne Zeit` : ''} (${examples.join('; ')})`);

  if (refDur) {
    let diff = 0;
    const ex = [];
    for (let mi = 0; mi < M; mi++) {
      const r = (refDur.measures[mi]?.notes || []).filter((n) => !n.rest && !n.grace && Number.isFinite(n.midi))
        .map((n) => `${n.midi}@${Math.round(n.onset * 48)}:${Math.round(n.dur * 48)}`);
      const { onlyA, onlyB } = multisetDiff(r, candDur[mi]);
      diff += Math.max(onlyA.length, onlyB.length);
      if ((onlyA.length || onlyB.length) && ex.length < 3) ex.push(measureLabel(mi));
    }
    pruefung.notenwerte = { abweichend: diff };
    if (diff) note('notenwerte', `${diff} Noten mit anderem Wert (${ex.join(', ')})`);
  } else warnungen.push('Notenwerte nicht prüfbar (Referenz nicht partwise)');

  // Vorschlagsnoten (Tonhöhen je Takt)
  {
    const cand = mei.measures.map(() => []);
    for (const n of mei.notes) if (n.grace && n.measure !== undefined && midi.has(n.id)) cand[n.measure].push(midi.get(n.id));
    let r = 0, c = 0, d = 0;
    const ex = [];
    for (let mi = 0; mi < M; mi++) {
      const rg = refOrn.grace[mi] || [];
      r += rg.length; c += cand[mi].length;
      const { onlyA, onlyB } = multisetDiff(rg, cand[mi]);
      d += onlyA.length + onlyB.length;
      if ((onlyA.length || onlyB.length) && ex.length < 3) ex.push(measureLabel(mi));
    }
    pruefung.vorschlaege = { referenz: r, verovio: c };
    if (d) note('vorschlaege', `Referenz ${r}, gesetzt ${c} (${ex.join(', ')})`);
  }

  // Fingersatz (Ziffern je Takt)
  {
    const cand = mei.measures.map(() => []);
    for (const f of mei.fings) if (f.text) cand[f.measure].push(f.text);
    let r = 0, c = 0, d = 0;
    const ex = [];
    for (let mi = 0; mi < M; mi++) {
      const rf = (refOrn.fingering[mi] || []).map((s) => s.slice(s.indexOf(':') + 1).replace(/\s+/g, ' ').trim());
      r += rf.length; c += cand[mi].length;
      const { onlyA, onlyB } = multisetDiff(rf, cand[mi]);
      d += onlyA.length + onlyB.length;
      if ((onlyA.length || onlyB.length) && ex.length < 3) ex.push(measureLabel(mi));
    }
    pruefung.fingersatz = { referenz: r, verovio: c };
    if (d) note('fingersatz', `Referenz ${r}, gesetzt ${c} (${ex.join(', ')})`);
  }

  // Verzierungen (Triller, Mordent, Doppelschlag) je Takt
  {
    const refO = referenceOrnaments(xmlText, M);
    const cand = mei.measures.map(() => []);
    for (const o of mei.orns) cand[o.measure].push(o.kind);
    let r = 0, c = 0, d = 0;
    const ex = [];
    for (let mi = 0; mi < M; mi++) {
      r += refO[mi].length; c += cand[mi].length;
      const { onlyA, onlyB } = multisetDiff(refO[mi], cand[mi]);
      d += onlyA.length + onlyB.length;
      if ((onlyA.length || onlyB.length) && ex.length < 3) ex.push(measureLabel(mi));
    }
    pruefung.verzierungen = { referenz: r, verovio: c };
    if (d) note('verzierungen', `Referenz ${r}, gesetzt ${c} (${ex.join(', ')})`);
  }

  // Wiederholungszeichen (als Grenzen zwischen Takten) und Volten
  {
    const fw = [], bw = [], vf = [], vb = [];
    ref.measures.forEach((m, i) => { if (m.repeat.forward) fw.push(i); if (m.repeat.backward) bw.push(i + 1); });
    mei.measures.forEach((m, i) => {
      if (/rptstart|rptboth/.test(m.left)) vf.push(i);
      if (/rptend|rptboth/.test(m.left)) vb.push(i);
      if (/rptstart|rptboth/.test(m.right)) vf.push(i + 1);
      if (/rptend|rptboth/.test(m.right)) vb.push(i + 1);
    });
    const same = (a, b) => JSON.stringify([...new Set(a)].sort((x, y) => x - y)) === JSON.stringify([...new Set(b)].sort((x, y) => x - y));
    const digits = (s) => (String(s ?? '').match(/\d+/g) || []).map(Number).join(',');
    const refEnd = ref.measures.map((m) => (m.ending ? m.ending.join(',') : ''));
    const candEnd = mei.measures.map((m) => (m.ending !== null ? digits(m.ending) : ''));
    const endBad = refEnd.findIndex((e, i) => e !== candEnd[i]);
    pruefung.wiederholungen = { vorwaerts: [fw.length, new Set(vf).size], rueckwaerts: [bw.length, new Set(vb).size], volten: refEnd.filter(Boolean).length };
    if (!same(fw, vf) || !same(bw, vb)) note('wiederholungen', `Wiederholungszeichen: Referenz ${fw.length}+${bw.length}, gesetzt ${new Set(vf).size}+${new Set(vb).size}`);
    else if (endBad >= 0) note('wiederholungen', `Volte in ${measureLabel(endBad)}: Referenz „${refEnd[endBad] || '–'}“, gesetzt „${candEnd[endBad] || '–'}“`);
  }

  // Lesbarkeit: Tonhöhe aus Vorzeichnung, Versetzungszeichen und Oktavierung
  {
    const r = readabilityCheck(mei, midi, tm1.on, tm1.restOn);
    pruefung.lesbarkeit = { geprueft: r.checked, abweichend: r.bad.length, ungeprueft: r.skipped };
    if (r.bad.length) {
      note('lesbarkeit', `${r.bad.length} Noten nicht ablesbar (${r.bad.slice(0, 3).map((b) => `${measureLabel(b.measure)} ${b.kind}: gedruckt ${nameOfMidi(b.expected)}, Wahrheit ${nameOfMidi(b.actual)}`).join('; ')})`);
    }
  }
  return result(meldungen);
}

function logLines(tk) {
  return String(tk.getLog() || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 20);
}

/** Verzierungen je Takt aus der Referenz, in Verovios Namen (trill, mordent, turn). */
function referenceOrnaments(xmlText, M) {
  const root = parseXML(xmlText);
  const per = Array.from({ length: M }, () => []);
  const KIND = { 'trill-mark': 'trill', mordent: 'mordent', 'inverted-mordent': 'mordent', turn: 'turn', 'inverted-turn': 'turn', 'delayed-turn': 'turn', 'delayed-inverted-turn': 'turn', 'vertical-turn': 'turn' };
  for (const part of kids(root, 'part')) {
    kids(part, 'measure').forEach((m, mi) => {
      if (mi >= M) return;
      for (const n of kids(m, 'note')) {
        for (const nt of kids(n, 'notations')) for (const o of kids(nt, 'ornaments')) for (const c of o.children) if (KIND[c.name]) per[mi].push(KIND[c.name]);
      }
    });
  }
  return per;
}

/**
 * Ergibt sich jede gedruckte Tonhöhe aus Vorzeichnung, Versetzungszeichen (gelten im Takt für diese
 * Notenzeile und Oktave) und Oktavierungslinien? Haltebogen-Fortsetzungen werden übersprungen.
 */
function readabilityCheck(mei, midi, onset, restOnset = new Map()) {
  const bad = [];
  let checked = 0, skipped = 0;
  // Oktavierungen: Zeitspanne je Notenzeile (Anfang/Ende können auch Pausen sein). Ist eine Grenze
  // nicht auffindbar, gilt der Bereich als unbekannt: dort wird nicht geprüft.
  const spans = [];
  const timeOf = (id) => onset.get(id) ?? restOnset.get(id);
  for (const o of mei.octaves) {
    if (!o.disp) continue;
    const a = timeOf(o.startid), b = o.endid ? timeOf(o.endid) : Infinity;
    spans.push({ staffs: o.staffs, from: a ?? -Infinity, to: b ?? Infinity, disp: o.disp, unknown: a === undefined || b === undefined });
  }
  const byMeasure = new Map();
  for (const n of mei.notes) {
    if (n.measure === undefined) continue;
    if (!byMeasure.has(n.measure)) byMeasure.set(n.measure, []);
    byMeasure.get(n.measure).push(n);
  }
  for (const [mi, list] of byMeasure) {
    const m = mei.measures[mi];
    if (mei.midLayerKey.has(mi)) { skipped += list.length; continue; }
    list.sort((x, y) => (onset.get(x.id) ?? Infinity) - (onset.get(y.id) ?? Infinity) || x.doc - y.doc);
    const memory = new Map(); // Notenzeile|Stufe+Oktave → Alteration
    for (const n of list) {
      const actual = midi.get(n.id);
      const keyMap = m.key.staff.get(n.staff) || m.key.default;
      const k = `${n.staff}|${n.pname}${n.oct}`;
      const shown = n.accid !== undefined ? ACCID[n.accid] : undefined;
      if (n.accid !== undefined && shown === undefined) { skipped++; continue; } // Vierteltöne u. Ä.
      if (shown !== undefined) memory.set(k, shown);
      if (n.tieCont || actual === undefined || !(n.pname in STEP) || !Number.isFinite(n.oct) || !keyMap) { skipped++; continue; }
      const implied = shown !== undefined ? shown : memory.has(k) ? memory.get(k) : keyMap[n.pname] || 0;
      const t = onset.get(n.id);
      let disp = 0, unknown = t === undefined && spans.length > 0;
      if (t !== undefined) for (const s of spans) if (s.staffs.includes(n.staff) && t >= s.from - 1e-9 && t <= s.to + 1e-9) { disp = s.disp; unknown ||= s.unknown; }
      if (unknown) { skipped++; continue; }
      const expected = 12 * (n.oct + 1) + STEP[n.pname] + implied + disp;
      checked++;
      if (expected !== actual) bad.push({ measure: mi, expected, actual, kind: (actual - expected) % 12 === 0 ? 'Oktave' : 'Vorzeichen' });
    }
  }
  return { bad, checked, skipped };
}

// ---------------------------------------------------------------------------------------------
// Fehlende Versetzungszeichen ergänzen

const ACC_NAME = { 1: 'sharp', [-1]: 'flat', 0: 'natural', 2: 'double-sharp', [-2]: 'flat-flat' };
const ACC_VALUE = { sharp: 1, flat: -1, natural: 0, 'double-sharp': 2, 'sharp-sharp': 2, 'flat-flat': -2, 'natural-sharp': 1, 'natural-flat': -1, 'triple-sharp': 3, 'triple-flat': -3 };
// <accidental> steht in <note> vor diesen Elementen (Reihenfolge laut MusicXML-Schema)
const AFTER_ACCIDENTAL = new Set(['time-modification', 'stem', 'notehead', 'notehead-text', 'staff', 'beam', 'notations', 'lyric', 'play', 'listen']);

function keyAlterOf(fifths, step) {
  const sharps = 'FCGDAEB', flats = 'BEADGCF';
  if (fifths > 0 && sharps.slice(0, fifths).includes(step)) return 1;
  if (fifths < 0 && flats.slice(0, -fifths).includes(step)) return -1;
  return 0;
}

const txtOf = (n, name) => kids(n, name)[0]?.text.trim() ?? '';

/**
 * Verovio setzt Versetzungszeichen nur, wo die MusicXML ein <accidental> hat. Fehlt eins, das nach
 * den üblichen Regeln nötig ist (Vorzeichnung, Zeichen gelten im Takt für Notenzeile + Oktave), wäre
 * die gedruckte Tonhöhe falsch. Darum hier ergänzen (im Baum) – die Wahrheit enthält sie dann ebenfalls.
 * @returns {number} Zahl der ergänzten Zeichen
 */
function addAccidentals(root) {
  let added = 0;
  for (const part of kids(root, 'part')) {
    let divisions = 1;
    const fifths = new Map(); // Notenzeile ('*' = alle) → Vorzeichen
    for (const m of kids(part, 'measure')) {
      const events = [];
      let cursor = 0, last = 0, seq = 0;
      for (const el of m.children) {
        if (el.name === 'attributes') {
          const d = Number(txtOf(el, 'divisions'));
          if (d > 0) divisions = d;
          for (const k of kids(el, 'key')) {
            const f = Number(txtOf(k, 'fifths'));
            if (Number.isFinite(f) && kids(k, 'fifths').length) events.push({ type: 'key', onset: cursor, seq: seq++, staff: k.attrs.number || '*', fifths: f });
          }
        } else if (el.name === 'note') {
          const grace = kids(el, 'grace').length > 0, chord = kids(el, 'chord').length > 0;
          const dur = grace ? 0 : Math.max(0, Number(txtOf(el, 'duration')) || 0) / divisions;
          const onset = chord ? last : cursor;
          if (!chord) last = cursor; // auch Vorschläge: ein Vorschlags-Akkordton gehört zu ihrem Einsatz
          if (!chord && !grace) cursor += dur;
          const p = kids(el, 'pitch')[0];
          if (!p) continue;
          const tieStop = el.children.some((t) => (t.name === 'tie' && t.attrs.type === 'stop')
            || (t.name === 'notations' && t.children.some((x) => x.name === 'tied' && (x.attrs.type === 'stop' || x.attrs.type === 'continue'))));
          events.push({ type: 'note', onset, grace, seq: seq++, node: el, staff: txtOf(el, 'staff') || '1', step: txtOf(p, 'step').toUpperCase(), octave: txtOf(p, 'octave'), alter: Number(txtOf(p, 'alter') || 0), tieStop });
        } else if (el.name === 'backup') cursor = Math.max(0, cursor - (Number(txtOf(el, 'duration')) || 0) / divisions);
        else if (el.name === 'forward') cursor += (Number(txtOf(el, 'duration')) || 0) / divisions;
      }
      // zeitlich ordnen; Tonartwechsel vor den Noten, Vorschläge vor ihrer Hauptnote
      const rank = (e) => (e.type === 'key' ? 0 : e.grace ? 1 : 2);
      events.sort((a, b) => a.onset - b.onset || rank(a) - rank(b) || a.seq - b.seq);
      const memory = new Map();
      for (const ev of events) {
        if (ev.type === 'key') {
          if (ev.staff === '*') { fifths.clear(); fifths.set('*', ev.fifths); } else fifths.set(ev.staff, ev.fifths);
          continue;
        }
        if (!Number.isInteger(ev.alter)) continue;
        const k = `${ev.staff}|${ev.step}${ev.octave}`;
        const accEl = kids(ev.node, 'accidental')[0];
        const visible = accEl && accEl.attrs['print-object'] !== 'no';
        if (visible) {
          const v = ACC_VALUE[accEl.text.trim()];
          if (v !== undefined) memory.set(k, v);
          continue;
        }
        if (ev.tieStop) continue;
        const f = fifths.has(ev.staff) ? fifths.get(ev.staff) : fifths.get('*') ?? 0;
        const implied = memory.has(k) ? memory.get(k) : keyAlterOf(f, ev.step);
        if (implied === ev.alter || ACC_NAME[ev.alter] === undefined) continue;
        if (accEl) ev.node.children.splice(ev.node.children.indexOf(accEl), 1);
        insertBefore(ev.node, AFTER_ACCIDENTAL, { name: 'accidental', attrs: {}, children: [], text: ACC_NAME[ev.alter] });
        memory.set(k, ev.alter);
        added++;
      }
    }
  }
  return added;
}

function insertBefore(node, names, el) {
  const at = node.children.findIndex((c) => names.has(c.name));
  if (at < 0) node.children.push(el); else node.children.splice(at, 0, el);
}

const TYPES = [['breve', 8], ['whole', 4], ['half', 2], ['quarter', 1], ['eighth', 0.5], ['16th', 0.25], ['32nd', 0.125], ['64th', 0.0625], ['128th', 0.03125]];
const AFTER_DOT = new Set(['accidental', ...AFTER_ACCIDENTAL]);
const BEFORE_TYPE = new Set(['dot', ...AFTER_DOT]);

/**
 * Pausen ohne <type> zeichnet Verovio nicht mit ihrer Dauer (die folgenden Noten rutschen nach vorn).
 * Wert (mit Punkten) aus <duration> ergänzen, wo er eindeutig ist.
 * @returns {number}
 */
function addRestTypes(root) {
  let added = 0;
  for (const part of kids(root, 'part')) {
    let divisions = 1;
    for (const m of kids(part, 'measure')) {
      for (const el of m.children) {
        if (el.name === 'attributes') { const d = Number(txtOf(el, 'divisions')); if (d > 0) divisions = d; continue; }
        if (el.name !== 'note') continue;
        const rest = kids(el, 'rest')[0];
        if (!rest || rest.attrs.measure === 'yes' || kids(el, 'type').length || kids(el, 'grace').length || kids(el, 'time-modification').length) continue;
        const q = (Number(txtOf(el, 'duration')) || 0) / divisions;
        let hit = null;
        for (const [name, len] of TYPES) for (let dots = 0; dots <= 2 && !hit; dots++) if (Math.abs(len * (2 - 0.5 ** dots) - q) < 1e-9) hit = [name, dots];
        if (!hit) continue;
        for (const d of kids(el, 'dot')) el.children.splice(el.children.indexOf(d), 1);
        insertBefore(el, BEFORE_TYPE, { name: 'type', attrs: {}, children: [], text: hit[0] });
        for (let k = 0; k < hit[1]; k++) insertBefore(el, AFTER_DOT, { name: 'dot', attrs: {}, children: [], text: '' });
        added++;
      }
    }
  }
  return added;
}

/**
 * <beam> an Akkordtönen (<chord/>) ist doppelt – der Balken gehört zur ersten Note des Akkords. Verovio
 * verliert an solchen Stellen ganze Akkorde („Adding 'beam' to a 'chord'“). Balken auf die erste Note
 * legen (falls sie keinen hat) und an den übrigen Akkordtönen entfernen.
 * @returns {number} Zahl der Akkordtöne, an denen Balken entfernt wurden
 */
function moveChordBeams(root) {
  let n = 0;
  const walk = (x) => {
    if (x.name === 'measure') {
      let head = null;
      for (const el of x.children) {
        if (el.name !== 'note') continue;
        if (!kids(el, 'chord').length) { head = el; continue; }
        const beams = kids(el, 'beam');
        if (!beams.length) continue;
        if (head && !kids(head, 'beam').length) for (const b of beams) insertBefore(head, AFTER_BEAM, { ...b, children: [...b.children], attrs: { ...b.attrs } });
        el.children = el.children.filter((c) => c.name !== 'beam');
        n++;
      }
      return;
    }
    for (const c of x.children) walk(c);
  };
  walk(root);
  return n;
}
const AFTER_BEAM = new Set(['notations', 'lyric', 'play', 'listen']);
const AFTER_NOTATIONS = new Set(['lyric', 'play', 'listen']);

/**
 * Triolen „simile“: Nach den ersten Gruppen steht oft nur noch <time-modification> ohne
 * <tuplet>-Klammer. Verovio liest dann gewöhnliche Achtel (falsche Zeit). Solche Gruppen (gleiche
 * Stimme, gleiches Verhältnis, bis die Dauer von normal-notes × Grundwert voll ist) bekommen eine
 * unsichtbare Klammer (bracket="no", show-number="none") – gedruckt wie im Original ohne „3“.
 * @returns {number} Zahl der ergänzten Gruppen
 */
function addImplicitTuplets(root) {
  let groups = 0;
  const typeLen = new Map(TYPES);
  const mark = (note, type) => {
    let nt = kids(note, 'notations')[0];
    if (!nt) { nt = { name: 'notations', attrs: {}, children: [], text: '' }; insertBefore(note, AFTER_NOTATIONS, nt); }
    nt.children.push({ name: 'tuplet', attrs: type === 'start' ? { type, number: '1', bracket: 'no', 'show-number': 'none' } : { type, number: '1' }, children: [], text: '' });
  };
  for (const part of kids(root, 'part')) {
    let divisions = 1;
    for (const m of kids(part, 'measure')) {
      const open = new Map(), depth = new Map();
      for (const el of m.children) {
        if (el.name === 'attributes') { const d = Number(txtOf(el, 'divisions')); if (d > 0) divisions = d; continue; }
        if (el.name !== 'note' || kids(el, 'grace').length || kids(el, 'chord').length) continue;
        const vk = `${txtOf(el, 'staff') || '1'}|${txtOf(el, 'voice') || '1'}`;
        const tup = kids(el, 'notations').flatMap((n) => kids(n, 'tuplet'));
        const starts = tup.filter((t) => t.attrs.type === 'start').length, stops = tup.filter((t) => t.attrs.type === 'stop').length;
        const d0 = depth.get(vk) || 0;
        depth.set(vk, Math.max(0, d0 + starts - stops));
        const tm = kids(el, 'time-modification')[0];
        if (d0 > 0 || starts || stops || !tm) { open.delete(vk); continue; } // ausdrückliche Klammer oder keine Triole
        const actual = Number(txtOf(tm, 'actual-notes')), normal = Number(txtOf(tm, 'normal-notes'));
        const nType = txtOf(tm, 'normal-type') || txtOf(el, 'type');
        const base = typeLen.get(nType);
        if (!(actual > 0 && normal > 0 && base)) { open.delete(vk); continue; }
        const target = normal * base * (2 - 0.5 ** kids(tm, 'normal-dot').length);
        const sig = `${actual}:${normal}:${nType}`;
        let g = open.get(vk);
        if (g && g.sig !== sig) g = null;
        if (!g) { g = { notes: [], len: 0, target, sig }; open.set(vk, g); }
        g.notes.push(el);
        g.len += (Number(txtOf(el, 'duration')) || 0) / divisions;
        if (g.len >= g.target - 1e-6) {
          open.delete(vk);
          if (Math.abs(g.len - g.target) > 1e-6) continue; // passt nicht auf: lieber nichts erfinden
          mark(g.notes[0], 'start');
          mark(g.notes[g.notes.length - 1], 'stop');
          groups++;
        }
      }
    }
  }
  return groups;
}

/**
 * Referenz druckfertig machen, ohne den Notentext zu ändern: fehlende Versetzungszeichen,
 * Pausenwerte und Triolenklammern (unsichtbar) ergänzen, doppelte Balken an Akkordtönen entfernen.
 * Gesetzt und als Wahrheit geschrieben wird diese Fassung.
 * @returns {{xml:string, vorzeichen:number, pausen:number, balken:number, triolen:number}}
 */
export function makePrintable(xmlText) {
  const root = parseXML(xmlText);
  if (root.name !== 'score-partwise') return { xml: xmlText, vorzeichen: 0, pausen: 0, balken: 0, triolen: 0 };
  const vorzeichen = addAccidentals(root);
  const pausen = addRestTypes(root);
  const balken = moveChordBeams(root);
  const triolen = addImplicitTuplets(root);
  return { xml: vorzeichen || pausen || balken || triolen ? serializeXML(root) : xmlText, vorzeichen, pausen, balken, triolen };
}

// ---------------------------------------------------------------------------------------------
// Satz: Verovio → SVG → Graubild (300 dpi)

/** Satz-Einstellungen aus dem Seed: Notenschrift und Notengröße (zoom 0,92–1,08; Notenzeile ≈ 6,6–7,8 mm). */
export function layoutFor(seed, zoom = null) {
  const r = makeRng(hash32(`satz:${seed}`));
  const font = FONTS[Math.floor(r() * FONTS.length)];
  const z = zoom ?? Math.round((0.92 + 0.16 * r()) * 100) / 100;
  const u = (v) => Math.round(v / z);
  return {
    font, zoom: z,
    options: {
      font, scale: Math.round(100 * z), pageWidth: u(PAGE_UNITS.width), pageHeight: u(PAGE_UNITS.height),
      pageMarginLeft: u(170), pageMarginRight: u(170), pageMarginTop: u(140), pageMarginBottom: u(160),
      adjustPageHeight: false, breaks: 'auto', header: 'auto', footer: 'none', justifyVertically: true,
      // letzte Zeile wie in vielen Ausgaben auf volle Breite (kurze Zeilen findet die Systemerkennung
      // nicht: ihre Linien müssen ≈45 % der Bildbreite füllen); zu kurze letzte Zeilen vermeidet chooseLayout
      minLastJustification: 0, breaksNoWidow: true,
      expandNever: true, svgViewBox: false, smuflTextFont: 'embedded',
    },
  };
}

/** Takte je System über alle Seiten (nur SVG, ohne Rastern). */
function measuresPerSystem(tk) {
  const out = [];
  for (let p = 1, n = tk.getPageCount(); p <= n; p++) for (const s of systemsOfSvg(tk.renderToSVG(p, false), 0)) out.push(s.length);
  return out;
}

/**
 * Satz laden; ist die letzte Zeile im Vergleich zu kurz (gestreckt sähe sie unecht aus), die
 * Notengröße leicht ändern, bis sie mindestens halb so viele Takte hat wie eine Zeile im Mittel.
 * @returns {{layout:object, ok:boolean}}  layout = das gewählte (zoom kann vom Seed-Wert abweichen)
 */
function loadWithLayout(tk, printable, seed) {
  const base = layoutFor(seed);
  let best = null;
  for (const d of [0, -0.04, 0.04, -0.08, 0.08, -0.12, 0.12]) {
    const layout = d ? layoutFor(seed, Math.round((base.zoom + d) * 100) / 100) : base;
    tk.resetOptions();
    tk.setOptions(layout.options);
    tk.resetXmlIdSeed(seed >>> 0);
    if (!tk.loadData(printable)) return { layout, ok: false };
    const mps = measuresPerSystem(tk);
    const last = mps[mps.length - 1], rest = mps.slice(0, -1);
    const avg = rest.length ? rest.reduce((a, b) => a + b, 0) / rest.length : last;
    const ratio = mps.length < 2 ? 1 : Math.min(1, last / avg);
    if (!best || ratio > best.ratio + 1e-9) best = { layout, ratio };
    if (ratio >= 0.5 && (last >= 2 || mps.length < 2 || avg < 2)) return { layout, ok: true };
  }
  // keiner passt ganz: den besten noch einmal laden (gleiche IDs wie oben)
  tk.resetOptions();
  tk.setOptions(best.layout.options);
  tk.resetXmlIdSeed(seed >>> 0);
  return { layout: best.layout, ok: tk.loadData(printable) };
}

/** In der SVG eingebettete Notenschrift für Text (Tempo-Note u. Ä.) unter eigenem Namen anmelden. */
function registerSvgFonts(svg) {
  const { canvas: C, fonts } = libs;
  const faces = [...svg.matchAll(/@font-face\s*{\s*font-family:\s*'([^']+)';\s*src:\s*url\(data:[^,]*base64,([^)]+)\)/g)];
  for (const [, family, b64] of faces) {
    // eigener Name je Inhalt: Verovio bettet je Seite nur die benutzten Zeichen ein
    const alias = `${family}-${hash32(b64).toString(16)}`;
    if (!fonts.has(alias)) { C.GlobalFonts.register(Buffer.from(b64, 'base64'), alias); fonts.add(alias); }
    svg = svg.split(`font-family="${family}"`).join(`font-family="${alias}"`);
  }
  return svg;
}

/** Systeme und ihre Takte (Index fortlaufend) aus einer Verovio-SVG. */
function systemsOfSvg(svg, firstMeasure) {
  const systems = [];
  let mi = firstMeasure;
  for (const m of svg.matchAll(/class="(system|measure)[ "]/g)) {
    if (m[1] === 'system') systems.push([]);
    else if (systems.length) systems[systems.length - 1].push(mi++);
  }
  return systems;
}

function grayFromCanvas(cv) {
  const id = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height);
  return toGray(id.data, cv.width, cv.height);
}

function canvasFromGray(gray, w, h) {
  const { canvas: C } = libs;
  const cv = C.createCanvas(w, h);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(w, h);
  const d = id.data;
  for (let i = 0, o = 0; i < gray.length; i++, o += 4) { const v = gray[i]; d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255; }
  ctx.putImageData(id, 0, 0);
  return cv;
}

/** Alle Seiten setzen und rastern (Verovio muss die Referenz schon geladen haben). */
function rasterPages(tk) {
  const { canvas: C } = libs;
  const pages = [];
  let measure = 0;
  const n = tk.getPageCount();
  for (let p = 1; p <= n; p++) {
    let svg = tk.renderToSVG(p, false);
    svg = registerSvgFonts(svg);
    const systems = systemsOfSvg(svg, measure);
    measure += systems.reduce((a, s) => a + s.length, 0);
    const img = new C.Image();
    img.src = Buffer.from(svg);
    const cv = C.createCanvas(PAGE_PX.width, PAGE_PX.height);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    pages.push({ nr: p, width: cv.width, height: cv.height, gray: grayFromCanvas(cv), systems });
  }
  return { pages, measures: measure };
}

/** Zeilen- und Seitenumbrüche der Wahrheit an den Satz anpassen (<print new-system/new-page>). */
export function withLayoutBreaks(xmlText, pages) {
  const root = parseXML(xmlText);
  if (root.name !== 'score-partwise') return null;
  const sys = new Set(), pg = new Set();
  for (const p of pages) {
    p.systems.forEach((s, k) => { if (s.length) { sys.add(s[0]); if (k === 0) pg.add(s[0]); } });
  }
  for (const part of kids(root, 'part')) {
    kids(part, 'measure').forEach((m, mi) => {
      let prints = kids(m, 'print');
      for (const pr of prints) { delete pr.attrs['new-system']; delete pr.attrs['new-page']; }
      if (mi === 0 || !sys.has(mi)) return;
      if (!prints.length) { const pr = { name: 'print', attrs: {}, children: [], text: '' }; m.children.unshift(pr); prints = [pr]; }
      prints[0].attrs[pg.has(mi) ? 'new-page' : 'new-system'] = 'yes';
    });
  }
  return serializeXML(root);
}

/**
 * Referenz prüfen und setzen (gemeinsamer Teil für Druck und Scan).
 * @param {string} xmlText
 * @param {{seed?:number, toleranz?:number, locker?:string[]}} [o]
 * @returns {Promise<{report:object, pages:Array, groundTruthXml:string|null}>}
 */
export async function prepareScore(xmlText, { seed = 1, toleranz = 0, locker = [] } = {}) {
  const { tk, version } = await loadSynthLibs();
  const t0 = Date.now();
  // gesetzt (und Wahrheit) wird die Referenz mit ergänzten Versetzungszeichen
  let printable = xmlText, ergaenzt = { vorzeichen: 0, pausen: 0, balken: 0, triolen: 0 };
  try { const { xml, ...n } = makePrintable(xmlText); printable = xml; ergaenzt = n; } catch { /* Prüfung meldet, was nicht passt */ }
  const check = await verifyRendering(printable, { toleranz, locker });
  const report = { ...check, generator: `verovio ${version}`, seed, ergaenzt, ms: { pruefung: Date.now() - t0 } };
  if (!check.ok) return { report, pages: [], groundTruthXml: null };
  const t1 = Date.now();
  const { layout, ok } = loadWithLayout(tk, printable, seed);
  Object.assign(report, { schrift: layout.font, zoom: layout.zoom });
  if (!ok) {
    Object.assign(report, { ok: false, grund: 'Verovio kann die MusicXML nicht laden', fehler: ['takte'] });
    return { report, pages: [], groundTruthXml: null };
  }
  const { pages, measures } = rasterPages(tk);
  report.ms.satz = Date.now() - t1;
  report.seiten = pages.length;
  report.systeme = pages.map((p) => p.systems.length);
  let groundTruthXml = printable;
  if (measures === check.pruefung.takte.verovio) {
    try {
      const gt = withLayoutBreaks(printable, pages);
      // Sicherheitsnetz: der Notentext muss unverändert bleiben
      if (gt && compareScores(xmlText, gt).notes.f1 === 1) groundTruthXml = gt;
      else report.warnungen.push('Umbrüche nicht übernommen (Notentext hätte sich geändert)');
    } catch (e) { report.warnungen.push(`Umbrüche nicht übernommen (${e.message})`); }
  } else report.warnungen.push(`Umbrüche nicht übernommen (SVG zeigt ${measures} Takte)`);
  return { report, pages, groundTruthXml };
}

// ---------------------------------------------------------------------------------------------
// Scan: Seite altern lassen (reine Pixel-Schleifen auf dem Graubild)

/**
 * Drehung der Scan-Seiten in Grad (Betrag; Vorzeichen zufällig). Die Systemerkennung des Benchmarks
 * (src/omr/staffdetect.js) entzerrt nicht: Sie verlangt, dass jede Notenlinie über die ganze Zeilenbreite
 * auf ±1 Pixel derselben Bildzeile bleibt. Bei 1800 px Analysebreite und ≈1360 px langen Zeilen ist ab
 * ≈0,12° Schluss (gemessen: 0,10° geht immer, 0,13° nur mit fetten Linien, ab 0,16° zerfallen
 * Klaviersysteme in Einzelzeilen). Größere Winkel (z. B. „--winkel 0.3,1“) gehen nur mit „--locker systeme“.
 */
export const SCAN_WINKEL = [0.03, 0.1];

/**
 * Parameter einer Scan-Seite aus dem Zufall. Jeder weitere `versuch` (nachdem die Systemerkennung
 * versagt hat) halbiert Drehung und Unschärfe und macht die Linien nicht mehr magerer.
 * @param {Function} rng  makeRng(...)
 * @param {{versuch?:number, winkel?:number[]}} [o]
 */
export function scanParams(rng, { versuch = 0, winkel = SCAN_WINKEL } = {}) {
  const f = Math.pow(0.5, versuch);
  const zwei = rng() < 0.35;
  const tinte = rng.range(18, 52);
  return {
    winkel: rng.sign() * rng.range(winkel[0], winkel[1]) * f,              // Grad
    dx: rng.range(-25, 25), dy: rng.range(-30, 30),                        // Pixel
    // <0 magerer, >0 fetter; magerer nur bei kräftiger Tinte (blasse dünne Linien verliert die Systemerkennung)
    strich: rng.range(versuch || tinte > 34 ? 0 : -0.15, 0.6),
    unschaerfe: (zwei ? rng.range(0.08, 0.14) : rng.range(0.1, 0.24)) * (0.5 + 0.5 * f), durchgaenge: zwei ? 2 : 1,
    papier: rng.range(214, 240), tinte,
    flecken: rng.range(4, 11),                                             // Helligkeitsschwankung des Papiers
    schatten: rng() < 0.65 ? { seite: rng.int(0, 3), tiefe: rng.range(18, 70), breite: rng.range(40, 160) } : null,
    rauschen: rng.range(2.5, 6.5), staub: rng.int(150, 900), punkte: rng.int(2000, 9000),
    jpeg: rng.int(55, 85),
  };
}

function minMax3(src, w, h, useMin) {
  const tmp = new Uint8Array(src.length), out = new Uint8Array(src.length);
  const pick = useMin ? Math.min : Math.max;
  for (let y = 0; y < h; y++) {
    const o = y * w;
    tmp[o] = pick(src[o], src[o + 1]);
    for (let x = 1; x < w - 1; x++) tmp[o + x] = pick(src[o + x - 1], src[o + x], src[o + x + 1]);
    tmp[o + w - 1] = pick(src[o + w - 2], src[o + w - 1]);
  }
  for (let y = 0; y < h; y++) {
    const o = y * w, a = y > 0 ? o - w : o, b = y < h - 1 ? o + w : o;
    for (let x = 0; x < w; x++) out[o + x] = pick(tmp[a + x], tmp[o + x], tmp[b + x]);
  }
  return out;
}

/** Separabler 3er-Kern [a, 1−2a, a] in beide Richtungen (≈ Gauß bei mehreren Durchgängen). */
function blur3(src, w, h, a) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  const c = 1 - 2 * a;
  for (let y = 0; y < h; y++) {
    const o = y * w;
    tmp[o] = src[o];
    for (let x = 1; x < w - 1; x++) tmp[o + x] = a * (src[o + x - 1] + src[o + x + 1]) + c * src[o + x];
    tmp[o + w - 1] = src[o + w - 1];
  }
  for (let y = 0; y < h; y++) {
    const o = y * w, up = y > 0 ? o - w : o, dn = y < h - 1 ? o + w : o;
    for (let x = 0; x < w; x++) out[o + x] = a * (tmp[up + x] + tmp[dn + x]) + c * tmp[o + x];
  }
  return out;
}

/**
 * Sauberes Seitenbild → „Scan“: Strichstärke, Drehung + Verschiebung, Unschärfe, Papierton mit
 * ungleichmäßiger Helligkeit und Randschatten, Rauschen, Staub. Liefert Graubild (Uint8Array).
 */
export function degradePage(gray, w, h, p, rng) {
  // 1. Druckfarbe fetter (Minimum-Filter) oder magerer (Maximum-Filter), anteilig gemischt
  let g = gray;
  if (Math.abs(p.strich) > 0.02) {
    const m = minMax3(gray, w, h, p.strich > 0);
    const a = Math.min(1, Math.abs(p.strich));
    g = new Uint8Array(gray.length);
    for (let i = 0; i < g.length; i++) g[i] = gray[i] + a * (m[i] - gray[i]);
  }
  // 2. Drehung + Verschiebung (Canvas, bilinear); Ränder weiß
  {
    const src = canvasFromGray(g, w, h);
    const { canvas: C } = libs;
    const cv = C.createCanvas(w, h);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(w / 2 + p.dx, h / 2 + p.dy);
    ctx.rotate((p.winkel * Math.PI) / 180);
    ctx.drawImage(src, -w / 2, -h / 2);
    g = grayFromCanvas(cv);
  }
  // 3. Unschärfe
  let f = g;
  for (let k = 0; k < p.durchgaenge; k++) f = blur3(f, w, h, p.unschaerfe);
  // 4. Papier: Grundton + weiche Helligkeitswellen + Schatten an einer Kante; Tinte nicht ganz schwarz
  const waves = Array.from({ length: 3 }, () => ({ fx: rng.range(0.3, 2.2) / w, fy: rng.range(0.3, 2.2) / h, ph: rng.range(0, 6.283), amp: rng.range(0.4, 1) }));
  const colTerm = new Float32Array(w), rowTerm = new Float32Array(h);
  const wsum = waves.reduce((a, v) => a + v.amp, 0);
  for (let x = 0; x < w; x++) { let s = 0; for (const v of waves) s += v.amp * Math.cos(6.283 * v.fx * x + v.ph); colTerm[x] = (p.flecken * s) / wsum; }
  for (let y = 0; y < h; y++) { let s = 0; for (const v of waves) s += v.amp * Math.sin(6.283 * v.fy * y + 1.7 * v.ph); rowTerm[y] = (p.flecken * s) / wsum; }
  // Schatten an einer Kante (Buchfalz / Deckel des Scanners) in die Zeilen-/Spaltenterme
  if (p.schatten) {
    const { seite, tiefe, breite } = p.schatten;
    if (seite === 0 || seite === 2) for (let x = 0; x < w; x++) colTerm[x] -= tiefe * Math.exp(-(seite === 0 ? x : w - 1 - x) / breite);
    else for (let y = 0; y < h; y++) rowTerm[y] -= tiefe * Math.exp(-(seite === 1 ? y : h - 1 - y) / breite);
  }
  const out = new Uint8Array(w * h);
  // Rauschen: Summe zweier Gleichverteilungen (dreieckig, ≈ Gauß), schneller Generator je Seite
  let s = (rng() * 4294967296) >>> 0 || 1;
  const fast = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const nAmp = p.rauschen * 2.45;
  for (let y = 0; y < h; y++) {
    const o = y * w, rt = rowTerm[y];
    for (let x = 0; x < w; x++) {
      const paper = p.papier + colTerm[x] + rt;
      const ink = f[o + x] / 255; // 1 = Papier, 0 = Tinte
      const v = p.tinte + (paper - p.tinte) * ink + nAmp * (fast() + fast() - 1);
      out[o + x] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  // 5. Staub (kleine dunkle Flecken) und einzelne Punkte
  for (let k = 0; k < p.staub; k++) {
    const cx = rng() * w, cy = rng() * h, r = rng.range(0.6, 2.2), dark = rng.range(40, 140);
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
        const d2 = (x - cx) ** 2 + (y - cy) ** 2;
        if (d2 <= r * r) { const i = y * w + x; out[i] = Math.max(0, out[i] - dark * (1 - d2 / (r * r + 1))); }
      }
    }
  }
  for (let k = 0; k < p.punkte; k++) {
    const i = Math.floor(rng() * w * h);
    out[i] = rng() < 0.7 ? Math.max(0, out[i] - rng.range(60, 160)) : Math.min(255, out[i] + rng.range(60, 140));
  }
  return out;
}

/**
 * Wie viele Systeme findet die Systemerkennung des Benchmarks (Analysebild 1800 px breit)?
 * @param {Uint8Array|Buffer} gray  Graubild (w × h) – oder fertige JPEG-Bytes (dann zählt, was die
 *   Kompression übrig lässt, wie später in der PDF)
 */
export function countSystems(gray, w, h) {
  const { canvas: C } = libs;
  let src;
  if (gray.length === w * h) src = canvasFromGray(gray, w, h);
  else { src = new C.Image(); src.src = Buffer.from(gray); }
  const W = ANALYSIS_WIDTH, H = Math.round((h * W) / w);
  const cv = C.createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, W, H);
  return analyzePage({ data: grayFromCanvas(cv), width: W, height: H }).systems.length;
}

// ---------------------------------------------------------------------------------------------
// PDF

/**
 * PDF aus den gesetzten Seiten bauen: Druck = verlustfreies Graubild, Scan = gealtert + JPEG.
 * @param {{pages:Array, report:object}} prepared aus prepareScore
 * @param {{stil:'druck'|'scan', seed?:number, bilder?:boolean, winkel?:number[]}} o
 * @returns {Promise<{pdfBytes:Uint8Array, pages:Array, ms:number}>}
 */
export async function buildPdf(prepared, { stil, seed = 1, bilder = false, winkel = SCAN_WINKEL } = {}) {
  const { pdfLib } = await loadSynthLibs();
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = pdfLib;
  if (stil !== 'druck' && stil !== 'scan') throw new Error(`stil muss „druck“ oder „scan“ sein (bekommen: ${stil})`);
  const t0 = Date.now();
  const doc = await PDFDocument.create({ updateMetadata: false });
  const outPages = [];
  for (const pg of prepared.pages) {
    const { width: w, height: h } = pg;
    const page = doc.addPage([PAGE_PT.width, PAGE_PT.height]);
    const info = { nr: pg.nr, systeme: pg.systems.length, takte: pg.systems.map((s) => s.length) };
    if (stil === 'druck') {
      const ref = doc.context.register(doc.context.flateStream(pg.gray, {
        Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
      }));
      const name = page.node.newXObject('Seite', ref);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(PAGE_PT.width, 0, 0, PAGE_PT.height, 0, 0), drawObject(name), popGraphicsState());
      info.erkanntVorher = countSystems(pg.gray, w, h);
      if (bilder) info.bild = { format: 'png', bytes: canvasFromGray(pg.gray, w, h).toBuffer('image/png') };
    } else {
      let found = -1, jpg = null, params = null, attempt = 0;
      // bis zu 4 Versuche, jeder milder, bis die Systemerkennung im fertigen JPEG alle Systeme findet
      for (; attempt < 4; attempt++) {
        const rng = makeRng(hash32(`scan:${seed}:${pg.nr}:${attempt}`));
        params = scanParams(rng, { versuch: attempt, winkel });
        jpg = canvasFromGray(degradePage(pg.gray, w, h, params, rng), w, h).toBuffer('image/jpeg', params.jpeg);
        found = countSystems(jpg, w, h);
        if (found === pg.systems.length) break;
      }
      const img = await doc.embedJpg(jpg);
      page.drawImage(img, { x: 0, y: 0, width: PAGE_PT.width, height: PAGE_PT.height });
      Object.assign(info, {
        erkanntVorher: found, versuche: Math.min(attempt + 1, 4),
        scan: { winkel: +params.winkel.toFixed(3), versatz: [Math.round(params.dx), Math.round(params.dy)], strich: +params.strich.toFixed(2), jpeg: params.jpeg, papier: Math.round(params.papier) },
      });
      if (bilder) info.bild = { format: 'jpeg', bytes: jpg };
    }
    outPages.push(info);
  }
  const pdfBytes = await doc.save({ useObjectStreams: false });
  return { pdfBytes, pages: outPages, ms: Date.now() - t0 };
}

/** Fertige PDF wie der Benchmark rendern und je Seite die erkannten Systeme mit Verovios vergleichen. */
export async function checkPdfSystems(pdfBytes, pages) {
  const rendered = await renderPdf(pdfBytes);
  const bad = [];
  rendered.forEach((r, k) => {
    const want = pages[k]?.systeme ?? 0;
    if (pages[k]) pages[k].erkannt = r.analysis.systems.length;
    if (r.analysis.systems.length !== want) bad.push(`S. ${r.num}: ${r.analysis.systems.length} von ${want}`);
  });
  if (rendered.length !== pages.length) bad.push(`PDF hat ${rendered.length} Seiten statt ${pages.length}`);
  return bad;
}

/**
 * Eine Referenz-MusicXML zu einer PDF setzen, geprüft.
 * @param {string} xmlText
 * @param {{stil?:'druck'|'scan', seed?:number, toleranz?:number, locker?:string[], bilder?:boolean, systemePruefen?:boolean, winkel?:number[]}} [o]
 * @returns {Promise<{pdfBytes:Uint8Array|null, pages:Array, groundTruthXml:string|null, report:object}>}
 *   pdfBytes/groundTruthXml sind null, wenn die Prüfung scheitert (report.grund sagt, warum).
 */
export async function renderMusicXmlToPdf(xmlText, { stil = 'druck', seed = 1, toleranz = 0, locker = [], bilder = false, systemePruefen = true, winkel = SCAN_WINKEL } = {}) {
  const prep = await prepareScore(xmlText, { seed, toleranz, locker });
  if (!prep.report.ok) return { pdfBytes: null, pages: [], groundTruthXml: null, report: prep.report };
  return finishStyle(prep, { stil, seed, locker, bilder, systemePruefen, winkel });
}

async function finishStyle(prep, { stil, seed, locker = [], bilder = false, systemePruefen = true, winkel = SCAN_WINKEL }) {
  const built = await buildPdf(prep, { stil, seed, bilder, winkel });
  const report = { ...prep.report, warnungen: [...prep.report.warnungen], stil, ms: { ...prep.report.ms, pdf: built.ms }, seitenInfo: built.pages };
  if (systemePruefen && (await renderAvailable())) {
    const t = Date.now();
    const bad = await checkPdfSystems(built.pdfBytes, built.pages);
    report.ms.systeme = Date.now() - t;
    if (bad.length) {
      const text = `${CHECK_TEXT.systeme}: ${bad.join(', ')}`;
      if (locker.includes('systeme')) report.warnungen.push(text);
      else return { pdfBytes: null, pages: built.pages, groundTruthXml: null, report: { ...report, ok: false, grund: text, fehler: ['systeme'] } };
    }
  } else if (systemePruefen) report.warnungen.push('Systemerkennung nicht geprüft (pdfjs-dist fehlt)');
  return { pdfBytes: built.pdfBytes, pages: built.pages, groundTruthXml: prep.groundTruthXml, report };
}

// ---------------------------------------------------------------------------------------------
// Kommandozeile

async function listInputs(paths) {
  const out = [];
  const add = async (p) => {
    const st = await stat(p);
    if (st.isDirectory()) {
      for (const e of (await readdir(p)).sort()) {
        const q = join(p, e);
        if ((await stat(q)).isDirectory()) await add(q);
        else if (/\.(musicxml|xml|mxl)$/i.test(e)) out.push(q);
      }
    } else out.push(p);
  };
  for (const p of paths) await add(resolve(p));
  return out;
}

async function readScoreText(file) {
  const bytes = await readFile(file);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return extractMxl(new Uint8Array(bytes));
  return bytes.toString('utf8');
}

const STYLE = {
  druck: { kategorie: 'Synthetisch (Druck)', stil: 'engraved' },
  scan: { kategorie: 'Synthetisch (Scan)', stil: 'scan' },
};

/** Grund eines verworfenen Stücks auf eine Kategorie bringen (für die Zusammenfassung). */
function reasonCategory(report) {
  if (report.fehler?.length) return report.fehler.map((k) => CHECK_TEXT[k] || k).join(' + ');
  return 'Fehler';
}

export async function main(argv) {
  const args = parseArgs(['_', ...argv]);
  const inputsArg = [...args.positional];
  // „--neu“ ist ein Schalter: ein Pfad direkt dahinter ist eine Eingabe, kein Wert
  if (typeof args.opts.neu === 'string' && !/^(true|ja|1)$/i.test(args.opts.neu)) { inputsArg.push(args.opts.neu); args.opts.neu = true; }
  if (!inputsArg.length) {
    console.log('Aufruf: node tools/bench/synth.mjs <musicxml-Dateien oder Ordner> [--ziel ordner] [--stil druck|scan|beide] [--seed 1] [--max N] [--suffix synth] (Details im Kopf der Datei)');
    return 1;
  }
  const o = args.opts;
  const num = (name, def) => {
    if (!(name in o)) return def;
    const v = Number(o[name]);
    if (o[name] === true || !Number.isFinite(v)) throw new Error(`--${name} braucht eine Zahl`);
    return v;
  };
  const ziel = resolve(typeof o.ziel === 'string' ? o.ziel : join(ROOT, '.leggio', 'benchmark', 'stuecke'));
  const stilArg = typeof o.stil === 'string' ? o.stil : 'beide';
  if (!['druck', 'scan', 'beide'].includes(stilArg)) throw new Error('--stil druck|scan|beide');
  const styles = stilArg === 'beide' ? ['druck', 'scan'] : [stilArg];
  const seed = Math.trunc(num('seed', 1));
  const max = Math.trunc(num('max', 0));
  const suffix = typeof o.suffix === 'string' ? o.suffix : 'synth';
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(suffix)) throw new Error('--suffix: nur Buchstaben, Ziffern, - und _');
  const toleranz = num('toleranz', 0);
  const locker = typeof o.locker === 'string' ? o.locker.split(',').map((s) => s.trim()).filter(Boolean) : [];
  for (const k of locker) if (!CHECKS.includes(k)) throw new Error(`--locker: unbekannte Prüfung „${k}“ (bekannt: ${CHECKS.join(', ')})`);
  const bilderDir = typeof o.bilder === 'string' ? resolve(o.bilder) : null;
  let winkel = SCAN_WINKEL;
  if (typeof o.winkel === 'string') {
    winkel = o.winkel.split(',').map(Number);
    if (winkel.length !== 2 || !winkel.every((v) => Number.isFinite(v) && v >= 0) || winkel[0] > winkel[1]) throw new Error('--winkel min,max in Grad, z. B. 0.03,0.1');
  }

  const { version } = await loadSynthLibs();
  let files = await listInputs(inputsArg);
  if (max > 0) files = files.slice(0, max);
  if (!files.length) { console.log('Keine MusicXML-Dateien gefunden.'); return 1; }
  await mkdir(ziel, { recursive: true });
  if (bilderDir) await mkdir(bilderDir, { recursive: true });
  console.log(`Verovio ${version}: ${files.length} Referenzen → ${ziel} (${styles.join(' + ')}, Seed ${seed})`);

  const rows = [];
  for (const file of files) {
    const name = basename(file, extname(file)).replace(/[^A-Za-z0-9._-]+/g, '-');
    const t0 = Date.now();
    const row = { datei: basename(file), name, stile: {}, ms: 0 };
    rows.push(row);
    const pieceSeed = hash32(`${seed}:${name}`);
    const todo = styles.filter((st) => o.neu || !existsSync(join(ziel, `${name}-${suffix}-${st}.pdf`)));
    if (!todo.length) { row.ok = true; row.vorhanden = true; console.log(`= ${name}: schon vorhanden (--neu überschreibt)`); continue; }
    let xml;
    try { xml = await readScoreText(file); } catch (e) { Object.assign(row, { ok: false, grund: `nicht lesbar: ${e.message}`, kategorie: 'Datei' }); console.log(`✗ ${name}: ${row.grund}`); continue; }
    let prep;
    try { prep = await prepareScore(xml, { seed: pieceSeed, toleranz, locker }); } catch (e) {
      Object.assign(row, { ok: false, grund: `Absturz: ${e.message}`, kategorie: 'Fehler' });
      console.log(`✗ ${name}: ${row.grund}`);
      continue;
    }
    row.pruefung = prep.report.pruefung;
    row.warnungen = prep.report.warnungen;
    if (!prep.report.ok) {
      Object.assign(row, { ok: false, grund: prep.report.grund, kategorie: reasonCategory(prep.report), ms: Date.now() - t0 });
      console.log(`✗ ${name}: ${row.grund}`);
      continue;
    }
    row.ok = true;
    for (const st of todo) {
      const res = await finishStyle(prep, { stil: st, seed: pieceSeed, locker, bilder: !!bilderDir, winkel });
      const slug = `${name}-${suffix}-${st}`;
      row.stile[st] = { ok: !!res.pdfBytes, seiten: res.pages.length, systeme: res.pages.map((p) => p.systeme), erkannt: res.pages.map((p) => p.erkannt), grund: res.report.ok === false ? res.report.grund : undefined };
      if (st === 'scan') Object.assign(row.stile[st], { scan: res.pages.map((p) => p.scan), versuche: res.pages.map((p) => p.versuche) });
      if (!res.pdfBytes) {
        row.ok = false; row.grund = res.report.grund; row.kategorie = reasonCategory(res.report);
        console.log(`✗ ${slug}: ${res.report.grund}`);
        continue;
      }
      await writeFile(join(ziel, `${slug}.pdf`), res.pdfBytes);
      await writeFile(join(ziel, `${slug}.musicxml`), res.groundTruthXml);
      const p = prep.report.pruefung;
      await writeFile(join(ziel, `${slug}.json`), JSON.stringify({
        ...STYLE[st], herkunft: basename(file), generator: `verovio ${version}`, seed: pieceSeed,
        notiz: `Synthetisch aus der Referenz gesetzt (Schrift ${prep.report.schrift}, ${res.pages.length} Seiten). Geprüft: ${p.noten.referenz} Anschläge, ${p.vorschlaege.referenz} Vorschläge, ${p.fingersatz.referenz} Fingersätze.`,
      }, null, 2) + '\n');
      if (bilderDir) {
        for (const pg of res.pages) if (pg.bild) await writeFile(join(bilderDir, `${slug}-s${pg.nr}.${pg.bild.format === 'png' ? 'png' : 'jpg'}`), pg.bild.bytes);
      }
    }
    row.ms = Date.now() - t0;
    const info = Object.entries(row.stile).map(([st, s]) => `${st} ${s.seiten} S.`).join(', ');
    console.log(`${row.ok ? '✓' : '✗'} ${name}: ${info} – ${(row.ms / 1000).toFixed(1)} s${row.warnungen?.length ? ` (Hinweis: ${row.warnungen.join('; ')})` : ''}`);
  }

  // Zusammenfassung
  const done = rows.filter((r) => !r.vorhanden);
  const kept = done.filter((r) => r.ok), skipped = done.filter((r) => !r.ok);
  const byCat = {};
  for (const r of skipped) byCat[r.kategorie] = (byCat[r.kategorie] || 0) + 1;
  const avg = kept.length ? kept.reduce((a, r) => a + r.ms, 0) / kept.length / 1000 : 0;
  const perStyle = styles.map((st) => `${st} ${done.filter((r) => r.stile[st]?.ok).length}`).join(', ');
  console.log(`\n${kept.length} Stücke geschrieben (${perStyle}), ${skipped.length} verworfen${rows.length - done.length ? `, ${rows.length - done.length} schon vorhanden` : ''}; Ø ${avg.toFixed(1)} s je geschriebenem Stück`);
  for (const [k, n] of Object.entries(byCat).sort((a, b) => b[1] - a[1])) console.log(`  verworfen wegen ${k}: ${n}`);
  const berichtPfad = join(dirname(ziel), 'synth-bericht.json');
  await writeFile(berichtPfad, JSON.stringify({ erstellt: new Date().toISOString(), generator: `verovio ${version}`, seed, stile: styles, toleranz, locker, winkel, stuecke: rows }, null, 2) + '\n');
  console.log(`Bericht: ${berichtPfad}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message || e); process.exitCode = 1; });
}
