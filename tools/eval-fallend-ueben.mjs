#!/usr/bin/env node
/**
 * Leggio – „Fallende Tasten“ mit Mikrofon, wenn jemand übt: Läuft die Bahn davon, ohne dass richtig gespielt wurde?
 * Ein gedachter Mensch schaut aufs Bild und spielt, was dran ist: langsamer als eingestellt, zögernd, manchmal daneben, manchmal
 * denselben Griff noch einmal oder ein Stück zurück. Das wird Klang (Flügel aus vendor/salamander, mit Pedal, Raum und Rauschen),
 * läuft Block für Block durch den AudioNoteDetector ins Spiel, und das nächste Bild bestimmt, was der Mensch als Nächstes spielt.
 *
 * Aufruf: node tools/eval-fallend-ueben.mjs [--gegen <andere falling.js>] [--griffe 60]      (braucht ffmpeg)
 *   gehört    % der richtigen Griffe, nach denen es binnen 0,6 s weitergeht
 *   von allein  so oft ging es weiter, ohne dass der verlangte Griff kam, je 100 Anschläge (oder Geräusche)
 *   Tempo     so schnell fiel die Bahn im Mittel und im schnellsten Zehntel, bezogen auf das eingestellte Tempo
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as here from '../src/game/falling.js';
import { AudioNoteDetector } from '../src/input/detector.js';
import { makeRng } from '../src/input/simulator.js';
import { loadScoreFile } from '../src/score/musicxml.js';
import { proben } from './eval-klang.mjs';

const SR = 44100, BLOCK = 1024, arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const PIECES = ['frei/petzold-menuett-g-moll.mxl', 'frei/kuhlau-sonatine-andante.mxl', 'demo-rondo.musicxml', 'frei/mozart-rondo-alla-turca.mxl'];
const uniq = (a) => [...new Set(a)], own = (g) => uniq(g.notes.filter((n) => n.mine).map((n) => n.pitch));

function session(mod, P, score, { seed, error = 0, free = false, noise = false, count, human = 0.65, pedal }) {
  const rnd = makeRng(seed), track = mod.buildTrack(score, { speed: 0.75 }), game = new mod.FallingGame(track, { mode: 'wait', ear: true, follow: true }), mine = game.mine, all = uniq(mine.flatMap(own));
  const audio = new Float32Array(SR * 400), ringing = new Map();
  const strike = (pitches, at) => {
    for (const p of pitches) {
      const x = P.ton.get(p), a = Math.round((at + rnd() * 25) * SR / 1000), g = (0.25 / P.mitte) * 10 ** ((-8 - 8 * rnd()) / 20);
      if (!x) continue;
      const len = Math.min(x.length, Math.round((pedal ? 2.6 : 0.7) * SR), audio.length - a - 9000);
      for (let k = 0; k < len; k++) { const v = x[k] * g * Math.min(1, (len - k) / 3000); audio[a + k] += v; audio[a + k + 1500] += v * 0.3; audio[a + k + 4100] += v * 0.18; audio[a + k + 7900] += v * 0.1; } // Raum: ein paar Rückwürfe
    }
    ringing.clear();
  };
  const heard = [], tries = [], speed = [];
  const d = new AudioNoteDetector({ sampleRate: SR, onEvent: (e) => { if (e.type === 'on') heard.push(e); } });
  let next = 3000, strikes = 0, knocks = 0, was = 0, wasPos = 0, alone = 0, armed = null, ok = 0, right = 0;
  for (let i = 0; i + BLOCK < audio.length && strikes < count && game.current; i += BLOCK) {
    const now = i / SR * 1000;
    if (now >= next) {
      const at = game.next, r = error ? rnd() / error : 9;
      let what = own(mine[at]), good = true;
      if (r < 0.4) { const q = rnd() < 0.5 ? 1 : -1; what = what.map((p) => p + (rnd() < 0.5 ? q : 2 * q)); good = false; } // daneben
      else if (r < 0.7 && at) { what = own(mine[at - 1]); good = false; }                                                    // den vorigen noch einmal
      else if (r < 1 && at > 3) { what = own(mine[at - 1 - Math.floor(rnd() * 3)]); good = false; }                       // zurück
      if (free) { const from = all[Math.floor(rnd() * all.length)]; what = uniq(Array.from({ length: own(mine[at]).length }, () => all.filter((p) => Math.abs(p - from) < 8)[Math.floor(rnd() * all.filter((p) => Math.abs(p - from) < 8).length)])); good = false; }
      if (!good && own(mine[at]).every((p) => what.includes(p))) good = true;
      if (noise && strikes > 5 && rnd() < 0.5) { knocks++; const a = Math.round(now * SR / 1000), g = 0.1 + 0.3 * rnd(), f = 0.02 + 0.3 * rnd(); let y = 0; good = false; for (let k = 0; k < 4000; k++) { y += f * (rnd.normal() - y); audio[a + k] += y * g * Math.exp(-k / 700); } } // klopft, raschelt
      else strike(what, now);
      strikes++;
      if (armed) right++;
      armed = good ? { at, until: now + 600 } : null;
      const gap = mine[at + 1] ? mine[at + 1].t - mine[at].t : 500;
      next = now + Math.max(280, gap / human * (0.85 + 0.3 * rnd())) + (rnd() < 0.15 ? 600 + 1500 * rnd() : 0);
    }
    const x = audio.subarray(i, i + BLOCK);
    for (let k = 0; k < BLOCK; k++) x[k] += rnd.normal() * 0.001;
    d.setExpected(mine.slice(game.next, game.next + 2).flatMap(own));
    d.process(x);
    for (const e of heard.splice(0)) game.press({ pitch: e.pitch, time: e.time, confidence: e.confidence, velocity: e.velocity });
    game.advance(now + BLOCK / SR * 1000);
    if (game.next > was) {
      let steps = game.next - was;
      if (armed) { ok++; right++; steps--; armed = null; }
      alone += steps; was = game.next;
    } else if (armed && now > armed.until) { right++; armed = null; }
    if (now > 4000 && !game.standing) speed.push((game.pos - wasPos) / (BLOCK / SR * 1000));
    wasPos = game.pos;
  }
  speed.sort((a, b) => a - b);
  return { ok, right, alone, strikes: noise ? knocks : strikes, speed };
}

const dir = mkdtempSync(join(tmpdir(), 'leggio-'));
try {
  execFileSync('node', [join(fileURLToPath(import.meta.url), '..', 'fluegeltoene.mjs'), dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  const P = proben(JSON.parse(readFileSync(join(dir, 'toene.json'), 'utf8'))[0]), mods = [['jetzt', here]];
  if (arg('gegen')) mods.unshift(['vorher', await import(pathToFileURL(resolve(arg('gegen'))))]);
  const scores = await Promise.all(PIECES.map((p) => loadScoreFile(new Uint8Array(readFileSync(new URL(`../samples/${p}`, import.meta.url))))));
  for (const [error, free, say, noise = false] of [[0, false, 'spielt richtig, langsam'], [0.3, false, 'übt, jeder dritte Anschlag daneben oder wiederholt'], [0, true, 'spielt etwas ganz anderes mit denselben Tönen'], [0, false, 'spielt richtig, dazwischen klopft und raschelt es', true]]) for (const pedal of noise ? [false] : [false, true]) for (const [name, m] of mods) {
    const all = scores.flatMap((s, i) => [1, 2].map((k) => session(m, P, s, { seed: 10 * k + i, error, free, noise, pedal, count: +arg('griffe', 60) }))), sum = (k) => all.reduce((a, r) => a + r[k], 0), v = all.flatMap((r) => r.speed).sort((a, b) => a - b);
    console.log(`${`${say}${pedal ? ', Pedal' : ''}`.padEnd(62)}${name.padEnd(8)} gehört ${(100 * sum('ok') / sum('right')).toFixed(0)} %, von allein ${(100 * sum('alone') / sum('strikes')).toFixed(0)}, Tempo, solange es läuft ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)} / ${v[Math.floor(v.length * 0.9)].toFixed(2)}`);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
