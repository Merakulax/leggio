/**
 * PSheetHero – Auswertung des ScoreFollowers mit simulierten Aufführungen.
 * Aufruf: node tools/eval-follower.mjs [datei.musicxml ...] [--seeds 5]
 * Gibt je Szenario eine Zeile aus (Mittel über mehrere Zufalls-Seeds, Maxima über alle).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMusicXML } from '../src/score/musicxml.js';
import { simulatePerformance, evaluate, scenarios } from './simperf.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
let seeds = 5;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--seeds') seeds = parseInt(args[++i], 10) || 5;
  else files.push(args[i]);
}
if (!files.length) files.push(join(here, '..', 'samples', 'demo-minuet.musicxml'), join(here, '..', 'samples', 'demo-rondo.musicxml'));

const pad = (s, n) => String(s).padEnd(n);
const num = (v, n, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '-').padStart(n);

for (const file of files) {
  const score = parseMusicXML(readFileSync(file, 'utf8'));
  console.log(`\n${basename(file)} – „${score.title}“: ${score.measures.length} Takte notiert, ${score.performanceMeasures.length} gespielt, ${score.performance.length} Anschlagsgruppen, ${seeds} Seeds`);
  console.log(`${pad('Szenario', 36)} ${'±1Takt%'.padStart(8)} ${'folgt%'.padStart(7)} ${'±1Ev%'.padStart(6)} ${'maxLag'.padStart(7)} ${'maxVor'.padStart(7)} ${'fwdJmp'.padStart(6)} ${'Erhol.'.padStart(6)} ${'Konf.'.padStart(6)} ${'lost%'.padStart(6)}`);
  let t0 = performance.now();
  let noteTotal = 0;
  for (const sc of scenarios(score)) {
    const acc = { within1: 0, trackWithin1: 0, exact: 0, meanConf: 0, lostPct: 0 };
    let maxLag = 0, maxLead = 0, ff = 0, rec = 0;
    for (let k = 0; k < seeds; k++) {
      const sim = simulatePerformance(score, { ...sc.o, seed: sc.o.seed * 1000 + k });
      const r = evaluate(score, sim);
      noteTotal += r.notes;
      for (const key of Object.keys(acc)) acc[key] += r[key] / seeds;
      maxLag = Math.max(maxLag, r.maxLagBeats);
      maxLead = Math.max(maxLead, r.maxLeadBeats);
      ff += r.falseForward;
      rec = Math.max(rec, r.recoveryNotes);
    }
    console.log(`${pad(sc.name, 36)} ${num(acc.within1, 8)} ${num(acc.trackWithin1, 7)} ${num(acc.exact, 6)} ${num(maxLag, 7)} ${num(maxLead, 7)} ${String(ff).padStart(6)} ${String(rec).padStart(6)} ${num(acc.meanConf, 6, 2)} ${num(acc.lostPct, 6)}`);
  }
  const ms = performance.now() - t0;
  console.log(`(${noteTotal} Töne in ${ms.toFixed(0)} ms = ${(1000 * ms / noteTotal).toFixed(1)} µs/Ton inkl. Ticks)`);
}
console.log(`
Spalten: ±1Takt% = Anteil aller Töne, bei denen der Follower höchstens einen Takt neben der Wahrheit liegt (inkl. Einschwingen
nach Start/Sprung); folgt% = dasselbe ohne Einschwingphasen; ±1Ev% = höchstens eine Anschlagsgruppe daneben; maxLag/maxVor =
größter Rückstand/Vorsprung in Schlägen (ohne Einschwingen); fwdJmp = Episoden >1 Takt zu weit vorn (Summe über Seeds);
Erhol. = Töne bis zum Wiederfinden nach Start/Sprung (Maximum); Konf. = mittlere Konfidenz; lost% = Anteil mit lost=true.`);
