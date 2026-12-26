/**
 * Leggio – Rhythmus eines gescannten Takts neu zusammensetzen: Triolen, über denen keine 3 steht.
 *
 * homr liest solche Triolen als gewöhnliche Achtel. Der Takt wird zu lang, und damit es untereinander ungefähr passt,
 * erfindet homr Pausen, liest Noten doppelt oder zerlegt eine Zeile in mehrere Stimmen. Oft stimmt dann sogar die
 * Taktlänge zufällig. Tonhöhen und Reihenfolge sind trotzdem meist richtig.
 *
 * Deshalb wird hier nicht ein Fehler nach dem anderen gesucht, sondern je Stimme eine kleine Liste von Lesungen gebaut,
 * die den Takt genau füllen (rowsOf), und die Kombination genommen, bei der untereinander Gedrucktes zugleich klingt.
 * Jeder Eingriff kostet etwas; die Lesung mit den wenigsten Eingriffen gewinnt. Bleibt eine zweite fast gleich gut, ist
 * das Ergebnis nicht sicher. Läuft ohne DOM. Zeiten hier in Ticks, 48 je Viertel.
 */

import { pitchOfHead } from './repairs.js';
import { stepOf } from './readingedit.js';

const Q = 48, BASE = { whole: 192, half: 96, quarter: 48, eighth: 24, '16th': 12, '32nd': 6 };
const NAME = Object.fromEntries(Object.entries(BASE).map(([d, t]) => [t, d]));

/** Was ein Eingriff kostet. Triolen sind billig, sie sind der Anlass; einen gedruckten Kopf zu streichen, ist fast verboten. */
export const COST = {
  triplet: 0.35, unmark: 0.35, oddTriplet: 0.35, quarterTriplet: 0.5, restInTriplet: 0.15,
  dropRest: 0.5, dropInvented: 0.15, dropPrinted: 1.2, absorb: 0.3, changeRest: 0.4, insertRest: 0.7, offBeat: 0.5, fill: 0.7, fillSecond: 0.2,
  addHead: 0.3, skipHead: 0.4, change: 0.6, changeAtRest: 0.3,
  double: 1, halve: 1.2, dot: 1, undot: 0.8, dropGhost: 0.8, dropTwin: 0.4, dropNote: 4, merge: 0.6, cross: 0.6, noHead: 0.4, lean: 0.3,
  clash: 1.2,
};
const KEEP = 8, ROWS = 80;

/** Gedruckte Spalten einer Zeile (0-basiert) von links nach rechts: [{x, heads}]. filled und hollow = Stufen der gefüllten und hohlen Köpfe. */
function columnsOf(ctx, staff) {
  const out = [], filled = ctx.printed.filter((h) => h.score >= 0.95 && h.clear);
  for (const h of [...filled, ...ctx.hollow].filter((o) => o.staff === staff).sort((a, b) => a.x - b.x)) {
    let c = out.at(-1);
    if (!c || h.x - c.x >= 1.1 * ctx.s) out.push(c = { x: h.x, heads: [], filled: new Set(), hollow: new Set() });
    const open = ctx.hollow.includes(h);
    c[open ? 'hollow' : 'filled'].add(h.k);
    if (!open) c.heads.push(h);
  }
  return out;
}

/** Anschläge einer Stimme; Vorschlagsnoten hängen an der Note danach. null, wenn etwas dabei ist, das hier nicht vorkommt. */
function eventsOf(voice) {
  const out = [];
  let graces = [];
  for (const n of voice) {
    if (n.chord) { (n.grace ? graces : out.at(-1)?.notes ?? []).push(n); continue; }
    if (n.grace) { graces.push(n); continue; }
    const rest = n.pitch === 'rest', odd = !BASE[n.duration] || (n.tuplet && n.tuplet !== 3) || n.dots > 1;
    if (odd && !rest) return null;
    out.push({ notes: [n], graces, rest, odd, base: BASE[n.duration], dots: n.dots, triplet: n.tuplet === 3 });
    graces = [];
  }
  if (graces.length) return null;
  return out;
}

