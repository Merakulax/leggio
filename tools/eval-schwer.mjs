/**
 * Leggio – Findet das Mitzählen beim Üben (src/follow/practice.js) die schweren Stellen, und nur die?
 * Aufruf: node tools/eval-schwer.mjs [--korpus <ordner>] [--split train|holdout] [--stuecke 12] [--minuten 15] [--seeds 2] [--jobs 4]
 *         [--profile anfang,mittel,sicher] [--quellen midi,audio,zimmer] [--log '{"…":…}'] [--opts '{"…":…}'] [--json]
 *         [--toene <datei.json>]     für die Quelle „klang“: echter Flügelklang durch den Detektor (tools/fluegeltoene.mjs)
 *         [--aufnahmen <ordner>]     zusätzlich echte Einspielungen (ASAP-Datensatz), je Stück vier Pianisten nacheinander,
 *                                    als übte einer viermal; [--nur-aufnahmen]
 *
 * schwer:    in einem Zehntel der Takte passieren viermal so viele Fehler, sonst halb so viele (uebung.mjs, `schwereTakte`)
 *            (wahr% prüft, ob es dort wirklich gehakt hat: dasselbe Mitzählen, aber mit der wirklich gespielten Stelle)
 * neu%:      so oft gilt das Stück am Ende der Sitzung noch als neu, dann zeigt Leggio gar nichts (`stillNew`)
 * fehlerlos: dieselben Stücke ohne einen Spielfehler, nur mit Hörfehlern. Jede gemeldete Stelle ist ein Hörfehler.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parseMusicXML } from '../src/score/musicxml.js';
import { parseMidi } from '../src/score/midifile.js';
import { HandFollower } from '../src/follow/hands.js';
import { PracticeLog, hardPlaces, remember, stillNew } from '../src/follow/practice.js';
import { AudioNoteDetector } from '../src/input/detector.js';
import { hoere, proben } from './eval-klang.mjs';
import { stuecke } from './eval-uebung.mjs';
import { uebe, miss, profil, schwereTakte } from './uebung.mjs';

const FEHLERLOS = { falsch: 0, fehlt: 0, zusatz: 0, stocken: 0, stottern: 0, ansatz: 0, schleife: 0, weit: 0, fremd: 0, haende: 0 };

/** Gespielte Töne einer MIDI-Datei mit Zeiten in ms. */
function midiNotes(bytes) {
  const midi = parseMidi(bytes);
  const tempos = midi.tempos.length ? midi.tempos : [{ tick: 0, usPerQuarter: 500000 }];
  const ms = (tick) => {
    let t = 0;
    for (let i = 0; i < tempos.length && (i === 0 || tempos[i].tick < tick); i++) t += (Math.min(tick, tempos[i + 1]?.tick ?? Infinity) - (i ? tempos[i].tick : 0)) * tempos[i].usPerQuarter / midi.ppq / 1000;
    return t;
  };
  return midi.tracks.flatMap((t) => t.notes).map((n) => ({ pitch: n.pitch, velocity: n.velocity, time: ms(n.tick) })).sort((a, b) => a.time - b.time);
}

/** Ein Protokoll neben dem Follower: { bars, danach } */
function protokoll(score, f, opts) {
  const bars = {};
  const log = new PracticeLog(score, (m, what) => remember(bars, m, what), opts);
  // Dieselbe Sitzung mit der wirklich gespielten Stelle statt der verfolgten: Wo hat es tatsächlich gehakt?
  const wahr = {};
  const mit = new PracticeLog(score, (m, what) => remember(wahr, m, what), opts);
  return { bars, wahr, von: (g) => { log.cut(); f = g; }, danach: (ev, truth) => { if (!ev) { log.cut(); return; } log.note(ev, f.state); if (truth !== undefined) mit.note(ev, { perfIndex: truth }); } };
}

