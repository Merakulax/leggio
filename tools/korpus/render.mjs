/**
 * Leggio – Eval-Korpus der Notenerkennung: aus einer geprüften Referenz-MusicXML gesetzte PDF-Seiten
 * erzeugen, sauber und mit künstlichen Scan-Störungen, und prüfen, ob das Notenbild die Referenz
 * wirklich zeigt.
 *
 *   MusicXML ──Verovio (WASM)──▶ SVG je Seite ──@napi-rs/canvas──▶ Graubild ──stoerung.mjs──▶ JPEG ──pdf-lib──▶ PDF
 *
 * Satz: Verovio (npm-Paket `verovio`, optionalDependency), A4, Klaviersatz mit Akkolade. Die von
 * Verovio eingebetteten Schriften (Notenschrift für Text-Glyphen, Liberation für Text) werden aus
 * dem SVG gelesen und in @napi-rs/canvas registriert – so sieht die Seite unter Windows genauso aus
 * wie unter Linux und hängt nicht an installierten Systemschriften.
 *
 * Treue-Prüfung (checkFidelity): Verovio liest MusicXML nicht fehlerfrei. Darum wird das, was
 * Verovio intern hält und zeichnet (getMEI), zurück in eine kleine MusicXML übersetzt – mit der
 * *sichtbaren* Tonhöhe (Vorzeichen der Tonart, gezeichnete Versetzungszeichen samt Gültigkeit im
 * Takt, Haltebögen) und den *gezeichneten* Notenwerten (Dauer, Punkte, Triolen) – und mit
 * tools/bench/metrics.mjs (scoreCandidate, also compareScores + Notenwerte + Vorschläge +
 * Fingersatz) gegen die Referenz verglichen. Nur Noten, die im SVG tatsächlich als Note vorkommen,
 * zählen als gezeichnet.
 *
 * Grenzen der Treue-Prüfung (was sie NICHT sieht): Sie prüft Verovios Modell plus „Note steht im
 * SVG“, nicht die Zeichnung selbst. Unbemerkt bleiben Kollisionen und Überdeckungen, ein Vorschlag
 * oder Fingersatz an der falschen Stelle (gezählt wird je Takt), Bögen, Dynamik, Artikulation,
 * Pedal, Text; weggelassene oder zusätzliche Schlüsselwechsel nur als Hinweis (Tonhöhen rechnet
 * Verovio aus dem Modell-Schlüssel); Stichnoten (<cue/>) und kleine Noten sind nicht zu trennen;
 * transponierende Instrumente sind nicht berücksichtigt; ein Vorschlag direkt vor einem 8va-Beginn
 * kann eine Oktave falsch zählen. Die Vorbereitung (prepareMusicXml) setzt außerdem an jede
 * Triolengruppe eine Zahl – das Bild ist dann deutlicher als manche Vorlage.
 *
 * Kommandozeile (Korpus erzeugen):
 *   node tools/korpus/render.mjs <stück.musicxml> [--aus ordner] [--profile sauber,leicht,mittel,stark]
 *        [--seed 1] [--dpi 200] [--layout-seed 1] [--png]
 *   Schreibt <stück>.druck.pdf (verlustfrei, 300 dpi), <stück>.<profil>.pdf und <stück>.korpus.json
 *   (Treue-Prüfung, Layout, gezogene Störwerte). Der Störungs-Seed je Stück ist hashSeed(stück, --seed).
 *   Exit-Code 2, wenn ein Stück die Treue-Prüfung nicht besteht.
 */

import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { parseXML } from '../../src/score/musicxml.js';
import { compareScores } from '../../src/score/compare.js';
import { extractNotes } from '../../src/omr/notes.js';
import { scoreCandidate } from '../bench/metrics.mjs';
import { PROFILE, degradeGray, hashSeed, makeRng, resolveProfile, sampleParams } from './stoerung.mjs';

export { PROFILE };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(join(ROOT, 'package.json'));

/** A4 in Verovio-Einheiten (1/10 mm bei scale 100). */
const A4 = { breite: 2100, hoehe: 2970 };
const MM_PRO_ZOLL = 25.4;
const PT_PRO_MM = 72 / MM_PRO_ZOLL;

// ---------------------------------------------------------------------------------------------
// Pakete laden
// ---------------------------------------------------------------------------------------------

let vrv = null; // Promise<{ toolkit, version }>
async function loadVerovio() {
  if (!vrv) {
    vrv = (async () => {
      let createModule, esm;
      try {
        ({ default: createModule } = await import('verovio/wasm'));
        esm = await import('verovio/esm');
      } catch (e) {
        throw new Error(`Paket verovio fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen.`);
      }
      const mod = await createModule();
      // Meldungen in den Puffer (getLog) statt auf die Konsole – sonst Hunderte Zeilen je Stück
      if (esm.enableLogToBuffer) esm.enableLogToBuffer(1, mod);
      const toolkit = new esm.VerovioToolkit(mod);
      return { toolkit, version: toolkit.getVersion() };
    })();
    vrv.catch(() => { vrv = null; });
  }
  return vrv;
}

let canvasLib = null;
function loadCanvas() {
  if (canvasLib) return canvasLib;
  try { canvasLib = req('@napi-rs/canvas'); } catch (e) {
    throw new Error(`Paket @napi-rs/canvas fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen.`);
  }
  return canvasLib;
}

let pdfLib = null;
async function loadPdfLib() {
  if (pdfLib) return pdfLib;
  try { pdfLib = await import('pdf-lib'); } catch (e) {
    throw new Error(`Paket pdf-lib fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen.`);
  }
  return pdfLib;
}

/**
 * Was ist installiert? verovio = Satz, raster = SVG/PDF → Bild (@napi-rs/canvas), pdf = PDF bauen (pdf-lib).
 * @returns {Promise<{verovio:boolean, raster:boolean, pdf:boolean, grund?:string}>}
 */
export async function renderAvailable() {
  const gruende = [];
  const ok = async (fn) => { try { await fn(); return true; } catch (e) { gruende.push(e.message); return false; } };
  const out = {
    verovio: await ok(loadVerovio),
    raster: await ok(loadCanvas),
    pdf: await ok(loadPdfLib),
  };
  if (gruende.length) out.grund = gruende.join(' ');
  return out;
}

// ---------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------

/** Grundlayout (seed 1): A4, Leipzig, Linienabstand 1,8 mm, Ränder 12–13 mm, keine Verovio-Fußzeile. */
export const GRUNDLAYOUT = Object.freeze({
  pageWidth: A4.breite, pageHeight: A4.hoehe, scale: 100,
  pageMarginTop: 120, pageMarginBottom: 120, pageMarginLeft: 130, pageMarginRight: 130,
  adjustPageHeight: false, breaks: 'auto', header: 'auto', footer: 'none',
  font: 'Leipzig', unit: 9, fontTextLiberation: true, smuflTextFont: 'embedded',
  spacingLinear: 0.25, spacingNonLinear: 0.6, spacingStaff: 12, spacingSystem: 8,
});

/**
 * Layout zu einem Seed: seed 1 = Grundlayout; andere Seeds variieren deterministisch Notenschrift,
 * Größe, Abstände und Ränder in üblichen Grenzen (keine Handschrift-Schrift wie Petaluma).
 * `layout` (Verovio-Optionen) überschreibt alles.
 */
export function layoutFor(seed = 1, layout = {}) {
  if (seed === 1) return { ...GRUNDLAYOUT, ...layout };
  const rng = makeRng(hashSeed('layout', seed));
  const one = (arr) => arr[rng.int(arr.length)];
  return {
    ...GRUNDLAYOUT,
    font: one(['Leipzig', 'Bravura', 'Leland', 'Gootville']),
    unit: one([8, 8.5, 9, 9.5, 10]),
    spacingLinear: one([0.2, 0.25, 0.3]),
    spacingNonLinear: one([0.55, 0.6, 0.65]),
    spacingSystem: one([6, 8, 12]),
    spacingStaff: one([10, 12, 14]),
    pageMarginLeft: one([100, 130, 160]), pageMarginRight: one([100, 130, 160]),
    pageMarginTop: one([100, 120, 150]), pageMarginBottom: one([100, 120, 150]),
    ...layout,
  };
}

// ---------------------------------------------------------------------------------------------
// MusicXML für Verovio vorbereiten (die Referenz selbst bleibt unverändert)
// ---------------------------------------------------------------------------------------------

const ACCIDENTAL_ALTER = {
  sharp: 1, natural: 0, flat: -1, 'double-sharp': 2, 'sharp-sharp': 2, 'flat-flat': -2, 'double-flat': -2,
  'natural-sharp': 1, 'natural-flat': -1, 'triple-sharp': 3, 'triple-flat': -3,
};
const ALTER_ACCIDENTAL = { 1: 'sharp', 0: 'natural', '-1': 'flat', 2: 'double-sharp', '-2': 'flat-flat', 3: 'triple-sharp', '-3': 'triple-flat' };
const FIFTHS_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];

