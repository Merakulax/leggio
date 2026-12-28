#!/usr/bin/env node
/**
 * Leggio – „Fallende Tasten“, „Wartet auf dich“: Wie ruhig läuft die Bahn, und bleibt sie bei dem, der spielt?
 * Ein gedachter Mensch spielt in seinem eigenen Tempo, leicht ungleichmäßig, ab und zu mit einer Suche. Jeder Anschlag kommt
 * so spät an wie übers Mikrofon gemessen (tools/eval-fallend.mjs) oder sofort wie per MIDI.
 *
 * Aufruf: node tools/eval-fallend-lauf.mjs [--gegen <andere falling.js>]
 *   ruckt      % der Bilder zwischen zwei Griffen, in denen die Bahn nicht halb bis doppelt so schnell läuft, wie gespielt wird
 *   daneben    ms zwischen Bahn und gespielter Stelle, Mitte und 90 %
 *   Suchen zählen nicht mit, dort soll die Bahn halten.
 */
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as here from '../src/game/falling.js';
import { makeRng } from '../src/input/simulator.js';
import { loadScoreFile } from '../src/score/musicxml.js';

const PIECES = ['demo-minuet.musicxml', 'demo-rondo.musicxml', 'frei/petzold-menuett-g-dur.mxl', 'frei/kuhlau-sonatine-andante.mxl'];
const FRAME = 1000 / 60;

/** @returns {{jerky:number[], off:number[]}} */
function run(mod, score, { human, ear, search, follow, seed, deaf = 0 }) {
  const rnd = makeRng(seed), track = mod.buildTrack(score, { speed: 0.75 }), game = new mod.FallingGame(track, { mode: 'wait', ear, follow }), groups = game.mine;
  // Wann welcher Griff gespielt wird; `lost`: davor wurde gesucht
  let at = groups[0].t + 200, drift = 0;
  let told = 0;
  const plan = groups.map((g, i) => {
    const lost = i > 0 && rnd() < search;
    if (i) { drift = 0.9 * drift + 0.03 * rnd.normal(); at += (g.t - groups[i - 1].t) / (human * (1 + drift)) + (lost ? 700 + 1500 * rnd() : 0); }
    const strike = at + 18 * rnd.normal();
    told = Math.max(told, strike + (ear ? 110 + 90 * rnd() + (rnd() < 0.1 ? 60 : 0) : 2));
    return { g, strike, told, lost, deaf: i > 0 && rnd() < deaf };
  });
  const jerky = [], off = [];
  let k = 0, was = 0;
  for (let now = 0; now < plan.at(-1).strike; now += FRAME) {
    game.advance(now);
    for (; k < plan.length && plan[k].told <= now; k++) if (!plan[k].deaf) for (const n of plan[k].g.notes) game.press({ pitch: n.pitch, time: plan[k].strike });
    const i = plan.findIndex((p) => p.strike > now), a = plan[i - 1], b = plan[i];
    if (i > 8 && !b.lost && !a.lost && !plan[i - 2].lost) {
      const pace = (b.g.t - a.g.t) / (b.strike - a.strike), v = (game.pos - was) / FRAME / pace;
      jerky.push(v < 0.5 || v > 2 ? 1 : 0);
      off.push(Math.abs(game.pos - (a.g.t + (now - a.strike) * pace)) / pace);
    }
    was = game.pos;
  }
  return { jerky, off };
}

const other = process.argv.indexOf('--gegen'), mods = [['jetzt', here]];
if (other > 0) mods.unshift(['vorher', await import(pathToFileURL(resolve(process.argv[other + 1])))]);
const scores = await Promise.all(PIECES.map((p) => loadScoreFile(new Uint8Array(readFileSync(new URL(`../samples/${p}`, import.meta.url))))));
const cell = (mod, o) => {
  const all = scores.flatMap((s, i) => [1, 2, 3].map((seed) => run(mod, s, { ...o, seed: seed * 10 + i }))), jerky = all.flatMap((r) => r.jerky), off = all.flatMap((r) => r.off).sort((a, b) => a - b);
  return `${(100 * jerky.reduce((a, b) => a + b, 0) / jerky.length).toFixed(0).padStart(3)} % | ${off[off.length >> 1].toFixed(0).padStart(4)} / ${off[Math.floor(off.length * 0.9)].toFixed(0).padStart(4)} ms`;
};
console.log(`${''.padEnd(52)}${mods.map(([n]) => `${n}: ruckt | daneben`.padEnd(28)).join('')}`);
for (const ear of [true, false]) for (const [human, say] of [[1, 'im eingestellten Tempo'], [0.7, 'ein Drittel langsamer'], [1.3, 'ein Drittel schneller']]) for (const search of [0, 0.12])
  console.log(`${`${ear ? 'Mikrofon' : 'E-Piano'}, ${say}${search ? ', sucht manchmal' : ''}`.padEnd(52)}${mods.map(([, m]) => cell(m, { human, ear, search, follow: true }).padEnd(28)).join('')}`);
console.log(`${'Mikrofon überhört jeden 25. Griff ganz'.padEnd(52)}${mods.map(([, m]) => cell(m, { human: 1, ear: true, search: 0, follow: true, deaf: 0.04 }).padEnd(28)).join('')}`);
