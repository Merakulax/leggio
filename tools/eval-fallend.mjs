#!/usr/bin/env node
/**
 * Leggio – „Fallende Tasten“ mit Mikrofon: Wie oft wird ein richtiger Griff angenommen, wie oft ein falscher?
 * Jemand spielt Griffe richtig oder absichtlich falsch, das wird Klang (Flügel aus vendor/salamander, zur Gegenprobe
 * der künstliche Klang aus simulator.js), läuft durch den AudioNoteDetector und dann durch FallingGame.
 *
 * Aufruf: node tools/eval-fallend.mjs [--teil pruefen|abstimmen|beide] [--griffe 5] [--jobs 3] [--merken <datei.json>] [--suche]
 *   --merken  Detektor-Ereignisse ablegen und beim nächsten Mal von dort lesen (nur bei gleichem Teil, gleicher Zahl der Griffe und gleichem Detektor)
 *   --suche   viele Regeln durchprobieren statt nur locker, jetzt und streng; dafür ist der Teil „abstimmen“ da
 * Braucht ffmpeg (fluegeltoene.mjs).
 *
 * „Wartet“: Jeder Griff ist ein eigener Versuch. Davor klingt der vorige Griff, dann kommt zweimal derselbe Anschlag (richtig oder falsch).
 * Der Klang hängt nicht davon ab, was das Spiel entscheidet; so genügt es, ihn einmal durch den Detektor zu schicken.
 * Grenzen: Einzeltöne eines Flügels in einer Lautstärke, addiert; kein Raum, kein Laptop-Mikrofon, keine Saitenresonanz im Pedal, leise heißt nur leiser.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { bestOf } from '../src/chords/sheet.js';
import { newEntry } from '../src/chords/song.js';
import { songToMusicXML } from '../src/chords/piano.js';
import { buildTrack, FallingGame, staffLines } from '../src/game/falling.js';
import { AudioNoteDetector } from '../src/input/detector.js';
import { makeRng, synthesizeNotes } from '../src/input/simulator.js';
import { loadScoreFile } from '../src/score/musicxml.js';
import { proben } from './eval-klang.mjs';

const SR = 44100, LEAD = 800;   // ms Ruhe, in der die Erkennung den Rauschboden lernt
const AGAIN = 900;              // ms bis zum zweiten Anschlag desselben Griffs
const SPEED = 0.75;             // Voreinstellung im Spiel

// ---------------------------------------------------------------- Stücke

const L1 = `Regenlied

[Verse]
C           G
Heute regnet es im Garten
Am          F
morgen kommt die Sonne wieder
Dm          G7
und der Kater sucht den Schatten
C           Em
unter alten Apfelbäumen
`;
const L2 = `Abends am Kanal

[Verse]
D           Bm
Lichter gehen an am Wasser
G           A
Boote schlafen an der Mauer
Em          A7
jemand ruft nach seinem Hunde
D           D
und die Brücke summt ganz leise
`;
const L3 = `Zug nach Norden

[Verse]
F           Dm
Fenster voller Regentropfen
Bb          C
Felder ziehen grau vorüber
Gm          C7
und mein Koffer klappert leise
F           Am
bis der Schaffner endlich lächelt
`;
const L4 = `Kerzenlied

[Verse]
Em          C
Eine Kerze brennt im Fenster
G           D
keiner weiß für wen sie leuchtet
Am          B7
und der Wind geht durch die Gassen
Em          Em
sucht sich eine offne Türe
`;
/** Einzelnoten: eine Hand allein (R oder L). Griffe: beide Hände. Kein Stück steht in beiden Teilen. */
const PIECES = {
  abstimmen: {
    einzeln: [['demo-minuet.musicxml', 'R'], ['frei/petzold-menuett-g-moll.mxl', 'R'], ['frei/petzold-menuett-g-dur.mxl', 'L']],
    griffe: [['demo-wiegenlied.musicxml'], ['frei/kuhlau-sonatine-andante.mxl'], ['frei/tschaikowski-morgengebet.mxl']],
    lied: [[L1, 'held'], [L2, 'beats'], [L1, 'alternate']],
  },
  pruefen: {
    einzeln: [['demo-rondo.musicxml', 'R'], ['frei/tschaikowski-altfranzoesisches-lied.mxl', 'R'], ['frei/menuett-f-dur.mxl', 'L']],
    griffe: [['demo-rondo.musicxml'], ['frei/chopin-prelude-e-moll.mxl'], ['frei/tschaikowski-holzsoldaten.mxl']],
    lied: [[L3, 'held'], [L4, 'beats'], [L3, 'alternate']],
  },
};
const KINDS = { einzeln: 'Einzelnoten', griffe: 'Griffe, zwei Hände', lied: 'Lied mit Akkorden' };