function rechne({ aufgaben, log, opts, toene }) {
  const klavier = toene && proben(JSON.parse(readFileSync(toene, 'utf8'))[0]);
  const out = [];
  let datei = null, score = null;
  for (const a of aufgaben) {
    if (a.datei !== datei) { datei = a.datei; score = parseMusicXML(readFileSync(datei, 'utf8')); }
    const f = new HandFollower(score);
    const p = protokoll(score, f, log);
    if (a.midis) {
      let start = 0;
      for (const m of a.midis) {
        const f = new HandFollower(score), noten = midiNotes(readFileSync(m));
        let clock = start;
        p.von(f);
        for (const n of noten) {
          while (clock + 50 < start + n.time) f.tick(clock += 50);
          const ev = { type: 'on', pitch: n.pitch, velocity: n.velocity, time: start + n.time, source: 'midi', confidence: 1 };
          f.onNote(ev); p.danach(ev);
        }
        start = clock + 60000;
      }
      out.push({ art: 'aufnahme', gruppe: 'aufnahme', stellen: hardPlaces(p.bars, opts) });
      continue;
    }
    const P = { ...profil(a.profil), ...(a.art === 'fehlerlos' && FEHLERLOS) };
    const schwer = a.art === 'schwer' ? schwereTakte(score, P, a.seed) : null;
    const sess = uebe(score, { seed: a.seed, profil: P, quelle: a.quelle === 'klang' ? 'midi' : a.quelle, minuten: a.minuten, schwer });
    if (a.quelle === 'klang') sess.schritte = hoere(klavier, sess, a.seed * 101, AudioNoteDetector).schritte;
    miss(score, sess, f, { danach: p.danach });
    const stellen = hardPlaces(p.bars, opts);
    const nah = (m, d) => { for (let k = -d; k <= d; k++) if (schwer?.schwer.has(m + k)) return true; return false; };
    const mal = new Map(); // so oft wirklich gespielt
    let vor = -1;
    for (const s of sess.schritte) if (s.ev) { const m = score.performance[s.truth].measureIndex; if (m !== vor) mal.set(m, (mal.get(m) || 0) + 1); vor = m; }
    const treffer = (s, d) => { for (let m = s.from; m <= s.to; m++) if (nah(m, d)) return true; return false; };
    const geuebt = schwer ? [...schwer.schwer].filter((m) => (mal.get(m) || 0) >= 4) : [];
    out.push({
      neu: stillNew({ n: score.measures.length, bars: p.bars }),
      art: a.art, gruppe: `${a.art} ${a.profil} ${a.quelle}`, minuten: a.minuten, stellen,
      wahr: stellen.filter((s) => { for (let m = s.from - 1; m <= s.to + 1; m++) if ([...(p.wahr[m] || '')].filter((v) => v !== '0').length >= 2) return true; return false; }).length,
      genau: stellen.filter((s) => treffer(s, 0)).length, nah: stellen.filter((s) => treffer(s, 1)).length,
      erste: stellen.length ? +treffer(stellen[0], 1) : null,
      geuebt: geuebt.length, gefunden: geuebt.filter((m) => stellen.some((s) => m >= s.from - 1 && m <= s.to + 1)).length,
      zufall: schwer ? [...mal.keys()].filter((m) => nah(m, 1)).length / mal.size : 0,
    });
  }
  return out;
}