/**
 * Vier Dinge, an denen Verovio sonst scheitert, in der MusicXML ausbessern – als Textänderung je
 * <note>, damit sonst nichts an der Datei verändert wird:
 *  1. Versetzungszeichen ergänzen: Viele MusicXML-Dateien (z. B. aus Konvertern) haben <alter>, aber
 *     kein <accidental>. Verovio zeichnet dann gar kein Vorzeichen (aus C♯ wird ein C). Ergänzt wird
 *     genau dort, wo ein Leser ohne Zeichen eine andere Tonhöhe läse (Tonart, Zeichen früher im Takt
 *     auf derselben Linie und Notenzeile, Haltebögen).
 *  2. <beam> an Akkord-Nebennoten (<chord/>) entfernen: Wiederholte „begin“-Balken an Akkordnoten
 *     bringen Verovios Import durcheinander („Adding 'beam' to a 'chord'“), Noten gehen verloren.
 *  3. <type> an Pausen ergänzen, die keinen haben und nicht den ganzen Takt füllen: Verovio zeichnet
 *     sie sonst als Ganztaktpause mitten im Takt, alle folgenden Einsätze verrutschen.
 *  4. Triolen (allgemein: <time-modification>) ohne <tuplet>-Angabe als Gruppen markieren (Zahl ohne
 *     Klammer): Verovio zeichnet sie sonst als gewöhnliche Achtel ohne „3“ – das Bild zeigt dann
 *     einen anderen Rhythmus. Im Satz steht danach an jeder Gruppe eine Zahl, auch wo die Vorlage
 *     sie ab dem zweiten Takt weglässt.
 * @returns {{xml:string, vorzeichen:number, akkordBalken:number, pausen:number, tuolen:number, hinweis?:string}}
 */
export function prepareMusicXml(musicxml, { vorzeichen = true, akkordBalken = true, pausen = true, tuolen = true } = {}) {
  const none = (hinweis) => ({ xml: musicxml, vorzeichen: 0, akkordBalken: 0, pausen: 0, tuolen: 0, ...(hinweis ? { hinweis } : {}) });
  let root;
  try { root = parseXML(musicxml); } catch { return none('MusicXML nicht lesbar'); }
  if (root.name !== 'score-partwise') return none('nur partwise wird vorbereitet');
  // <note>-Spannen im Text, in Dokumentreihenfolge
  const spans = [];
  const reStart = /<note(?=[\s>/])[^>]*>/g;
  let m;
  while ((m = reStart.exec(musicxml))) {
    const end = musicxml.indexOf('</note>', m.index);
    if (end < 0) break;
    spans.push({ start: m.index, end: end + 7 });
    reStart.lastIndex = end + 7;
  }
  const treeNotes = descend(root, 'note');
  if (treeNotes.length !== spans.length) return none('Notenzahl im Text und im Baum verschieden – unverändert');
  const noteIndex = new Map(treeNotes.map((n, i) => [n, i]));
  const addAccidental = new Map(); // Index → Text des Zeichens
  const dropBeam = new Set();
  const restType = new Map(); // Index → [Notenwert, Punkte]
  const tupletMark = new Map(); // Index → 'start' | 'stop'
  let tuolenGruppen = 0;

  for (const part of kids(root, 'part')) {
    let divisions = 1, measureQ = 4;
    const keyAlter = new Map(); // staff → {STEP: alter}; Schlüssel 0 = alle Zeilen
    for (const meas of kids(part, 'measure')) {
      let cursor = 0, lastOnset = 0;
      const notes = []; // {idx, staff, onset, grace, order, node}
      let order = 0;
      const tup = new Map(); // Stimme → {explizit, gruppe:{idx[], acc, ziel, tm}}
      for (const el of meas.children) {
        if (el.name === 'attributes') {
          const d = Number(kid(el, 'divisions')?.text);
          if (d > 0) divisions = d;
          const tm = kid(el, 'time');
          if (tm) {
            const b = String(kid(tm, 'beats')?.text || '').split('+').reduce((a, x) => a + Number(x), 0);
            const bt = Number(kid(tm, 'beat-type')?.text);
            if (b > 0 && bt > 0) measureQ = (b * 4) / bt;
          }
          for (const k of kids(el, 'key')) {
            const f = Number(kid(k, 'fifths')?.text);
            if (!Number.isFinite(f)) continue;
            const map = {};
            for (let i = 0; i < Math.min(7, Math.abs(f)); i++) map[f > 0 ? FIFTHS_ORDER[i] : FIFTHS_ORDER[6 - i]] = f > 0 ? 1 : -1;
            const staff = k.attrs.number ? Number(k.attrs.number) : 0;
            if (staff === 0) keyAlter.clear();
            keyAlter.set(staff, map);
          }
        } else if (el.name === 'backup') cursor = Math.max(0, cursor - (Number(kid(el, 'duration')?.text) || 0));
        else if (el.name === 'forward') cursor += Number(kid(el, 'duration')?.text) || 0;
        else if (el.name === 'note') {
          const grace = !!kid(el, 'grace');
          const chord = !!kid(el, 'chord');
          const dur = grace ? 0 : Number(kid(el, 'duration')?.text) || 0;
          const onset = chord ? lastOnset : cursor;
          if (!chord && !grace) { lastOnset = cursor; cursor += dur; }
          const idx = noteIndex.get(el);
          if (chord && akkordBalken && kids(el, 'beam').length) dropBeam.add(idx);
          // Pause ohne <type>, die nicht den ganzen Takt füllt: Verovio macht daraus eine Ganztaktpause
          const rest = kid(el, 'rest');
          if (pausen && rest && !kid(el, 'type') && rest.attrs.measure !== 'yes' && !kid(el, 'time-modification')) {
            const q = dur / divisions;
            if (q > 0 && q < measureQ - 1e-9) { const t = typeForQuarters(q); if (t) restType.set(idx, t); }
          }
          notes.push({ idx, node: el, staff: Number(kid(el, 'staff')?.text) || 1, onset: onset / divisions, grace, order: order++ });
          if (tuolen && !grace && !chord) {
            // Triolen o. ä. nur mit <time-modification>, ohne <tuplet>-Klammer: Verovio zeichnet dann
            // gewöhnliche Achtel. Gruppen in Notenwert-Länge (normal-notes × normal-type) markieren.
            const voice = kid(el, 'voice')?.text?.trim() || '1'; // Stimme, nicht Zeile: Kreuz-System-Noten bleiben in der Gruppe
            if (!tup.has(voice)) tup.set(voice, { explizit: false, gruppe: null });
            const T = tup.get(voice);
            const marks = kids(el, 'notations').flatMap((nt) => kids(nt, 'tuplet'));
            const tmEl = kid(el, 'time-modification');
            if (marks.some((t) => t.attrs.type === 'start')) { T.explizit = true; T.gruppe = null; }
            if (T.explizit || !tmEl) {
              if (!tmEl) T.gruppe = null; // unvollständige Gruppe verwerfen
            } else {
              const an = Number(kid(tmEl, 'actual-notes')?.text), nn = Number(kid(tmEl, 'normal-notes')?.text);
              const nType = (kid(tmEl, 'normal-type')?.text || kid(el, 'type')?.text || '').trim();
              const unitQ = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, '64th': 0.0625 }[nType];
              const tmKey = `${an}:${nn}:${nType}`;
              if (an > 0 && nn > 0 && unitQ) {
                if (!T.gruppe || T.gruppe.tm !== tmKey) T.gruppe = { idx: [], acc: 0, ziel: nn * unitQ, tm: tmKey };
                T.gruppe.idx.push(idx);
                T.gruppe.acc += dur / divisions;
                if (Math.abs(T.gruppe.acc - T.gruppe.ziel) < 1e-6) {
                  if (T.gruppe.idx.length > 1) { tupletMark.set(T.gruppe.idx[0], 'start'); tupletMark.set(T.gruppe.idx.at(-1), 'stop'); tuolenGruppen++; }
                  T.gruppe = null;
                } else if (T.gruppe.acc > T.gruppe.ziel + 1e-6) T.gruppe = null;
              } else T.gruppe = null;
            }
            if (marks.some((t) => t.attrs.type === 'stop')) T.explizit = false;
          }
        }
      }
      if (!vorzeichen) continue;
      notes.sort((a, b) => a.onset - b.onset || (a.grace === b.grace ? 0 : a.grace ? -1 : 1) || a.order - b.order);
      const state = new Map(); // "staff|STEP|oct" → alter
      for (const n of notes) {
        const p = kid(n.node, 'pitch');
        if (!p) continue;
        const step = (kid(p, 'step')?.text || '').trim().toUpperCase();
        const oct = (kid(p, 'octave')?.text || '').trim();
        const alterRaw = Number(kid(p, 'alter')?.text || 0);
        if (!step || !Number.isInteger(alterRaw)) continue; // Vierteltöne: nicht anfassen
        const sk = `${n.staff}|${step}|${oct}`;
        const acc = kid(n.node, 'accidental');
        if (acc) {
          const a = ACCIDENTAL_ALTER[acc.text.trim()];
          if (a !== undefined) state.set(sk, a); else state.delete(sk);
          continue;
        }
        const tieStop = n.node.children.some((c) => c.name === 'tie' && c.attrs.type === 'stop')
          || kids(n.node, 'notations').some((nt) => kids(nt, 'tied').some((t) => t.attrs.type === 'stop' || t.attrs.type === 'continue'));
        if (tieStop) continue; // übergebundene Note trägt kein neues Zeichen
        const key = keyAlter.get(n.staff) || keyAlter.get(0) || {};
        const expected = state.has(sk) ? state.get(sk) : key[step] || 0;
        if (expected !== alterRaw && ALTER_ACCIDENTAL[alterRaw]) {
          addAccidental.set(n.idx, ALTER_ACCIDENTAL[alterRaw]);
          state.set(sk, alterRaw);
        }
      }
    }
  }
  if (!addAccidental.size && !dropBeam.size && !restType.size && !tupletMark.size) return none();
  const parts = [];
  let pos = 0;
  spans.forEach((sp, i) => {
    if (!addAccidental.has(i) && !dropBeam.has(i) && !restType.has(i) && !tupletMark.has(i)) return;
    let t = musicxml.slice(sp.start, sp.end);
    if (tupletMark.has(i)) {
      const mark = tupletMark.get(i) === 'start' ? '<tuplet type="start" bracket="no"/>' : '<tuplet type="stop"/>';
      const nt = /<notations\b[^>]*>/.exec(t);
      if (nt) t = t.slice(0, nt.index + nt[0].length) + mark + t.slice(nt.index + nt[0].length);
      else { const j = t.search(/<lyric\b|<play\b|<listen\b|<\/note>/); t = t.slice(0, j) + `<notations>${mark}</notations>` + t.slice(j); }
    }
    if (restType.has(i)) {
      const [type, dots] = restType.get(i);
      const tag = `<type>${type}</type>${'<dot/>'.repeat(dots)}`;
      const after = ['</voice>', '</duration>'].map((x) => [x, t.lastIndexOf(x)]).find(([, j]) => j >= 0);
      const at = after ? after[1] + after[0].length : t.length - 7;
      t = t.slice(0, at) + tag + t.slice(at);
    }
    if (dropBeam.has(i)) t = t.replace(/<beam\b[^>]*\/>|<beam\b[^>]*>[^<]*<\/beam>/g, '');
    if (addAccidental.has(i)) {
      const tag = `<accidental>${addAccidental.get(i)}</accidental>`;
      // Schema-Reihenfolge: … voice, type, dot*, accidental, time-modification, stem …
      let at = -1;
      for (const re of [/<\/type>/g, /<dot\b[^>]*\/>|<dot\b[^>]*>\s*<\/dot>/g]) {
        for (const mm of t.matchAll(re)) at = Math.max(at, mm.index + mm[0].length);
      }
      if (at < 0) for (const tagEnd of ['</voice>', '</duration>', '</pitch>']) { const j = t.lastIndexOf(tagEnd); if (j >= 0) { at = j + tagEnd.length; break; } }
      if (at < 0) at = t.length - 7;
      t = t.slice(0, at) + tag + t.slice(at);
    }
    parts.push(musicxml.slice(pos, sp.start), t);
    pos = sp.end;
  });
  parts.push(musicxml.slice(pos));
  return { xml: parts.join(''), vorzeichen: addAccidental.size, akkordBalken: dropBeam.size, pausen: restType.size, tuolen: tuolenGruppen };
}