async function trackOf(kind, [what, how]) {
  let score;
  if (kind === 'lied') score = await loadScoreFile(songToMusicXML({ ...newEntry(bestOf([what])), pattern: how }));
  else score = await loadScoreFile(new Uint8Array(readFileSync(new URL(`../samples/${what}`, import.meta.url))));
  const line = how === 'R' ? staffLines(score)[0] : how === 'L' ? staffLines(score)[1] : null;
  return buildTrack(score, { speed: SPEED, line });
}
/** `n` Griffe am Stück ab einer zufälligen Stelle; Pausen über 2 s werden gekürzt. `twice`: jeder Griff steht zweimal hintereinander in den Noten. */
function cut(track, n, rnd, twice) {
  if (twice) n = Math.ceil(n / 2);
  const all = track.groups.filter((g) => g.notes.some((x) => x.mine)), a = Math.floor(rnd() * Math.max(1, all.length - n)), out = [];
  let t = 2600;
  for (let i = a; i < Math.min(all.length, a + n); i++) {
    const gap = i > a ? Math.min(2000, all[i].t - all[i - 1].t) : 0;
    t += gap;
    const notes = all[i].notes.filter((x) => x.mine).map((x) => ({ pitch: x.pitch, dur: Math.min(2000, x.dur), t, mine: true, line: x.line, state: '' }));
    out.push({ t, perfIndex: i, measureIndex: all[i].measureIndex, notes });
    if (twice) { t += Math.max(400, gap); out.push({ t, perfIndex: i, measureIndex: all[i].measureIndex, notes: notes.map((x) => ({ ...x, t })) }); }
  }
  return { groups: out, bars: [], end: t + 3000 };
}

// ---------------------------------------------------------------- Was gespielt wird

const uniq = (a) => [...new Set(a)];
const own = (g) => uniq(g.notes.map((n) => n.pitch)).sort((a, b) => a - b);
/** Grundton und Terz eines Dreiklangs in den Tonklassen; null, wenn keiner drin ist */
function triad(pitches) {
  const pcs = new Set(pitches.map((p) => p % 12));
  for (const r of pcs) for (const third of [4, 3]) if (pcs.has((r + third) % 12) && pcs.has((r + 7) % 12)) return { r, third };
  return null;
}
/** Falsche Griffe: (Töne, voriger Griff, Zufall, alle Tonklassen des Stücks) → gespielte Töne oder null, wenn es den Fehler hier nicht gibt */
const WRONG = {
  halbton: (p, prev, rnd) => { const d = rnd() < 0.5 ? 1 : -1; return p.map((x) => x + d); },
  nachbar: (p, prev, rnd, scale) => { const d = rnd() < 0.5 ? 1 : -1; return p.map((x) => { let y = x + d; while (!scale.has(((y % 12) + 12) % 12)) y += d; return y; }); },
  oktave: (p, prev, rnd) => { const d = rnd() < 0.5 && p[0] >= 45 ? -12 : 12; return p.map((x) => x + d); },
  voriger: (p, prev) => prev,
  eintonfalsch: (p, prev, rnd) => { if (p.length < 2) return null; const i = Math.floor(rnd() * p.length); return p.map((x, k) => (k === i ? x + (rnd() < 0.5 ? 1 : -1) : x)); },
  einer: (p, prev, rnd) => (p.length < 2 ? null : [p[Math.floor(rnd() * p.length)]]),
  einehand: (p, prev, rnd, scale, g) => { const lines = uniq(g.notes.map((n) => n.line)); if (lines.length < 2) return null; const l = lines[Math.floor(rnd() * 2)]; return uniq(g.notes.filter((n) => n.line === l).map((n) => n.pitch)); },
  durmoll: (p) => { const c = triad(p); return c && p.map((x) => (x % 12 === (c.r + c.third) % 12 ? x + (c.third === 4 ? -1 : 1) : x)); },
  parallel: (p) => { const c = triad(p); return c && p.map((x) => (c.third === 4 ? (x % 12 === (c.r + 7) % 12 ? x + 2 : x) : (x % 12 === c.r ? x - 2 : x))); },
};
const WHAT = {
  halbton: 'alles einen Halbton daneben', nachbar: 'alles eine Nachbartaste daneben', oktave: 'eine Oktave daneben', voriger: 'voriger Griff noch einmal',
  eintonfalsch: 'ein Ton einen Halbton daneben', einer: 'nur ein Ton des Griffs', einehand: 'nur eine Hand', durmoll: 'Dur statt Moll und umgekehrt', parallel: 'parallele Tonart (C statt Am)',
};
const ERRORS = { einzeln: ['halbton', 'nachbar', 'oktave', 'voriger'], griffe: ['halbton', 'nachbar', 'oktave', 'voriger', 'eintonfalsch', 'einer', 'einehand'], lied: ['halbton', 'nachbar', 'voriger', 'einer', 'durmoll', 'parallel'] };
/** db: Pegel unter „kräftig“, noise: Rauschen in dBFS */
const ROOMS = {
  klar: { db: -8, noise: -65 },
  pedal: { db: -8, noise: -65, pedal: true },
  leise: { db: -26, noise: -55 },
  hall: { db: -8, noise: -50, fake: true },
};
const ROOM_SAY = { klar: 'Flügel, normal', pedal: 'Flügel, Pedal liegt', leise: 'Flügel, leise + Rauschen', hall: 'künstlich, Hall + Rauschen' };

