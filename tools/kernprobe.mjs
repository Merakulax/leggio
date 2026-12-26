/**
 * Leggio – Kern-Probe: Liest Leggio noch dieselben Noten, und folgt es noch genauso gut wie beim letzten Stand?
 * Aufruf: npm run kernprobe -- [--ordner <ordner>[,<ordner>…]] [--merken] [--stuecke 16] [--minuten 5] [--jobs 4]
 *
 * Lesen: je Stück ein Abdruck jedes Takts (Töne, Zeiten, Dauern, Notenzeile) und der Ablauf mit Wiederholungen.
 * Folgen: simuliertes Üben (tools/uebung.mjs) in mehreren Spielweisen: alles, nur eine Hand, nur eine Stimme, Begleitung ohne
 * die erste Stimme, wechselnd. Gemessen wird der Anteil der Zeit, in der Leggio mehr als einen Takt daneben steht.
 *
 * Die Stücke aus `samples/` liest auch `npm test` (verfolgt werden dort nur die drei Demo-Stücke), ihr Stand liegt in
 * test/kernprobe.json. Eigene Ordner (.musicxml, .xml, .mxl) bleiben auf dem Rechner, ihr Stand liegt in .leggio/kernprobe.json. `--merken` macht das heutige Ergebnis zum neuen Stand.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { HandFollower } from '../src/follow/hands.js';
import { loadScoreFile } from '../src/score/musicxml.js';
import { fasse, miss, profil, uebe } from './uebung.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const STAND = join(ROOT, 'test', 'kernprobe.json');
const EIGENER = join(ROOT, '.leggio', 'kernprobe.json');
/** So viele Prozentpunkte darf eine Spielweise im Mittel schlechter werden, so viele ein einzelnes Stück. */
export const SPIELRAUM = { mittel: 1.5, stueck: 15 };
const QUELLEN = ['midi', 'audio'];

/** Notendateien eines Ordners samt Unterordnern: Name → Pfad. */
export function dateien(ordner) {
  return new Map(readdirSync(ordner, { recursive: true }).map((f) => f.replaceAll('\\', '/')).filter((f) => /\.(musicxml|xml|mxl)$/i.test(f) && !/(^|\/)\./.test(f)).sort()
    .map((f) => [`${basename(resolve(ordner))}/${f}`, join(ordner, f)]));
}

const abdruck = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

/** Taktfolge kurz: [0,1,2,0,1,3] → „1-3 1-2 4“ (gezählt ab 1, nicht die gedruckten Nummern). */
export function kurz(folge) {
  const out = [];
  for (let i = 0; i < folge.length;) {
    let k = i;
    while (k + 1 < folge.length && folge[k + 1] === folge[k] + 1) k++;
    out.push(k > i ? `${folge[i] + 1}-${folge[k] + 1}` : `${folge[i] + 1}`);
    i = k + 1;
  }
  return out.join(' ');
}

/** Was Leggio aus der Datei liest, klein genug zum Aufheben. */
export function gelesen(score) {
  const rund = (x) => Math.round(x * 1000) / 1000;
  const takte = score.measures.map((m) => [rund(m.beats)]);
  for (const e of score.events) takte[e.measureIndex].push([rund(e.beatInMeasure), e.pitches, e.lens.map(rund), e.lines]);
  return { takte: takte.map((t) => abdruck(JSON.stringify(t))), ablauf: kurz(score.performanceMeasures.map((m) => m.measureIndex)) };
}

/** Unterschiede beim Lesen, je Zeile einer; leer, wenn alles gleich ist. */
export function leseUnterschiede(alt, neu) {
  if (neu.fehler || alt.fehler) return alt.fehler === neu.fehler ? [] : [neu.fehler ? `nicht mehr lesbar: ${neu.fehler}` : 'wieder lesbar'];
  const out = [];
  if (alt.takte.length !== neu.takte.length) out.push(`${neu.takte.length} statt ${alt.takte.length} Takte`);
  else {
    const anders = neu.takte.flatMap((t, i) => (t === alt.takte[i] ? [] : [i]));
    if (anders.length) out.push(`andere Noten in Takt ${kurz(anders)}`);
  }
  if (alt.ablauf !== neu.ablauf) out.push(`Ablauf ${neu.ablauf}, vorher ${alt.ablauf}`);
  return out;
}