/** Dauer in Vierteln → [MusicXML-Notenwert, Punkte] (bis zwei Punkte), sonst null. */
function typeForQuarters(q) {
  const TYPES = [['breve', 8], ['whole', 4], ['half', 2], ['quarter', 1], ['eighth', 0.5], ['16th', 0.25], ['32nd', 0.125], ['64th', 0.0625], ['128th', 0.03125]];
  for (const [t, base] of TYPES) for (let dots = 0; dots <= 2; dots++) if (Math.abs(base * (2 - 1 / 2 ** dots) - q) < 1e-6) return [t, dots];
  return null;
}

/** MusicXML in Verovio laden (deterministische IDs). */
async function loadScore(musicxml, options, { vorbereiten = true } = {}) {
  const { toolkit: tk, version } = await loadVerovio();
  const prep = vorbereiten ? prepareMusicXml(musicxml) : { xml: musicxml, vorzeichen: 0, akkordBalken: 0, pausen: 0, tuolen: 0 };
  tk.resetOptions();
  tk.setOptions({ ...options, xmlIdSeed: 1 });
  tk.resetXmlIdSeed(1);
  if (!tk.loadData(prep.xml)) throw new Error(`Verovio konnte die MusicXML nicht laden: ${tk.getLog().trim().slice(0, 300)}`);
  const vorbereitung = { vorzeichen: prep.vorzeichen, akkordBalken: prep.akkordBalken, pausen: prep.pausen, tuolen: prep.tuolen, ...(prep.hinweis ? { hinweis: prep.hinweis } : {}) };
  return { tk, version, vorbereitung };
}

// ---------------------------------------------------------------------------------------------
// SVG → Graubild
// ---------------------------------------------------------------------------------------------

const registeredFonts = new Map(); // Schlüssel (Familie|Gewicht|Stil|Länge|Anfang) → Alias
const FONT_PREFIX = 'LeggioVrv-';

/**
 * Verovio-SVG für @napi-rs/canvas aufbereiten: eingebettete @font-face-Schriften registrieren (Skia
 * liest kein CSS-@font-face) und die Familien im SVG auf die registrierten Namen umstellen.
 */
export function prepareSvg(svg) {
  const C = loadCanvas();
  const families = new Set();
  const re = /@font-face\s*\{\s*font-family:\s*['"]([^'"]+)['"];\s*src:\s*url\(data:[^;,]+(?:;charset=[^;,]+)?;base64,([A-Za-z0-9+/=\s]+)\)\s*(?:format\([^)]*\))?;\s*font-weight:\s*(\w+);\s*font-style:\s*(\w+);?\s*\}/g;
  for (const m of svg.matchAll(re)) {
    const [, family, b64, weight, style] = m;
    families.add(family);
    const key = `${family}|${weight}|${style}|${b64.length}|${b64.slice(0, 64)}`;
    if (registeredFonts.has(key)) continue;
    const buf = Buffer.from(b64.replace(/\s+/g, ''), 'base64');
    const fk = C.GlobalFonts.register(buf, FONT_PREFIX + family, { weight: weight === 'bold' ? 700 : 400, style: style === 'italic' ? 'italic' : 'normal' });
    if (!fk) throw new Error(`Schrift ${family} (${weight}/${style}) aus dem Verovio-SVG ließ sich nicht registrieren`);
    registeredFonts.set(key, FONT_PREFIX + family);
  }
  for (const v of registeredFonts.values()) families.add(v.slice(FONT_PREFIX.length));
  let out = svg.replace(/<style type="text\/css">\s*@font-face[\s\S]*?<\/style>/g, '');
  out = out.replace(/font-family="([^"]*)"/g, (m, list) => `font-family="${list.split(',').map((n) => {
    const name = n.trim().replace(/^['"]|['"]$/g, '');
    return families.has(name) ? FONT_PREFIX + name : n.trim();
  }).join(', ')}"`);
  return out;
}

/**
 * Dem Event-Loop einen Durchlauf gönnen. @napi-rs/canvas gibt Pixelpuffer (getImageData, Image)
 * erst in N-API-Finalizern frei, und die laufen nach einer GC nur, wenn der Loop weiterkommt –
 * in einer Seitenschleife aus lauter await auf sofort erfüllte Promises wuchs der Prozess sonst um
 * ~20 MB je Seite (gemessen, auch mit erzwungener GC).
 */
const atmen = () => new Promise((r) => setImmediate(r));

/**
 * Wiederverwendete Canvas je Zweck: @napi-rs/canvas hält Pixel im nativen Speicher, den V8 nicht
 * sieht – neue Canvas je Seite ließen den Prozess bei vielen Seiten auf Gigabytes wachsen.
 */
const canvasPool = new Map();
function pooledCanvas(zweck, width, height) {
  const C = loadCanvas();
  const c = canvasPool.get(zweck);
  if (c && c.width === width && c.height === height) return c;
  const neu = C.createCanvas(width, height);
  canvasPool.set(zweck, neu);
  return neu;
}

/** Seitengröße eines Verovio-SVG in mm (scale 100: 1 px = 0,1 mm; mmOutput: Angaben in mm). */
function svgSizeMm(svg) {
  const m = svg.match(/<svg[^>]*?\swidth="([\d.]+)(px|mm)?"[^>]*?\sheight="([\d.]+)(px|mm)?"/);
  if (!m) return { w: 210, h: 297 };
  const f = m[2] === 'mm' ? 1 : 0.1;
  return { w: Number(m[1]) * f, h: Number(m[3]) * f };
}

/**
 * Ein Verovio-SVG mit `dpi` rastern → Graubild (Uint8Array, 255 = weiß).
 * @returns {{data:Uint8Array,width:number,height:number,mm:{w:number,h:number}}}
 */
export async function rasterSvg(svg, dpi = 300) {
  const C = loadCanvas();
  const mm = svgSizeMm(svg);
  const width = Math.round((mm.w / MM_PRO_ZOLL) * dpi), height = Math.round((mm.h / MM_PRO_ZOLL) * dpi);
  const img = new C.Image();
  img.src = Buffer.from(prepareSvg(svg));
  if (img.decode) await img.decode();
  const cv = pooledCanvas('raster', width, height);
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  img.src = Buffer.alloc(0); // natives SVG-Abbild sofort freigeben, nicht erst im Finalizer
  return { ...canvasToGray(ctx, width, height), mm };
}

function canvasToGray(ctx, width, height) {
  const data = new Uint8Array(width * height);
  // streifenweise lesen, damit nicht die ganze Seite als RGBA zusätzlich im Speicher liegt
  const band = 256;
  for (let y0 = 0; y0 < height; y0 += band) {
    const h = Math.min(band, height - y0);
    const rgba = ctx.getImageData(0, y0, width, h).data;
    for (let i = 0, p = y0 * width; i < rgba.length; i += 4, p++) {
      data[p] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29 + 128) >> 8;
    }
  }
  return { data, width, height };
}