/** Finger treffen nicht zugleich: meist bis 25 ms, bei jedem vierten Griff bis 150 ms auseinander */
const spread = (rnd) => (rnd() < 0.25 ? 150 : 25);
const strike = (hits, pitches, at, dur, rnd) => { const s = pitches.length > 1 ? spread(rnd) : 0; for (const pitch of pitches) hits.push({ pitch, time: at + rnd() * s, dur }); };

/** Folge für „Wartet“: je Griff zweimal der Fehler und einmal richtig, ohne Fehler zweimal richtig */
function planWait(track, error, rnd) {
  const scale = new Set(track.groups.flatMap((g) => own(g).map((p) => p % 12))), hits = [], tries = [];
  let t = LEAD;
  track.groups.forEach((g, i) => {
    const right = own(g), before = i ? own(track.groups[i - 1]) : null, gap = i ? Math.max(250, (g.t - track.groups[i - 1].t) * (0.9 + 0.25 * rnd())) : 0;
    let wrong = i && error ? WRONG[error](right, before, rnd, scale, g) : null;
    if (wrong && (wrong.length === right.length && wrong.every((p) => right.includes(p)) || right.every((p) => wrong.includes(p)))) wrong = null;
    const list = i === 0 ? [right] : wrong ? [wrong, wrong, right] : error ? [right] : [right, right], at = [];
    for (const [k, pitches] of list.entries()) {
      t += k ? AGAIN : gap;
      at.push(t);
      strike(hits, pitches, t, Math.min(900, g.notes[0].dur), rnd);
    }
    tries.push({ at, wrong: !!wrong, n: right.length });
  });
  return { hits, tries, expected: (now) => { const i = Math.max(0, tries.findLastIndex((x) => x.at.at(-1) + 215 < now) + 1); return track.groups.slice(i, i + 2).flatMap(own); } };
}
/** Folge für „Im Tempo“: jeder Griff einmal, um die Zeit gestreut wie bei jemandem, der übt */
function planFlow(track, error, rnd) {
  const scale = new Set(track.groups.flatMap((g) => own(g).map((p) => p % 12))), hits = [];
  track.groups.forEach((g, i) => {
    const right = own(g), wrong = error && i ? WRONG[error](right, own(track.groups[i - 1]), rnd, scale, g) : null;
    if (!error || wrong) strike(hits, wrong || right, Math.max(LEAD, g.t - 2600 + LEAD + 45 * rnd.normal()), Math.min(1500, g.notes[0].dur), rnd);
  });
  return { hits };
}

