/**
 * Leggio – Mithören mit echtem Klavierklang: simuliertes Üben (uebung.mjs) wird aus aufgenommenen Einzeltönen
 * zusammengesetzt, läuft durch den AudioNoteDetector und dann durch die Verfolgung. Anders als eval-uebung.mjs, das
 * Hörfehler erfindet, misst das auch Änderungen am Detektor.
 * Aufruf: node tools/eval-klang.mjs --toene <datei.json> [--korpus <ordner> --split holdout] [--detektor <datei.js>]
 *         [--profile anfang,mittel,sicher] [--minuten 3] [--seeds 1] [--start 1] [--jobs 4]
 * toene (aus dem Flügel in vendor/salamander: tools/fluegeltoene.mjs): [{ "wav": "<16 bit mono>", "toene": [{ "p": 60, "t": 1.23, "e": 3.4 }] }], t/e = Anfang/Ende in Sekunden.
 * Grenzen: keine Akkorde vom Klavier (Einzeltöne werden addiert), kein Pedal, Lautstärke nur als Pegel, erfundenes Üben.
 */
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parseMusicXML } from '../src/score/musicxml.js';
import { ScoreFollower } from '../src/follow/follower.js';
import { makeRng } from '../src/input/simulator.js';
import { stuecke } from './eval-uebung.mjs';
import { uebe, miss, fasse, PROFILE } from './uebung.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const LEAD = 0.8; // s Ruhe vor dem ersten Ton (Rauschboden lernen)

function leseWav(datei) {
  const b = readFileSync(datei);
  let o = 12;
  let sr = 0;
  for (;;) {
    const id = b.toString('latin1', o, o + 4);
    const len = b.readUInt32LE(o + 4);
    if (id === 'fmt ') {
      sr = b.readUInt32LE(o + 12);
      if (b.readUInt16LE(o + 10) !== 1 || b.readUInt16LE(o + 22) !== 16) throw new Error(`${datei}: 16 bit mono nötig`);
    }
    if (id === 'data') {
      const x = new Float32Array(Math.min(len, b.length - o - 8) >> 1);
      for (let i = 0; i < x.length; i++) x[i] = b.readInt16LE(o + 8 + 2 * i) / 32768;
      return { x, sr };
    }
    o += 8 + len + (len & 1);
  }
}

/** Einzeltöne einer Aufnahme: Tonhöhe → Ausschnitt, dazu der mittlere Spitzenpegel. */
export function proben({ wav, toene }) {
  const { x, sr } = leseWav(wav);
  const ton = new Map(toene.map((n) => [n.p, x.subarray(Math.round((n.t - 0.005) * sr), Math.round(n.e * sr))]));
  const spitzen = [...ton.values()].map((s) => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).sort((a, b) => a - b);
  return { ton, sr, mitte: spitzen[spitzen.length >> 1] };
}

/** Gespielte Töne → Klang. Alle 40 Töne wechselt die Lautstärke (0 bis −26 dB), dazu 6 dB Streuung. */
function klang(P, gespielt, rnd) {
  const { sr } = P;
  const out = new Float32Array(Math.round((gespielt[gespielt.length - 1].time / 1000 + LEAD + 4) * sr));
  let pegel = -6;
  const wahr = [];
  gespielt.forEach((s, i) => {
    if (i % 40 === 0) pegel = -26 * rnd();
    const ton = P.ton.get(s.ev.pitch);
    const db = pegel - 6 * rnd();
    if (!ton) return;
    let j = i + 1;
    while (gespielt[j] && gespielt[j].time - s.time < 80) j++;
    const dauer = Math.max(0.15, Math.min(2.5, ((gespielt[j]?.time ?? s.time + 1000) - s.time) / 1000 * 1.1));
    const g = (0.25 / P.mitte) * 10 ** (db / 20);
    const a = Math.round((s.time / 1000 + LEAD) * sr);
    const rel = Math.round(dauer * sr);
    const len = Math.min(ton.length, rel + Math.round(0.2 * sr));
    for (let k = 0; k < len; k++) out[a + k] += ton[k] * g * (k < rel ? 1 : Math.exp(-(k - rel) / (0.04 * sr))) * Math.min(1, (ton.length - k) / 2000);
    wahr.push({ p: s.ev.pitch, time: s.time, leise: db < -20 });
  });
  for (let i = 0; i < out.length; i++) out[i] += rnd.normal() * 5.6e-4; // Rauschen −65 dB
  return { audio: out, wahr };
}

function treffer(wahr, evs) {
  const frei = new Set(evs);
  const r = { toene: 0, gehoert: 0, leise: 0, leiseGehoert: 0, falsch: 0 };
  for (const w of wahr) {
    const e = evs.find((x) => frei.has(x) && x.pitch === w.p && Math.abs(x.time - w.time) < 60);
    r.toene++;
    if (w.leise) r.leise++;
    if (e) { frei.delete(e); r.gehoert++; if (w.leise) r.leiseGehoert++; }
  }
  r.falsch = frei.size;
  return r;
}

