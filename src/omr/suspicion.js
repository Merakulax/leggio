/**
 * Leggio – Fehlerverdacht je Takt: verbindet Taktlängen-, Pixel- und Gegenprobe mit musikalischen
 * Auffälligkeiten zu einer Zahl 0..1. Ohne Bild- oder KI-Anfrage nach außen.
 *
 * Die Gewichte (`WEIGHTS`) sind eine logistische Regression, eingestellt mit `npm run verdacht` auf echten
 * Lesefehlern im Trainingsteil des Eval-Korpus. Messwerte und Grenzen: docs/VERDACHT.md
 */

import { tr } from '../i18n.js';
import { expectedAccidentals, inkCheck } from './inkcheck.js';
import { noteLabel } from './notes.js';

const near = (a, b) => Math.abs(a - b) < 1e-6;

/** Töne eines Takts als Menge „Zeile:Tonhöhe@Einsatz“. */
const content = (m) => m.notes.filter((n) => !n.rest && !n.grace).map((n) => `${n.midi}@${Math.round(n.onset * 48)}`);

function overlap(a, b) {
  const set = new Map();
  for (const x of a) set.set(x, (set.get(x) || 0) + 1);
  let hit = 0;
  for (const x of b) { const c = set.get(x) || 0; if (c) { hit++; set.set(x, c - 1); } }
  return a.length + b.length ? (2 * hit) / (a.length + b.length) : 1;
}

/** Fast gleiche Takte im selben Stück: Musik wiederholt sich, ein einzelner abweichender Ton fällt auf. */
function almostRepeated(all) {
  return all.map((a, i) => {
    if (a.length < 5) return 0;
    let same = 0, close = 0;
    all.forEach((b, j) => {
      if (i === j || Math.abs(a.length - b.length) > 3) return;
      const f = overlap(a, b);
      if (f > 0.999) same++; else if (f >= 0.8) close++;
    });
    return same ? 0 : Math.min(2, close);
  });
}

/** Lücken je Notenzeile: Anteil des Takts, den keine Stimme der Zeile füllt (Pausen zählen als gefüllt). */
function staffGaps(m) {
  const cap = m.nominalBeats, rows = new Map();
  for (const n of m.notes) if (!n.grace) { if (!rows.has(n.staff)) rows.set(n.staff, []); rows.get(n.staff).push([n.onset, n.onset + n.dur]); }
  let worst = 0;
  for (const list of rows.values()) {
    list.sort((a, b) => a[0] - b[0]);
    let end = 0, gap = 0;
    for (const [a, b] of list) { if (a > end + 1e-6) gap += a - end; end = Math.max(end, b); }
    gap += Math.max(0, Math.min(cap, m.lenBeats) - end);
    worst = Math.max(worst, gap / cap);
  }
  return worst;
}

/**
 * Halb gelesene Haltebögen: Ein Teil eines Akkords ist übergebunden, ein anderer Ton klingt ebenso aus
 * dem vorigen Einsatz herüber, hat aber keinen Bogen. Oder ein Bogen endet, ohne dass der Ton vorher klang.
 */
function halfTied(measures) {
  let before = []; // Noten des vorigen Takts mit Ende relativ zu diesem Taktanfang
  return measures.map((m) => {
    const now = m.notes.filter((n) => !n.rest && !n.grace);
    const pool = [...before, ...now.map((n) => ({ midi: n.midi, start: n.onset, end: n.onset + n.dur }))];
    let half = 0, loose = 0;
    for (const n of now) {
      const held = pool.some((p) => p.midi === n.midi && near(p.end, n.onset) && p.start < n.onset);
      if (n.tieStop) { if (!held) loose = 1; } else if (held && now.some((o) => o.tieStop && o.staff === n.staff && near(o.onset, n.onset))) half = 1;
    }
    before = now.map((n) => ({ midi: n.midi, start: n.onset - m.lenBeats, end: n.onset + n.dur - m.lenBeats }));
    return [half, loose];
  });
}