/** Töne → Klang */
function sound(P, hits, room, rnd, seed) {
  const until = Math.max(...hits.map((h) => h.time)) + 1500, R = ROOMS[room];
  // Wird eine klingende Taste noch einmal angeschlagen, endet der alte Ton dort
  const end = hits.map((h) => { const again = Math.min(Infinity, ...hits.filter((x) => x.pitch === h.pitch && x.time > h.time + 1).map((x) => x.time - 15)); return Math.min(again, R.pedal ? Infinity : h.time + h.dur); });
  if (R.fake) return synthesizeNotes(hits.map((h, i) => ({ pitch: h.pitch, start: h.time / 1000, dur: Math.max(0.05, (end[i] - h.time) / 1000), vel: 62 + rnd() * 25 })), { sampleRate: SR, noiseDb: R.noise, reverb: 0.3, rt60: 0.8, tail: 0.6, seed }).subarray(0, Math.round(until * SR / 1000));
  const out = new Float32Array(Math.round(until * SR / 1000)), noise = 10 ** (R.noise / 20);
  hits.forEach((h, i) => {
    const x = P.ton.get(h.pitch), a = Math.round(h.time * SR / 1000), g = (0.25 / P.mitte) * 10 ** ((R.db - 6 * rnd()) / 20);
    if (!x) return;
    const rel = Math.round(Math.max(60, end[i] - h.time) * SR / 1000), len = Math.min(x.length, rel + 0.2 * SR, out.length - a);
    for (let k = 0; k < len; k++) out[a + k] += x[k] * g * (k < rel ? 1 : Math.exp(-(k - rel) / (0.04 * SR))) * Math.min(1, (x.length - k) / 2000);
  });
  for (let i = 0; i < out.length; i++) out[i] += rnd.normal() * noise;
  return out;
}

/** Klang durch den Detektor. `at` ist, wann das Ereignis beim Spiel ankommt, `time` der gemeldete Anschlag. */
function hear(audio, tell) {
  const out = [], d = new AudioNoteDetector({ sampleRate: SR, onEvent: (e) => { if (e.type === 'on') out.push([e.pitch, Math.round(e.time), Math.round(d.total / SR * 1000) + 10, e.confidence, e.velocity]); } });
  for (let i = 0; i < audio.length; i += 1024) { tell(d, i / SR * 1000, out); d.process(audio.subarray(i, i + 1024)); }
  return out;
}