/** Eine Sitzung mit echtem Klang durch den Detektor schicken: Gehörtes statt Gespieltes in den Ablauf setzen. */
export function hoere(P, sess, seed, AudioNoteDetector) {
  const gespielt = sess.schritte.filter((s) => s.ev);
  const { audio, wahr } = klang(P, gespielt, makeRng(seed));
  const evs = [];
  const d = new AudioNoteDetector({ sampleRate: P.sr, timeOffsetMs: -LEAD * 1000, onEvent: (e) => { if (e.type === 'on') evs.push(e); } });
  for (let i = 0; i < audio.length; i += 1024) d.process(audio.subarray(i, Math.min(audio.length, i + 1024)));
  d.flush();
  evs.sort((x, y) => x.time - y.time);
  const schritte = sess.schritte.filter((s) => s.blaettern);
  let k = 0;
  let truth = 0;
  let sprung = null; // die Uhr eines Neuansatzes läuft ab dem gespielten Ton
  for (const ev of evs) {
    for (; k < gespielt.length && gespielt[k].time <= ev.time + 40; k++) { truth = gespielt[k].truth; sprung = gespielt[k].sprung || sprung; }
    schritte.push({ ev, time: ev.time, truth, ...(sprung ? { sprung } : {}) });
    sprung = null;
  }
  schritte.sort((x, y) => x.time - y.time);
  return { schritte, wahr, evs };
}

async function rechne({ detektor, toene, aufgaben }) {
  const { AudioNoteDetector } = await import(pathToFileURL(detektor).href);
  const aufnahmen = JSON.parse(readFileSync(toene, 'utf8'));
  const cache = new Map();
  const out = [];
  for (const a of aufgaben) {
    const nr = a.nr % aufnahmen.length;
    if (!cache.has(nr)) cache.set(nr, proben(aufnahmen[nr]));
    const P = cache.get(nr);
    const score = parseMusicXML(readFileSync(a.datei, 'utf8'));
    const sess = uebe(score, { seed: a.seed, profil: PROFILE[a.profil], quelle: 'midi', minuten: a.minuten });
    const { schritte, wahr, evs } = hoere(P, sess, a.seed * 101 + a.nr, AudioNoteDetector);
    out.push({ profil: a.profil, t: treffer(wahr, evs), r: miss(score, { ...sess, schritte }, new ScoreFollower(score, {})) });
  }
  return out;
}

if (!isMainThread && workerData?.detektor) parentPort.postMessage(await rechne(workerData));
else if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  if (!arg('toene')) throw new Error('--toene <datei.json> fehlt');
  const profile = arg('profile', 'anfang,mittel,sicher').split(',');
  const start = +arg('start', 1);
  const aufgaben = [];
  stuecke(arg('korpus', ''), arg('split', 'holdout')).forEach((datei, i) => profile.forEach((profil, j) => {
    for (let s = 0; s < +arg('seeds', 1); s++) aufgaben.push({ datei, profil, seed: start + s, nr: i + j + s, minuten: +arg('minuten', 3) });
  }));
  const base = { detektor: resolve(arg('detektor', join(here, '..', 'src', 'input', 'detector.js'))), toene: resolve(arg('toene')) };
  const jobs = Math.min(aufgaben.length, Math.max(1, +arg('jobs', 4)));
  const alle = (await Promise.all(Array.from({ length: jobs }, (_, k) => new Promise((ja, nein) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { ...base, aufgaben: aufgaben.filter((_, i) => i % jobs === k) } });
    w.once('message', ja); w.once('error', nein);
  })))).flat();
  for (const p of [...profile, 'GESAMT']) {
    const xs = alle.filter((x) => p === 'GESAMT' || x.profil === p);
    const sum = (k) => xs.reduce((a, x) => a + x.t[k], 0);
    const f = fasse(xs.map((x) => x.r));
    const z = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '–');
    console.log(`${p.padEnd(7)} ${z(f.minuten, 0)} min | gehört ${z(100 * sum('gehoert') / sum('toene'))} %, leise ${z(100 * sum('leiseGehoert') / sum('leise'))} %, falsch ${sum('falsch')} (gespielt ${sum('toene')})`
      + ` | Ärger ${z(f.aerger)} fSprung ${z(f.fehlspruenge, 2)} fBlätt ${z(f.falschGeblaettert, 2)} fSeite ${z(f.falscheSeite)} % daneben ${z(f.daneben)} % nah ${z(f.nahMedian)} s, verpasst ${z(f.nahVerpasst)} % weit ${z(f.weitMedian)} s, verpasst ${z(f.weitVerpasst)} %`);
  }
}
