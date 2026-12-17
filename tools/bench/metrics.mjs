/**
 * Leggio-Benchmark – Kennzahlen: Wie gut ist eine Erkennung (A/B), und wie viele ihrer echten
 * Fehler findet eine Prüfung (C)?
 *
 * Wahrheit je Takt der Erkennung („Kandidat“) kommt aus dem Vergleich mit der geprüften Referenz
 * (src/score/compare.js): Ein Kandidatentakt ist fehlerhaft, wenn seine Anschläge nicht exakt zur
 * Referenz passen (F1 < 1), wenn bei gleichen Einsätzen ein Notenwert abweicht, wenn er in der Referenz nicht vorkommt (zusätzlicher Takt) oder wenn
 * seine Vorschlagsnoten abweichen. Takte, die in der Erkennung ganz fehlen, kann keine Prüfung am
 * Kandidaten markieren – sie werden getrennt gezählt.
 *
 * Vorschlagsnoten und Fingersatz zählt compareScores nicht (das Score-Modell ignoriert <grace/>),
 * darum hier eigene, einfache Zählungen direkt aus der MusicXML.
 */

import { compareScores } from '../../src/score/compare.js';
import { parseXML } from '../../src/score/musicxml.js';
import { checkRhythm } from '../../src/score/rhythmcheck.js';
import { extractNotes } from '../../src/omr/notes.js';

const child = (n, name) => (n ? n.children.find((c) => c.name === name) || null : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n, name) => { const c = child(n, name); return c ? c.text.trim() : ''; };
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function midiOf(note) {
  const p = child(note, 'pitch');
  if (!p) return null;
  const step = txt(p, 'step');
  if (!Object.hasOwn(SEMI, step)) return null;
  const alter = Math.round(parseFloat(txt(p, 'alter')) || 0);
  const octave = parseInt(txt(p, 'octave'), 10);
  if (!Number.isFinite(octave)) return null;
  return (octave + 1) * 12 + SEMI[step] + alter;
}

/**
 * Vorschlagsnoten und Fingersätze je Takt (Index = Reihenfolge im Part, wie parseMusicXML).
 * @returns {{grace:number[][], fingering:string[][]}} grace[mi] = MIDI-Liste; fingering[mi] = "midi:ziffer"
 */
export function ornamentsByMeasure(text) {
  const root = parseXML(text);
  const grace = [], fingering = [];
  for (const part of kids(root, 'part')) {
    kids(part, 'measure').forEach((m, mi) => {
      grace[mi] ||= []; fingering[mi] ||= [];
      for (const n of kids(m, 'note')) {
        const midi = midiOf(n);
        if (child(n, 'grace') && midi !== null) grace[mi].push(midi);
        for (const nt of kids(n, 'notations')) {
          for (const tech of kids(nt, 'technical')) {
            for (const f of kids(tech, 'fingering')) {
              const d = f.text.trim();
              if (d) fingering[mi].push(`${midi ?? '?'}:${d}`);
            }
          }
        }
      }
    });
  }
  return { grace, fingering };
}

/** Größe des Schnitts zweier Multimengen. */
function multisetHits(a = [], b = []) {
  const m = new Map();
  for (const x of a) m.set(x, (m.get(x) || 0) + 1);
  let hit = 0;
  for (const y of b) { const c = m.get(y) || 0; if (c > 0) { hit++; m.set(y, c - 1); } }
  return hit;
}

const ratio = (a, b, empty = 1) => (b ? a / b : empty);

/** Je Takt die Notenwerte als Multimenge „midi@einsatz:dauer“ (ohne Pausen und Vorschläge). */
function durationsByMeasure(text) {
  try {
    return extractNotes(text).measures.map((m) => m.notes.filter((n) => !n.rest && !n.grace && Number.isFinite(n.midi))
      .map((n) => `${n.midi}@${Math.round(n.onset * 48)}:${Math.round(n.dur * 48)}`));
  } catch { return null; }
}

/**
 * Erkennung gegen Referenz bewerten.
 * @returns {{cmp:object, quality:object, truth:{errors:Map<number,string>, correct:Set<number>, candMeasures:number, missingRef:number, byType:Record<string,number>}}}
 */