async function compute({ toene, jobs }) {
  const P = proben(JSON.parse(readFileSync(toene, 'utf8'))[0]), out = [];
  for (const j of jobs) {
    const rnd = makeRng(j.seed), track = cut(await trackOf(j.kind, j.piece), j.n, makeRng(j.place), j.twice);
    if (j.mode === 'wait') {
      const { hits, tries, expected } = planWait(track, j.error, rnd);
      const heard = hear(sound(P, hits, j.room, rnd, j.seed), (d, now) => d.setExpected(expected(now)));
      out.push({ ...j, track, tries, hits, heard });
    } else {
      const { hits } = planFlow(track, j.error, rnd), game = new FallingGame(track, { mode: 'flow', ear: true, anyOctave: j.kind === 'lied' });
      game.pos = 2600 - LEAD;
      let told = 0;
      const heard = hear(sound(P, hits, j.room, rnd, j.seed), (d, now, evs) => {
        for (; told < evs.length; told++) game.press({ pitch: evs[told][0], time: evs[told][1], velocity: evs[told][4] });
        game.advance(now);
        d.setExpected(game.mine.slice(game.next, game.next + 2).flatMap(own));
      });
      out.push({ ...j, track, hits, heard });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Spiel

const JETZT = { name: 'jetzt', make: (track, o) => new FallingGame(track, o) };

/**
 * FallingGame mit anderen Regeln fürs Mikrofon. LOCKER ist ohne die Regel „near“, STRENG verlangt zusätzlich zwei Töne;
 * das Spiel selbst steht dazwischen (LOCKER mit near 2).
 *   share, least  so viel vom Griff muss zu hören sein, und mindestens so viele Töne (ein einzelner Ton zählt immer)
 *   near          fehlt ein Ton und klang im selben Anschlag eine Taste höchstens so viele Halbtöne daneben, war es ein anderer Griff; 0 = aus
 *   nearMs        so lange gehört Gehörtes zum selben Anschlag
 */
const LOCKER = { share: 0.5, least: 1, near: 0, nearMs: 250, sameMs: 60, windowMs: 220, conf: 0 };
const STRENG = { ...LOCKER, least: 2, near: 2 };
class Regel extends FallingGame {
  constructor(track, o, r) { super(track, o); this.r = r; this.window = r.windowMs; this.strange = []; this.fresh = null; }
  advance(now) { super.advance(now); if (this.mode === 'wait') this._settle(); }
  /** Erst im nächsten Bild entscheiden: Alle Töne eines Anschlags meldet die Erkennung auf einmal, der falsche kann der letzte sein. */
  _settle() {
    const g = this.current, at = this.fresh;
    if (!g || at === null) return;
    this.fresh = null;
    if (!this._enough(g) || this._beside(g, at)) return;
    this.struck = at; this.strange = [];
    this._finish(g);
  }
  _pressWait({ pitch, time, confidence }) {
    const g = this.current;
    if (!g || g.t - this.pos > 1200 || time < this.struck + this.r.sameMs || confidence < this.r.conf) return;
    const own = g.notes.filter((n) => n.mine && this._fits(n, pitch));
    if (!own.length) { this.strange.push({ pitch, time }); return; }
    for (const n of own) n.state = 'hit';
    this.fresh = Math.max(this.fresh ?? 0, time);
  }
  _beside(g, at) {
    const off = (n, pitch) => { const d = Math.abs(n.pitch - pitch); return this.anyOctave ? Math.min(d % 12, 12 - (d % 12)) : d; };
    return this._open(g).some((n) => this.strange.some((x) => x.time >= at - this.r.nearMs && off(n, x.pitch) <= this.r.near));
  }
  _enough(g) {
    const mine = g.notes.filter((n) => n.mine), names = (list) => new Set(list.map((n) => (this.anyOctave ? n.pitch % 12 : n.pitch))).size, all = names(mine);
    return names(mine.filter((n) => n.state === 'hit')) >= Math.min(all, Math.max(this.r.least, Math.ceil(all * this.r.share - 1e-9)));
  }
}
const ruleOf = (name, r) => ({ name, make: (track, o) => new Regel(track, o, { ...LOCKER, ...r }) });

/** Was ein Ohr ohne Hörfehler meldete: Töne, die bis 30 ms auseinander kommen, wie der Detektor als ein Anschlag */
function exactly(hits) {
  let start = -1e9;
  return [...hits].sort((a, b) => a.time - b.time).map((h) => { if (h.time > start + 30) start = h.time; return [h.pitch, start, start + 120, 0.9]; });
}

/** Einen Versuch spielen. @returns {{at:number, time:number}|null} wann es weiterging */
function playTry(rule, s, i, perfect) {
  const game = rule.make(s.track, { mode: 'wait', ear: true, anyOctave: s.kind === 'lied' }), from = s.tries[i - 1].at.at(-1), first = s.tries[i].at[0], stop = (s.tries[i + 1]?.at[0] ?? Infinity) - 40;
  const evs = perfect ? s.exact ??= exactly(s.hits) : s.heard;
  game.next = i - 1; game.pos = s.track.groups[i - 1].t;
  let now = from, k = 0, last = null;
  game.advance(now);
  const done = (ev) => (game.next > i ? { time: ev?.[1] ?? game.struck, at: now } : null);
  const step = (to) => { for (; now + 16 <= to;) { now += 16; if (game.next < i && now >= first) { game.struck = Math.max(game.struck, from); game._finish(game.current); } game.advance(now); if (game.next > i) return true; } return false; };
  for (; k < evs.length; k++) {
    const e = evs[k];
    if (e[1] < from - 40) continue;
    if (e[1] >= stop) break;
    if (step(e[2])) return done(last);
    last = e;
    game.press({ pitch: e[0], time: e[1], confidence: e[3], velocity: e[4] });
    if (game.next > i) { now = e[2]; return done(e); }
  }
  step(Math.min(stop + 200, now + 400));
  return done(last);
}

/** Alle Versuche auswerten: je Zeile { kind, room, error, … } */
function judgeWait(rule, sessions, perfect = false) {
  const out = [];
  for (const s of sessions) if (s.mode === 'wait') for (let i = 1; i < s.tries.length; i++) {
    const t = s.tries[i];
    if (s.error && !t.wrong || s.kind === 'griffe' && t.n < 2 || s.twice && i % 2 === 0) continue;
    const r = playTry(rule, s, i, perfect), base = { kind: s.kind, room: s.room, error: s.error, twice: !!s.twice };
    const which = !r ? -1 : r.time < t.at[0] - 50 ? 0 : t.at.findLastIndex((a) => r.time >= a - 50) + 1; // 0: bevor überhaupt etwas kam
    out.push({ ...base, which, delay: which > 0 ? r.at - t.at[which - 1] : NaN });
  }
  return out;
}
function judgeFlow(rule, sessions, shift = 0) {
  const out = [];
  for (const s of sessions) if (s.mode === 'flow') {
    const game = rule.make(s.track, { mode: 'flow', ear: true, anyOctave: s.kind === 'lied' });
    game.pos = 2600 - LEAD;
    let now = 0;
    game.advance(0);
    const to = (x) => { while (now + 16 <= x) { now += 16; game.advance(now); } };
    for (const e of s.heard) { to(e[2]); game.press({ pitch: e[0], time: e[1] + shift, confidence: e[3], velocity: e[4] }); }
    to(s.track.end + 1000);
    out.push({ kind: s.kind, room: s.room, error: s.error || '', done: game.stats.done, good: game.stats.good });
  }
  return out;
}

const share = (list, f) => (list.length ? 100 * list.filter(f).length / list.length : NaN);
const median = (a, q = 0.5) => { const x = a.filter(Number.isFinite).sort((p, r) => p - r); return x.length ? x[Math.min(x.length - 1, Math.floor(q * x.length))] : NaN; };

const rate = (list) => 100 * list.reduce((a, x) => a + x.good, 0) / list.reduce((a, x) => a + x.done, 0);
const sum = (rows, kind, f) => rows.filter((r) => r.kind === kind && f(r));
const z = (x, w = 4) => (Number.isFinite(x) ? x.toFixed(0) : '–').padStart(w);

/** Was gespielt wird. Auf jedes Stück kommt jeder Raum einmal richtig; Fehler gehen reihum durch die Räume. */
function jobsFor(teil, n) {
  const rooms = Object.keys(ROOMS), out = [], base = teil === 'abstimmen' ? 1000 : 500000;
  const add = (j) => out.push({ teil, error: '', ...j, seed: base + out.length + 1 });
  for (const kind of Object.keys(KINDS)) PIECES[teil][kind].forEach((piece, pi) => {
    const j = { kind, piece }, place = base + pi * 100;
    rooms.forEach((room, r) => { add({ ...j, mode: 'wait', n, room, place: place + r }); add({ ...j, mode: 'flow', n: 2 * n, room, place: place + r }); });
    for (const r of [0, 2]) add({ ...j, mode: 'wait', n, room: rooms[(pi + r) % 4], twice: true, place: place + 10 + r });
    ERRORS[kind].forEach((error, e) => { for (const r of [0, 1]) add({ ...j, mode: 'wait', n, room: rooms[(pi + e + r) % 4], error, place: place + 20 + e * 2 + r }); });
    ['halbton', 'nachbar', 'voriger'].forEach((error, e) => add({ ...j, mode: 'flow', n: 2 * n, room: rooms[(pi + e) % 4], error, place: place + 50 + e }));
  });
  return out;
}

function report(sessions, rules) {
  const wait = rules.map((r) => judgeWait(r, sessions)), ideal = rules.map((r) => judgeWait(r, sessions, true)), flow = rules.map((r) => judgeFlow(r, sessions));
  const names = rules.map((r) => r.name).join(' → '), both = (tables, kind, f, val) => tables.map((t) => z(val(sum(t, kind, f)))).join(' →');
  const say = { sofort: (x) => share(x, (r) => r.which === 1), zweites: (x) => share(x, (r) => r.which === 1 || r.which === 2), allein: (x) => share(x, (r) => r.which === 0) };
  console.log(`\nWARTET, RICHTIG GESPIELT (${names}), % der Griffe`);
  console.log(`${''.padEnd(48)}Griffe | beim 1. Mal | spätestens beim 2. | ging schon vorher weiter | ms nach dem Anschlag, Mitte / 90 %`);
  for (const kind of Object.keys(KINDS)) for (const [label, f] of [['alles', (r) => !r.twice], ...Object.keys(ROOMS).map((room) => [ROOM_SAY[room], (r) => !r.twice && r.room === room]), ['derselbe Griff zweimal nacheinander', (r) => r.twice]]) {
    const g = (r) => !r.error && f(r);
    console.log(`${(label === 'alles' ? KINDS[kind].toUpperCase() : `  ${label}`).padEnd(48)}${z(sum(wait[0], kind, g).length, 6)} | ${both(wait, kind, g, say.sofort)}  | ${both(wait, kind, g, say.zweites).padEnd(18)} | ${both(wait, kind, g, say.allein).padEnd(24)} | ${both(wait, kind, g, (x) => median(x.map((r) => r.delay)))} / ${both(wait, kind, g, (x) => median(x.map((r) => r.delay), 0.9))}`);
  }
  console.log('\nWARTET, FALSCH GESPIELT: So oft ging es trotzdem weiter, %');
  console.log(`${''.padEnd(48)}Griffe | nach 1 Anschlag | nach 2 gleichen | nach 2, wäre jeder Ton richtig gehört`);
  for (const kind of Object.keys(KINDS)) for (const error of ['', ...ERRORS[kind]]) {
    const f = (r) => (error ? r.error === error : !!r.error), once = (x) => share(x, (r) => r.which === 0 || r.which === 1), twice = (x) => share(x, (r) => r.which >= 0 && r.which < 3);
    console.log(`${(error ? `  ${WHAT[error]}` : KINDS[kind].toUpperCase()).padEnd(48)}${z(sum(wait[0], kind, f).length, 6)} | ${both(wait, kind, f, once).padEnd(15)} | ${both(wait, kind, f, twice).padEnd(15)} | ${both(ideal, kind, f, twice)}`);
  }
  console.log('\nIM TEMPO: als getroffen gezählte Töne, %');
  console.log(`${''.padEnd(48)}${'richtig'.padEnd(12)} | ${['halbton', 'nachbar', 'voriger'].map((e) => WHAT[e]).join(' | ')}`);
  for (const kind of Object.keys(KINDS)) console.log(`${KINDS[kind].padEnd(48)}${['', 'halbton', 'nachbar', 'voriger'].map((e) => both(flow, kind, (r) => r.error === e, rate)).join('  |  ')}`);
}
/** Wie weit die gemeldete Anschlagszeit danebenliegt und wie spät die Meldung kommt: daraus folgen windowMs und lagMs. */
function timing(sessions) {
  const off = [], late = [];
  for (const s of sessions) if (!s.error) for (const [pitch, time, at] of s.heard) { const h = s.hits.find((x) => x.pitch === pitch && Math.abs(x.time - time) < 100); if (h) { off.push(time - h.time); late.push(at - time); } }
  console.log(`\nGemeldeter Anschlag gegen gespielten: ${[0.05, 0.5, 0.95].map((q) => z(median(off, q), 1)).join(' / ')} ms (5 / 50 / 95 %). Meldung nach ${[0.5, 0.95, 0.999].map((q) => z(median(late, q), 1)).join(' / ')} ms (50 / 95 / 99,9 %).`);
}
/** Viele Regeln, je eine Zeile */
function search(sessions) {
  const rules = [JETZT, ruleOf('locker', {})];
  for (const [least, share] of [[1, 0.5], [2, 0.5], [2, 2 / 3], [2, 0.75], [2, 1]]) for (const near of [0, 1, 2]) rules.push(ruleOf(`least ${least} share ${share.toFixed(2)} near ${near}`, { least, share, near }));
  for (const sameMs of [30, 60, 100, 150, 200]) rules.push(ruleOf(`streng, sameMs ${sameMs}`, { ...STRENG, sameMs }));
  for (const nearMs of [60, 120, 250, 400]) rules.push(ruleOf(`streng, nearMs ${nearMs}`, { ...STRENG, nearMs }));
  for (const conf of [0.3, 0.5]) rules.push(ruleOf(`streng, conf ${conf}`, { ...STRENG, conf }));
  console.log('\nWARTET, %: beim 1. Mal / spätestens beim 2. / von allein : je Fehler nach zwei Anschlägen');
  for (const kind of Object.keys(KINDS)) console.log(`  ${KINDS[kind]}: ${ERRORS[kind].join(', ')}`);
  for (const r of rules) {
    const rows = judgeWait(r, sessions);
    console.log(r.name.padEnd(34) + Object.keys(KINDS).map((kind) => { const x = sum(rows, kind, (q) => !q.error); return `${z(share(x, (q) => q.which === 1))}/${z(share(x, (q) => q.which > 0), 1)}/${z(share(x, (q) => q.which === 0), 1)} :${ERRORS[kind].map((e) => z(share(sum(rows, kind, (q) => q.error === e), (q) => q.which >= 0 && q.which < 3))).join('')}`; }).join(' | '));
  }
  console.log('\nIM TEMPO, %: richtig, Halbton, Nachbar, voriger Griff. „Versatz“: So viel ginge die Uhr des Mikrofons falsch.');
  for (const shift of [0, -80, 80]) for (const windowMs of [120, 150, 180, 220, 260, 300]) for (const x of shift || windowMs !== 220 ? [{}] : [{}, { least: 2 }, { share: 1 }]) {
    const rows = judgeFlow(ruleOf('', { windowMs, ...x }), sessions, shift);
    console.log(`Versatz ${shift}, windowMs ${windowMs} ${Object.entries(x).join(' ')}`.padEnd(42) + Object.keys(KINDS).map((kind) => ['', 'halbton', 'nachbar', 'voriger'].map((e) => z(rate(sum(rows, kind, (q) => q.error === e)))).join('')).join(' | '));
  }
}

async function main() {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  const wish = arg('teil', 'pruefen'), n = +arg('griffe', 5), store = arg('merken') && resolve(arg('merken'));
  if (!['pruefen', 'abstimmen', 'beide'].includes(wish)) throw new Error('--teil pruefen, abstimmen oder beide');
  const here = fileURLToPath(import.meta.url), detector = readFileSync(new URL('../src/input/detector.js', import.meta.url));
  const stamp = createHash('sha1').update(detector).update(`${wish}|${n}`).digest('hex');
  let sessions = store && existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : null;
  if (sessions?.stamp !== stamp) {
    const dir = mkdtempSync(join(tmpdir(), 'leggio-')), t0 = Date.now();
    try {
      execFileSync('node', [join(here, '..', 'fluegeltoene.mjs'), dir], { stdio: ['ignore', 'ignore', 'inherit'] });
      const jobs = (wish === 'beide' ? ['abstimmen', 'pruefen'] : [wish]).flatMap((teil) => jobsFor(teil, n)), k = Math.max(1, +arg('jobs', 3));
      const list = (await Promise.all(Array.from({ length: k }, (_, w) => new Promise((ja, nein) => {
        const x = new Worker(here, { workerData: { fallend: true, toene: join(dir, 'toene.json'), jobs: jobs.filter((_, i) => i % k === w) } });
        x.once('message', ja); x.once('error', nein);
      })))).flat().sort((a, b) => a.seed - b.seed);
      sessions = { stamp, list };
      const min = list.reduce((a, s) => a + s.hits.at(-1).time, 0) / 60000;
      console.log(`${jobs.length} Folgen, ${min.toFixed(0)} min Klang in ${((Date.now() - t0) / 1000).toFixed(0)} s gehört`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    if (store) writeFileSync(store, JSON.stringify(sessions));
  }
  for (const teil of ['abstimmen', 'pruefen']) {
    const list = sessions.list.filter((s) => s.teil === teil);
    if (!list.length) continue;
    console.log(`\n===== ${teil === 'pruefen' ? 'Prüfen' : 'Abstimmen'} =====`);
    if (process.argv.includes('--suche')) search(list); else report(list, [ruleOf('locker', LOCKER), JETZT, ruleOf('strenger', STRENG)]);
    timing(list);
  }
}

if (!isMainThread && workerData?.fallend) parentPort.postMessage(await compute(workerData));
else if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
