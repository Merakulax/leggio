/**
 * Leggio – zwei MusicXML-Fassungen desselben Stücks vergleichen (Referenz ↔ Kandidat).
 *
 * Gedacht für den Prüfstand: Referenz = geprüfte MusicXML (z. B. MirrorMind Public Shelf),
 * Kandidat = was die Werkstatt aus der PDF erkannt hat (Audiveris, KI-Abschrift). Verglichen wird,
 * was für das Mitverfolgen zählt: Anschläge (Tonhöhe + Einsatz im Takt), nicht der Notensatz.
 *
 * 1. Takte zuordnen (Needleman-Wunsch über die Takte; ein verlorener oder doppelt erkannter Takt
 *    verschiebt so nicht den ganzen Rest).
 * 2. In zugeordneten Takten Noten paaren: gleiche Tonhöhe und Einsatz innerhalb `onsetTol` Vierteln
 *    = „exakt“; gleiche Tonhöhe irgendwo im Takt = „Tonhöhe stimmt“ (Rhythmus falsch gelesen).
 *
 * Läuft ohne DOM.
 */

import { parseMusicXML } from './musicxml.js';

function measureNotes(score) {
  const per = score.measures.map(() => []);
  for (const ev of score.events) for (const p of ev.pitches) per[ev.measureIndex].push({ midi: p, beat: ev.beatInMeasure });
  for (const list of per) list.sort((x, y) => x.beat - y.beat || x.midi - y.midi);
  return per;
}

/** Tonhöhen eines Takts sortiert (für den schnellen Mengenvergleich in der Taktzuordnung). */
function sortedPitches(list) {
  return Uint8Array.from(list.map((n) => n.midi)).sort();
}

/** F1 der Tonhöhen-Multimengen zweier Takte (Zwei-Zeiger-Schnitt). Leere Takte gelten als gleich. */
function pitchF1(a, b) {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  let i = 0, j = 0, hit = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { hit++; i++; j++; } else if (a[i] < b[j]) i++; else j++;
  }
  return (2 * hit) / (a.length + b.length);
}

/**
 * Takte zuordnen (Needleman-Wunsch): liefert Paare [refIndex|null, candIndex|null] in Reihenfolge.
 * Diagonale bringt pitchF1·2 − 1 ∈ [−1, 1]; eine Lücke kostet GAP. Da 2·GAP < −1, ist es nie
 * günstiger, einen Takt in „fehlt“ + „zusätzlich“ aufzuspalten, als ihn schlecht zuzuordnen.
 */
const GAP = -0.6;
function alignMeasures(ref, cand) {
  const R = ref.length, C = cand.length;
  const W = C + 1;
  const move = new Uint8Array((R + 1) * W); // 1 diag, 2 up (Referenz ohne Partner), 3 left (zusätzlich)
  let prev = new Float64Array(W), cur = new Float64Array(W);
  for (let j = 1; j <= C; j++) { prev[j] = j * GAP; move[j] = 3; }
  for (let i = 1; i <= R; i++) {
    cur[0] = i * GAP; move[i * W] = 2;
    for (let j = 1; j <= C; j++) {
      const d = prev[j - 1] + (pitchF1(ref[i - 1], cand[j - 1]) * 2 - 1);
      const u = prev[j] + GAP;
      const l = cur[j - 1] + GAP;
      if (d >= u && d >= l) { cur[j] = d; move[i * W + j] = 1; }
      else if (u >= l) { cur[j] = u; move[i * W + j] = 2; }
      else { cur[j] = l; move[i * W + j] = 3; }
    }
    [prev, cur] = [cur, prev];
  }
  const pairs = [];
  let i = R, j = C;
  while (i > 0 || j > 0) {
    const mv = move[i * W + j];
    if (mv === 1) { pairs.push([i - 1, j - 1]); i--; j--; }
    else if (mv === 2) { pairs.push([i - 1, null]); i--; }
    else { pairs.push([null, j - 1]); j--; }
  }
  return pairs.reverse();
}