export const FEATURES = ['over', 'short', 'voice', 'empty', 'gap', 'staffGap', 'voiceShort', 'noBox', 'pixelBad', 'pixelWeak', 'unclaimed', 'unclaimedMany',
  'accDoubt', 'accSum', 'filled', 'repeat', 'clash', 'odd', 'dense', 'tuplet', 'accidentals', 'grace', 'tieHalf', 'tieLoose', 'neighbour'];

/**
 * Merkmale je Takt (Reihenfolge wie FEATURES).
 * @param {ReturnType<typeof import('./notes.js').extractNotes>} xml
 * @param {ReturnType<typeof import('../score/rhythmcheck.js').checkRhythm>|null} rhythm
 * @param {ReturnType<typeof import('./geometry.js').layoutNotes>} placed
 * @param {ReturnType<typeof inkCheck>} ink
 */
export function measureFeatures(xml, rhythm, placed, ink) {
  const repeat = almostRepeated(xml.measures.map(content));
  const ties = halfTied(xml.measures);
  const rows = xml.measures.map((m, i) => {
    const issues = (rhythm?.issues || []).filter((x) => x.measureIndex === i);
    const has = (code) => (issues.some((x) => x.code.split(':')[0] === code) ? 1 : 0);
    const pm = placed[i], q = ink[i];
    const pitched = m.notes.filter((n) => !n.rest && !n.grace);
    const heads = (pm?.notes || []).filter((n) => !n.rest && !n.grace);
    const bad = heads.filter((n) => n.check === 'offstep' || n.check === 'nohead').length;
    const weak = heads.filter((n) => n.check === 'weak').length;
    const doubts = (q?.accidentals || []).map((a) => a.doubt);
    // gleichzeitig zwei Fassungen derselben Stufe (f und fis): selten gemeint
    const clash = pitched.some((a) => pitched.some((b) => a !== b && a.step === b.step && a.alter !== b.alter && near(a.onset, b.onset)));
    // Notenwert, der sonst fast nirgends im Takt aufgeht (Einsatz neben jedem Zweiunddreißigstel-Raster)
    const tuplet = pitched.some((n) => !near(n.onset * 8, Math.round(n.onset * 8)) || !near(n.dur * 8, Math.round(n.dur * 8)));
    const need = [...expectedAccidentals(m).values()].filter((v) => v === 'needed').length;
    const voices = rhythm?.measures[i]?.voices || [];
    return [
      has('over'), has('short'), has('voice'), has('empty'), has('gap'), Math.min(1, staffGaps(m)),
      voices.some((v) => v.capacity && v.sum < v.capacity - 1e-6 && v.sum > 0) ? 1 : 0,
      !pm || pm.status === 'missing' ? 1 : 0, Math.min(3, bad), Math.min(3, weak),
      q?.unclaimed.length ? 1 : 0, Math.min(3, Math.max(0, (q?.unclaimed.length || 0) - 1)),
      Math.max(0, ...doubts.map((d) => Math.min(6, -Math.log(1 - d + 1e-4)))) / 2, Math.min(3, Math.max(0, doubts.length - 1)), q?.filled.length ? 1 : 0,
      repeat[i], clash ? 1 : 0, near((m.lenBeats * 4) % 1, 0) ? 0 : 1, Math.log2(1 + pitched.length) - 3, tuplet ? 1 : 0, Math.min(5, need), m.notes.some((n) => n.grace) ? 1 : 0, ...ties[i], 0,
    ];
  });
  // Lesefehler häufen sich (schlechte Stelle, verlorener Schlüssel): harte Befunde der Nachbartakte
  const hard = rows.map((r) => Math.min(1, r[0] + r[1] + r[8] + r[10] + (r[12] > 1.2 ? 1 : 0)));
  rows.forEach((r, i) => { r[r.length - 1] = ((hard[i - 1] || 0) + (hard[i + 1] || 0)) / 2; });
  return rows;
}