/** Anschläge der Reihe nach auf die gedruckten Spalten legen, nur nach Kopf (gefüllt oder hohl), Stufe und Reihenfolge. Setzt x (null = kein Kopf gefunden). */
function locate(evs, cols) {
  const list = evs.filter((e) => !e.rest), N = list.length, C = cols.length;
  const gain = (e, c) => { const ks = e.base >= BASE.half ? c.hollow : c.filled, hit = e.notes.filter((n) => ks.has(stepOf(n.pitch, n.clef))).length; return hit ? hit / e.notes.length + 0.3 * (hit / ks.size) : -Infinity; };
  const dp = Array.from({ length: N + 1 }, () => new Float64Array(C + 1));
  for (let i = 1; i <= N; i++) for (let j = 1; j <= C; j++) dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1] + gain(list[i - 1], cols[j - 1]));
  for (const e of list) e.x = null;
  for (let i = N, j = C; i && j;) {
    if (dp[i][j] === dp[i - 1][j]) i--;
    else if (dp[i][j] === dp[i][j - 1]) j--;
    else { list[--i].x = cols[--j].x; list[i].col = j; }
  }
}

const REST = { pitch: 'rest', chord: false, grace: false, tuplet: 0, tie: 'none' };
/** Gedruckte Köpfe einer Spalte als Noten. */
const headNotes = (ctx, heads, duration) => heads.map((h, i) => { const { pitch, clef } = pitchOfHead(ctx, h); return { pitch, clef, duration, dots: 0, tuplet: 0, tie: 'none', grace: false, chord: i > 0 }; });

/**
 * Gedruckte Köpfe, die keine Note haben: Sie kommen als mögliche Noten dazu, mit dem Wert ihrer Nachbarn. Nur in einer
 * Zeile mit einer Stimme ist klar, wohin sie gehören.
 */
function addFree(evs, cols, ctx) {
  const notes = evs.filter((e) => !e.rest && e.x !== null), used = new Set(notes.map((e) => e.col)), out = evs.slice();
  cols.forEach((c, col) => {
    if (used.has(col)) return;
    const near = notes.slice().sort((a, b) => Math.abs(a.x - c.x) - Math.abs(b.x - c.x))[0], filled = c.heads;
    if (!near || !filled.length || near.base > 48 || near.dots) return;
    const list = headNotes(ctx, filled, near.notes[0].duration);
    const next = out.findIndex((e) => !e.rest && e.x !== null && e.x > c.x);
    out.splice(next < 0 ? out.length : next, 0, { notes: list, graces: [], rest: false, free: true, base: near.base, dots: 0, triplet: false, x: c.x, col });
  });
  return out;
}

/** Lange Pausen beginnen und enden auf der Zählzeit. */
const off = (t, ticks) => (ticks >= Q ? COST.offBeat * ((t % Q ? 1 : 0) + ((t + ticks) % Q ? 1 : 0)) : 0);
const plain = (e) => (e.triplet ? COST.unmark : 0);
/** Steht dort, wo eine Pause gelesen ist, etwas im Bild? Setzt ink: true, false oder null (nicht zu sagen). */
function lookForRests(evs, ctx, staff, alone) {
  evs.forEach((e, i) => {
    if (!e.rest) return;
    let a = i - 1, b = i + 1;
    while (evs[a]?.rest) a--;
    while (evs[b]?.rest) b++;
    if ((evs[a] && evs[a].x === null) || (evs[b] && evs[b].x === null) || !evs[a]) { e.ink = null; return; }
    const n = ctx.signsIn(staff, evs[a].x + 0.95 * ctx.s, evs[b] ? evs[b].x - 0.95 * ctx.s : Infinity);
    e.ink = n === 0 ? false : n && alone ? true : null; // bei mehreren Stimmen kann das Zeichen der anderen gehören
  });
}

