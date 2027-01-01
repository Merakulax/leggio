#!/usr/bin/env node
/**
 * Leggio – Test-Scans auswerten: Ordner, wie sie „Scans zum Auswerten aufheben“ anlegt (tools/scanlog.mjs, docs/FOTOS.md).
 *
 *   npm run testscans -- <Ordner .leggio/scans oder ein einzelner Scan> [--noten <Noten-Ordner>] [--neu]
 *
 * Je Foto: Was hat das Tablet gefunden, was wurde von Hand geändert? Mit --neu rechnet der jetzige Code das Originalfoto noch einmal.
 * Je Stück: Welche Takte haben sich seit dem Einlesen geändert (--noten)? Nur wer sie beim Prüfen verbessert hat, weiß, was falsch war.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loadRenderLibs } from './bench/render.mjs';
import { currentReading, describeChanges, diffReadings } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';
import { findPage, flatten } from '../src/scan/flatten.js';

const MOST = 4200; // wie in src/scan/flatten.worker.js
const json = async (file) => JSON.parse(await readFile(file, 'utf8').catch(() => 'null'));
const num = (v, n = 1) => (Number.isFinite(v) ? v.toFixed(n).replace('.', ',') : '–');

/** Größter Abstand zweier Vierecke in Prozent der Bildbreite; ohne Viereck gilt das ganze Foto. */
export function apart(a, b, [w, h]) {
  const all = [[0, 0], [1, 0], [1, 1], [0, 1]], p = a || all, q = b || all;
  return Math.max(...p.map(([x, y], i) => Math.hypot(x - q[i][0], ((y - q[i][1]) * h) / w))) * 100;
}

/** Welche Takte unterscheiden sich? @returns {{mi:number, lines:string[]}[]|null} null: andere Taktzahl */
export function changedBars(before, after) {
  const a = extractNotes(before), b = extractNotes(after);
  if (a.measures.length !== b.measures.length) return null;
  return a.measures.flatMap((m, mi) => {
    const diff = diffReadings(currentReading(before, a, mi), currentReading(after, b, mi));
    return diff.length ? [{ mi, lines: describeChanges(diff, { timeSig: m.timeSig, staffCount: a.staffCount }).map((l) => l.text) }] : [];
  });
}

async function again(file, tries) {
  const { canvas } = await loadRenderLibs(), last = tries.findLast((t) => t.used), img = await canvas.loadImage(file), turn = last?.turn || 0; // dreht nach den Angaben im Foto
  const k = Math.min(1, MOST / Math.max(img.width, img.height)), w = Math.round(img.width * k), h = Math.round(img.height * k), side = turn % 2;
  const cv = canvas.createCanvas(side ? h : w, side ? w : h), ctx = cv.getContext('2d');
  ctx.translate(cv.width / 2, cv.height / 2); ctx.rotate((turn * Math.PI) / 2); ctx.drawImage(img, -w / 2, -h / 2, w, h);
  const photo = { data: ctx.getImageData(0, 0, cv.width, cv.height).data, width: cv.width, height: cv.height }, f = findPage(photo), page = flatten(photo, f.sure ? f.quad : null, { cut: true });
  return { size: [cv.width, cv.height], quad: f.sure ? f.quad.map(([x, y]) => [x / cv.width, y / cv.height]) : null, why: f.why, page };
}

export async function report(dir, { noten = '', neu = false, say = console.log } = {}) {
  const tablet = await json(join(dir, 'tablet.json')), laptop = await json(join(dir, 'laptop.json')), files = await readdir(dir);
  say(`\n${basename(dir)}  ${laptop?.kind === 'bar' ? `Takt ${tablet?.bar ?? laptop.mi + 1} aus ${laptop.path || '?'}` : laptop?.name || (tablet && !tablet.sent ? 'verworfen, nicht geschickt' : '')}`);
  for (const p of tablet?.photos || []) {
    const auto = p.tries.find((t) => t.by === 'auto'), hand = p.tries.findLast((t) => t.by === 'hand' || t.by === 'ganz'), end = p.tries.at(-1);
    say(`  Foto ${p.n} ${p.page ? `→ Seite ${p.page}` : '(verworfen)'}, ${num(p.bytes / 1e6)} MB, ${(auto || end)?.size?.join(' × ') || '?'}`);
    if (auto) say(`    Blatt ${auto.sure ? 'gefunden' : `nicht gefunden (${auto.why})`}${hand ? `, von Hand geändert, ${num(apart(auto.quad, hand.quad, hand.used))} % der Breite daneben` : ''}`);
    if (end?.error) say(`    Fehler: ${end.error}`);
    else if (end) say(`    ${end.staves} Notenzeilen, Linienabstand im Foto ${num(end.photoSpacing)}, Schärfe ${num(end.sharp, 2)}, schief ${num(end.skew)}°, gewölbt ${num(end.bend)}, ${num(end.ms / 1000)} s${end.hint ? `, Hinweis: ${end.hint}` : ''}`);
    const file = files.find((f) => f.startsWith(`foto-${p.n}.`));
    if (!file) say('    Original fehlt');
    else if (neu) {
      const now = await again(join(dir, file), p.tries).catch((e) => { say(`    neu: ${e.message}`); return null; });
      if (now) say(`    neu: Blatt ${now.quad ? 'gefunden' : `nicht gefunden (${now.why})`}${hand ? `, ${num(apart(now.quad, hand.quad, now.size))} % neben der Hand` : ''}, ${now.page.staves} Notenzeilen, beschnitten: ${['links', 'oben', 'rechts', 'unten'].filter((_, i) => now.page.cuts?.[i]).join(', ') || 'nichts'}`);
    }
  }
  for (const e of laptop?.events || []) say(`  ${num((e.at - laptop.start) / 1000).padStart(6)} s ${e.event}${e.problem ? ` (${e.problem})` : ''}${e.say ? `: ${e.say}` : ''}${e.lines?.length ? `: ${e.lines.join('; ')}` : ''}`);
  if (noten && laptop?.path && files.includes('gelesen.musicxml')) {
    const now = await readFile(join(noten, laptop.path.replace(/\.pdf$/i, '.musicxml')), 'utf8').catch(() => null);
    const changed = now && changedBars(await readFile(join(dir, 'gelesen.musicxml'), 'utf8'), now);
    if (!now) say('  Noten nicht mehr da'); else if (!changed) say('  Taktzahl hat sich geändert');
    else { say(`  seitdem geändert: ${changed.length} Takte`); for (const { mi, lines } of changed) say(`    Takt ${mi + 1}: ${lines.join('; ')}`); }
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { noten: { type: 'string', default: '' }, neu: { type: 'boolean', default: false } } });
  if (!positionals[0]) { console.error('Aufruf: npm run testscans -- <Ordner> [--noten <Noten-Ordner>] [--neu]'); process.exit(1); }
  const root = resolve(positionals[0]), names = await readdir(root), single = names.some((n) => /^(tablet|laptop)\.json$/.test(n));
  for (const dir of single ? [root] : names.sort().map((n) => join(root, n))) if ((await stat(dir)).isDirectory()) await report(dir, values);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