/** Gewicht je Merkmal und Grundwert (Stand siehe docs/VERDACHT.md, erzeugt mit `npm run verdacht -- --einstellen`). */
export const WEIGHTS = {
  over: 3.38,
  short: 0.04,
  voice: 0.274,
  empty: 0,
  gap: 0,
  staffGap: 0.81,
  voiceShort: 0.639,
  noBox: 2.767,
  pixelBad: 0.132,
  pixelWeak: 0.387,
  unclaimed: 0.293,
  unclaimedMany: 0.705,
  accDoubt: 0.561,
  accSum: 0.233,
  filled: 0.131,
  repeat: 0.327,
  clash: 1.334,
  odd: 0.409,
  dense: -0.063,
  tuplet: 0.275,
  accidentals: 0.063,
  grace: 1.559,
  tieHalf: 2.136,
  tieLoose: 0.913,
  neighbour: 0.875,
  bias: -2.564,
};

/**
 * Schwellen für die Verdachtszahl. Auf den Trainings-Scans (kreuzvalidiert) markiert `medium` rund 10 % der
 * richtig gelesenen Takte zu Unrecht, `high` rund 5 %.
 */
export const LEVELS = { medium: 0.25, high: 0.41 };

export function suspicionOf(row, weights = WEIGHTS) {
  let z = weights.bias;
  FEATURES.forEach((f, i) => { z += (weights[f] || 0) * row[i]; });
  return 1 / (1 + Math.exp(-z));
}

/**
 * Alle Takte bewerten.
 * @returns {Array<{p:number, level:null|'medium'|'high', hints:Array<{code:string, text:string, noteId?:string, staff?:number, x?:number, y?:number, printed?:null|number}>}>}
 *   Index = Takt; `hints` = Befunde, die Taktlängen- und Pixelprüfung nicht schon selbst melden
 */
export function assessMeasures(xml, rhythm, pages, images, placed) {
  const ink = inkCheck(xml, pages, images, placed);
  return measureFeatures(xml, rhythm, placed, ink).map((row, i) => {
    const p = suspicionOf(row), hints = [], q = ink[i], f = (name) => row[FEATURES.indexOf(name)];
    // Ein Kopf zwischen eng gesetzten Zeilen kann für beide Zeilen gemeldet sein: nur einmal zeigen
    const heads = (q?.unclaimed || []).filter((h, k, all) => !all.slice(0, k).some((o) => Math.abs(o.x - h.x) < 3 && Math.abs(o.y - h.y) < 3));
    for (const h of heads) hints.push({ code: 'unclaimed', staff: h.staff, x: h.x, y: h.y, text: tr('Gedruckter Notenkopf ohne gelesene Note.') });
    for (const a of q?.accidentals || []) {
      if (a.doubt < 0.8) continue;
      const n = placed[i].notes.find((o) => o.id === a.id);
      const sign = { '-1': tr('ein B'), 0: tr('ein Auflöser'), 1: tr('ein Kreuz') }[a.printed], read = noteLabel(n.note);
      hints.push({ code: 'accidental', noteId: a.id, staff: n.staff, x: n.x, y: n.y, printed: a.printed, text: sign ? tr`${read} gelesen, vor dem Kopf steht anscheinend ${sign}.` : tr`${read} gelesen, vor dem Kopf steht aber kein passendes Vorzeichen.` });
    }
    if (f('tieHalf')) hints.push({ code: 'tie', text: tr('Nur ein Teil des Akkords ist übergebunden. Fehlt ein Haltebogen?') });
    if (f('tieLoose')) hints.push({ code: 'tie', text: tr('Ein Haltebogen endet hier, aber der Ton klang vorher nicht.') });
    if (f('clash')) hints.push({ code: 'clash', text: tr('Dieselbe Stufe erklingt gleichzeitig mit zwei verschiedenen Vorzeichen.') });
    return { p, level: p >= LEVELS.high ? 'high' : p >= LEVELS.medium ? 'medium' : null, hints };
  });
}