/** Dieselbe Note wie daneben, ohne eigenen Kopf: doppelt gelesen. */
const twin = (evs, i) => [evs[i - 1], evs[i + 1]].some((o) => o && !o.rest && o.notes.map((n) => n.pitch).join() === evs[i].notes.map((n) => n.pitch).join());
const last = (p) => { while (p && !p.step?.length) p = p.prev; return p?.step.at(-1); };
/** Lesungen einer Stimme, die genau `want` Ticks füllen, die billigsten zuerst: [{cost, row:[{e, on, ticks, triplet, gap}]}] */
function rowsOf(evs, want, second) {
  let states = new Map([[0, new Map([[0, [{ cost: 0, prev: null, step: null }]]])]]);
  const put = (i, t, p) => {
    if (t > want) return;
    if (!states.has(i)) states.set(i, new Map());
    const at = states.get(i);
    if (!at.has(t)) at.set(t, []);
    const l = at.get(t);
    l.push(p); l.sort((a, b) => a.cost - b.cost); l.length = Math.min(l.length, KEEP);
  };
  const done = [];
  for (let i = 0; i <= evs.length; i++) {
    const at = [...(states.get(i) || [])].sort((a, b) => a[0] - b[0]);
    for (const [t, list] of at) for (const p of list) {
      const go = (j, dt, cost, step) => put(j, t + dt, { cost: p.cost + cost, prev: p, step });
      if (i === evs.length) {
        if (t === want) done.push(p);
        else if (evs.length && (want - t) % 12 === 0) done.push({ cost: p.cost + (second ? COST.fillSecond : COST.fill) + off(t, want - t), prev: p, step: [{ gap: true, ticks: want - t }] });
        continue;
      }
      const e = evs[i], before = last(p);
      // Triole: drei gleiche Werte, oder einer doppelt so lang
      for (const u of e.odd ? [] : [e.base, e.base / 2]) {
        if (!Number.isInteger(u) || u < 6 || u > 48 || t % (2 * u)) continue;
        const run = [];
        let sum = 0, j = i, cost = u === 48 ? COST.quarterTriplet : 0;
        for (; j < evs.length && sum < 3 * u; j++) {
          const o = evs[j];
          if (o.odd || o.dots || (o.base !== u && o.base !== 2 * u)) break;
          sum += o.base; run.push(o);
          cost += o.triplet ? 0 : COST.triplet / 3;
          if (o.free) cost += COST.addHead;
          if (o.rest) cost += o.triplet ? 0 : COST.restInTriplet;
        }
        if (sum !== 3 * u || run.every((o) => o.rest) || (u !== e.base && run.length !== 2)) continue;
        if (run.length === 2) cost += run.every((o) => o.triplet) ? 0 : COST.oddTriplet;
        if (before?.e && !before.triplet && before.e.base === e.base) cost += before.e.rest || e.rest ? COST.changeAtRest : COST.change;
        go(j, 2 * u, cost, run.map((o) => ({ e: o, ticks: (o.base * 2) / 3, triplet: true })));
      }
      const own = e.odd ? 0 : e.dots ? 1.5 * e.base : e.base, extra = (e.free ? COST.addHead : 0) + (before?.triplet && before.e.base === e.base ? (before.e.rest || e.rest ? COST.changeAtRest : COST.change) : 0);
      if (!e.odd) go(i + 1, own, plain(e) + extra, [{ e, ticks: own }]);
      if (e.rest) {
        go(i + 1, 0, e.ink === false ? COST.dropInvented : e.ink ? COST.dropPrinted : COST.dropRest, []);
        // Eine erfundene Pause steht oft da, wo die Note davor zu kurz gelesen ist
        if (e.ink === false && !e.odd && before?.e && !before.e.rest && !before.triplet && p.step?.length === 1 && NAME[before.ticks + e.base]) put(i + 1, t + e.base, { cost: p.cost + COST.absorb, prev: p.prev, step: [{ ...before, ticks: before.ticks + e.base }] });
        const next = evs[i + 1];
        if (e.ink === false && !e.odd && next && !next.rest && !next.free && !next.dots && !e.dots && NAME[e.base + next.base]) go(i + 2, e.base + next.base, COST.absorb + plain(next), [{ e: next, ticks: e.base + next.base }]);
        if (!before?.gap) for (const v of [12, 24, 48, 72, 96, 144, 192]) if (v !== own) go(i + 1, v, COST.changeRest + off(t, v), [{ gap: true, ticks: v, e }]);
        continue;
      }
      if (!e.dots) { if (e.base < 192) go(i + 1, 2 * e.base, extra + COST.double, [{ e, ticks: 2 * e.base }]); if (e.base > 12) go(i + 1, e.base / 2, extra + COST.halve, [{ e, ticks: e.base / 2 }]); if (e.base > 12 && e.base < 192) go(i + 1, 1.5 * e.base, extra + COST.dot, [{ e, ticks: 1.5 * e.base }]); }
      else go(i + 1, e.base, extra + COST.undot, [{ e, ticks: e.base }]);
      go(i + 1, 0, e.free ? COST.skipHead : e.x === null ? (twin(evs, i) ? COST.dropTwin : COST.dropGhost) : COST.dropNote, []);
      // Lücke vor dieser Note. Sie bleibt am selben i, darum gleich mit der Note zusammen nur einmal
      if (!before?.gap) for (const v of [24, 48, 72, 96, 144]) if (t + v < want) { const q = { cost: p.cost + COST.insertRest + off(t, v), prev: p, step: [{ gap: true, ticks: v }] }; put(i, t + v, q); if (!at.some(([x]) => x === t + v)) { at.push([t + v, states.get(i).get(t + v)]); } }
    }
  }
  done.sort((a, b) => a.cost - b.cost);
  const seen = new Set(), out = [];
  for (const d of done) {
    const steps = [];
    for (let p = d; p?.step; p = p.prev) steps.unshift(...p.step);
    let t = 0;
    const row = steps.map((o) => { const r = { ...o, on: t }; t += o.ticks; return r; });
    const key = row.filter((o) => !o.gap && !o.e.rest).map((o) => soundOf(o)).join();
    if (seen.has(key)) continue;
    seen.add(key); out.push({ key, cost: d.cost, row, spots: row.filter((o) => !o.gap && !o.e.rest && o.e.x !== null).map((o) => ({ x: o.e.x, on: o.on })) });
    if (out.length >= ROWS) break;
  }
  return out;
}