/** PDF-Seiten mit pdf.js rastern (für degrade({pdf})). */
async function rasterPdf(bytes, dpi) {
  const { loadRenderLibs } = await import('../bench/render.mjs');
  const { canvas: C, pdfjs, fonts, wasm } = await loadRenderLibs();
  // wasmUrl: Bild-Dekoder für Fax-/JPEG-2000-Scans (IMSLP), sonst bleiben solche Seiten weiß
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, standardFontDataUrl: fonts, wasmUrl: wasm, verbosity: 0 });
  const doc = await task.promise;
  const out = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: dpi / 72 });
      const cv = C.createCanvas(Math.round(vp.width), Math.round(vp.height));
      const ctx = cv.getContext('2d');
      await page.render({ canvas: cv, canvasContext: ctx, viewport: vp, background: 'rgb(255,255,255)' }).promise;
      out.push({ ...canvasToGray(ctx, cv.width, cv.height), mm: { w: vp1.width / PT_PRO_MM, h: vp1.height / PT_PRO_MM } });
      page.cleanup();
      await atmen();
    }
  } finally {
    await task.destroy();
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Graubild → PDF
// ---------------------------------------------------------------------------------------------

/** Graubild → JPEG (über @napi-rs/canvas; JPEG ist dort immer dreikanalig). */
function grayToJpeg(gray, quality) {
  return grayToCanvas(gray).toBuffer('image/jpeg', quality);
}

/** Graubild in die wiederverwendete Ausgabe-Canvas schreiben (streifenweise). */
function grayToCanvas(gray) {
  const { width, height, data } = gray;
  const cv = pooledCanvas('ausgabe', width, height);
  const ctx = cv.getContext('2d');
  const band = 256;
  for (let y0 = 0; y0 < height; y0 += band) {
    const h = Math.min(band, height - y0);
    const id = ctx.createImageData(width, h);
    const d = id.data;
    for (let i = 0, p = y0 * width; i < d.length; i += 4, p++) { d[i] = d[i + 1] = d[i + 2] = data[p]; d[i + 3] = 255; }
    ctx.putImageData(id, 0, y0);
  }
  return cv;
}

/**
 * PDF aus Seitenbildern. bild = {gray, mm, jpeg?: Qualität}: mit jpeg als JPEG, sonst verlustfrei
 * als 8-Bit-Graustufen (DeviceGray, Flate).
 */
async function imagesToPdf(bilder, { titel = '' } = {}) {
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = await loadPdfLib();
  const doc = await PDFDocument.create();
  doc.setProducer('Leggio tools/korpus');
  doc.setCreator('Leggio tools/korpus (Verovio)');
  if (titel) doc.setTitle(titel);
  // feste Daten, damit gleiche Eingaben byte-gleiche PDFs geben
  const fest = new Date(Date.UTC(2026, 0, 1));
  doc.setCreationDate(fest); doc.setModificationDate(fest);
  for (const b of bilder) {
    const wPt = b.mm.w * PT_PRO_MM, hPt = b.mm.h * PT_PRO_MM;
    const page = doc.addPage([wPt, hPt]);
    if (b.jpeg) {
      const img = await doc.embedJpg(grayToJpeg(b.gray, b.jpeg));
      page.drawImage(img, { x: 0, y: 0, width: wPt, height: hPt });
    } else {
      const stream = doc.context.stream(deflateSync(b.gray.data, { level: 6 }), {
        Type: 'XObject', Subtype: 'Image', Width: b.gray.width, Height: b.gray.height,
        ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode',
      });
      const ref = doc.context.register(stream);
      const name = page.node.newXObject('Bild', ref);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(wPt, 0, 0, hPt, 0, 0), drawObject(name), popGraphicsState());
    }
    await atmen();
  }
  return doc.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------------------------
// Öffentliche Schnittstelle: rendern und stören
// ---------------------------------------------------------------------------------------------

/**
 * MusicXML → PDF (A4, verlustfreie Graustufen-Rasterseiten mit `dpi`, Standard 300) und die SVG-Seiten.
 * @param {string} musicxml
 * @param {{engine?:'verovio', seed?:number, layout?:object, dpi?:number, titel?:string, vorbereiten?:boolean}} [o]
 *   seed 1 = Grundlayout, andere Seeds = Layout-Varianten (layoutFor); layout = Verovio-Optionen;
 *   vorbereiten: fehlende Versetzungszeichen ergänzen, Akkord-Balken bereinigen (prepareMusicXml)
 * @returns {Promise<{pdf:Uint8Array, pages:number, svgs:string[], layout:object, version:string, vorbereitung:object}>}
 */
export async function renderMusicXml(musicxml, { engine = 'verovio', seed = 1, layout = {}, dpi = 300, titel = '', vorbereiten = true } = {}) {
  if (engine !== 'verovio') throw new Error(`Unbekannte Satz-Engine „${engine}“ (nur verovio)`);
  const opts = layoutFor(seed, layout);
  const { tk, version, vorbereitung } = await loadScore(musicxml, opts, { vorbereiten });
  const n = tk.getPageCount();
  const svgs = [];
  for (let p = 1; p <= n; p++) svgs.push(tk.renderToSVG(p));
  const bilder = [];
  for (const svg of svgs) {
    const g = await rasterSvg(svg, dpi);
    bilder.push({ gray: g, mm: g.mm });
    await atmen();
  }
  const pdf = await imagesToPdf(bilder, { titel });
  return { pdf, pages: n, svgs, layout: opts, version, vorbereitung };
}

/**
 * Scan-Störungen anwenden: rastern (dpi), stören (Profil, je Seite eigene Werte per Seed), als
 * JPEG-Bild-PDF ausgeben.
 * @param {{svgs?:string[], pdf?:Uint8Array}} input
 * @param {string|object} profil  Name aus PROFILE oder eigenes Profil
 * @param {{seed?:number, dpi?:number, titel?:string, pngs?:boolean}} [o]  pngs: zusätzlich PNG je Seite (zum Ansehen)
 * @returns {Promise<{pdf:Uint8Array, pages:number, parameter:object[], pngs?:Buffer[]}>}
 */
export async function degrade(input, profil, { seed = 1, dpi = 200, titel = '', pngs = false } = {}) {
  const p = resolveProfile(profil);
  let seiten;
  if (input?.svgs?.length) seiten = input.svgs.map((svg) => ({ svg }));
  else if (input?.pdf) seiten = await rasterPdf(input.pdf, dpi);
  else throw new Error('degrade: {svgs} oder {pdf} angeben');
  const bilder = [], parameter = [], bilderPng = [];
  for (let i = 0; i < seiten.length; i++) {
    const page = i + 1;
    const g = seiten[i].svg ? await rasterSvg(seiten[i].svg, dpi) : seiten[i];
    const s = sampleParams(p, { seed, page, dpi });
    const out = degradeGray(g, s, { seed, page });
    bilder.push({ gray: out, mm: g.mm, jpeg: s.jpeg });
    parameter.push(s);
    if (pngs) bilderPng.push(grayToPng(out));
    await atmen();
  }
  const pdf = await imagesToPdf(bilder, { titel });
  return { pdf, pages: seiten.length, parameter, ...(pngs ? { pngs: bilderPng } : {}) };
}

const CRC_TABELLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABELLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(typ, daten) {
  const kopf = Buffer.alloc(8);
  kopf.writeUInt32BE(daten.length, 0);
  kopf.write(typ, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([kopf.subarray(4), daten])), 0);
  return Buffer.concat([kopf, daten, crc]);
}