export function scoreCandidate(refText, candText) {
  const cmp = compareScores(refText, candText);
  const ro = ornamentsByMeasure(refText), co = ornamentsByMeasure(candText);
  const rd = durationsByMeasure(refText), cd = durationsByMeasure(candText);
  let gRef = 0, gCand = 0, gHit = 0, fRef = 0, fCand = 0, fHit = 0;
  const errors = new Map(); // candIndex → Fehlerart
  const correct = new Set();
  let missingRef = 0;
  for (const pm of cmp.perMeasure) {
    if (pm.candIndex === null) { missingRef++; gRef += ro.grace[pm.refIndex]?.length || 0; fRef += ro.fingering[pm.refIndex]?.length || 0; continue; }
    const cg = co.grace[pm.candIndex] || [], cf = co.fingering[pm.candIndex] || [];
    gCand += cg.length; fCand += cf.length;
    if (pm.refIndex === null) { errors.set(pm.candIndex, 'zusätzlicher Takt'); continue; }
    const rg = ro.grace[pm.refIndex] || [], rf = ro.fingering[pm.refIndex] || [];
    gRef += rg.length; fRef += rf.length;
    const gh = multisetHits(rg, cg);
    gHit += gh; fHit += multisetHits(rf, cf);
    const graceOk = gh === rg.length && gh === cg.length;
    if (pm.f1 < 0.999) {
      let kind;
      if (pm.refNotes === pm.candNotes && pm.exact + pm.pitchOnly === pm.refNotes && pm.pitchOnly > 0) kind = 'Rhythmus';
      else if (pm.refNotes !== pm.candNotes) kind = 'Notenzahl';
      else kind = 'Tonhöhe';
      errors.set(pm.candIndex, kind);
    } else if (rd && cd && multisetHits(rd[pm.refIndex], cd[pm.candIndex]) !== (rd[pm.refIndex]?.length ?? 0)) {
      // Einsätze stimmen, aber ein Notenwert nicht (z. B. Punkt an der letzten Note)
      errors.set(pm.candIndex, 'Notenwert');
    } else if (!graceOk) errors.set(pm.candIndex, 'Vorschlagsnote');
    else correct.add(pm.candIndex);
  }
  let rhythm = null;
  try { const r = checkRhythm(candText).summary; rhythm = { over: r.over, short: r.short, voice: r.voice, empty: r.empty }; } catch { /* nicht prüfbar */ }
  const byType = {};
  for (const k of errors.values()) byType[k] = (byType[k] || 0) + 1;
  const candMeasures = cmp.measures.cand;
  return {
    cmp,
    quality: {
      measures: cmp.measures,
      notes: { recall: cmp.notes.recall, precision: cmp.notes.precision, f1: cmp.notes.f1, pitchRecall: cmp.notes.pitchRecall, ref: cmp.notes.ref, cand: cmp.notes.cand },
      grace: { ref: gRef, cand: gCand, hit: gHit, recall: ratio(gHit, gRef, null), precision: ratio(gHit, gCand, null) },
      fingering: { ref: fRef, cand: fCand, hit: fHit, recall: ratio(fHit, fRef, null), precision: ratio(fHit, fCand, null) },
      measureErrors: errors.size, measureErrorRate: ratio(errors.size, candMeasures, 0), missingRef,
      rhythm,
    },
    truth: { errors, correct, candMeasures, missingRef, byType },
  };
}

/**
 * Eine Prüfung (Detektor) gegen die Wahrheit auswerten.
 * @param {{errors:Map<number,string>, correct:Set<number>}} truth
 * @param {Iterable<number>} flagged  markierte Kandidaten-Taktindizes
 */
export function evaluateDetector(truth, flagged) {
  const f = new Set(flagged);
  let tp = 0, fp = 0;
  const hitByType = {};
  for (const mi of f) {
    if (truth.errors.has(mi)) { tp++; const k = truth.errors.get(mi); hitByType[k] = (hitByType[k] || 0) + 1; }
    else if (truth.correct.has(mi)) fp++;
  }
  const errors = truth.errors.size, correct = truth.correct.size;
  return {
    flagged: tp + fp, tp, fp, fn: errors - tp, errors, correct,
    recall: errors ? tp / errors : null,
    precision: tp + fp ? tp / (tp + fp) : null,
    falseAlarmRate: correct ? fp / correct : null,
    hitByType,
  };
}

/** Auswertungen mehrerer Stücke zusammenzählen. */
export function sumEvaluations(list) {
  const s = { flagged: 0, tp: 0, fp: 0, fn: 0, errors: 0, correct: 0, hitByType: {} };
  for (const e of list) {
    for (const k of ['flagged', 'tp', 'fp', 'fn', 'errors', 'correct']) s[k] += e[k];
    for (const [k, v] of Object.entries(e.hitByType || {})) s.hitByType[k] = (s.hitByType[k] || 0) + v;
  }
  s.recall = s.errors ? s.tp / s.errors : null;
  s.precision = s.flagged ? s.tp / s.flagged : null;
  s.falseAlarmRate = s.correct ? s.fp / s.correct : null;
  return s;
}

/**
 * Welche Vorabscan-Merkmale (Namen wie FEATURES in tools/prescan.mjs) zeigt die geprüfte Referenz?
 * Dient als „Orakel“ für Variante B-orakel, wenn <slug>.json keine „merkmale“ nennt: Die Referenz
 * wurde gegen genau diesen Druck geprüft, was sie enthält, steht also auch im Bild.
 * Nicht ableitbar (und darum nie geliefert): implicit_tuplets – ob eine „3“ gedruckt ist, steht
 * nicht zuverlässig in der MusicXML.
 * @returns {string[]}
 */
export function featuresFromReference(text) {
  const root = parseXML(text);
  const found = new Set();
  const walk = (n) => {
    if (n.name === 'note') {
      const grace = child(n, 'grace');
      if (grace) {
        found.add('small_noteheads');
        if (child(n, 'beam')) found.add('small_beams');
      }
      if (child(n, 'notehead')?.text.trim() === 'x') found.add('cross_noteheads');
      if (child(n, 'lyric')) found.add('lyrics');
    }
    if (n.name === 'fingering') found.add('fingerings');
    if (n.name === 'tremolo') found.add('tremolos');
    if (n.name === 'harmony') found.add('chord_symbols');
    for (const c of n.children || []) walk(c);
  };
  walk(root);
  return [...found].sort();
}
