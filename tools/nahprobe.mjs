#!/usr/bin/env node
/**
 * Leggio – Nahprobe: Hilft „Takt genauer scannen“?
 *
 * Aus den freien Stücken (samples/frei, einseitig, Druck und geprüfte MusicXML) entsteht ein schlechtes Foto der ganzen Seite: weit
 * weg, unscharf, wenig Licht. homr liest es. Danach wird jeder falsch gelesene Takt aus der Nähe fotografiert, dazu einige richtige,
 * und mit src/scan/refine.js neu gelesen. Gezählt wird, wie viele falsche danach stimmen und wie viele richtige kaputtgingen.
 *
 *   npm run nahprobe -- --nur menuett,arabeske [--je 6] [--breite 1100]
 *
 * homrs Antworten bleiben je Bild gespeichert (.leggio/scanprobe/homr). Von Stücken der Kontrollgruppe stehen nur die Summen da.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { renderPdf, ANALYSIS_WIDTH } from './bench/render.mjs';
import { LAGEN, photograph } from './fotosim.mjs';
import { writeGray } from './graypng.mjs';
import { fixAtImage, isControl, place, readImage, readScan } from './scanprobe.mjs';
import { joinStaves } from './reread.mjs';
import { extractMxl } from '../src/score/musicxml.js';
import { buildMeasureLayout } from '../src/score/layout.js';
import { currentReading, diffReadings } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';
import { analyzePage, toGray } from '../src/omr/staffdetect.js';
import { findPage, flatten } from '../src/scan/flatten.js';
import { barFrom, prepareBar } from '../src/scan/refine.js';

/** Aus der Hand über der Zeile: etwas schräg, leicht gewölbt */
const NEAR = { ...LAGEN.randlos, pitch: 9, yaw: 5, roll: -3, curl: 0.02, wave: 0.006, fill: 1.05 };
const SHARP = 3600;

const { values: o } = parseArgs({ options: { nur: { type: 'string', default: '' }, je: { type: 'string', default: '6' }, breite: { type: 'string', default: '1100' } } });
const folder = resolve('samples/frei'), only = o.nur.split(',').filter(Boolean), sum = { wrong: 0, fixed: 0, right: 0, broken: 0, none: 0 }, why = {};
const dir = resolve('.leggio/scanprobe/homr/nah');
await mkdir(dir, { recursive: true });
const grayOf = (img, w) => { // auf Breite w verkleinern, Mittel über die Fläche
  const g = toGray(img.data, img.width, img.height), h = Math.round((img.height * w) / img.width), out = new Uint8Array(w * h), k = img.width / w;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0, n = 0;
    for (let yy = Math.floor(y * k); yy < Math.min(img.height, Math.max((y + 1) * k, Math.floor(y * k) + 1)); yy++) for (let xx = Math.floor(x * k); xx < Math.min(img.width, Math.max((x + 1) * k, Math.floor(x * k) + 1)); xx++) { v += g[yy * img.width + xx]; n++; }
    out[y * w + x] = v / n;
  }
  return { data: out, width: w, height: h };
};