/**
 * Noten zweier Takte paaren. Je Tonhöhe beide Listen nach Einsatz durchlaufen und jede Referenznote
 * mit der frühesten noch freien Kandidatennote im Fenster ±tol paaren (bei gleich breiten Fenstern
 * nachweislich maximal und symmetrisch). Übrige Noten gleicher Tonhöhe zählen als „nur Tonhöhe“.
 */
function matchNotes(a, b, tol) {
  const byPitch = (list) => {
    const m = new Map();
    for (const n of list) { if (!m.has(n.midi)) m.set(n.midi, []); m.get(n.midi).push(n.beat); }
    return m;
  };
  const A = byPitch(a), B = byPitch(b);
  let exact = 0, pitchOnly = 0;
  for (const [midi, xs] of A) {
    const ys = B.get(midi) || [];
    let j = 0, hit = 0;
    for (const x of xs) {
      while (j < ys.length && ys[j] < x - tol - 1e-9) j++;
      if (j < ys.length && ys[j] <= x + tol + 1e-9) { hit++; j++; }
    }
    exact += hit;
    pitchOnly += Math.min(xs.length, ys.length) - hit;
  }
  return { exact, pitchOnly };
}

/**
 * @param {string} refText  Referenz-MusicXML
 * @param {string} candText Kandidat-MusicXML
 * @param {{onsetTol?: number}} [opts] Toleranz für den Einsatz in Vierteln (Standard 1/12)
 */
export function compareScores(refText, candText, opts = {}) {
  const tol = opts.onsetTol ?? 1 / 12;
  const ref = parseMusicXML(refText);
  const cand = parseMusicXML(candText);
  const rn = measureNotes(ref), cn = measureNotes(cand);
  const pairs = alignMeasures(rn.map(sortedPitches), cn.map(sortedPitches));
  let refNotes = 0, candNotes = 0, exact = 0, pitchOnly = 0, matched = 0, missing = 0, extra = 0;
  const perMeasure = [];
  for (const [ri, ci] of pairs) {
    const a = ri === null ? [] : rn[ri];
    const b = ci === null ? [] : cn[ci];
    refNotes += a.length; candNotes += b.length;
    if (ri === null) { extra++; perMeasure.push({ ref: null, cand: cand.measures[ci].number, refIndex: null, candIndex: ci, f1: 0, note: 'zusätzlicher Takt' }); continue; }
    if (ci === null) { missing++; perMeasure.push({ ref: ref.measures[ri].number, cand: null, refIndex: ri, candIndex: null, f1: 0, note: 'Takt fehlt' }); continue; }
    matched++;
    const m = matchNotes(a, b, tol);
    exact += m.exact; pitchOnly += m.pitchOnly;
    const f1 = a.length + b.length ? (2 * m.exact) / (a.length + b.length) : 1;
    perMeasure.push({ ref: ref.measures[ri].number, cand: cand.measures[ci].number, refIndex: ri, candIndex: ci, f1, exact: m.exact, pitchOnly: m.pitchOnly, refNotes: a.length, candNotes: b.length });
  }
  // ohne Noten auf beiden Seiten (z. B. nur Pausen) gilt das als Übereinstimmung
  const precision = candNotes ? exact / candNotes : refNotes ? 0 : 1;
  const recall = refNotes ? exact / refNotes : candNotes ? 0 : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const pitchRecall = refNotes ? (exact + pitchOnly) / refNotes : candNotes ? 0 : 1;
  const worst = perMeasure.filter((m) => m.f1 < 0.999).sort((x, y) => x.f1 - y.f1).slice(0, 10);
  return {
    measures: { ref: ref.measures.length, cand: cand.measures.length, matched, missing, extra },
    notes: { ref: refNotes, cand: candNotes, exact, pitchOnly, precision, recall, f1, pitchRecall },
    perMeasure, worst,
  };
}
