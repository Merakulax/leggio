/**
 * Leggio – Wie oft springt die Verfolgung beim Üben?
 * Aufruf: node tools/eval-uebung.mjs [--korpus <ordner>] [--split train|holdout] [--follower <datei.js>] [--opts '{"…":…}']
 *         [--seeds 2] [--minuten 5] [--profile anfang,mittel,sicher] [--quellen midi,audio,zimmer] [--stuecke 12] [--jobs 4] [--json] [--keine-antwort]
 * Ohne Korpus laufen die Demo-Stücke. Ausgewertet wird je Werk eine Fassung.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parseMusicXML } from '../src/score/musicxml.js';
import { uebe, miss, fasse, profil } from './uebung.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** Stücke des Korpus, eines je Werk, mit mehr als `minTakte` Takten. */
export function stuecke(korpus, split, minTakte = 40) {
  if (!korpus) return ['demo-minuet', 'demo-rondo'].map((n) => join(here, '..', 'samples', `${n}.musicxml`));
  const d = join(korpus, split, 'stuecke');
  const werke = new Set();
  const out = [];
  for (const f of readdirSync(d).filter((x) => x.endsWith('.json')).sort()) {
    const j = JSON.parse(readFileSync(join(d, f), 'utf8'));
    const x = join(d, f.replace(/json$/, 'musicxml'));
    if (werke.has(j.werk) || !existsSync(x)) continue;
    werke.add(j.werk);
    if (parseMusicXML(readFileSync(x, 'utf8')).measures.length >= minTakte) out.push(x);
  }
  return out;
}

async function rechne({ follower, opts, antwort, aufgaben }) {
  const mod = await import(pathToFileURL(follower).href);
  const out = [];
  let datei = null;
  let score = null;
  for (const a of aufgaben) {
    if (a.datei !== datei) { datei = a.datei; score = parseMusicXML(readFileSync(datei, 'utf8')); }
    const sess = uebe(score, { seed: a.seed, profil: profil(a.profil), quelle: a.quelle, minuten: a.minuten });
    out.push({ ...a, r: miss(score, sess, new (mod.HandFollower || mod.ScoreFollower)(score, opts), { antwort }) });
  }
  return out;
}

if (!isMainThread && workerData.follower) parentPort.postMessage(await rechne(workerData));
else if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  const korpus = arg('korpus', '');
  const split = arg('split', 'train');
  let files = stuecke(korpus, split);
  const max = +arg('stuecke', 0);
  if (max && files.length > max) files = files.filter((_, i) => Math.floor(i * max / files.length) !== Math.floor((i - 1) * max / files.length)); // gleichmäßig verteilt
  const profile = arg('profile', 'anfang,mittel,sicher').split(',');
  const quellen = arg('quellen', 'midi,audio,zimmer').split(',');
  const minuten = +arg('minuten', 5);
  const aufgaben = [];
  for (const datei of files) for (const profil of profile) for (const quelle of quellen) for (let seed = 1; seed <= +arg('seeds', 2); seed++) aufgaben.push({ datei, profil, quelle, seed, minuten });
  const base = { follower: resolve(arg('follower', join(here, '..', 'src', 'follow', 'hands.js'))), opts: JSON.parse(arg('opts', '{}')), antwort: !process.argv.includes('--keine-antwort') };
  const jobs = Math.max(1, +arg('jobs', 4));
  const t0 = performance.now();
  // Stücke reihum verteilen, sonst wartet alles auf den Worker mit den langen
  const teile = Array.from({ length: jobs }, (_, k) => aufgaben.filter((a) => files.indexOf(a.datei) % jobs === k)).filter((x) => x.length);
  const alle = (await Promise.all(teile.map((t) => new Promise((ja, nein) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { ...base, aufgaben: t } });
    w.once('message', ja); w.once('error', nein);
  })))).flat();
  const zeilen = [];
  for (const p of profile) for (const q of quellen) zeilen.push([`${p} ${q}`, alle.filter((x) => x.profil === p && x.quelle === q)]);
  zeilen.push(['GESAMT', alle]);
  const erg = Object.fromEntries(zeilen.map(([n, xs]) => [n, fasse(xs.map((x) => x.r))]));
  if (process.argv.includes('--json')) console.log(JSON.stringify(erg));
  else {
    const spalten = [['aerger', 'Ärger'], ['falschGeblaettert', 'fBlätt'], ['fehlspruenge', 'fSprung'], ['falscheSeite', 'fSeite%'], ['daneben', 'daneb%'], ['nahMedian', 'nah s'], ['nah80', 'nah80 s'], ['nahVerpasst', 'nahX%'], ['weitMedian', 'weit s'], ['weitVerpasst', 'weitX%'], ['gefragt', 'gefragt'], ['falschGefragt', 'falschG'], ['nNah', 'nNah', 0], ['nWeit', 'nWeit', 0], ['pauseWeg', 'pWeg%'], ['nPausen', 'nPause', 0]];
    console.log(`${files.length} Stücke (${korpus ? split : 'Demo'}), ${Math.round(erg.GESAMT.minuten)} min Üben, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    console.log(''.padEnd(24) + spalten.map(([, n]) => n.padStart(9)).join(''));
    for (const [n, e] of Object.entries(erg)) console.log(n.padEnd(24) + spalten.map(([k, , d = 1]) => (Number.isFinite(e[k]) ? e[k].toFixed(d) : '–').padStart(9)).join(''));
    console.log('fBlätt/fSprung = falsch geblättert / falsch gesprungen je 10 min; fSeite/daneb = Zeitanteil falsche Seite / mehr als 1 Takt daneben;\nnah/weit = Sekunden, bis ein gewollter Neuansatz gefunden ist (Median, 80 %, X = bis zum nächsten gar nicht).');
  }
}