if (!isMainThread && workerData?.aufgaben) parentPort.postMessage(rechne(workerData));
else if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  let files = stuecke(arg('korpus', ''), arg('split', 'train'));
  const max = +arg('stuecke', 0);
  if (max && files.length > max) files = files.filter((_, i) => Math.floor(i * max / files.length) !== Math.floor((i - 1) * max / files.length));
  const aufgaben = [];
  if (!process.argv.includes('--nur-aufnahmen')) for (const datei of files) for (const art of ['schwer', 'fehlerlos']) for (const p of arg('profile', 'anfang,mittel,sicher').split(',')) for (const quelle of arg('quellen', 'midi,audio,zimmer').split(',')) {
    for (let seed = 1; seed <= +arg('seeds', 2); seed++) aufgaben.push({ datei, art, profil: p, quelle, seed, minuten: +arg('minuten', 15) });
  }
  const asap = arg('aufnahmen', '');
  if (asap) {
    const ordner = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [join(d, e.name), ...ordner(join(d, e.name))] : []));
    for (const d of ordner(asap)) {
      const datei = join(d, 'xml_score.musicxml');
      if (!existsSync(datei)) continue;
      const midis = readdirSync(d).filter((x) => /\.mid$/i.test(x) && x !== 'midi_score.mid').sort().slice(0, 4).map((x) => join(d, x));
      if (midis.length === 4) aufgaben.push({ datei, midis });
    }
  }
  const jobs = Math.max(1, +arg('jobs', 4));
  const dateien = [...new Set(aufgaben.map((a) => a.datei))];
  const base = { log: JSON.parse(arg('log', '{}')), opts: JSON.parse(arg('opts', '{}')), toene: arg('toene', '') };
  const alle = (await Promise.all(Array.from({ length: jobs }, (_, k) => aufgaben.filter((a) => dateien.indexOf(a.datei) % jobs === k)).filter((x) => x.length).map((t) => new Promise((ja, nein) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { ...base, aufgaben: t } });
    w.once('message', ja); w.once('error', nein);
  })))).flat();
  const zeile = (xs) => {
    const sum = (f) => xs.reduce((a, x) => a + (f(x) || 0), 0);
    const n = sum((x) => x.stellen.length), erste = xs.filter((x) => x.erste != null);
    return {
      sitzungen: xs.length, stellen: n / xs.length, neu: 100 * sum((x) => x.neu) / xs.length, leer: 100 * xs.filter((x) => !x.stellen.length).length / xs.length,
      ...(xs[0].art !== 'aufnahme' && { wahr: 100 * sum((x) => x.wahr) / n }),
      ...(xs[0].art === 'schwer' && { genau: 100 * sum((x) => x.genau) / n, nah: 100 * sum((x) => x.nah) / n, erste: 100 * sum((x) => x.erste) / erste.length, gefunden: 100 * sum((x) => x.gefunden) / sum((x) => x.geuebt), zufall: 100 * sum((x) => x.zufall) / xs.length }),
    };
  };
  const erg = {};
  for (const g of new Set(alle.map((x) => x.gruppe))) erg[g] = zeile(alle.filter((x) => x.gruppe === g));
  for (const a of new Set(alle.map((x) => x.art))) erg[`= ${a}`] = zeile(alle.filter((x) => x.art === a));
  if (process.argv.includes('--json')) console.log(JSON.stringify(erg));
  else {
    const spalten = [['sitzungen', 'Sitzung', 0], ['stellen', 'Stellen', 2], ['neu', 'neu%', 0], ['leer', 'leer%', 0], ['wahr', 'wahr%', 0], ['genau', 'genau%', 0], ['nah', '±1Takt%', 0], ['erste', 'erste%', 0], ['gefunden', 'gefunden%', 0], ['zufall', 'Zufall%', 0]];
    console.log(''.padEnd(28) + spalten.map(([, n]) => n.padStart(10)).join(''));
    for (const [g, e] of Object.entries(erg)) console.log(g.padEnd(28) + spalten.map(([k, , d]) => (Number.isFinite(e[k]) ? e[k].toFixed(d) : '–').padStart(10)).join(''));
    console.log('Stellen = gemeldete je Sitzung; wahr = Anteil davon, wo es wirklich mindestens zweimal gehakt hat;\ngenau/±1Takt = Anteil, der eine schwer gemachte Stelle trifft; erste = dasselbe für die oberste; gefunden = Anteil der schweren Takte (mindestens viermal gespielt), die gemeldet sind; Zufall = Treffer, wenn man Takte würfelt.');
  }
}