/**
 * Graubild → 8-Bit-Graustufen-PNG (nur zum Ansehen). Eigener Kodierer über zlib statt
 * canvas.toBuffer('image/png'): der wuchs bei jeder Seite um ~20 MB nativen Speicher.
 */
export function grayToPng(gray) {
  const { width, height, data } = gray;
  const roh = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    roh[y * (width + 1)] = 0; // Filter „None“
    roh.set(data.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8 Bit, Graustufen
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(roh, { level: 6 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Treue-Prüfung: MEI aus Verovio → MusicXML der sichtbaren Noten → Vergleich mit der Referenz
// ---------------------------------------------------------------------------------------------

const DIV = 10080; // Teilungen je Viertel: teilbar durch 2^5·3^2·5·7 (Triolen, Quintolen, Septolen, 128tel)
const DUR_Q = { long: 16, breve: 8, 1: 4, 2: 2, 4: 1, 8: 0.5, 16: 0.25, 32: 0.125, 64: 0.0625, 128: 0.03125, 256: 0.015625 };
const DUR_TYPE = { long: 'long', breve: 'breve', 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd', 64: '64th', 128: '128th', 256: '256th' };
const ACC = { s: 1, f: -1, ss: 2, x: 2, ff: -2, xs: 3, ts: 3, tf: -3, n: 0, nf: -1, ns: 1, su: 1, sd: 1, fu: -1, fd: -1, nu: 0, nd: 0 };
const SHARPS = ['f', 'c', 'g', 'd', 'a', 'e', 'b'];
const FLATS = ['b', 'e', 'a', 'd', 'g', 'c', 'f'];

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const kid = (n, name) => (n ? n.children.find((c) => c.name === name) || null : null);
const idOf = (n) => n.attrs['xml:id'] || n.attrs.id || '';
const ref = (s) => (s || '').replace(/^#/, '');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** keySig @sig („3s“, „2f“, „0“) bzw. keyAccid-Kinder → {pname: alter} */
function parseKeySig(sig, node) {
  const out = {};
  const m = /^(\d+)([sf])$/.exec(sig || '');
  if (m) {
    const n = Math.min(7, Number(m[1]));
    for (let i = 0; i < n; i++) out[(m[2] === 's' ? SHARPS : FLATS)[i]] = m[2] === 's' ? 1 : -1;
  }
  for (const ka of kids(node, 'keyAccid')) if (ka.attrs.pname && ACC[ka.attrs.accid] !== undefined) out[ka.attrs.pname] = ACC[ka.attrs.accid];
  return out;
}

function keyOfDef(def) {
  const ks = kid(def, 'keySig');
  if (ks) return parseKeySig(ks.attrs.sig, ks);
  if (def.attrs['key.sig'] !== undefined) return parseKeySig(def.attrs['key.sig'], null);
  return null;
}

function meterOfDef(def) {
  const ms = kid(def, 'meterSig');
  const count = ms ? ms.attrs.count : def.attrs['meter.count'];
  const unit = ms ? ms.attrs.unit : def.attrs['meter.unit'];
  if (!count || !unit) return null;
  const c = String(count).split('+').reduce((a, x) => a + Number(x), 0);
  return c > 0 && Number(unit) > 0 ? [c, Number(unit)] : null;
}

/** Alle Nachfahren mit Namen (Tiefensuche, Dokumentreihenfolge). */
function descend(node, name, out = []) {
  for (const c of node.children) { if (c.name === name) out.push(c); if (c.children?.length) descend(c, name, out); }
  return out;
}

/**
 * Verovio-MEI → MusicXML der *gezeichneten* Noten (ein Part, alle Notenzeilen).
 * @param {string} meiText
 * @param {{drawn?:Set<string>|null}} [o] drawn: IDs der Noten, die im SVG vorkommen (sonst alle sichtbaren)
 * @returns {{xml:string, stats:{noten:number, nichtGezeichnet:number, vorzeichenAbweichung:number, takte:number}}}
 */
export function meiToMusicXml(meiText, { drawn = null } = {}) {
  const root = parseXML(meiText);
  const score = descend(root, 'score')[0];
  if (!score) throw new Error('MEI ohne <score>');
  const staffOrder = []; // MEI staff@n in Reihenfolge
  const keyByStaff = new Map(); // n → {pname: alter}
  const ppqByStaff = new Map();
  let meter = [4, 4], meterChanged = true;
  const applyStaffDef = (sd) => {
    const n = sd.attrs.n;
    if (!staffOrder.includes(n)) staffOrder.push(n);
    const k = keyOfDef(sd);
    if (k) keyByStaff.set(n, k);
    if (sd.attrs.ppq) ppqByStaff.set(n, Number(sd.attrs.ppq));
    const mt = meterOfDef(sd);
    if (mt && mt.join('/') !== meter.join('/')) { meter = mt; meterChanged = true; }
  };
  const applyScoreDef = (sd) => {
    // Tonart am scoreDef gilt für alle Zeilen, eigene staffDef-Tonarten gehen vor
    const k = keyOfDef(sd);
    const mt = meterOfDef(sd);
    if (mt && mt.join('/') !== meter.join('/')) { meter = mt; meterChanged = true; }
    const defs = descend(sd, 'staffDef');
    for (const def of defs) if (!staffOrder.includes(def.attrs.n)) staffOrder.push(def.attrs.n);
    if (k) for (const n of staffOrder) keyByStaff.set(n, k);
    for (const def of defs) applyStaffDef(def);
  };

  // Haltebögen (auch über Taktgrenzen) und Fingersätze vorab einsammeln
  const tieEnd = new Map(); // endid → startid
  const tieStart = new Set();
  for (const t of descend(score, 'tie')) { const s = ref(t.attrs.startid), e = ref(t.attrs.endid); if (s && e) { tieEnd.set(e, s); tieStart.add(s); } }
  const fingers = new Map(); // note/chord id → [ziffern]
  for (const f of descend(score, 'fing')) {
    const s = ref(f.attrs.startid);
    const txt = (f.text + descend(f, 'rend').map((r) => r.text).join('')).trim();
    if (s && txt) { if (!fingers.has(s)) fingers.set(s, []); fingers.get(s).push(txt); }
  }

  // Oktavierungslinien (8va/8vb …): sichtbare Oktave = geschriebene + Linie, nur wenn die Linie da ist
  const octStart = new Map(); // startid → {staff, shift, endid}
  for (const o of descend(score, 'octave')) {
    const s = ref(o.attrs.startid);
    if (!s) continue;
    const n = { 8: 1, 15: 2, 22: 3 }[o.attrs.dis] || 0;
    octStart.set(s, { staff: o.attrs.staff || null, shift: o.attrs['dis.place'] === 'below' ? -n : n, endid: ref(o.attrs.endid) || s });
  }
  const octActive = new Map(); // staff → {shift, endid}

  const visAlter = new Map(); // note id → sichtbare Alteration (für Haltebogen-Enden)
  const lastTieByPitch = new Map(); // für @tie-Attribute: "staff|pname|oct" → note id
  let noten = 0, nichtGezeichnet = 0, vorzeichenAbweichung = 0, oktavAbweichung = 0;
  const measuresXml = [];

  const doMeasure = (m) => {
    // tupletSpan: Verhältnis auf Ereignisse zwischen startid und endid
    const spans = kids(m, 'tupletSpan').map((t) => ({ s: ref(t.attrs.startid), e: ref(t.attrs.endid), num: Number(t.attrs.num) || 1, numbase: Number(t.attrs.numbase) || 1 }));
    const layers = []; // {staff, layer, events:[...]}
    for (const st of kids(m, 'staff')) {
      const staffN = st.attrs.n;
      if (!staffOrder.includes(staffN)) staffOrder.push(staffN);
      for (const ly of kids(st, 'layer')) {
        const events = [];
        const walk = (node, ratio, grace) => {
          for (const el of node.children) {
            const g = grace || el.attrs.grace;
            switch (el.name) {
              case 'note': case 'chord': case 'rest': case 'space': case 'mRest': case 'mSpace':
                events.push({ el, ratio, grace: g, ids: [idOf(el), ...(el.name === 'chord' ? kids(el, 'note').map(idOf) : [])] });
                break;
              case 'tuplet':
                walk(el, ratio * ((Number(el.attrs.numbase) || 1) / (Number(el.attrs.num) || 1)), g);
                break;
              case 'fTrem': {
                // Tremolo zwischen zwei Noten: beide teilen sich die Dauer
                const before = events.length;
                walk(el, ratio * 0.5, g);
                for (let i = before; i < events.length; i++) events[i].fTrem = true;
                break;
              }
              case 'beam': case 'bTrem': case 'graceGrp': case 'ligature': case 'syllable':
                walk(el, ratio, g);
                break;
              case 'app': { const c = kid(el, 'lem') || kid(el, 'rdg'); if (c) walk(c, ratio, g); break; }
              case 'choice': { const c = el.children[0]; if (c) walk(c, ratio, g); break; }
              case 'keySig': {
                // Tonartwechsel mitten im Takt
                const k = parseKeySig(el.attrs.sig, el);
                events.push({ keyChange: k, ratio, ids: [] });
                break;
              }
              default: break;
            }
          }
        };
        walk(ly, 1, null);
        layers.push({ staff: staffN, layer: ly.attrs.n || '1', events });
      }
    }
    // tupletSpans anwenden
    for (const sp of spans) {
      for (const L of layers) {
        const i0 = L.events.findIndex((e) => e.ids.includes(sp.s));
        const i1 = L.events.findIndex((e) => e.ids.includes(sp.e));
        if (i0 < 0 || i1 < i0) continue;
        for (let i = i0; i <= i1; i++) L.events[i].ratio *= sp.numbase / sp.num;
      }
    }
    // Einsätze berechnen und Noten sammeln
    const nominal = Math.round((meter[0] * 4 * DIV) / meter[1]);
    const notesFlat = []; // für die Vorzeichenregel: {staffKey, onset, grace, order, note}
    let order = 0;
    for (const L of layers) {
      let cursor = 0;
      for (const ev of L.events) {
        if (ev.keyChange) { ev.onset = cursor; continue; }
        const el = ev.el;
        let durDiv = 0;
        if (el.name === 'mRest' || el.name === 'mSpace') durDiv = nominal;
        else {
          const d = el.attrs.dur;
          let q = DUR_Q[d];
          if (q === undefined) {
            const ppq = ppqByStaff.get(L.staff);
            const dp = Number(el.attrs['dur.ppq']);
            q = ppq && Number.isFinite(dp) ? dp / ppq : 0;
          } else {
            const dots = Number(el.attrs.dots) || 0;
            q *= 2 - 1 / 2 ** dots;
          }
          durDiv = Math.round(q * DIV * ev.ratio);
        }
        if (ev.grace) durDiv = 0;
        ev.onset = cursor; ev.durDiv = durDiv;
        cursor += durDiv;
        if (el.name === 'note' || el.name === 'chord') {
          const ns = el.name === 'chord' ? kids(el, 'note') : [el];
          ev.notes = [];
          for (const n of ns) {
            const nid = idOf(n);
            const hidden = n.attrs.visible === 'false' || el.attrs.visible === 'false'; // Stichnoten (cue) sind gezeichnet und zählen mit
            const isDrawn = !hidden && (!drawn || drawn.has(nid));
            if (!isDrawn) { nichtGezeichnet++; continue; }
            if (!n.attrs.pname || n.attrs.oct === undefined) continue;
            const accidEl = kid(n, 'accid');
            const written = n.attrs.accid ?? accidEl?.attrs.accid ?? null;
            const ges = n.attrs['accid.ges'] ?? accidEl?.attrs['accid.ges'] ?? null;
            const note = {
              id: nid, pname: n.attrs.pname, oct: Number(n.attrs.oct), octGes: Number(n.attrs['oct.ges'] ?? n.attrs.oct), written, ges,
              visStaff: n.attrs.staff || el.attrs.staff || L.staff, tieAttr: n.attrs.tie || el.attrs.tie || null,
            };
            ev.notes.push(note);
            notesFlat.push({ ev, note, order: order++ });
          }
        }
      }
      L.length = cursor;
    }
    // Sichtbare Tonhöhe: Tonart + Versetzungszeichen (gelten bis Taktende für dieselbe Linie/Oktave
    // auf derselben Notenzeile) + Haltebögen; zeitlich sortiert über alle Stimmen einer Zeile.
    notesFlat.sort((a, b) => a.ev.onset - b.ev.onset || (a.ev.grace ? 0 : 1) - (b.ev.grace ? 0 : 1) || a.order - b.order);
    const state = new Map(); // "staff|pname|oct" → alter
    const keyNow = new Map(staffOrder.map((n) => [n, keyByStaff.get(n) || {}]));
    for (const L of layers) for (const ev of L.events) if (ev.keyChange) ev.staff = L.staff;
    const keyChanges = layers.flatMap((L) => L.events.filter((e) => e.keyChange));
    // Einsatz jedes Ereignisses (auch Pausen), um Oktavlinien zu beenden, die auf einer Pause enden
    const onsetOfId = new Map();
    for (const L of layers) for (const e of L.events) for (const id of e.ids) onsetOfId.set(id, e.onset);
    for (const { ev, note } of notesFlat) {
      for (const kc of keyChanges) if (kc.onset <= ev.onset && kc.staff === note.visStaff) keyNow.set(kc.staff, kc.keyChange);
      const os = octStart.get(note.id) || octStart.get(idOf(ev.el));
      if (os) octActive.set(os.staff || note.visStaff, os);
      let oa = octActive.get(note.visStaff);
      if (oa && onsetOfId.has(oa.endid) && ev.onset > onsetOfId.get(oa.endid) && !os) { octActive.delete(note.visStaff); oa = null; }
      note.octVis = note.oct + (oa ? oa.shift : 0);
      if (oa && (oa.endid === note.id || oa.endid === idOf(ev.el))) octActive.delete(note.visStaff);
      if (note.octVis !== note.octGes) oktavAbweichung++;
      const sk = `${note.visStaff}|${note.pname}|${note.oct}`;
      let alter;
      let startId = tieEnd.get(note.id);
      if (!startId && (note.tieAttr === 't' || note.tieAttr === 'm')) startId = lastTieByPitch.get(sk);
      if (note.written !== null && ACC[note.written] !== undefined) { alter = ACC[note.written]; state.set(sk, alter); }
      else if (startId && visAlter.has(startId)) alter = visAlter.get(startId);
      else if (state.has(sk)) alter = state.get(sk);
      else alter = (keyNow.get(note.visStaff) || {})[note.pname] || 0;
      note.alter = alter;
      note.tieStop = !!startId;
      note.tieStart = tieStart.has(note.id) || note.tieAttr === 'i' || note.tieAttr === 'm';
      visAlter.set(note.id, alter);
      if (note.tieStart) lastTieByPitch.set(sk, note.id);
      const gesAlter = note.ges !== null && ACC[note.ges] !== undefined ? ACC[note.ges] : alter;
      if (gesAlter !== alter) vorzeichenAbweichung++;
      noten++;
    }
    for (const [n, k] of keyNow) keyByStaff.set(n, k);
    for (const [st, oa] of octActive) if (onsetOfId.has(oa.endid)) octActive.delete(st);

    // MusicXML-Takt schreiben
    const staffIdx = (n) => Math.max(0, staffOrder.indexOf(n)) + 1;
    let xml = `<measure number="${esc(m.attrs.n || measuresXml.length + 1)}">`;
    if (measuresXml.length === 0 || meterChanged) {
      xml += `<attributes>${measuresXml.length === 0 ? `<divisions>${DIV}</divisions><staves>${Math.max(1, staffOrder.length)}</staves>` : ''}<time><beats>${meter[0]}</beats><beat-type>${meter[1]}</beat-type></time></attributes>`;
      meterChanged = false;
    }
    let pos = 0;
    for (const L of layers) {
      if (pos > 0) xml += `<backup><duration>${pos}</duration></backup>`;
      pos = 0;
      const voice = `${staffIdx(L.staff)}${L.layer}`;
      for (const ev of L.events) {
        if (ev.keyChange) continue;
        const el = ev.el;
        const typeOf = (e) => DUR_TYPE[e.attrs.dur] || 'quarter';
        const dots = '<dot/>'.repeat(Number(el.attrs.dots) || 0);
        if (el.name === 'space' || el.name === 'mSpace') {
          if (ev.durDiv > 0) xml += `<forward><duration>${ev.durDiv}</duration></forward>`;
        } else if (el.name === 'rest' || el.name === 'mRest') {
          if (ev.grace) continue;
          xml += `<note><rest${el.name === 'mRest' ? ' measure="yes"' : ''}/><duration>${ev.durDiv}</duration><voice>${voice}</voice>${el.name === 'rest' ? `<type>${typeOf(el)}</type>${dots}` : ''}<staff>${staffIdx(L.staff)}</staff></note>`;
        } else {
          const chordFing = el.name === 'chord' ? fingers.get(idOf(el)) || [] : [];
          ev.notes.forEach((nt, i) => {
            const fs = [...(fingers.get(nt.id) || []), ...(i === 0 ? chordFing : [])];
            xml += '<note>' + (ev.grace ? '<grace/>' : '') + (i > 0 ? '<chord/>' : '')
              + `<pitch><step>${nt.pname.toUpperCase()}</step>${nt.alter ? `<alter>${nt.alter}</alter>` : ''}<octave>${nt.octVis}</octave></pitch>`
              + (ev.grace ? '' : `<duration>${ev.durDiv}</duration>`)
              + (nt.tieStop ? '<tie type="stop"/>' : '') + (nt.tieStart ? '<tie type="start"/>' : '')
              + `<voice>${voice}</voice><type>${typeOf(el)}</type>${dots}<staff>${staffIdx(nt.visStaff)}</staff>`
              + (fs.length ? `<notations><technical>${fs.map((f) => `<fingering>${esc(f)}</fingering>`).join('')}</technical></notations>` : '')
              + '</note>';
          });
          // Akkord ohne gezeichnete Noten (alle unsichtbar): Zeit trotzdem weiterzählen
          if (!ev.notes.length && !ev.grace && ev.durDiv > 0) xml += `<forward><duration>${ev.durDiv}</duration></forward>`;
        }
        pos += ev.grace ? 0 : ev.durDiv;
      }
    }
    xml += '</measure>';
    measuresXml.push(xml);
  };

  const walkScore = (node) => {
    for (const el of node.children) {
      switch (el.name) {
        case 'scoreDef': applyScoreDef(el); break;
        case 'staffDef': applyStaffDef(el); break;
        case 'measure': doMeasure(el); break;
        case 'section': case 'ending': case 'lem': case 'add': case 'corr': case 'reg': case 'supplied':
          walkScore(el); break;
        case 'app': { const c = kid(el, 'lem') || kid(el, 'rdg'); if (c) walkScore(c); break; }
        case 'choice': { const c = el.children[0]; if (c) walkScore(c); break; }
        default: break;
      }
    }
  };
  walkScore(score);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Verovio</part-name></score-part></part-list><part id="P1">${measuresXml.join('\n')}</part></score-partwise>\n`;
  return { xml, stats: { noten, nichtGezeichnet, vorzeichenAbweichung, oktavAbweichung, takte: measuresXml.length } };
}

/** Zahl der Schlüsselwechsel (nach dem ersten Schlüssel je Notenzeile) in der Referenz-MusicXML. */
function clefChangesMusicXml(text) {
  const root = parseXML(text);
  let n = 0;
  for (const part of kids(root, 'part')) {
    const last = new Map();
    for (const m of kids(part, 'measure')) {
      for (const a of kids(m, 'attributes')) {
        for (const c of kids(a, 'clef')) {
          const st = c.attrs.number || '1';
          const k = `${kid(c, 'sign')?.text.trim()}|${kid(c, 'line')?.text.trim() || ''}|${kid(c, 'clef-octave-change')?.text.trim() || '0'}`;
          if (last.has(st) && last.get(st) !== k) n++;
          last.set(st, k);
        }
      }
    }
  }
  return n;
}

/** Zahl der Schlüsselwechsel im Verovio-MEI (staffDef und <clef> in den Stimmen). */
function clefChangesMei(meiText) {
  const root = parseXML(meiText);
  const score = descend(root, 'score')[0];
  const last = new Map();
  let n = 0;
  const note = (staff, c) => {
    if (!c) return;
    const dis = c.attrs.dis ? `${c.attrs.dis}${c.attrs['dis.place'] || ''}` : '0';
    const k = `${c.attrs.shape}|${c.attrs.line || ''}|${dis}`;
    if (last.has(staff) && last.get(staff) !== k) n++;
    last.set(staff, k);
  };
  const walk = (node, staff) => {
    for (const el of node.children) {
      if (el.name === 'staffDef') {
        const c = kid(el, 'clef') || (el.attrs['clef.shape'] ? { attrs: { shape: el.attrs['clef.shape'], line: el.attrs['clef.line'], dis: el.attrs['clef.dis'], 'dis.place': el.attrs['clef.dis.place'] } } : null);
        note(el.attrs.n, c);
      } else if (el.name === 'staff') walk(el, el.attrs.n);
      else if (el.name === 'clef' && staff) note(el.attrs.staff || staff, el);
      else if (el.children?.length) walk(el, staff);
    }
  };
  if (score) walk(score, null);
  return n;
}

/** IDs aller Elemente mit class="note" in den SVG-Seiten. */
function drawnNoteIds(svgs) {
  const ids = new Set();
  for (const svg of svgs) for (const m of svg.matchAll(/<g\b[^>]*?\bid="([^"]+)"[^>]*?\bclass="note\b[^"]*"/g)) ids.add(m[1]);
  return ids;
}

/**
 * Schwellen der Treue-Prüfung. Begründung: Ein Testfall taugt nur, wenn der Satz die Referenz zeigt.
 * Die OMR-Fehlerraten, um die es geht, liegen bei 0,5–30 % der Noten; eine Satzabweichung unter
 * 0,5 % (≤ 1 Note auf 200) verschiebt eine gemessene F1 um höchstens ~0,005 – darüber würden
 * OMR-Fehler vorgetäuscht oder echte verdeckt. Vorschläge und Fingersätze sind seltener (eine
 * Abweichung kostet in kurzen Stücken schnell 2–5 %), daher 0,95; Benchmark B misst sie getrennt.
 */
export const TREUE_SCHWELLEN = Object.freeze({
  noten: 0.995, // F1 der Anschläge (Tonhöhe + Einsatz), wie im Benchmark
  notenwerte: 0.995, // Anteil der Noten mit richtigem gezeichnetem Notenwert
  vorschlaege: 0.95, // Recall und Precision der Vorschlagsnoten (je Takt, Tonhöhe)
  fingersatz: 0.95, // Recall und Precision der Fingersätze
});

/**
 * Zeigt das gerenderte Notenbild dieselben Noten wie die Referenz?
 * @param {string} musicxml Referenz
 * @param {{engine?:'verovio', seed?:number, layout?:object, schwellen?:object, vorbereiten?:boolean}} [o]
 *   vorbereiten muss zu renderMusicXml passen (Standard bei beiden: true)
 * @returns {Promise<{ok:boolean, f1:number, missing:number, extra:number, grund?:string, details:object, kandidat:string}>}
 *   missing = Referenz-Anschläge ohne gezeichnete Entsprechung, extra = gezeichnete ohne Entsprechung
 */
export async function checkFidelity(musicxml, { engine = 'verovio', seed = 1, layout = {}, schwellen = {}, vorbereiten = true } = {}) {
  if (engine !== 'verovio') throw new Error(`Unbekannte Satz-Engine „${engine}“ (nur verovio)`);
  const S = { ...TREUE_SCHWELLEN, ...schwellen };
  const { tk, vorbereitung } = await loadScore(musicxml, layoutFor(seed, layout), { vorbereiten });
  const log = tk.getLog();
  const svgs = [];
  for (let p = 1; p <= tk.getPageCount(); p++) svgs.push(tk.renderToSVG(p));
  const mei = tk.getMEI({ scoreBased: true });
  const { xml: kandidat, stats } = meiToMusicXml(mei, { drawn: drawnNoteIds(svgs) });
  const schluessel = { ref: clefChangesMusicXml(musicxml), gesetzt: clefChangesMei(mei) };
  const { quality: q, truth } = scoreCandidate(musicxml, kandidat);
  const n = q.notes;
  const exact = Math.round(n.recall * n.ref);
  // Notenwerte: Takte mit Fehlerart „Notenwert“ zählen nur, wenn Einsätze stimmen; zusätzlich je Note
  const durOk = durationAgreement(musicxml, kandidat);
  const gruende = [];
  if (n.f1 < S.noten) gruende.push(`Noten-F1 ${fmt(n.f1)} < ${fmt(S.noten)} (${n.ref - exact} Referenznoten nicht gezeichnet, ${n.cand - exact} gezeichnete Noten nicht in der Referenz)`);
  if (q.measures.missing || q.measures.extra) gruende.push(`Takte: ${q.measures.ref} in der Referenz, ${q.measures.cand} gesetzt (${q.measures.missing} fehlen, ${q.measures.extra} zusätzlich)`);
  if (durOk.anteil < S.notenwerte) gruende.push(`Notenwerte: nur ${fmt(durOk.anteil)} der Noten mit gleichem Notenwert (${durOk.falsch} abweichend)`);
  const g = q.grace;
  if (g.ref || g.cand) {
    const r = g.ref ? g.hit / g.ref : 0, p = g.cand ? g.hit / g.cand : 0;
    if (r < S.vorschlaege || p < S.vorschlaege) gruende.push(`Vorschlagsnoten: ${g.ref} in der Referenz, ${g.cand} gesetzt, ${g.hit} passend`);
  }
  const f = q.fingering;
  if (f.ref || f.cand) {
    const r = f.ref ? f.hit / f.ref : 0, p = f.cand ? f.hit / f.cand : 0;
    if (r < S.fingersatz || p < S.fingersatz) gruende.push(`Fingersätze: ${f.ref} in der Referenz, ${f.cand} gesetzt, ${f.hit} passend`);
  }
  const worst = [...truth.errors.entries()].slice(0, 8).map(([ci, art]) => `T.${ci + 1} ${art}`);
  if (gruende.length && worst.length) gruende.push(`betroffene Takte (gesetzt): ${worst.join(', ')}${truth.errors.size > 8 ? ' …' : ''}`);
  const ok = gruende.length === 0;
  // Hinweise ohne Einfluss auf ok: Verovio setzt Notenköpfe nach seinem eigenen Schlüssel, ein
  // weggelassener Schlüsselwechsel gibt also mehr Hilfslinien, aber keine falsche Tonhöhe.
  const hinweise = [];
  if (schluessel.ref !== schluessel.gesetzt) hinweise.push(`Schlüsselwechsel: ${schluessel.ref} in der Referenz, ${schluessel.gesetzt} im Satz (Tonhöhen stimmen trotzdem, nur andere Lage)`);
  if (stats.vorzeichenAbweichung) hinweise.push(`${stats.vorzeichenAbweichung} Noten klingen in Verovio anders, als sie gezeichnet sind (Vorzeichen)`);
  if (stats.oktavAbweichung) hinweise.push(`${stats.oktavAbweichung} Noten klingen in Verovio in anderer Oktave, als sie gezeichnet sind (Oktavierungslinie)`);
  if (stats.nichtGezeichnet) hinweise.push(`${stats.nichtGezeichnet} Noten sind unsichtbar oder fehlen im SVG`);
  return {
    ok, f1: n.f1, missing: n.ref - exact, extra: n.cand - exact,
    ...(ok ? {} : { grund: gruende.join('; ') }),
    hinweise,
    details: {
      seiten: svgs.length,
      noten: { ref: n.ref, gesetzt: n.cand, exakt: exact, f1: n.f1, nurTonhoehe: Math.round(n.pitchRecall * n.ref) - exact },
      takte: { ...q.measures, fehlerhaft: truth.errors.size, nachArt: truth.byType },
      notenwerte: durOk,
      vorschlaege: g,
      fingersatz: f,
      nichtGezeichnet: stats.nichtGezeichnet,
      vorzeichenAbweichung: stats.vorzeichenAbweichung,
      oktavAbweichung: stats.oktavAbweichung,
      schluessel,
      vorbereitung,
      verovioFehler: (log.match(/\[Error\][^\n]*/g) || []).map((x) => x.replace('[Error] ', '').trim()).filter((x, i, a) => a.indexOf(x) === i).slice(0, 10),
      schwellen: S,
    },
    kandidat,
  };
}

const fmt = (x) => (Number.isFinite(x) ? x.toFixed(3).replace('.', ',') : String(x));

/**
 * Notenwerte: je zugeordnetem Takt die Referenznoten (Tonhöhe@Einsatz), die auch gesetzt sind,
 * und davon der Anteil mit gleicher Dauer. Fehlende Noten zählt schon der Noten-F1.
 */
function durationAgreement(refText, candText) {
  const cmp = compareScores(refText, candText);
  const rm = extractNotes(refText).measures, cm = extractNotes(candText).measures;
  const key = (n) => `${n.midi}@${Math.round(n.onset * 48)}`;
  let gesamt = 0, falsch = 0;
  for (const pm of cmp.perMeasure) {
    if (pm.refIndex === null || pm.candIndex === null) continue;
    const cand = new Map();
    for (const n of cm[pm.candIndex]?.notes || []) {
      if (n.rest || n.grace || !Number.isFinite(n.midi) || n.tieStop) continue;
      const k = key(n); if (!cand.has(k)) cand.set(k, []); cand.get(k).push(Math.round(n.dur * 48));
    }
    for (const n of rm[pm.refIndex]?.notes || []) {
      if (n.rest || n.grace || !Number.isFinite(n.midi) || n.tieStop) continue;
      const list = cand.get(key(n));
      if (!list?.length) continue; // fehlende Noten zählt schon der Noten-F1
      gesamt++;
      const d = Math.round(n.dur * 48);
      const i = list.indexOf(d);
      if (i >= 0) list.splice(i, 1); else { falsch++; list.shift(); }
    }
  }
  return { geprueft: gesamt, falsch, anteil: gesamt ? (gesamt - falsch) / gesamt : 1 };
}

// ---------------------------------------------------------------------------------------------
// Kommandozeile
// ---------------------------------------------------------------------------------------------

async function main(argv) {
  const args = { profile: Object.keys(PROFILE), seed: 1, dpi: 200, layoutSeed: 1, aus: null, png: false };
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--aus') args.aus = argv[++i];
    else if (a === '--profile') args.profile = argv[++i].split(',').filter(Boolean);
    else if (a === '--seed') args.seed = Number(argv[++i]);
    else if (a === '--dpi') args.dpi = Number(argv[++i]);
    else if (a === '--layout-seed') args.layoutSeed = Number(argv[++i]);
    else if (a === '--png') args.png = true;
    else files.push(a);
  }
  if (!files.length) {
    console.log('Aufruf: node tools/korpus/render.mjs <stück.musicxml> [--aus ordner] [--profile sauber,leicht,mittel,stark] [--seed 1] [--dpi 200] [--layout-seed 1] [--png]');
    return 1;
  }
  const avail = await renderAvailable();
  if (!avail.verovio || !avail.raster || !avail.pdf) { console.error(avail.grund); return 1; }
  let fehler = 0;
  for (const f of files) {
    const xml = await readFile(f, 'utf8');
    const slug = basename(f).replace(/\.(musicxml|xml)$/i, '');
    const aus = resolve(args.aus || join(dirname(f), 'korpus'));
    await mkdir(aus, { recursive: true });
    const t0 = Date.now();
    const treue = await checkFidelity(xml, { seed: args.layoutSeed });
    console.log(`${slug}: Treue ${treue.ok ? 'ok' : 'NICHT ok'} (F1 ${fmt(treue.f1)}, fehlend ${treue.missing}, zusätzlich ${treue.extra})${treue.grund ? ` – ${treue.grund}` : ''}`);
    if (!treue.ok) fehler++;
    const r = await renderMusicXml(xml, { seed: args.layoutSeed });
    const meta = { quelle: basename(f), druck: `${slug}.druck.pdf`, seiten: r.pages, verovio: r.version, layoutSeed: args.layoutSeed, layout: r.layout, treue: { ...treue, kandidat: undefined }, varianten: {} };
    await writeFile(join(aus, `${slug}.druck.pdf`), r.pdf); // verlustfrei gerastert, 300 dpi
    for (const prof of args.profile) {
      // je Stück eigener Störungs-Seed: sonst bekäme jede Seite 1 aller Stücke dieselben Werte
      const seed = hashSeed(slug, args.seed);
      const d = await degrade({ svgs: r.svgs }, prof, { seed, dpi: args.dpi, pngs: args.png });
      const name = `${slug}.${prof}.pdf`;
      await writeFile(join(aus, name), d.pdf);
      if (d.pngs) for (const [i, png] of d.pngs.entries()) await writeFile(join(aus, `${slug}.${prof}.s${i + 1}.png`), png);
      meta.varianten[prof] = { datei: name, seed, basisSeed: args.seed, dpi: args.dpi, parameter: d.parameter };
    }
    await writeFile(join(aus, `${slug}.korpus.json`), JSON.stringify(meta, null, 2) + '\n');
    console.log(`  → ${aus} (${r.pages} Seiten, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  }
  return fehler ? 2 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 1; });
}
