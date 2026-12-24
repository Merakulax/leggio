/**
 * Leggio-Hill-Climb – Annahme eines Kandidaten gegen Zufallstreffer absichern.
 *
 * Das Problem: Wer viele Änderungen auf denselben Stücken misst und die beste behält, behält auch
 * Glückstreffer. Darum zwei Hürden:
 *   1. Die Trainingswerke sind geteilt. Den Zeige-Teil sieht der Operator (Zahlen, Fehlerbeispiele), er
 *      sortiert vor. Über die Annahme entscheidet der Prüf-Teil, den der Operator nicht sieht.
 *   2. Auf dem Prüf-Teil muss der Gewinn über die Werke hinweg belegt sein (Vorzeichentest unten), nicht
 *      nur in der Summe. Gezählt wird je Werk, nicht je Takt oder Variante: Fehler häufen sich in einem
 *      Stück, und zwei Drucke desselben Werks sind keine zwei unabhängigen Belege.
 * Bei Rezepten mit KI-Schritten misst tools/hillclimb.mjs den Gewinner mit einem zweiten Satz Antworten nach;
 * auch diese zweite Messung muss die Hürde 2 nehmen.
 */

import { createHash } from 'node:crypto';

const h32 = (s) => parseInt(createHash('sha256').update(String(s)).digest('hex').slice(0, 8), 16);

/**
 * Zufallsrisiko eines Gewinns: Wie oft käme eine mindestens so große Summe heraus, wenn die Änderung in
 * Wahrheit nichts brächte und jedes Werk nur zufällig besser oder schlechter geworden wäre?
 * Einseitiger Vorzeichen-Permutationstest über alle Vorzeichen-Kombinationen, exakt gerechnet.
 * @param {number[]} d  je Werk: richtige Takte neu − bisher (ganze Zahlen)
 * @returns {number} p zwischen 0 und 1 (klein = kaum Zufall)
 */
export function zufallsrisiko(d) {
  const betraege = d.map(Math.abs).filter(Boolean);
  const max = betraege.reduce((a, b) => a + b, 0);
  let vert = new Float64Array(2 * max + 1); // Verteilung der Summe, Index = Summe + max
  vert[max] = 1;
  for (const b of betraege) {
    const next = new Float64Array(vert.length);
    for (let i = 0; i < vert.length; i++) if (vert[i]) { next[i + b] += vert[i] / 2; next[i - b] += vert[i] / 2; }
    vert = next;
  }
  let p = 0;
  for (let i = max + d.reduce((a, b) => a + b, 0); i < vert.length; i++) p += vert[i];
  return Math.min(1, p);
}

/** So viele Werke braucht der Prüf-Teil, damit einer von `kandidaten` Tests das Risiko `alpha` überhaupt erreichen kann. */
export function mindestWerke(kandidaten, alpha) {
  let n = 1;
  while (kandidaten * 2 ** -n > alpha) n++;
  return n;
}

/**
 * Trainingswerke fest in Zeige- und Prüf-Teil teilen. Alle Varianten eines Werks landen im selben Teil,
 * die Kategorien verteilen sich gleichmäßig.
 * @param {Array<{werk:string, kategorie:string}>} stuecke
 * @returns {{zeige:Set<string>, pruef:Set<string>}|null}  null = zu wenige Werke für einen Prüf-Teil
 */
export function teileTraining(stuecke, { anteil = 0.5, mindestens = 1 } = {}) {
  const schicht = new Map();
  for (const s of stuecke) schicht.set(s.werk, (schicht.get(s.werk) || new Set()).add(s.kategorie));
  const werke = [...schicht].map(([werk, k]) => ({ werk, schicht: [...k].sort().join('|'), h: h32(`pruef:${werk}`) }))
    .sort((a, b) => (a.schicht < b.schicht ? -1 : a.schicht > b.schicht ? 1 : a.h - b.h || (a.werk < b.werk ? -1 : 1)));
  const n = Math.max(mindestens, Math.round(anteil * werke.length));
  if (werke.length - n < 2) return null; // mindestens zwei Werke zum Zeigen
  const zeige = new Set(), pruef = new Set();
  // gleichmäßig über die nach Kategorie sortierte Liste: genau n Werke in den Prüf-Teil
  werke.forEach((w, i) => (Math.floor(((i + 1) * n) / werke.length) > Math.floor((i * n) / werke.length) ? pruef : zeige).add(w.werk));
  return { zeige, pruef };
}

/** Richtige Takte je Werk (Varianten zusammengezählt, gescheiterte Läufe mit 0). */
export function jeWerk(bewertungen) {
  const m = {};
  for (const b of bewertungen) m[b.werk] = (m[b.werk] || 0) + (b.fehler ? 0 : b.korrekt);
  return m;
}

/** Zwei Messungen je Werk vergleichen. */
export function vergleiche(bisher, neu) {
  const d = Object.keys(bisher).map((w) => (neu[w] ?? 0) - bisher[w]);
  return { delta: d.reduce((a, b) => a + b, 0), besser: d.filter((x) => x > 0).length, schlechter: d.filter((x) => x < 0).length, p: zufallsrisiko(d) };
}

/**
 * Reicht der Gewinn für die Annahme?
 * @param {{delta:number, p:number}} v  aus vergleiche()
 * @param {{minGewinn:number, alpha:number|null, tests?:number}} o  alpha null = nur die Schwelle (zu wenige Werke für den
 *   Test); tests = Zahl der in dieser Runde geprüften Kandidaten (mehr Versuche, mehr Glückstreffer: Bonferroni)
 * @returns {{ok:boolean, risiko:number|null, grund:string}}
 */
export function urteil(v, { minGewinn, alpha, tests = 1 }) {
  const risiko = alpha === null ? null : Math.min(1, v.p * tests);
  if (v.delta < minGewinn) return { ok: false, risiko, grund: `zu kleiner Gewinn (< ${minGewinn})` };
  if (risiko !== null && risiko > alpha) return { ok: false, risiko, grund: 'Gewinn nicht belegt, kann Zufall sein' };
  return { ok: true, risiko, grund: '' };
}