for (const file of (await readdir(folder)).filter((f) => f.endsWith('.pdf') && (!only.length || only.some((t) => f.includes(t)))).sort()) {
  const name = file.slice(0, -4), say = isControl(name) ? () => {} : (t) => console.log(t), bytes = await readFile(join(folder, file));
  const big = await renderPdf(bytes, { width: SHARP });
  if (big.length > 1) continue;
  const ref = await extractMxl(new Uint8Array(await readFile(join(folder, `${name}.mxl`)))), truth = extractNotes(ref), [print] = await renderPdf(bytes);
  // Die Seite von weit weg: so wenige Pixel hat ein flüchtiges Foto
  const w = Number(o.breite), far = photograph(big[0].gray, { ...LAGEN.schraeg, blur: 1.1, noise: 12 }, { seed: name.length * 17, width: w, height: Math.round((w * 4) / 3) }), found = findPage(far), flat = flatten(far, found.sure ? found.quad : null), gray = grayOf(flat, ANALYSIS_WIDTH);
  const page = { num: 1, width: gray.width, height: gray.height, gray, analysis: analyzePage(gray) };
  const xml = await fixAtImage(await readScan([page], `nah-${name}-${w}`), [page]).catch((e) => { say(`${name}: ${e.message}`); return null; });
  if (!xml) continue;
  const at = place(xml, [page]), same = (mi, reading) => !diffReadings(currentReading(ref, truth, mi), reading).length;
  if (at.extracted.measures.length !== truth.measures.length) { say(`${name}: ${at.extracted.measures.length} statt ${truth.measures.length} Takte gelesen, nicht vergleichbar`); continue; }
  const layout = buildMeasureLayout(at.pages, at.assignment, at.extracted), printed = buildMeasureLayout([print.analysis], place(ref, [print]).assignment, truth);
  const all = truth.measures.map((_, mi) => mi), wrong = all.filter((mi) => !same(mi, currentReading(xml, at.extracted, mi))), right = all.filter((mi) => !wrong.includes(mi));
  say(`${name}: ${wrong.length} von ${all.length} Takten falsch gelesen`);
  const every = (list, n) => list.filter((_, i) => Math.floor((i * n) / list.length) !== Math.floor(((i - 1) * n) / list.length)).slice(0, n);
  for (const mi of [...every(wrong, Number(o.je)), ...every(right, Math.ceil(Number(o.je) / 2))]) {
    const m = printed.measures[mi], s = m && printed.systems[m.system];
    if (!s) continue;
    // Ausschnitt: der Takt mit Nachbarn, höchstens eine Zeile, Querformat
    const W = big[0].width, H = big[0].height, sp = s.spacing * H, wide = Math.max((m.x1 - m.x0) * W + 24 * sp, ((s.bottom - s.top) * H + 14 * sp) * 1.33), mid = ((m.x0 + m.x1) / 2) * W;
    const x0 = Math.round(Math.max(0, Math.min(mid - wide / 2, W - wide))), cw = Math.round(Math.min(W, wide)), ch = Math.round(cw * 0.75), y0 = Math.round((((s.top + s.bottom) / 2) * H) - ch / 2);
    const cut = { width: cw, height: ch, data: new Uint8Array(cw * ch).fill(255) };
    for (let y = Math.max(0, -y0); y < ch && y0 + y < H; y++) cut.data.set(big[0].gray.data.subarray((y0 + y) * W + x0, (y0 + y) * W + Math.min(W, x0 + cw)), y * cw);
    const near = flatten(photograph(cut, NEAR, { seed: mi * 13 + 5, width: 3264, height: 2448 }), null, { width: 2200 });
    const out = prepareBar({ page: gray, photo: { data: toGray(near.data, near.width, near.height), width: near.width, height: near.height }, layout, mi, xml });
    if (process.env.WARUM && out.scores) { await writeFile(join(dir, `x-${name}-${mi}.png`), await writeGray({ data: toGray(near.data, near.width, near.height), width: near.width, height: near.height })); say(`     ${out.scores.map((x) => x.toFixed(2)).join(' ')} Zeile ${layout.measures[mi].system} statt ${m.system}`); }
    let reading = null, note = out.problem || '';
    for (const [k, strip] of (out.strips || []).entries()) {
      const png = join(dir, `${name}-${w}-${mi}-${k}.png`);
      await writeFile(png, await writeGray(strip.img));
      const got = await readImage(png).catch((e) => { note = e.message; return null; });
      const bar = got ? barFrom(joinStaves(got, strip.lines) || got, strip, mi, xml) : {};
      reading = bar.reading || null;
      if (reading) { note = k ? 'allein' : ''; break; }
      note = bar.problem || note;
      if (note === 'shifted') break;
    }
    const was = wrong.includes(mi), ok = reading && same(mi, reading);
    if (was) { sum.wrong++; if (ok) sum.fixed++; } else { sum.right++; if (reading && !ok) sum.broken++; }
    if (!reading) { sum.none++; why[note] = (why[note] || 0) + 1; }
    say(`  Takt ${mi + 1} ${was ? 'falsch' : 'richtig'} → ${!reading ? 'nicht gelesen' : ok ? 'richtig' : 'falsch'} ${note}`);
    if (reading && !ok && process.env.WARUM) say(`     ${JSON.stringify(diffReadings(currentReading(ref, truth, mi), reading)).slice(0, 400)}`);
  }
}
console.log(`\nFalsche Takte: ${sum.fixed} von ${sum.wrong} stimmen nach dem Nahfoto. Richtige: ${sum.broken} von ${sum.right} wären schlechter geworden. Nicht gelesen: ${sum.none} ${JSON.stringify(why)}`);