const soundOf = (o) => `${o.e.notes.map((n) => n.pitch).join('+')}@${o.on}+${o.ticks}`;

/** Wie oft widerspricht die Lage im Druck den Einsätzen? Wie conflicts() in repairs.js. */
function clashes(a, b, s) {
  let bad = 0;
  for (const p of a) for (const q of b) {
    const dx = (q.x - p.x) / s, dt = q.on - p.on, far = Math.abs(dx);
    if (far < 0.5 ? dt !== 0 : far > 1.4 ? dx * dt <= 0 : far > 0.9 && dx * dt < 0) bad++;
  }
  return bad;
}

/** Klingt zugleich, was im Druck ein Stück nebeneinander steht (Achtel neben Triolenachtel)? Nur ein Hinweis. */
const leaning = (a, b, s) => a.reduce((n, p) => n + b.filter((q) => q.on === p.on && Math.abs(q.x - p.x) > 0.45 * s).length, 0);

/** Alle Stimmen einer Zeile zu einer zusammenlegen, nach der Lage im Druck; Pausen fallen weg. Höchstens zwei Noten ohne gefundenen Kopf kommen zwischen ihre Nachbarn. */
function merged(voices, s) {
  let lost = 0;
  const all = voices.flatMap((v) => {
    const list = v.filter((e) => !e.rest);
    return list.map((e, i) => {
      if (e.x !== null) return { e, x: e.x };
      const a = list[i - 1]?.x, b = list[i + 1]?.x;
      lost++;
      return { e, x: a && b ? (a + b) / 2 : a ? a + 2 * s : b ? b - 2 * s : NaN };
    });
  });
  if (lost > 2 || all.some((o) => Number.isNaN(o.x))) return null;
  all.sort((a, b) => a.x - b.x);
  return all.some((o, i) => i && o.x - all[i - 1].x < 0.8 * s) ? null : all.map((o) => o.e);
}

