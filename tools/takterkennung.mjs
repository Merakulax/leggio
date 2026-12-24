#!/usr/bin/env node
/**
 * Leggio – Takterkennung (src/omr/staffdetect.js) am Eval-Korpus messen und ihre Schwellen einstellen.
 * Ohne KI-Aufrufe. Vorgehen und Messwerte: docs/TAKTERKENNUNG.md
 *
 *   npm run takterkennung                         Trainings-Scans messen
 *   npm run takterkennung -- --variante druck     andere Varianten (Teil des Dateinamens)
 *   npm run takterkennung -- --optimieren         Schwellen suchen, mit Kreuzvalidierung
 *   npm run takterkennung -- --teil holdout       nur zur Schlussprüfung, nie zum Einstellen
 *   … --korpus <ordner>   Standard .leggio/korpus
 *
 * Die Referenz ist die MusicXML des Korpus. Bei „original-scan“ mit Systemumbrüchen (OLiMPiC) zählt
 * zusätzlich, wie viele Takte in Systemen mit genau richtiger Taktzahl liegen – die Gesamtzahl allein
 * könnte stimmen, weil sich ein fehlender und ein falscher Strich aufheben.
 */

import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { renderPdf } from './bench/render.mjs';
import { DETECT, decideMeasures, findCandidates } from '../src/omr/staffdetect.js';

/** Takte je System aus der MusicXML (erster Part). Ohne Umbrüche ein einziger Eintrag. */
export function referenceSystems(xml) {
  const part = /<part\s[\s\S]*?<\/part>/.exec(xml)?.[0] || '';
  const out = [];
  for (const [m] of part.matchAll(/<measure[\s>][\s\S]*?<\/measure>/g)) {
    if (!out.length || /<print[^>]*new-(system|page)="yes"/.test(m)) out.push(0);
    out[out.length - 1]++;
  }
  return out;
}

/** Referenz-Takte in exakt getroffenen Systemen, bei bester Zuordnung in Lesereihenfolge. */
export function matchedMeasures(found, ref) {
  let prev = new Array(ref.length + 1).fill(0);
  for (const f of found) {
    const cur = [0];
    for (let j = 1; j <= ref.length; j++) cur[j] = Math.max(prev[j], cur[j - 1], prev[j - 1] + (f === ref[j - 1] ? f : 0));
    prev = cur;
  }
  return prev[ref.length];
}

const sum = (a) => a.reduce((x, y) => x + y, 0);

/** Ein Stück bewerten. `systems` stammen aus findCandidates. */
export function evaluate(piece, p) {
  const found = piece.systems.map((sys) => {
    decideMeasures(sys, p);
    return sys.measures.filter((m) => !m.header).length;
  });
  const want = sum(piece.ref), got = sum(found);
  const bySystem = piece.scan && piece.ref.length > 1;
  return { name: piece.name, scan: piece.scan, want, got, found, matched: bySystem ? matchedMeasures(found, piece.ref) : null };
}

function summary(rows) {
  const sys = rows.filter((r) => r.matched !== null);
  const total = sum(sys.map((r) => r.want));
  return `${rows.length} Stücke: Taktzahl exakt ${rows.filter((r) => r.got === r.want).length}`
    + `, höchstens 5 % daneben ${rows.filter((r) => Math.abs(r.got - r.want) <= 0.05 * r.want).length}`
    + `, Summe der Abweichungen ${sum(rows.map((r) => Math.abs(r.got - r.want)))} von ${sum(rows.map((r) => r.want))} Takten`
    + (total ? `; Takte in richtigen Systemen ${sum(sys.map((r) => r.matched))}/${total} (${((100 * sum(sys.map((r) => r.matched))) / total).toFixed(1)} %)` : '');
}

async function load(dir, split, variant) {
  const folder = join(dir, split, 'stuecke');
  const files = (await readdir(folder)).filter((f) => f.endsWith('.pdf') && f.includes(variant)).sort();
  if (!files.length) throw new Error(`Keine PDF mit „${variant}“ in ${folder}. Korpus anlegen: npm run korpus.`);
  const pieces = [];
  for (const f of files) {
    const name = f.slice(0, -4);
    const meta = JSON.parse(await readFile(join(folder, `${name}.json`), 'utf8'));
    const xml = await readFile(join(folder, `${name}.musicxml`), 'utf8');
    const pages = await renderPdf(await readFile(join(folder, f)));
    pieces.push({
      name, werk: meta.werk || meta.basis || name, scan: name.endsWith('original-scan'),
      ref: referenceSystems(xml), systems: pages.flatMap((pg) => findCandidates(pg.gray).systems),
    });
    if (process.stderr.isTTY) process.stderr.write(`\r${pieces.length}/${files.length} Stücke gelesen`);
  }
  if (process.stderr.isTTY) process.stderr.write('\n');
  return pieces;
}

