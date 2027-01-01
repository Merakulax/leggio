#!/usr/bin/env node
/**
 * Leggio – Fotoprobe: Was bringt das Geradeziehen von Fotos (src/scan/flatten.js)?
 *
 * Aus gedruckten Seiten bekannter Stücke entstehen künstliche Fotos (tools/fotosim.mjs), daraus Seitenbilder wie am Tablet, und die
 * liest homr auf demselben Weg wie „Noten einlesen“. Gezählt werden Takte ohne jede Abweichung von der geprüften MusicXML.
 *
 *   npm run fotoprobe                      freie Einseiter aus samples/frei
 *   … -- --nur <text>                      nur Stücke, deren Name den Text enthält (mehrere mit Komma)
 *   … -- --lage ruhig,schraeg,buch,randlos
 *   … -- --wie druck,roh,flach             druck: die PDF selbst (mehr geht nicht), roh: Foto unverändert, flach: geradegezogen
 *   … -- --ohne-homr                       nur, ob Leggio die Takte im Bild richtig zählt; dauert Sekunden statt Minuten
 *
 * homrs Antworten bleiben je Bild gespeichert (.leggio/scanprobe/homr).
 */
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { scoreCandidate } from './bench/metrics.mjs';
import { loadRenderLibs, renderPdf, ANALYSIS_WIDTH } from './bench/render.mjs';
import { LAGEN, photograph } from './fotosim.mjs';
import { fixAtImage, isControl, readScan } from './scanprobe.mjs';
import { extractMxl } from '../src/score/musicxml.js';
import { analyzePage, toGray } from '../src/omr/staffdetect.js';
import { findPage, flatten } from '../src/scan/flatten.js';

const pct = (a, b) => `${(b ? (100 * a) / b : 0).toFixed(1).replace('.', ',')} %`;

async function main() {
  const { values: o } = parseArgs({ options: { nur: { type: 'string', default: '' }, lage: { type: 'string', default: Object.keys(LAGEN).join() }, wie: { type: 'string', default: 'druck,roh,flach' }, 'ohne-homr': { type: 'boolean', default: false } } });
  const { canvas: C } = await loadRenderLibs(), folder = resolve('samples/frei'), only = o.nur.split(',').filter(Boolean), sums = {};
  await mkdir(resolve('.leggio/scanprobe/homr'), { recursive: true });

  /** RGBA → Seite, wie die App sie aus der Foto-PDF bekommt: als JPEG gespeichert, 1800 Pixel breit. */
  const page = async (img) => {
    const cv = C.createCanvas(img.width, img.height), ctx = cv.getContext('2d'), id = ctx.createImageData(img.width, img.height);
    id.data.set(img.data); ctx.putImageData(id, 0, 0);
    const jpg = await C.loadImage(cv.toBuffer('image/jpeg', 88)), w = ANALYSIS_WIDTH, h = Math.round((img.height * w) / img.width), out = C.createCanvas(w, h), c2 = out.getContext('2d');
    c2.imageSmoothingQuality = 'high'; c2.drawImage(jpg, 0, 0, w, h);
    const gray = { data: toGray(c2.getImageData(0, 0, w, h).data, w, h), width: w, height: h };
    return { num: 1, width: w, height: h, gray, analysis: analyzePage(gray) };
  };
  const jpeg = async (img) => { // das Foto kommt als JPEG aus der Kamera
    const cv = C.createCanvas(img.width, img.height), ctx = cv.getContext('2d'), id = ctx.createImageData(img.width, img.height);
    id.data.set(img.data); ctx.putImageData(id, 0, 0);
    ctx.drawImage(await C.loadImage(cv.toBuffer('image/jpeg', 90)), 0, 0);
    return { data: ctx.getImageData(0, 0, img.width, img.height).data, width: img.width, height: img.height };
  };

  for (const file of (await readdir(folder)).filter((f) => f.endsWith('.pdf') && (!only.length || only.some((t) => f.includes(t)))).sort()) {
    const name = file.slice(0, -4), bytes = await readFile(join(folder, file)), sharp = await renderPdf(bytes, { width: 2480 });
    if (sharp.length > 1) continue;
    const ref = await extractMxl(new Uint8Array(await readFile(join(folder, `${name}.mxl`)))), [print] = await renderPdf(bytes), control = isControl(name);
    const look = async (how, lage, pg) => {
      const key = `${how} ${lage}`.trim(), t = (sums[key] ||= { ref: 0, right: 0, notes: 0, hit: 0, fail: 0, lines: 0, all: 0 });
      const counts = (a) => a.systems.map((s) => s.measures.length), want = counts(print.analysis), got = counts(pg.analysis);
      t.all += want.length; t.lines += want.length === got.length ? want.filter((n, i) => n === got[i]).length : 0;
      if (o['ohne-homr']) return;
      let s = null;
      try { s = scoreCandidate(ref, await fixAtImage(await readScan([pg], `foto-${name}-${how}-${lage}`), [pg])); } catch (e) { t.fail++; console.log(`✗ ${name} ${key}: ${e.message}`); }
      const all = scoreCandidate(ref, ref).cmp.measures.ref, notes = scoreCandidate(ref, ref).quality.notes.ref;
      t.ref += all; t.notes += notes; t.right += s?.truth.correct.size || 0; t.hit += s?.cmp.notes.exact || 0;
      if (!control) console.log(`${name.padEnd(36)} ${key.padEnd(14)} ${String(s?.truth.correct.size || 0).padStart(3)} von ${all} Takten, Töne ${pct(s?.cmp.notes.exact || 0, notes)}`);
    };
    const ways = o.wie.split(',');
    if (ways.includes('druck')) await look('druck', '', print);
    for (const [i, lage] of Object.keys(LAGEN).entries()) {
      if (!o.lage.split(',').includes(lage)) continue;
      const photo = await jpeg(photograph(sharp[0].gray, LAGEN[lage], { seed: name.length * 31 + i }));
      if (ways.includes('roh')) await look('roh', lage, await page(photo));
      if (ways.includes('flach')) { const f = findPage(photo); await look('flach', lage, await page(flatten(photo, f.sure ? f.quad : null, { cut: true }))); }
    }
  }
  console.log('');
  for (const [key, t] of Object.entries(sums)) console.log(`${key.padEnd(16)} ${t.ref ? `${pct(t.right, t.ref).padStart(7)} der Takte fehlerfrei (${t.right} von ${t.ref}), Töne ${pct(t.hit, t.notes)}, gescheitert ${t.fail}; ` : ''}Zeilen mit richtiger Taktzahl ${t.lines} von ${t.all}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