/** Wer spielt? Je Spielweise die Einstellung für `uebe`; nur was dieses Stück hergibt. */
export function spielweisen(score) {
  const zeilen = [...new Set(score.events.flatMap((e) => e.lines))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const teil = (z) => z.split('/')[0];
  const stimmen = [...new Set(zeilen.map(teil))];
  const out = { alles: [null] };
  if (stimmen.length === 1 && zeilen.length > 1) { out.rechts = [[zeilen[0]]]; out.links = [[zeilen.at(-1)]]; }
  if (stimmen.length > 1) {
    out['erste Stimme'] = [zeilen.filter((z) => teil(z) === stimmen[0])];
    out['ohne sie'] = [zeilen.filter((z) => teil(z) !== stimmen[0])];
  }
  if (zeilen.length > 1) out.wechselnd = [null, ...Object.values(out).slice(1).flat()];
  return Object.fromEntries(Object.entries(out).map(([n, z]) => [n, { zeilen: z, wechsel: z.length > 1 ? 0.08 : 0 }]));
}

/** Anteil der Zeit in Prozent, in der die Verfolgung mehr als einen Takt daneben steht: „Spielweise Eingang“ → Zahl. */
export function gefolgt(score, { minuten = 5, seeds = 1, Follower = HandFollower } = {}) {
  const out = {};
  for (const [name, weise] of Object.entries(spielweisen(score))) for (const quelle of QUELLEN) {
    const rs = Array.from({ length: seeds }, (_, k) => miss(score, uebe(score, { seed: k + 1, profil: profil('sicher'), quelle, minuten, ...weise }), new Follower(score)));
    out[`${name} ${quelle}`] = Math.round(fasse(rs).daneben * 10) / 10;
  }
  return out;
}

/** Ein Stück prüfen. */
export async function pruefe({ name, pfad, folgen }) {
  let score;
  try { score = await loadScoreFile(new Uint8Array(readFileSync(pfad)), pfad); } catch (e) { return { name, lesen: { fehler: e.message } }; }
  return { name, lesen: gelesen(score), ...(folgen && score.performance.length > 40 ? { folgen: gefolgt(score, folgen) } : {}) };
}

/** Vergleich je Spielweise über alle Stücke, die beide Stände kennen. */
export function folgeVergleich(alt, neu) {
  const out = [];
  for (const weise of new Set(Object.values(neu).flatMap((f) => Object.keys(f)))) {
    const da = Object.keys(neu).filter((n) => weise in neu[n]), beide = da.filter((n) => alt?.[n] && weise in alt[n]);
    const mittel = (f, ns) => ns.reduce((a, n) => a + f[n][weise], 0) / ns.length;
    const zeile = { weise, stuecke: beide.length || da.length, neu: mittel(neu, beide.length ? beide : da) };
    if (beide.length) {
      zeile.alt = mittel(alt, beide);
      zeile.diff = zeile.neu - zeile.alt;
      zeile.schlimm = beide.filter((n) => neu[n][weise] - alt[n][weise] > SPIELRAUM.stueck).map((n) => `${n} ${alt[n][weise]} → ${neu[n][weise]}`);
      zeile.schlechter = zeile.diff > SPIELRAUM.mittel;
    }
    out.push(zeile);
  }
  return out;
}

const lade = (pfad) => (existsSync(pfad) ? JSON.parse(readFileSync(pfad, 'utf8')) : { stuecke: {} });
/** Je Stück eine Zeile, damit git zeigt, welches sich geändert hat. */
const text = (stand) => `{\n${stand.ordner ? `"ordner": ${JSON.stringify(stand.ordner)},\n` : ''}"stuecke": {\n${Object.entries(stand.stuecke).map(([n, s]) => `${JSON.stringify(n)}: ${JSON.stringify(s)}`).join(',\n')}\n}\n}\n`;

/** Die mitgelieferten Stücke. Die freien (samples/frei) werden alle gelesen, jedes dritte wird auch verfolgt, das reicht. */
export function demos() {
  let k = 0;
  return [...dateien(join(ROOT, 'samples'))].map(([name, pfad]) => {
    const demo = !name.startsWith('samples/frei/');
    return { name, pfad, demo, folgen: demo ? { minuten: 4, seeds: 3 } : k++ % 3 === 0 && { minuten: 4 } };
  });
}

if (!isMainThread && workerData?.kernprobe) {
  const out = [];
  for (const a of workerData.kernprobe) out.push(await pruefe(a));
  parentPort.postMessage(out);
} else if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  const t0 = performance.now();
  const eigen = lade(EIGENER), mit = lade(STAND);
  const ordner = arg('ordner') ? arg('ordner').split(',').map((o) => resolve(o)) : eigen.ordner || [];
  const minuten = +arg('minuten', 5);
  if (new Set(ordner.map((o) => basename(o))).size < ordner.length) { console.error('Zwei Ordner heißen gleich, ihre Stücke wären nicht zu unterscheiden.'); process.exit(2); }
  const eigene = ordner.flatMap((o) => { if (!existsSync(o)) { console.error(`Ordner nicht gefunden: ${o}`); process.exit(2); } return [...dateien(o)]; });
  const max = Math.min(+arg('stuecke', 16), eigene.length);
  const waehlbar = new Set(Array.from({ length: max }, (_, k) => Math.floor(k * eigene.length / max))); // gleichmäßig verteilt
  const aufgaben = [...demos(), ...eigene.map(([name, pfad], i) => ({ name, pfad, folgen: waehlbar.has(i) && { minuten } }))];
  const jobs = Math.max(1, +arg('jobs', 4));
  const teile = Array.from({ length: jobs }, (_, k) => aufgaben.filter((_, i) => i % jobs === k)).filter((x) => x.length);
  const fertig = new Map((await Promise.all(teile.map((t) => new Promise((ja, nein) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { kernprobe: t } });
    w.once('message', ja); w.once('error', nein);
  })))).flat().map(({ name, ...s }) => [name, s]));

  const vorher = { ...mit.stuecke, ...(eigen.stuecke || {}) };
  let schlecht = false;
  const anders = [], neu = [];
  for (const { name } of aufgaben) {
    const s = fertig.get(name), v = vorher[name];
    if (!v) { neu.push(name); if (s.lesen.fehler) anders.push(`${name}: ${s.lesen.fehler}`); continue; }
    const u = leseUnterschiede(v.lesen, s.lesen);
    if (u.length) { schlecht = true; anders.push(`${name}: ${u.join('; ')}`); }
  }
  console.log(`Lesen: ${aufgaben.length} Stücke, ${aufgaben.length - neu.length} schon bekannt, ${anders.length ? `${anders.length} auffällig` : 'alle gleich'}`);
  for (const a of anders.slice(0, 40)) console.log(`  ${a}`);
  if (anders.length > 40) console.log(`  … und ${anders.length - 40} weitere`);

  const folgen = (st) => Object.fromEntries(Object.entries(st).filter(([, s]) => s.folgen).map(([n, s]) => [n, s.folgen]));
  console.log('\nFolgen: Zeit mehr als einen Takt daneben, in Prozent');
  for (const z of folgeVergleich(folgen(vorher), folgen(Object.fromEntries(fertig)))) {
    schlecht ||= !!z.schlechter;
    console.log(`  ${z.weise.padEnd(22)}${z.neu.toFixed(1).padStart(6)}   ${z.diff === undefined ? 'neu' : `vorher ${z.alt.toFixed(1)}${z.schlechter ? '   SCHLECHTER' : z.diff < -SPIELRAUM.mittel ? '   besser' : ''}`}   (${z.stuecke} Stücke)`);
    for (const x of z.schlimm || []) console.log(`      ${x}`);
  }
  if (process.argv.includes('--merken')) {
    const teil = (namen) => Object.fromEntries(namen.map((n) => [n, fertig.get(n)]));
    writeFileSync(STAND, text({ stuecke: teil(demos().map((d) => d.name)) }));
    if (eigene.length) { mkdirSync(dirname(EIGENER), { recursive: true }); writeFileSync(EIGENER, text({ ordner, stuecke: teil(eigene.map(([n]) => n)) })); }
    console.log('\nGemerkt.');
  } else if (schlecht) { console.log('\nAnders als beim letzten Stand. Ist das gewollt, wird es mit --merken zum neuen Stand.'); process.exitCode = 1; }
  console.log(`${((performance.now() - t0) / 1000).toFixed(0)} s`);
}