// Nur Schwellen des zweiten Schritts (decideMeasures): dafür muss kein Bild neu untersucht werden.
const GRID = {
  scoreMin: [0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65], wThrough: [0, 0.1, 0.2, 0.35, 0.5, 0.7],
  headFree: [0.3, 0.4, 0.5, 0.6], wHead: [0.3, 0.6, 0.9, 1.1, 1.3, 1.8], wOver: [0.3, 0.5, 0.7, 0.9, 1, 1.2], wNear: [0, 0.1, 0.2, 0.3, 0.45, 0.6],
  throughShare: [0, 0.3, 0.5, 0.7], throughNeed: [0.4, 0.6, 0.75], notThroughExtra: [0, 0.15, 0.3, 0.5],
  barMaxWidth: [1, 1.3, 1.6], barMerge: [0.9, 1.1, 1.3, 1.6], headerMax: [9, 11, 13, 15], tailMin: [3.5, 4.5, 6, 7.5], measureMin: [2.2, 3, 4],
};

function quality(pieces, p) {
  return sum(pieces.map((piece) => {
    const r = evaluate(piece, p), off = Math.abs(r.got - r.want);
    const base = r.matched !== null ? (10 * r.matched) / r.want : Math.max(0, 10 - 0.8 * off);
    return (base - 0.15 * off + (off ? 0 : 0.5)) * (r.scan ? 1 : 0.3); // Scans zählen mehr als saubere Drucke
  })) / pieces.length;
}

/** Hill-Climb über GRID: eine Schwelle nach der anderen, bis nichts mehr besser wird. */
export function optimize(pieces, start = DETECT) {
  let p = { ...start }, v = quality(pieces, p);
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, values] of Object.entries(GRID)) for (const x of values) {
      if (x === p[key]) continue;
      const q = { ...p, [key]: x }, w = quality(pieces, q);
      if (w > v + 1e-6) { p = q; v = w; changed = true; }
    }
  }
  return p;
}

const diff = (p) => JSON.stringify(Object.fromEntries(Object.keys(GRID).filter((k) => p[k] !== DETECT[k]).map((k) => [k, p[k]])));

async function main() {
  const { values: o } = parseArgs({ options: {
    korpus: { type: 'string', default: '.leggio/korpus' }, teil: { type: 'string', default: 'train' },
    variante: { type: 'string', default: 'original-scan' }, optimieren: { type: 'boolean', default: false },
  } });
  if (!['train', 'holdout'].includes(o.teil)) throw new Error('--teil ist train oder holdout.');
  if (o.optimieren && o.teil !== 'train') throw new Error('Auf dem Holdout wird nicht optimiert.');
  const pieces = await load(resolve(o.korpus), o.teil, o.variante);
  const rows = pieces.map((x) => evaluate(x, DETECT));
  for (const r of rows) console.log(`${r.got === r.want ? '=' : '≠'} ${r.name}: ${r.got} von ${r.want} Takten${r.matched !== null ? `, ${r.matched} in richtigen Systemen` : ''}`);
  console.log(summary(rows));
  if (!o.optimieren) return;

  // Kreuzvalidierung nach Werk: jedes Stück wird mit Schwellen gemessen, die es nicht gesehen haben
  const works = [...new Set(pieces.map((x) => x.werk))];
  const held = [];
  for (let k = 0; k < 4; k++) {
    const test = new Set(works.filter((_, i) => i % 4 === k));
    const p = optimize(pieces.filter((x) => !test.has(x.werk)));
    console.log(`Viertel ${k + 1}: ${diff(p)}`);
    held.push(...pieces.filter((x) => test.has(x.werk)).map((x) => evaluate(x, p)));
  }
  console.log(`Kreuzvalidiert – ${summary(held)}`);
  const p = optimize(pieces);
  console.log(`Alle Trainingsstücke: ${diff(p)}\n${summary(pieces.map((x) => evaluate(x, p)))}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