/**
 * Eine Figur, die zwischen den Zeilen wechselt (Arpeggio unter einer gehaltenen Note): Alle kurzen Noten beider Zeilen
 * sind zusammen eine Stimme, der Reihe nach im Bild. Was länger klingt, beginnt mit dem Kopf der Figur, der darunter oder
 * darüber steht. homr verteilt so eine Figur auf bis zu vier Stimmen und füllt sie mit Pausen auf.
 * @returns {Array<{cost:number, reading:object, key:string, triplets:number}>} die billigsten zuerst
 */
function crossings(ctx, want, parts) {
  const { s } = ctx, all = [];
  // Derselbe Kopf, in zwei Stimmen gelesen, zählt einmal
  let cost = COST.cross;
  for (const { st, voices, cols } of parts) for (const v of voices) {
    const list = v.filter((e) => !e.rest);
    for (const [i, e] of list.entries()) {
      let { x } = e;
      if (x === null) {
        cost += COST.noHead;
        const a = list[i - 1]?.x ?? -Infinity, b = list[i + 1]?.x ?? Infinity, first = !i && !v[0].rest;
        if (e.base >= BASE.half) { if (!first) return []; } else {
          // Eine Stufe daneben gelesen: Dort steht ein Kopf, zu dem keine Note gehört
          const free = cols.filter((c) => c.x > a && c.x < b && c.heads.length && !voices.flat().some((o) => o.x !== null && Math.abs(o.x - c.x) < 0.5 * s));
          x = first ? free.at(-1)?.x : free.length === 1 ? free[0].x : a > -Infinity && b < Infinity ? (a + b) / 2 : undefined;
          if (x === undefined) return [];
        }
      }
      all.push({ ...e, x, staff: st.staff });
    }
  }
  if (parts.length !== 2 || all.some((e) => e.odd)) return [];
  const short = all.filter((e) => e.base <= 24 && !e.dots).sort((a, b) => a.x - b.x), long = all.filter((e) => !short.includes(e)), run = [];
  for (const e of short) {
    const p = run.at(-1);
    if (p && e.x - p.x < 0.5 * s) {
      if (p.staff !== e.staff || p.notes.map((n) => n.pitch).join() !== e.notes.map((n) => n.pitch).join()) return [];
      cost += COST.dropTwin;
    } else run.push(e);
  }
  if (run.length < 6 || new Set(run.map((e) => e.staff)).size < 2 || run.some((e, i) => i && e.x - run[i - 1].x < 0.8 * s)) return [];
  // Gelesene Köpfe ohne Note gehören in die Figur
  for (const { st, cols } of parts) for (const c of cols) {
    if (!c.heads.length || all.some((e) => e.staff === st.staff && e.x !== null && Math.abs(e.x - c.x) < 0.5 * s)) continue;
    const near = run.slice().sort((a, b) => Math.abs(a.x - c.x) - Math.abs(b.x - c.x))[0];
    if (Math.abs(near.x - c.x) < 0.8 * s) return [];
    run.push({ notes: headNotes(ctx, c.heads, near.notes[0].duration), graces: [], rest: false, free: true, base: near.base, dots: 0, triplet: false, x: c.x, staff: st.staff });
    run.sort((a, b) => a.x - b.x);
  }
  const held = [];
  for (const e of long) {
    const at = e.x === null ? -1 : run.findIndex((r) => Math.abs(r.x - e.x) < 1.4 * s);
    if (at < 0 && e.x !== null && e.x > run[0].x) return [];
    held.push({ e, at });
  }
  const out = [];
  for (const r of rowsOf(run, want, false)) {
    if (r.row.some((o) => o.gap) || r.row.length !== run.length) continue;
    const reading = { ...ctx.reading, staves: parts.map(({ st }) => {
      const mine = r.row.map((o) => (o.e.staff === st.staff ? [...o.e.graces, ...o.e.notes.map((n) => ({ ...n, ...valueOf(o) }))] : [{ ...REST, clef: st.voices.flat()[0]?.clef, ...valueOf(o), hidden: true }])).flat();
      return { ...st, voices: [mine] };
    }) };
    let extra = cost, fits = true;
    for (const { e, at } of held) {
      const st = reading.staves.find((o) => o.staff === e.staff), on = at < 0 ? 0 : r.row[at].on, ticks = Math.min(want - on, e.dots ? 1.5 * e.base : e.base);
      if (!NAME[ticks] && !NAME[ticks / 1.5]) { fits = false; break; }
      if (ticks !== (e.dots ? 1.5 * e.base : e.base)) extra += COST.halve;
      const notes = [...e.graces, ...e.notes.map((n) => ({ ...n, ...valueOf({ ticks, e }) }))], voice = st.voices.slice(1).find((v) => v.end <= on);
      const v = voice || Object.assign([], { end: 0 });
      if (!voice) st.voices.push(v);
      if (on > v.end && restsFor(on - v.end).reduce((q, o) => q + BASE[o.duration] * (o.dots ? 1.5 : 1), 0) !== on - v.end) { fits = false; break; }
      v.push(...restsFor(on - v.end).map((o) => ({ ...REST, ...o, clef: e.notes[0].clef, hidden: true })), ...notes);
      v.end = on + ticks;
    }
    if (!fits) continue;
    for (const st of reading.staves) st.voices = st.voices.map((v, i) => (i ? [...v, ...restsFor(want - v.end).map((o) => ({ ...REST, ...o, clef: v[0].clef, hidden: true }))] : [...v]));
    out.push({ cost: r.cost + extra, reading, key: r.key, triplets: r.row.filter((o) => o.triplet && !o.e.triplet).length });
  }
  return out;
}

