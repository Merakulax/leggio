#!/usr/bin/env node
/**
 * Leggio – Fehlerverdacht (src/omr/suspicion.js) an echten Lesefehlern messen und einstellen. Ohne KI-Anfragen.
 * Vorgehen und Messwerte: docs/VERDACHT.md
 *
 *   npm run verdacht                              Trainings-Scans mit homr lesen und messen
 *   npm run verdacht -- --variante original-druck andere Varianten (Endung des Stücknamens)
 *   npm run verdacht -- --einstellen              Gewichte neu bestimmen, mit Kreuzvalidierung nach Werk
 *   npm run verdacht -- --vorzeichen <ordner>     Trainingsbilder für tools/vorzeichen-train.py schreiben
 *   npm run verdacht -- --teil holdout            nur zur Schlussprüfung, nie zum Einstellen
 *   … --korpus <ordner>   Standard .leggio/korpus
 *
 * homr (Umgebungsvariable HOMR, siehe docs/BENCHMARK.md) liest jede Seite einmal; das Ergebnis bleibt in
 * .leggio/verdacht/. Falsch ist ein Takt, wenn er von der MusicXML des Korpus abweicht (tools/bench/metrics.mjs).
 */

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pagePng, renderPdf } from './bench/render.mjs';
import { homrCommand, mergePages, runHomr } from './bench/homr.mjs';
import { scoreCandidate } from './bench/metrics.mjs';
import { pixelDetector, ruleDetector } from './bench/detectors.mjs';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { PATCH, accidentalPatch, expectedAccidentals, inkCheck } from '../src/omr/inkcheck.js';
import { FEATURES, LEVELS, WEIGHTS, measureFeatures, suspicionOf } from '../src/omr/suspicion.js';

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)} %` : '–');

async function readPage(cache, pg, cmd) {
  const file = join(cache, `${pg.num}.musicxml`);
  try { return await readFile(file, 'utf8'); } catch { /* noch nicht gelesen */ }
  if (!cmd) throw new Error('homr nicht gefunden. Installieren (docs/BENCHMARK.md) und HOMR auf den venv-Ordner setzen.');
  await mkdir(cache, { recursive: true });
  const work = join(cache, `lauf-${pg.num}`), png = join(cache, `${pg.num}.png`);
  await writeFile(png, await pagePng(pg));
  try {
    const text = await runHomr({ imagePath: png, outDir: work, cmd });
    await writeFile(file, text);
    return text;
  } finally { await rm(png, { force: true }); await rm(work, { recursive: true, force: true }); }
}

/** Stücke einer Variante mit Seitenbildern und Referenz. */
async function* pieces(o) {
  const dir = join(resolve(o.korpus), o.teil, 'stuecke');
  const names = (await readdir(dir)).filter((f) => f.endsWith(`${o.variante}.pdf`)).map((f) => f.slice(0, -4)).sort();
  if (!names.length) throw new Error(`Keine Stücke „…${o.variante}.pdf“ in ${dir}. Korpus anlegen: npm run korpus.`);
  for (const name of names) {
    const meta = JSON.parse(await readFile(join(dir, `${name}.json`), 'utf8'));
    yield { name, werk: meta.werk || name, ref: await readFile(join(dir, `${name}.musicxml`), 'utf8'), pages: await renderPdf(await readFile(join(dir, `${name}.pdf`))) };
  }
}

/** Je gelesenem Takt: Merkmale, Verdacht der einfachen Prüfungen und ob er falsch ist. */
async function collect(o) {
  const cmd = homrCommand(), rows = [];
  for await (const p of pieces(o)) {
    const texts = [], pages = [];
    for (const pg of p.pages) {
      try { texts.push(await readPage(join('.leggio', 'verdacht', o.teil, p.name), pg, cmd)); pages.push(pg); } catch (e) {
        if (!cmd) throw e;
        console.log(`${p.name}, Seite ${pg.num}: ${e.message}`);
      }
    }
    if (!texts.length) continue;
    const read = mergePages(texts), { truth } = scoreCandidate(p.ref, read);
    const px = pixelDetector(read, pages), rule = ruleDetector(read).flagged;
    const ink = inkCheck(px.extracted, pages.map((x) => x.analysis), pages.map((x) => x.gray), px.placed);
    measureFeatures(px.extracted, checkRhythm(read), px.placed, ink).forEach((x, i) => {
      const wrong = truth.errors.has(i);
      if (wrong || truth.correct.has(i)) rows.push({ werk: p.werk, x, wrong, rule: rule.has(i), pixel: px.flagged.has(i) });
    });
    console.log(`${p.name}: ${truth.errors.size} von ${truth.candMeasures} Takten falsch gelesen`);
  }
  return rows;
}

/** Logistische Regression mit L2, Gradientenabstieg mit Schwung. */
export function fitWeights(rows, { l2 = 2, steps = 4000 } = {}) {
  const n = FEATURES.length, w = new Float64Array(n + 1), v = new Float64Array(n + 1);
  w[n] = -1.5;
  for (let t = 0; t < steps; t++) {
    const g = new Float64Array(n + 1);
    for (const { x, wrong } of rows) {
      let z = w[n];
      for (let i = 0; i < n; i++) z += w[i] * x[i];
      const d = 1 / (1 + Math.exp(-z)) - (wrong ? 1 : 0);
      for (let i = 0; i < n; i++) g[i] += d * x[i];
      g[n] += d;
    }
    for (let i = 0; i <= n; i++) { v[i] = 0.9 * v[i] - (0.6 * (g[i] + (i < n ? l2 * w[i] : 0))) / rows.length; w[i] += v[i]; }
  }
  return { ...Object.fromEntries(FEATURES.map((f, i) => [f, Math.round(w[i] * 1000) / 1000])), bias: Math.round(w[n] * 1000) / 1000 };
}

function report(title, rows, flag) {
  const wrong = rows.filter((r) => r.wrong), right = rows.filter((r) => !r.wrong);
  const a = wrong.filter(flag).length, b = right.filter(flag).length;
  console.log(`${title.padEnd(30)} findet ${a}/${wrong.length} falsche Takte (${pct(a, wrong.length)}), markiert ${b}/${right.length} richtige (${pct(b, right.length)})`);
}

/** Verdachtszahl, über der höchstens der Anteil `share` der richtigen Takte liegt. */
function thresholdFor(rows, share) {
  const s = rows.filter((r) => !r.wrong).map((r) => r.p).sort((a, b) => b - a);
  return s[Math.floor(share * s.length)] ?? 1;
}

/** Ausschnitte links von Notenköpfen, beschriftet mit dem Vorzeichen der Referenz-Partitur. */
async function exportPatches(o) {
  const data = [], labels = [];
  for await (const p of pieces(o)) {
    const px = pixelDetector(p.ref, p.pages);
    for (const pm of px.placed) {
      const heads = pm.notes.filter((n) => !n.rest);
      if (!pm.printed || heads.some((n) => !n.grace && n.check !== 'ok')) continue; // nur Takte, die sauber liegen
      const need = expectedAccidentals(px.extracted.measures[pm.measureIndex]);
      const pg = p.pages[pm.page - 1], st = pg.analysis.systems[pm.system].staffIdx;
      for (const n of heads) {
        const e = need.get(n.id);
        const label = n.grace || e === 'optional' ? undefined : e === 'none' ? 0 : { 1: 1, 0: 2, '-1': 3 }[n.note.alter];
        if (label === undefined) continue;
        data.push(Buffer.from(accidentalPatch(pg.gray, pg.analysis.staves[st[n.staff]], n.x, n.y, heads)));
        labels.push([label, p.werk]);
      }
    }
  }
  await mkdir(o.vorzeichen, { recursive: true });
  await writeFile(join(o.vorzeichen, `${o.variante}.bin`), Buffer.concat(data));
  await writeFile(join(o.vorzeichen, `${o.variante}.json`), JSON.stringify({ w: PATCH.w, h: PATCH.h, labels }));
  console.log(`${labels.length} Ausschnitte in ${o.vorzeichen}`);
}

async function main() {
  const { values: o } = parseArgs({ options: {
    korpus: { type: 'string', default: '.leggio/korpus' }, teil: { type: 'string', default: 'train' },
    variante: { type: 'string', default: 'original-scan' }, einstellen: { type: 'boolean', default: false }, vorzeichen: { type: 'string' },
  } });
  if (!['train', 'holdout'].includes(o.teil)) throw new Error('--teil ist train oder holdout.');
  if (o.teil === 'holdout' && (o.einstellen || o.vorzeichen)) throw new Error('Auf dem Holdout wird nichts eingestellt.');
  if (o.vorzeichen) return exportPatches(o);

  const rows = await collect(o);
  for (const r of rows) r.p = suspicionOf(r.x, WEIGHTS);
  report('Taktlängen', rows, (r) => r.rule);
  report('Pixelprüfung', rows, (r) => r.pixel);
  report('Verdacht', rows, (r) => r.p >= LEVELS.medium);
  report('Verdacht, dringend', rows, (r) => r.p >= LEVELS.high);
  if (o.teil === 'train') console.log('Der Verdacht ist auf den Trainings-Scans eingestellt; ehrliche Zahlen dort nur mit --einstellen (kreuzvalidiert).');
  if (!o.einstellen) return;

  // Kreuzvalidierung nach Werk: Jeder Takt wird mit Gewichten bewertet, die sein Werk nicht gesehen haben
  const works = [...new Set(rows.map((r) => r.werk))], K = 6;
  for (let k = 0; k < K; k++) {
    const test = new Set(works.filter((_, i) => i % K === k));
    const w = fitWeights(rows.filter((r) => !test.has(r.werk)));
    for (const r of rows) if (test.has(r.werk)) r.p = suspicionOf(r.x, w);
  }
  console.log('\nKreuzvalidiert:');
  for (const share of [0.05, 0.1, 0.2]) { const t = thresholdFor(rows, share); report(`Schwelle ${t.toFixed(2)}`, rows, (r) => r.p > t); }
  console.log(`\nGewichte aus allen Takten (nach src/omr/suspicion.js):\n${JSON.stringify(fitWeights(rows), null, 2)}`);
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
