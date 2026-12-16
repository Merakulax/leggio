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
  return per;
}

function pitchF1(a, b) {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  const cnt = new Map();
  for (const n of a) cnt.set(n.midi, (cnt.get(n.midi) || 0) + 1);
  let hit = 0;
  for (const n of b) { const c = cnt.get(n.midi) || 0; if (c > 0) { hit++; cnt.set(n.midi, c - 1); } }
  return (2 * hit) / (a.length + b.length);
}

/** Takte zuordnen: liefert Paare [refIndex|null, candIndex|null] in Reihenfolge. */
function alignMeasures(ref, cand, gap = -0.4) {
  const R = ref.length, C = cand.length;
  const W = C + 1;
  const score = new Float64Array((R + 1) * W);
  const move = new Uint8Array((R + 1) * W); // 1 diag, 2 up (ref ohne Partner), 3 left (cand extra)
  for (let i = 1; i <= R; i++) { score[i * W] = i * gap; move[i * W] = 2; }
  for (let j = 1; j <= C; j++) { score[j] = j * gap; move[j] = 3; }
  for (let i = 1; i <= R; i++) {
    for (let j = 1; j <= C; j++) {
      const d = score[(i - 1) * W + j - 1] + (pitchF1(ref[i - 1], cand[j - 1]) * 2 - 1);
      const u = score[(i - 1) * W + j] + gap;
      const l = score[i * W + j - 1] + gap;
      if (d >= u && d >= l) { score[i * W + j] = d; move[i * W + j] = 1; }
      else if (u >= l) { score[i * W + j] = u; move[i * W + j] = 2; }
      else { score[i * W + j] = l; move[i * W + j] = 3; }
    }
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

function matchNotes(a, b, tol) {
  const usedB = new Array(b.length).fill(false);
  let exact = 0;
  const restA = [];
  for (const n of a) {
    let best = -1, bd = Infinity;
    b.forEach((m, k) => {
      if (usedB[k] || m.midi !== n.midi) return;
      const d = Math.abs(m.beat - n.beat);
      if (d <= tol + 1e-9 && d < bd) { bd = d; best = k; }
    });
    if (best >= 0) { usedB[best] = true; exact++; } else restA.push(n);
  }
  // gleiche Tonhöhe, anderer Einsatz (Rhythmusfehler)
  let pitchOnly = 0;
  for (const n of restA) {
    const k = b.findIndex((m, kk) => !usedB[kk] && m.midi === n.midi);
    if (k >= 0) { usedB[k] = true; pitchOnly++; }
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
  const pairs = alignMeasures(rn, cn);
  let refNotes = 0, candNotes = 0, exact = 0, pitchOnly = 0, matched = 0, missing = 0, extra = 0;
  const perMeasure = [];
  for (const [ri, ci] of pairs) {
    const a = ri === null ? [] : rn[ri];
    const b = ci === null ? [] : cn[ci];
    refNotes += a.length; candNotes += b.length;
    if (ri === null) { extra++; perMeasure.push({ ref: null, cand: cand.measures[ci].number, f1: 0, note: 'zusätzlicher Takt' }); continue; }
    if (ci === null) { missing++; perMeasure.push({ ref: ref.measures[ri].number, cand: null, f1: 0, note: 'Takt fehlt' }); continue; }
    matched++;
    const m = matchNotes(a, b, tol);
    exact += m.exact; pitchOnly += m.pitchOnly;
    const f1 = a.length + b.length ? (2 * m.exact) / (a.length + b.length) : 1;
    perMeasure.push({ ref: ref.measures[ri].number, cand: cand.measures[ci].number, f1, exact: m.exact, pitchOnly: m.pitchOnly, refNotes: a.length, candNotes: b.length });
  }
  const precision = candNotes ? exact / candNotes : 0;
  const recall = refNotes ? exact / refNotes : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const pitchRecall = refNotes ? (exact + pitchOnly) / refNotes : 0;
  const worst = perMeasure.filter((m) => m.f1 < 0.999).sort((x, y) => x.f1 - y.f1).slice(0, 10);
  return {
    measures: { ref: ref.measures.length, cand: cand.measures.length, matched, missing, extra },
    notes: { ref: refNotes, cand: candNotes, exact, pitchOnly, precision, recall, f1, pitchRecall },
    perMeasure, worst,
  };
}