/**
 * @param {object} ctx  wie in repairs.js (makeContext): reading, timeSig, want, s, printed, hollow
 * @returns {{reading:object, cost:number, margin:number, triplets:number, clashes:number}|null}
 *   margin = Abstand zur zweitbesten Lesung mit anderem Klang
 */
export function solveRhythm(ctx) {
  const want = Math.round(ctx.want * Q), { s } = ctx;
  const staves = [], parts = [];
  for (const st of ctx.reading.staves) {
    const voices = st.voices.map(eventsOf);
    if (voices.some((v) => !v)) return null;
    const cols = columnsOf(ctx, st.staff - 1);
    voices.forEach((v) => locate(v, cols));
    parts.push({ st, voices, cols });
    const sounding = voices.filter((v) => v.some((e) => !e.rest));
    sounding.forEach((v) => lookForRests(v, ctx, st.staff - 1, sounding.length === 1));
    if (!sounding.length) { staves.push({ st, ways: [{ cost: 0, rows: [], keep: true }] }); continue; }
    const alone = (v) => addFree(v, cols, ctx);
    let ways = [{ cost: 0, rows: [], spots: [] }];
    for (const [k, v] of sounding.entries()) ways = join(ways, rowsOf(sounding.length > 1 ? v : alone(v), want, k > 0), s);
    const one = sounding.length > 1 && merged(sounding, s);
    if (one) ways.push(...rowsOf(addFree(one, cols, ctx), want, false).map((r) => ({ cost: r.cost + COST.merge, rows: [r], spots: r.spots, clash: 0 })));
    staves.push({ st, ways: ways.sort((a, b) => a.cost - b.cost).slice(0, 2 * ROWS) });
  }
  let all = [{ cost: 0, rows: [], spots: [], clash: 0, per: [] }];
  for (const { ways } of staves) {
    const next = [];
    for (const a of all) for (const w of ways) {
      const c = w.keep ? 0 : clashes(a.spots, w.spots, s);
      next.push({ cost: a.cost + w.cost + c * COST.clash + (w.keep ? 0 : COST.lean * leaning(a.spots, w.spots, s)), clash: a.clash + (w.clash || 0) + c, spots: w.keep ? a.spots : [...a.spots, ...w.spots], per: [...a.per, w] });
    }
    all = next.sort((a, b) => a.cost - b.cost).slice(0, ROWS);
  }
  // Eine Zeile, von der nichts übrig bliebe, ist keine Lösung
  all = all.filter((a) => a.per.every((w) => w.keep || w.rows.some((r) => r.key)));
  const best = all[0], across = crossings(ctx, want, parts);
  if (across.length && (!best || across[0].cost < best.cost)) {
    const [a] = across, other = Math.min(across.find((o) => o.key !== a.key)?.cost ?? Infinity, best?.cost ?? Infinity);
    return { reading: structuredClone(a.reading), cost: a.cost, margin: other - a.cost, triplets: a.triplets, clashes: 0 };
  }
  if (!best) return null;
  const reading = structuredClone(ctx.reading);
  let triplets = 0;
  best.per.forEach((w, i) => {
    if (w.keep) return;
    const clef = ctx.reading.staves[i].voices.flat().find((n) => n.clef)?.clef;
    reading.staves[i].voices = w.rows.filter((r) => r.key).map((r) => r.row.flatMap((o) => {
      if (o.gap) return restsFor(o.ticks).map((v) => ({ pitch: 'rest', ...v, chord: false, grace: false, tuplet: 0, tie: 'none', hidden: !o.e, clef: o.e?.notes[0].clef ?? clef }));
      if (o.triplet && !o.e.triplet) triplets++;
      return [...o.e.graces, ...o.e.notes.map((n) => ({ ...n, ...valueOf(o) }))];
    }));
  });
  return { reading, cost: best.cost, margin: (all.find((a) => a !== best && a.per.some((w, i) => !w.keep && keyOf(w) !== keyOf(best.per[i])))?.cost ?? Infinity) - best.cost, triplets, clashes: best.clash };
}

const keyOf = (w) => w.rows.flatMap((r) => r.key.split(',')).sort().join();
function join(ways, rows, s) {
  const out = [];
  for (const w of ways) for (const r of rows) { const c = clashes(w.spots, r.spots, s); out.push({ cost: w.cost + r.cost + c * COST.clash, clash: (w.clash || 0) + c, rows: [...w.rows, r], spots: [...w.spots, ...r.spots] }); }
  return out.sort((a, b) => a.cost - b.cost).slice(0, 2 * ROWS);
}
function valueOf(o) {
  if (o.triplet) return { duration: o.e.notes[0].duration, dots: 0, tuplet: 3 };
  return NAME[o.ticks] ? { duration: NAME[o.ticks], dots: 0, tuplet: 0 } : { duration: NAME[o.ticks / 1.5], dots: 1, tuplet: 0 };
}
function restsFor(ticks) {
  const out = [];
  for (const [t, dots] of [[192, 0], [144, 1], [96, 0], [72, 1], [48, 0], [24, 0], [12, 0], [6, 0]]) while (ticks >= t) { out.push({ duration: NAME[dots ? t / 1.5 : t], dots }); ticks -= t; }
  return out;
}
