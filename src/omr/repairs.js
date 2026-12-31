/**
 * Leggio – Reparaturvorschläge für einen falsch gelesenen Takt, ohne KI gerechnet. Jeder Vorschlag ist eine
 * ganze, fertige Lesung (mehrere Noten auf einmal), dazu ein Titel, der Beleg und ob er sicher ist. Geändert
 * wird hier nichts von selbst; der Takt-Editor zeigt die Liste, der Mensch tippt an.
 *
 * Belege sind: die Taktlänge, die gedruckten Köpfe (Lage und Reihenfolge), Vorzeichen, Schlüssel und
 * 8va-Strichlinien im Bild. `sure` heißt: Der Beleg ist eindeutig, nicht: garantiert richtig.
 *
 * Alle Funktionen rechnen auf der Lesung mit `u` und `clef` je Note (readingedit.js). Läuft ohne DOM.
 *
 * ctx = {
 *   reading, timeSig, fifths, s (Linienabstand in Pixeln),
 *   pos: Map u → {x, y, check, small?}      Lage der gelesenen Note im Bild (small: kleiner Kopf da)
 *   printed: [{staff (0-basiert), x, y, k, score, clear}]  gefüllte Köpfe im Druck
 *   hollow:  [{staff, x, y, k, stem}]       hohle Köpfe im Druck
 *   small:   [{staff, x, y, k}]             kleine Köpfe (Vorschlagsnoten) im Druck
 *   glyphs: Köpfe, Vorzeichen und Schlüssel stammen aus den Zeichen der PDF und sind genau
 *   signs: Map u → {alter, p}               gedrucktes Vorzeichen links der Note
 *   signAt(staff, x, y) → {alter, p}        dasselbe für einen Kopf ohne Note
 *   arc(staff, a, b) → boolean              Bogen von Kopf a zu Kopf b (null = zum Taktende)
 *   stem(a, b) → boolean                  Hals zwischen zwei Köpfen eines Akkords
 *   exact(h) → boolean                    Stufe des Kopfs an den Linien daneben nachgemessen und bestätigt
 *   dashes: [{staff, dir, x0, x1}]          Strichlinien über (dir 1) oder unter (−1) der Zeile
 *   clefs: [{staff, x, sign}]               Schlüsselwechsel im Druck, die für Noten rechts davon gelten
 * }
 */

import { completeTuplets, onsets, parsePitch, quarters } from './correct.js';
import { lang, marked, num, tr } from '../i18n.js';
import { noteLabel } from './notes.js';
import * as E from './readingedit.js';
import { quarterText } from '../score/rhythmcheck.js';

const EPS = 1e-6;
const VALUE = marked({ whole: 'Ganze', half: 'Halbe', quarter: 'Viertel', eighth: 'Achtel', '16th': 'Sechzehntel', '32nd': 'Zweiunddreißigstel', '64th': 'Vierundsechzigstel' });
const COUNT = marked({ whole: '{0} Ganze', half: '{0} Halbe', quarter: '{0} Viertel', eighth: '{0} Achtel', '16th': '{0} Sechzehntel', '32nd': '{0} Zweiunddreißigstel', '64th': '{0} Vierundsechzigstel' });
const count = (n, duration) => tr(COUNT[duration], n);
const word = (duration) => tr(VALUE[duration]);
const BASE = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, '64th': 0.0625 };
const TUPLETS = [3, 5, 6, 7, 9, 10, 11, 12, 13];
const TUPLET = marked({ 3: ['Triole', '{0} Triolen'], 5: ['Quintole', '{0} Quintolen'], 6: ['Sextole', '{0} Sextolen'], 7: ['Septole', '{0} Septolen'] });
export const tupletName = (t, n = 1) => (TUPLET[t] ? (n > 1 ? tr(TUPLET[t][1], n) : tr(TUPLET[t][0])) : n > 1 ? tr`${n} ${t}er-Gruppen` : tr`${t}er-Gruppe`);
const normal = (t) => 2 ** Math.floor(Math.log2(t));
const near = (a, b) => Math.abs(a - b) < EPS;
export const name = (pitch) => (pitch === 'rest' ? tr('Pause') : noteLabel(parsePitch(pitch)));
/** Tonname ohne Oktave. */
const stepName = (step, alter) => { const t = noteLabel({ step, alter, octave: 3 }); return lang() === 'de' ? t : t.replace(/\d+$/, ''); };
export const valueName = (n) => (n.dots ? tr`punktierte ${word(n.duration)}` : word(n.duration));
const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')}${tr(' und ')}${a[a.length - 1]}`);
const SIGN = marked({ '-2': 'Doppel-b', '-1': 'b', 0: 'Auflöser', 1: 'Kreuz', 2: 'Doppelkreuz' });
const signName = (alter) => tr(SIGN[alter]);

/** Anschläge einer Stimme mit Einsatz und Länge. */
function events(v) {
  let t = 0;
  return E.groups(v).map((g) => { const q = g.grace ? 0 : quarters(g.notes[0]), e = { ...g, on: t, q, rest: E.isRest(g.notes[0]) }; t += q; return e; });
}
const sumOf = (v) => v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0);
const lone = (v) => v.length === 1 && v[0].pitch === 'rest' && v[0].duration === 'whole' && !v[0].dots;
const uids = (evs) => new Set(evs.flatMap((e) => e.notes.map((n) => n.u)));

export function makeContext(o) {
  const want = (o.timeSig[0] * 4) / o.timeSig[1];
  const voices = o.reading.staves.flatMap((s) => s.voices.map((v, voice) => ({ staff: s.staff, voice, v, sum: lone(v) ? want : sumOf(v), lone: lone(v) })));
  const pos = lineUp(o);
  // Aus den Zeichen der PDF: Rückt eine Note auf ihren Kopf, gehört das Vorzeichen dieses Kopfs zu ihr
  const signs = o.glyphs ? new Map([...o.signs].map(([u, g]) => { const p = pos.get(u), was = o.pos.get(u); return [u, p === was ? g : o.signAt(p.staff - 1, p.x, p.y)]; })) : o.signs || new Map();
  return { hollow: [], small: [], dashes: [], clefs: [], signAt: () => ({ alter: null, p: 0 }), arc: () => false, longArc: () => false, rests: () => 0, signsIn: () => null, stem: () => true, exact: () => true, ...o, pos, signs, want, voices, beat: (q) => num(Math.round((1 + (q * o.timeSig[1]) / 4) * 100) / 100) };
}

/** So weit stehen Köpfe eines Anschlags höchstens auseinander. Bei Sekunden rückt einer um eine Kopfbreite; nur aus den Zeichen der PDF ist das sicher zu trennen. */
const colWidth = (o) => (o.glyphs ? 1.45 : 1.1) * o.s;

/**
 * Die Seitenlage rechnet mit den gelesenen Zählzeiten. Sind die falsch, landen Noten in der falschen Spalte,
 * obwohl die Köpfe in der richtigen Reihenfolge gelesen wurden. Deshalb je Stimme die Anschläge der Reihe nach
 * auf die gedruckten Spalten legen (nur nach Stufe und Reihenfolge) und deren Lage nehmen, wo sie besser passt.
 */
function lineUp(o) {
  const pos = new Map(o.pos), s = o.s;
  const cols = o.reading.staves.map((st) => {
    const out = [];
    for (const h of [...o.printed.filter((x) => x.score >= 0.95 && x.clear), ...(o.hollow || [])].filter((x) => x.staff === st.staff - 1).sort((a, b) => a.x - b.x)) {
      const c = out[out.length - 1];
      if (c && h.x - c.x0 < colWidth(o)) c.heads.push(h); else out.push({ x0: h.x, heads: [h] });
    }
    return out;
  });
  o.reading.staves.forEach((st, si) => { for (const v of st.voices) {
    const evs = events(v).filter((e) => !e.rest && !e.grace && e.notes.some((n) => pos.has(n.u))), C = cols[si];
    if (!evs.length || !C.length) continue;
    const x = evs.map((e) => e.notes.map((n) => pos.get(n.u)?.x).find((q) => q !== undefined));
    // Was schon auf einem passenden Kopf sitzt (oder hohl ist und deshalb schlecht gefunden wird), bleibt
    const fixed = evs.map((e, i) => BIG.has(e.notes[0].duration) || e.notes.some((n) => C.some((c) => Math.abs(c.heads[0].x - x[i]) < 0.9 * s && c.heads.some((h) => h.k === E.stepOf(n.pitch, n.clef)))));
    if (fixed.every(Boolean)) continue;
    const gain = (i, j) => { const k = evs[i].notes.filter((n) => C[j].heads.some((h) => h.k === E.stepOf(n.pitch, n.clef))).length; return k ? k / evs[i].notes.length + 0.5 * (k / Math.max(k, C[j].heads.length)) - 0.02 * Math.abs(C[j].heads[0].x - x[i]) / s + (fixed[i] && Math.abs(C[j].heads[0].x - x[i]) < 0.9 * s ? 0.6 : 0) : -Infinity; };
    const dp = Array.from({ length: evs.length + 1 }, () => new Float64Array(C.length + 1));
    for (let i = 1; i <= evs.length; i++) for (let j = 1; j <= C.length; j++) dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1] + gain(i - 1, j - 1));
    for (let i = evs.length, j = C.length; i && j;) {
      if (dp[i][j] === dp[i - 1][j]) { i--; continue; }
      if (dp[i][j] === dp[i][j - 1]) { j--; continue; }
      i--; j--;
      if (fixed[i]) continue;
      for (const n of evs[i].notes) {
        const h = C[j].heads.find((q) => q.k === E.stepOf(n.pitch, n.clef)), p = pos.get(n.u);
        if (p && Math.abs((h || C[j].heads[0]).x - p.x) > 0.9 * s) pos.set(n.u, { ...p, x: (h || C[j].heads[0]).x, y: h && o.glyphs ? h.y : p.y, check: h ? 'ok' : p.check });
      }
    }
  } });
  return pos;
}

/**
 * Wie oft widerspricht die Reihenfolge im Druck den Einsätzen? Zwei Noten, die im Bild nacheinander stehen,
 * dürfen nicht umgekehrt oder gleichzeitig klingen, übereinander stehende nicht nacheinander.
 */
export function conflicts(reading, ctx) {
  const list = [];
  for (const st of reading.staves) for (const v of st.voices) for (const e of events(v)) {
    if (e.rest || e.grace) continue;
    const xs = e.notes.map((n) => ctx.pos.get(n.u)).filter((p) => p && p.check !== 'nohead').map((p) => p.x).sort((a, b) => a - b);
    if (xs.length) list.push({ x: xs[xs.length >> 1], on: e.on });
  }
  let bad = 0;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const dx = (list[j].x - list[i].x) / ctx.s, dt = list[j].on - list[i].on;
    if (Math.abs(dx) < 0.5 ? Math.abs(dt) > 0.02 : Math.abs(dx) > 1.7 ? dx * dt < 0.02 * Math.abs(dx) : Math.abs(dx) > 0.9 && dx * dt < -EPS) bad++;
  }
  return bad;
}

const replaceVoice = (reading, staff, voice, v) => { const r = structuredClone(reading); r.staves.find((s) => s.staff === staff).voices[voice] = v; return r; };
/** Satzanfang mit `first`, sonst mitten im Satz. */
const where = (ctx, x, first = false) => (ctx.reading.staves.find((s) => s.staff === x.staff).voices.length > 1 ? tr`Zeile ${x.staff}, Stimme ${x.voice + 1}` : ctx.reading.staves.length > 1 ? tr`Zeile ${x.staff}` : first ? tr('Der Takt') : tr('der Takt'));
const amount = (q) => { for (const [d, b] of Object.entries(BASE)) { const n = q / b; if (Math.abs(n - Math.round(n)) < 1e-4) return count(Math.round(n), d); } return tr`${quarterText(q)} Note`; };

const tupletTitle = (what, beat, as) => (beat === null ? tr`${what} als ${as}` : tr`${what} ab Zählzeit ${beat} als ${as}`);
const valueTitle = (ctx, e, v) => tr`${list(e.notes.map((m) => name(m.pitch)))} auf Zählzeit ${ctx.beat(e.on)}: ${valueName(v)}`;
const octaveTitle = (what, by) => (by > 0 ? tr`${what} eine Oktave höher` : tr`${what} eine Oktave tiefer`);
const stepText = (d, up) => (d === 1 ? (up ? tr('Der gedruckte Kopf sitzt eine Stufe höher') : tr('Der gedruckte Kopf sitzt eine Stufe tiefer')) : up ? tr`Der gedruckte Kopf sitzt ${d} Stufen höher` : tr`Der gedruckte Kopf sitzt ${d} Stufen tiefer`);

// ---------------------------------------------------------------------------------------------
// Rhythmus

/** Alle Arten, `g` aufeinanderfolgende N-tolen ab Anschlag i zu bilden. Die letzte darf bei `open` am Stimmende abbrechen. */
function tupletRuns(evs, t, unit, { open = false } = {}) {
  const out = [], need = t * unit, norm = normal(t);
  for (let i = 0; i < evs.length; i++) {
    if (evs[i].grace && evs[i + 1]?.grace === false) continue;
    let acc = 0, groups = 0, units = 0, count = 0;
    for (let j = i; j < evs.length; j++) {
      const e = evs[j];
      if (e.grace) continue;
      const n = e.notes[0], step = e.q / unit;
      if (n.tuplet || Math.abs(step - Math.round(step)) > EPS || step < 1 - EPS) break;
      acc += e.q; count++;
      if (near(e.q, unit)) units++;
      if (acc > need + EPS) break;
      const full = near(acc, need), end = j === evs.length - 1;
      if (!full && !(open && end)) continue;
      // Eine N-tole besteht überwiegend aus ihrem Grundwert
      if (full && (count < (t === 3 ? 2 : 3) || units * 2 < count)) break;
      groups++;
      out.push({ from: i, to: j, groups, t, unit, cut: groups * unit * (t - norm) - (full ? 0 : (need - acc) - (need - acc) * (norm / t)), partial: !full });
      if (!full) break;
      acc = 0; units = 0; count = 0;
    }
  }
  return out;
}
const setTuplet = (v, evs, run) => { const ids = uids(evs.slice(run.from, run.to + 1).filter((e) => !e.grace)); return v.map((n) => (ids.has(n.u) ? { ...n, tuplet: run.t } : n)); };
const units = (evs) => [...new Set(evs.filter((e) => !e.grace && !e.notes[0].dots && !e.notes[0].tuplet && e.q <= 1).map((e) => e.q))];

export function tupletRepairs(ctx) {
  const out = [], now = conflicts(ctx.reading, ctx);
  for (const x of ctx.voices) {
    if (x.lone || x.sum <= ctx.want + EPS) continue;
    const evs = events(x.v);
    for (const unit of units(evs)) for (const t of TUPLETS) for (const run of tupletRuns(evs, t, unit)) {
      if (!near(x.sum - run.cut, ctx.want)) continue;
      const beat = evs[run.from].on, whole = normal(t) * unit;
      if (Math.abs(beat / Math.min(1, whole) - Math.round(beat / Math.min(1, whole))) > EPS) continue;
      let r = replaceVoice(ctx.reading, x.staff, x.voice, setTuplet(x.v, evs, run));
      const other = [];
      // Dieselbe N-tole läuft oft über beide Zeilen
      for (const y of ctx.voices) {
        if (y === x || y.lone || near(y.sum, ctx.want)) continue;
        const ye = events(y.v), fits = tupletRuns(ye, t, unit, { open: true }).filter((q) => y.sum - q.cut <= ctx.want + EPS)
          .map((q) => { const cand = replaceVoice(r, y.staff, y.voice, setTuplet(y.v, ye, q)); return { q, cand, c: conflicts(cand, ctx) }; })
          .sort((a, b) => a.c - b.c || b.q.to - b.q.from - (a.q.to - a.q.from));
        const c = conflicts(r, ctx);
        if (fits[0] && (fits[0].c < c || (fits[0].c === c && fits[0].q.partial && fits[0].q.from === 0 && evs[run.from].rest))) { r = fits[0].cand; other.push(y); continue; }
        // sonst passt vielleicht eine Pause der anderen Stimme nicht mehr zur neuen Länge
        const rest = restFixes(r, y, ctx).map((cand) => ({ cand, c: conflicts(cand, ctx) })).sort((a, b) => a.c - b.c)[0];
        if (rest && rest.c < c) { r = rest.cand; other.push(y); }
      }
      r = completeTuplets(r, ctx.timeSig).reading;
      // Bleiben direkt daneben gleiche Werte übrig, ist die Wahl der Gruppe nicht eindeutig
      const same = (e) => e && !e.grace && !e.rest && !e.notes[0].tuplet && near(e.q, unit);
      const loose = (same(evs[run.from - 1]) ? 1 : 0) + (same(evs[run.to + 1]) ? 1 : 0), c = conflicts(r, ctx);
      if (c > now) continue;
      const n = evs.slice(run.from, run.to + 1).filter((e) => !e.grace).length, equal = evs.slice(run.from, run.to + 1).every((e) => e.grace || near(e.q, unit));
      const dur = Object.keys(BASE).find((d) => near(BASE[d], unit));
      const all = run.from === 0 && run.to === evs.length - 1;
      out.push({
        kind: 'tuplet', reading: r, conflicts: c, rank: 100 - c * 3 - loose * 12 - Math.abs(Math.log2(whole)) * 9 - (t > 7 ? 1 : 0) - (t === 9 || t > 10 ? 10 : 0) - (equal ? 0 : 3),
        sure: !loose && c === 0,
        title: tupletTitle(equal ? count(n, dur) : all ? tr('Ganzen Takt') : tr('Gruppe'), all ? null : ctx.beat(beat), tupletName(t, run.groups)),
        why: tr`${where(ctx, x, true)} ist ${amount(x.sum - ctx.want)} zu lang, so geht der Takt auf.` + (other.length ? ` ${tr`Gilt auch für Zeile ${list([...new Set(other.map((y) => y.staff))])}.`}` : ''),
      });
    }
  }
  const best = Math.max(...out.map((o) => o.rank));
  return out.filter((o) => o.rank > best - 20).sort((a, b) => b.rank - a.rank).slice(0, 3).map((o, i, a) => ({ ...o, sure: o.sure && i === 0 && !(a[1]?.rank > o.rank - 8) }));
}

/** Eine Pause einer Stimme so kürzen oder löschen, dass die Stimme genau aufgeht. */
function restFixes(reading, y, ctx) {
  const v = reading.staves.find((s) => s.staff === y.staff).voices[y.voice], diff = ctx.want - sumOf(v), out = [];
  if (near(diff, 0)) return out;
  for (const e of events(v)) {
    if (!e.rest) continue;
    if (near(e.q, -diff)) out.push(replaceVoice(reading, y.staff, y.voice, v.filter((n) => n !== e.notes[0])));
    const hit = !e.notes[0].tuplet && VALUES.find((o) => near(o.q, e.q + diff));
    if (hit) out.push(replaceVoice(reading, y.staff, y.voice, v.map((n) => (n === e.notes[0] ? { ...n, duration: hit.duration, dots: hit.dots } : n))));
  }
  return out;
}

/**
 * Fehlt allen Stimmen gleich viel, ist die Zeit an einer einzigen Stelle verloren gegangen: Was danach kommt, ist überall
 * zu früh. Wie viel fehlt? 0, wenn die Stimmen verschieden lang sind oder es nur eine gibt.
 */
export function sharedGap(ctx) {
  const own = ctx.voices.filter((x) => !x.lone), d = own.length > 1 ? ctx.want - own[0].sum : 0;
  return d > EPS && own.every((x) => near(ctx.want - x.sum, d)) ? d : 0;
}
/**
 * Alle anderen Stimmen ab der Zeit `from` um `d` nach hinten rücken. Die Lücke kommt dorthin, wo die Einsätze danach am
 * besten zum Bild passen, bei Gleichstand an eine Pause, dann so früh wie möglich.
 */
function shiftOthers(ctx, reading, skip, from, d) {
  let r = reading;
  for (const x of ctx.voices) {
    if (x === skip || x.lone) continue;
    const gs = E.groups(x.v), spots = [];
    let t = 0;
    for (let i = 0; i <= gs.length; i++) {
      // Vorschlagsnoten bleiben bei ihrer Hauptnote: die Lücke kommt vor sie, nicht dazwischen
      if (t > from - EPS && !gs[i - 1]?.grace) spots.push(i);
      if (gs[i] && !gs[i].grace) t += quarters(gs[i].notes[0]);
    }
    const tries = spots.map((i) => {
      const free = (g) => g && E.isRest(g.notes[0]) && g.notes[0].hidden && !g.notes[0].tuplet;
      let a = i, b = i;
      while (free(gs[a - 1])) a--;
      while (free(gs[b])) b++;
      // Füllpausen daneben stehen nicht im Druck; mit der Lücke werden sie eine einzige
      const long = d + gs.slice(a, b).reduce((q, g) => q + quarters(g.notes[0]), 0);
      const fill = E.fillVoice({ staves: [{ staff: 1, voices: [[]] }] }, 1, 0, long).staves[0].voices[0].map((n) => ({ ...n, clef: x.v[0].clef, hidden: true }));
      const v = [...gs.slice(0, a).flatMap((g) => g.notes), ...fill, ...gs.slice(b).flatMap((g) => g.notes)], next = E.tag(replaceVoice(r, x.staff, x.voice, v));
      const rest = [gs[i - 1], gs[i]].some((g) => g && E.isRest(g.notes[0]));
      return { next, bad: conflicts(next, ctx), rest };
    });
    tries.sort((a, b) => a.bad - b.bad || b.rest - a.rest);
    if (tries.length) r = tries[0].next;
  }
  return r;
}

/**
 * Kleine Köpfe sind nicht immer Vorschlagsnoten: Manche Ausgaben drucken Noten für die andere Hand klein, mitten in der
 * Balkengruppe. Als Vorschlag gelesen haben sie keine Zeit, und dem Takt fehlt genau ihr Wert. Zu erkennen am Platz:
 * Eine Vorschlagsnote klebt an ihrer Hauptnote, eine gezählte Note steht so weit weg wie die übrigen.
 */
export function smallNoteRepairs(ctx) {
  const out = [], now = conflicts(ctx.reading, ctx), shared = sharedGap(ctx);
  for (const x of ctx.voices) {
    const d = ctx.want - x.sum;
    if (x.lone || d < EPS) continue;
    const evs = events(x.v), at = (e) => e?.notes.map((n) => ctx.pos.get(n.u)).find((p) => p && p.check !== 'nohead')?.x;
    for (let i = 0; i < evs.length; i++) {
      if (!evs[i].grace || evs[i - 1]?.grace) continue;
      let j = i;
      while (evs[j]?.grace) j++;
      const run = evs.slice(i, j), prev = evs[i - 1], next = evs[j], hit = VALUES.find((v) => near(v.q * run.length, d));
      if (!prev || !next || prev.rest || next.rest || !hit || ![prev, next].some((e) => near(e.q, hit.q))) continue;
      const xs = [prev, ...run, next].map(at), gaps = xs.slice(1).map((q, k) => (q - xs[k]) / ctx.s);
      if (!gaps.every((g) => g > 1.6) || Math.min(...gaps) < 0.55 * Math.max(...gaps)) continue;
      const ids = uids(run), own = E.setValues(E.setGrace(ctx.reading, ids, false), ids, { duration: hit.duration, dots: hit.dots, tuplet: 0 });
      const reading = shared ? shiftOthers(ctx, own, x, evs[i].on, d) : own, c = conflicts(reading, ctx);
      if (c > now) continue;
      const full = shared || (fullBeside(ctx, x.staff) && !ctx.voices.some((y) => y.sum > ctx.want + EPS)), many = run.length > 1;
      out.push({ kind: 'small', staff: x.staff, notes: [...ids], reading, conflicts: c, rank: 90 - c * 3, sure: !!full && c === 0, title: tr`${list(run.flatMap((e) => e.notes.map((n) => name(n.pitch))))} auf Zählzeit ${ctx.beat(evs[i].on)}: ${valueName(hit)} statt Vorschlagsnote`, why: `${many ? tr('Die kleinen Köpfe stehen so weit auseinander wie die Noten daneben, also zählen sie mit.') : tr('Der kleine Kopf steht so weit weg wie die Noten daneben, also zählt er mit.')} ${shared ? tr('Alles danach rückt in allen Stimmen nach hinten, und der Takt geht auf') : tr`Dann geht ${where(ctx, x)} auf`}` });
    }
  }
  return out;
}

const VALUES = Object.entries(BASE).flatMap(([duration, q]) => [{ duration, dots: 0, q }, ...(q > 0.0625 ? [{ duration, dots: 1, q: q * 1.5 }] : [])]);
/** Ein Notenwert (oder ein paar gleiche nacheinander) falsch gelesen: welcher neue Wert füllt den Takt? */
export function valueRepairs(ctx) {
  const out = [], now = conflicts(ctx.reading, ctx), shared = sharedGap(ctx);
  // Notenwert, durch den alles dahinter verrutscht: Mit dem richtigen stehen die Noten wieder unter ihren Nachbarn
  if (now > 1) for (const x of ctx.voices) {
    for (const e of events(x.v)) {
      const n = e.notes[0];
      if (e.grace || n.tuplet || x.lone) continue;
      for (const v of VALUES) {
        if (v.duration === n.duration ? v.dots === n.dots : v.dots || ![2, 0.5].some((f) => near(v.q, BASE[n.duration] * f))) continue;
        if (x.sum - e.q + v.q > ctx.want + EPS) continue;
        const r = E.setValues(ctx.reading, uids([e]), { duration: v.duration, dots: v.dots }), c = conflicts(r, ctx);
        if (c < now) out.push({ kind: 'value', reading: r, conflicts: c, rank: 72 - c * 3 + (v.duration === n.duration ? 2 : 0), sure: false, solves: c === 0 && near(x.sum - e.q + v.q, ctx.want), title: valueTitle(ctx, e, v), why: c ? tr`statt ${valueName(n)}, dann stehen die Noten danach eher richtig übereinander` : tr`statt ${valueName(n)}, dann stehen die Noten danach richtig übereinander` });
      }
    }
  }
  // Geht der Takt nur mit genau dieser einen Änderung auf und steht dann alles übereinander, ist sie belegt
  const solving = out.filter((r) => r.solves);
  if (solving.length === 1) { solving[0].sure = true; solving[0].rank += 8; }
  out.sort((a, b) => b.rank - a.rank).splice(2);
  for (const x of ctx.voices) {
    const diff = ctx.want - x.sum;
    if (x.lone || Math.abs(diff) < EPS) continue;
    const evs = events(x.v), main = (now > 0 && x.voice === 0) || !ctx.voices.some((y) => y.staff === x.staff && y !== x && near(y.sum, ctx.want));
    // Eine kurze Nebenstimme ist erlaubt und kein Fehler
    if (diff > 0 && !main) continue;
    const cands = [];
    // Fehlt allen Stimmen gleich viel, gilt jeder Vorschlag gleich für alle: Eine allein zu füllen, hilft dem Takt nicht
    const add = (own, o, from = 0) => { const r = shared ? shiftOthers(ctx, own, x, from, shared) : own, c = conflicts(r, ctx); if (c <= now) cands.push({ kind: 'value', reading: r, conflicts: c, ...o, rank: o.rank - c * 3 }); };
    evs.forEach((e, i) => {
      if (e.grace) return;
      const n = e.notes[0], t = n.tuplet;
      if (e.rest && near(e.q, -diff)) add(E.tag(replaceVoice(ctx.reading, x.staff, x.voice, x.v.filter((y) => y !== n))), { rank: 74, title: tr`Pause auf Zählzeit ${ctx.beat(e.on)} löschen`, why: tr`${where(ctx, x, true)} ist um diese ${valueName(n)} zu lang` });
      if (!t || e.rest) {
        const hit = VALUES.find((v) => near(v.q, e.q + diff));
        if (hit) add(E.setValues(ctx.reading, uids([e]), { duration: hit.duration, dots: hit.dots, tuplet: 0 }), { rank: e.rest ? 70 : 64, title: valueTitle(ctx, e, hit), why: shared ? tr`statt ${valueName(n)}, dann gehen alle Stimmen auf` : tr`statt ${valueName(n)}, dann geht ${where(ctx, x)} auf` }, e.on + e.q);
      }
      for (let m = 2; m <= 4 && !t; m++) {
        const run = evs.slice(i, i + m);
        if (run.length < m || run.some((r) => r.grace || r.rest || r.notes[0].tuplet || !near(r.q, e.q)) || n.dots) break;
        const hit = VALUES.find((v) => near(v.q * m, e.q * m + diff) && !v.dots && (near(v.q, e.q * 2) || near(v.q, e.q / 2)));
        if (hit) add(E.setValues(ctx.reading, uids(run), { duration: hit.duration }), { rank: 60 - m, many: true, title: tupletTitle(count(m, n.duration), ctx.beat(e.on), word(hit.duration)), why: shared ? tr('dann gehen alle Stimmen auf') : tr`dann geht ${where(ctx, x)} auf` }, e.on + m * e.q);
      }
    });
    if (diff > 0) {
      const spots = evs.filter((e) => !e.grace).map((e) => e.on);
      for (const at of [...spots.slice(1), x.sum]) {
        let t = 0; const v = [], fill = E.fillVoice({ staves: [{ staff: 1, voices: [[]] }] }, 1, 0, diff).staves[0].voices[0].map((n) => ({ ...n, clef: x.v[0].clef }));
        let done = false;
        for (const e of evs) { if (!done && !e.grace && near(t, at)) { v.push(...fill); done = true; } v.push(...e.notes); t += e.q; }
        if (!done) v.push(...fill);
        const end = near(at, x.sum), printed = end && restPrinted(ctx, x, evs);
        add(E.tag(replaceVoice(ctx.reading, x.staff, x.voice, v)), { rank: printed ? 97 : end ? 58 : 56, printed, title: end && shared ? tr`Alle Stimmen am Ende mit Pause auffüllen (${amount(diff)})` : end ? tr`Am Ende mit Pause auffüllen (${amount(diff)})` : tr`Pause (${amount(diff)}) auf Zählzeit ${ctx.beat(at)} einfügen`, why: printed ? tr`${where(ctx, x, true)} ist ${amount(diff)} zu kurz, hinter der letzten Note steht im Bild noch eine Pause` : shared ? tr`Alle Stimmen sind ${amount(diff)} zu kurz` : tr`${where(ctx, x, true)} ist ${amount(diff)} zu kurz` }, at);
      }
    }
    cands.sort((a, b) => a.conflicts - b.conflicts || b.rank - a.rank);
    const low = cands[0]?.conflicts;
    const best = cands.filter((c) => c.conflicts === low);
    // Sicher nur, wenn genau eine Lösung zur Reihenfolge der Köpfe passt und die anderen nicht
    // Viele gleich gute Lösungen, keine davon vom Bild gestützt: nur geraten, hinten einreihen
    const guess = best.length > 2 && low >= now ? 15 : 0;
    out.push(...best.slice(0, 2).map((c) => ({ ...c, rank: c.rank - (c.printed ? 0 : guess), sure: (c.printed && c.conflicts === 0 && fullBeside(ctx, x.staff)) || !c.many && best.length === 1 && low === 0 && now > 0 })));
  }
  return out;
}

/** Füllt eine andere Zeile den Takt? Sonst kann es ein Auftakt sein, oder die Taktart stimmt nicht. */
const fullBeside = (ctx, staff) => ctx.voices.some((y) => y.staff !== staff && (y.lone || near(y.sum, ctx.want)));

/** Stehen hinter der letzten Note mehr Zeichen in der Zeile, als dort Pausen gelesen sind, und kein weiterer Kopf? */
function restPrinted(ctx, x, evs) {
  if (ctx.voices.some((y) => y !== x && y.staff === x.staff)) return false;
  const own = evs.filter((e) => !e.grace), last = own.findLastIndex((e) => !e.rest);
  if (last < 0) return false;
  const at = own[last].notes.map((n) => ctx.pos.get(n.u)).filter((p) => p?.check === 'ok').map((p) => p.x);
  if (!at.length) return false;
  const right = Math.max(...at), heads = [...ctx.printed.filter((h) => h.score >= 0.95 && h.clear), ...ctx.hollow];
  if (heads.some((h) => h.staff === x.staff - 1 && h.x > right + 1.3 * ctx.s)) return false;
  return ctx.rests(x.staff - 1, right + 1.9 * ctx.s) === own.length - 1 - last + 1;
}

/**
 * Zwei zu kurze Stimmen einer Zeile, die hintereinander genau den Takt füllen, sind eine Stimme: Der hintere Teil
 * wurde als zweite Stimme gelesen und begänne sonst am Taktanfang.
 */
export function joinRepairs(ctx) {
  const out = [];
  for (const st of ctx.reading.staves) {
    const [a, b, more] = ctx.voices.filter((x) => x.staff === st.staff);
    if (!b || more || a.lone || b.lone || a.sum < EPS || b.sum < EPS || !near(a.sum + b.sum, ctx.want)) continue;
    const cols = printedColumns(ctx, st.staff - 1);
    const both = [[a, b], [b, a]].map((o) => {
      const v = o.flatMap((x) => x.v), evs = events(v).filter((e) => !e.rest && !e.grace).map((e) => ({ ks: e.notes.map((n) => E.stepOf(n.pitch, n.clef)) }));
      return { v, hits: matchColumns(evs, cols).reduce((p, q) => p + q, 0) };
    });
    const best = both[1].hits > both[0].hits ? both[1] : both[0], reading = structuredClone(ctx.reading);
    reading.staves.find((s) => s.staff === st.staff).voices = [structuredClone(best.v)];
    out.push({ kind: 'join', staff: st.staff, reading, rank: 96, sure: fullBeside(ctx, st.staff), title: tr`Zeile ${st.staff}: beide Stimmen aneinanderhängen`, why: tr('Jede für sich ist zu kurz, hintereinander füllen sie genau den Takt') });
  }
  return out;
}

/** Zählen Köpfe als gelesen? Nächster Kopf auf derselben Stufe in derselben Spalte. */
function claims(ctx) {
  const free = new Set([...ctx.printed.filter((h) => h.score >= 0.95 && h.clear), ...ctx.hollow]), byNote = new Map();
  const notes = E.allNotes(ctx.reading).filter((x) => !E.isRest(x.n) && ctx.pos.has(x.n.u));
  const pairs = [];
  for (const { n, staff } of notes) { const p = ctx.pos.get(n.u); for (const h of free) if (h.staff === staff - 1 && Math.abs(h.x - p.x) < (n.grace ? 2.2 : 1.7) * ctx.s && h.k === E.stepOf(n.pitch, n.clef)) pairs.push({ n, h, d: Math.abs(h.x - p.x) }); }
  pairs.sort((a, b) => a.d - b.d);
  for (const { n, h } of pairs) { if (!byNote.has(n.u)) byNote.set(n.u, h); free.delete(h); }
  // Zwischen den Zeilen findet die Bildprüfung denselben Kopf für beide Zeilen, und Hilfslinien liegen im Druck oft
  // etwas weiter auseinander. Zwei Köpfe genau übereinander brauchen aber mindestens eine Terz (einen Linienabstand).
  // Innerhalb der Zeile ist die Stufe sicher: Sitzt dort eine Note ohne eigenen Kopf daneben, ist sie falsch gelesen.
  const taken = notes.map(({ n, staff }) => ({ ...ctx.pos.get(n.u), n, staff })).filter((p) => p.check === 'ok'), near = [];
  const left = [...free].filter((h) => {
    // Terzen übereinander laufen auf Scans zu einem Fleck zusammen; der „Kopf“ in der Mitte ist keiner
    const beside = taken.filter((q) => q.staff === h.staff + 1 && Math.abs(q.x - h.x) < 0.7 * ctx.s).map((q) => E.stepOf(q.n.pitch, q.n.clef));
    if (beside.includes(h.k - 1) && beside.includes(h.k + 1)) return false;
    const p = taken.find((q) => Math.abs(q.x - h.x) < 0.7 * ctx.s && Math.abs(q.y - h.y) < 0.75 * ctx.s);
    if (!p) return true;
    const own = byNote.has(p.n.u), same = p.staff === h.staff + 1;
    if (!own && same && !h.hollow && !BIG.has(p.n.duration) && Math.abs(E.stepOf(p.n.pitch, p.n.clef) - h.k) === 1) { if (h.k >= -1 && h.k <= 9) return true; near.push({ n: p.n, h }); }
    return false;
  });
  return { byNote, free: left, near };
}
/** Gedruckte Köpfe, die keine gelesene Note trifft; ohne Reste von Vorzeichen (Bauch eines B). */
export function freeHeads(ctx) {
  const { free } = claims(ctx), all = [...E.allNotes(ctx.reading).filter((x) => ctx.pos.has(x.n.u)).map((x) => ({ ...ctx.pos.get(x.n.u), staff: x.staff - 1 })), ...ctx.printed.filter((h) => h.score >= 0.95 && h.clear)];
  return free.filter((h) => !(h.hollow && !ctx.glyphs && all.some((o) => o.staff === h.staff && o.x - h.x > 0.8 * ctx.s && o.x - h.x < 3.4 * ctx.s && Math.abs(o.y - h.y) < 0.7 * ctx.s))
    && !(h.hollow && ctx.clefs.some((c) => c.staff === h.staff && Math.abs(c.x - h.x) < 2 * ctx.s))).sort((a, b) => a.x - b.x || a.k - b.k);
}

/** Schlüssel, unter dem ein Kopf an dieser Stelle steht: wie die nächste gelesene Note davor. */
export function clefAt(ctx, staff, x) {
  const notes = E.allNotes(ctx.reading).filter((o) => o.staff === staff && !E.isRest(o.n) && ctx.pos.has(o.n.u)).map((o) => ({ n: o.n, x: ctx.pos.get(o.n.u).x })).sort((a, b) => a.x - b.x);
  const before = notes.filter((o) => o.x <= x + 0.8 * ctx.s).pop();
  return (before || notes[0])?.n.clef || ctx.reading.staves.find((s) => s.staff === staff)?.voices[0]?.[0]?.clef || (staff === 2 ? E.BASS : E.TREBLE);
}
/** Tonhöhe eines gedruckten Kopfs aus Schlüssel, Vorzeichnung und Vorzeichen (am Kopf oder früher im Takt). */
export function pitchOfHead(ctx, h) {
  const clef = clefAt(ctx, h.staff + 1, h.x), own = ctx.signAt(h.staff, h.x, h.y);
  // Vor kleinen Köpfen sind die Zeichen zu klein für das Netz; dort gelten Vorzeichnung und frühere Zeichen
  let alter = (!h.small || ctx.glyphs) && own.alter !== null && (own.p > CLEAR || own.alter === -2) ? own.alter : null;
  if (alter === null) {
    // Frühere Zeichen gelten für den Ton, nicht für die Höhe im Bild: Nach einem Schlüsselwechsel liegt dort ein anderer
    const tone = (pitch) => { const { step, octave } = parsePitch(pitch); return step + octave; }, mine = tone(E.pitchAtStep(h.k, clef, ctx.fifths, 0));
    let best = -Infinity;
    for (const { n, staff } of E.allNotes(ctx.reading)) {
      const p = ctx.pos.get(n.u);
      if (staff !== h.staff + 1 || !p || E.isRest(n) || tone(n.pitch) !== mine || p.x > h.x - 0.5 * ctx.s || p.x < best) continue;
      best = p.x; alter = parsePitch(n.pitch).alter;
    }
  }
  return { pitch: E.pitchAtStep(h.k, clef, ctx.fifths, alter), clef };
}
/** Zählzeit an einer Stelle im Bild: Einsatz der Note in derselben Spalte, sonst Ende der Note davor. */
export function onsetAt(ctx, staff, x) {
  const evs = ctx.voices.flatMap((o) => events(o.v).filter((e) => !e.rest && !e.grace).map((e) => ({ staff: o.staff, voice: o.voice, e, x: median(e.notes.map((n) => ctx.pos.get(n.u)?.x).filter((v) => v !== undefined)) }))).filter((o) => o.x !== null);
  const col = evs.filter((o) => Math.abs(o.x - x) < 0.95 * ctx.s).sort((a, b) => (a.staff === staff ? 0 : 1) - (b.staff === staff ? 0 : 1) || Math.abs(a.x - x) - Math.abs(b.x - x))[0];
  if (col) return { at: col.e.on, column: true, voice: col.staff === staff ? col.voice : null, same: col.staff === staff, like: col.e.notes[0] };
  const before = evs.filter((o) => o.staff === staff && o.x < x).sort((a, b) => b.e.on - a.e.on)[0];
  const next = evs.filter((o) => o.staff === staff && o.x > x).sort((a, b) => a.e.on - b.e.on)[0];
  return { next: next ? next.e.on : null, voice: (before || next)?.voice ?? null, at: before ? before.e.on + before.e.q : 0, column: false, same: true, like: (before || next)?.e.notes[0] || null, full: !!next && next.e.on - (before ? before.e.on + before.e.q : 0) < EPS };
}
const median = (a) => (a.length ? a.slice().sort((p, q) => p - q)[a.length >> 1] : null);

/** Gedruckten Kopf als Note übernehmen. `value` überschreibt den vermuteten Notenwert. */
export function takeHead(ctx, h, value = null) {
  const staff = h.staff + 1, { pitch, clef } = pitchOfHead(ctx, h), spot = onsetAt(ctx, staff, h.x);
  let v = value;
  if (!v && h.hollow) {
    const left = ctx.want - spot.at;
    v = !h.stem && left >= 4 - EPS ? { duration: 'whole', dots: 0 } : left >= 2 - EPS ? { duration: 'half', dots: 0 } : { duration: 'quarter', dots: 0 };
    if (spot.same && spot.like && BASE[spot.like.duration] >= 2) v = spot.like;
  }
  v ||= spot.like && BASE[spot.like.duration] < 2 ? spot.like : { duration: 'quarter', dots: 0 };
  return { reading: E.placeAt(ctx.reading, staff, spot.at, { pitch, clef, duration: v.duration, dots: v.dots || 0, tuplet: v.tuplet || 0 }, spot.full ? { insert: spot.voice } : {}), pitch, value: v, ...spot };
}

/**
 * Ganze zweite Stimme übersehen: Die freien Köpfe einer Zeile, in der eine Stimme schon den Takt füllt, werden
 * zusammen als eigene Stimme eingetragen. Jede Note klingt bis zur nächsten freien, die letzte bis zum Taktende.
 */
export function secondVoiceRepairs(ctx) {
  const out = [], free = freeHeads(ctx);
  for (const st of ctx.reading.staves) {
    const [one, more] = ctx.voices.filter((x) => x.staff === st.staff), heads = free.filter((h) => h.staff === st.staff - 1);
    if (!one || more || !heads.length || (!one.lone && !near(one.sum, ctx.want))) continue;
    const at = new Map();
    for (const h of heads) { const spot = onsetAt(ctx, st.staff, h.x), id = Math.round(spot.at * 960); if (!at.has(id)) at.set(id, { on: spot.at, heads: [] }); at.get(id).heads.push(h); }
    const cols = [...at.values()].sort((a, b) => a.on - b.on), v = [];
    if (cols.length < 2 && !cols[0].heads.some((h) => h.hollow)) continue; // ein einzelner gefüllter Kopf ist eher ein Akkordton
    const values = cols.map((c, i) => VALUES.find((o) => near(o.q, (cols[i + 1]?.on ?? ctx.want) - c.on)));
    if (values.some((o, i) => !o || (cols[i].heads.some((h) => h.hollow) ? o.q < 2 : o.q >= 2))) continue;
    const clef = pitchOfHead(ctx, heads[0]).clef;
    if (cols[0].on > EPS) v.push(...E.fillVoice({ staves: [{ staff: 1, voices: [[]] }] }, 1, 0, cols[0].on).staves[0].voices[0].map((n) => ({ ...n, clef })));
    cols.forEach((c, i) => c.heads.map((h) => pitchOfHead(ctx, h)).forEach((p, j) => v.push({ pitch: p.pitch, clef: p.clef, duration: values[i].duration, dots: values[i].dots, tuplet: 0, tie: 'none', chord: j > 0, grace: false })));
    const r = structuredClone(ctx.reading);
    r.staves.find((s) => s.staff === st.staff).voices.push(v);
    const names = [...new Set(v.filter((n) => !E.isRest(n)).map((n) => name(n.pitch)))];
    out.push({ kind: 'second', staff: st.staff, reading: E.tag(r), rank: 79, sure: false, title: tr`Zeile ${st.staff}: zweite Stimme mit ${list(names)}`, why: heads.length === 1 ? tr('1 Kopf ohne gelesene Note, er füllt den Takt') : tr`${heads.length} Köpfe ohne gelesene Note, zusammen füllen sie den Takt` });
  }
  return out;
}

/** Zeile ganz neu nach den gedruckten Köpfen: Rhythmus von der anderen Zeile oder gleichmäßig verteilt. */
export function rebuildRepairs(ctx) {
  const out = [], now = conflicts(ctx.reading, ctx), freeNow = freeHeads(ctx);
  for (const st of ctx.reading.staves) {
    const mine = ctx.voices.filter((x) => x.staff === st.staff), { byNote } = claims(ctx);
    const missing = freeNow.filter((h) => h.staff === st.staff - 1).length, lost = st.voices.flat().filter((n) => !E.isRest(n) && !n.grace && ctx.pos.get(n.u)?.check === 'nohead').length;
    if (mine.every((x) => near(x.sum, ctx.want)) && !lost && missing < 2) continue;
    if (!now && mine.some((x) => near(x.sum, ctx.want)) && missing + lost < 3) continue;
    const heads = [...ctx.printed.filter((h) => h.score >= 0.95 && h.clear), ...ctx.hollow.filter((h) => freeNow.includes(h) || [...byNote.values()].includes(h))].filter((h) => h.staff === st.staff - 1).sort((a, b) => a.x - b.x);
    if (heads.some((h) => h.hollow)) continue;
    const cols = [];
    for (const h of heads) { const c = cols[cols.length - 1]; if (c && h.x - c.heads[0].x < colWidth(ctx)) c.heads.push(h); else cols.push({ heads: [h] }); }
    for (const c of cols) c.x = median(c.heads.map((h) => h.x));
    const n = cols.length;
    if (n < 3) continue;
    const old = new Map([...byNote].map(([u, h]) => [h, E.find(ctx.reading, u)?.n]));
    // Eng gesetzte Köpfe (Sekunden) findet die Bildsuche nicht einzeln. Gelesene Töne, deren Kopf geprüft ist, bleiben
    const kept = new Map();
    for (const m of st.voices.flat()) {
      if (E.isRest(m) || m.grace || byNote.has(m.u) || ctx.pos.get(m.u)?.check !== 'ok') continue;
      const k = E.stepOf(m.pitch, m.clef), c = cols.find((q) => Math.abs(q.x - ctx.pos.get(m.u).x) < 1.3 * ctx.s && !q.heads.some((h) => h.k === k));
      if (c && !(kept.get(c) || []).some((o) => o.k === k)) kept.set(c, [...(kept.get(c) || []), { n: m, k }]);
    }
    const build = (values, pre = []) => {
      const v = [...pre];
      cols.forEach((c, i) => [...c.heads, ...(kept.get(c) || [])].sort((a, b) => b.k - a.k).forEach((h, j) => {
        const was = h.n || old.get(h), p = was || pitchOfHead(ctx, h);
        v.push({ pitch: p.pitch, clef: p.clef, u: was?.u, chord: j > 0, grace: false, tie: 'none', dots: 0, tuplet: 0, ...values[i] });
      }));
      const r = structuredClone(ctx.reading);
      r.staves.find((s) => s.staff === st.staff).voices = [v];
      return E.tag(r);
    };
    const wasClean = st.voices.length === 1 && near(mine[0].sum, ctx.want) && !now;
    // Sind alle Zeilen gleich lang, nur nicht so lang wie die Taktart (Auftakt, freie Stelle), ist die Länge kein Beleg
    const others = ctx.voices.filter((x) => x.staff !== st.staff), odd = others.length > 0 && !others.some((x) => near(x.sum, ctx.want));
    const push = (r, title, why, rank) => {
      const c = conflicts(r, ctx);
      if (c <= now && !wasClean) out.push({ kind: 'rebuild', staff: st.staff, reading: r, conflicts: c, rank: rank - c * 4 - (odd ? 20 : 0), sure: c === 0 && !odd, title: tr`Zeile ${st.staff} neu: ${title}`, why });
    };
    // Rhythmus der anderen Zeile: jede Spalte steht genau unter oder über einer Note dort
    const ref = ctx.voices.filter((x) => x.staff !== st.staff && near(x.sum, ctx.want) && !x.lone).map((x) => events(x.v).filter((e) => !e.grace));
    let done = false;
    for (const evs of ref) {
      const hit = cols.map((c) => evs.findIndex((e) => !e.rest && Math.abs(median(e.notes.map((m) => ctx.pos.get(m.u)?.x ?? NaN)) - c.x) < 0.9 * ctx.s));
      if (hit[0] !== 0 || hit.length !== evs.length || hit.some((h, i) => h !== i)) continue;
      push(build(evs.map((e) => ({ duration: e.notes[0].duration, dots: e.notes[0].dots, tuplet: e.notes[0].tuplet }))), tr`${n} Anschläge wie in der anderen Zeile`, tr`Die ${n} gedruckten Spalten stehen genau übereinander`, 88);
      done = true; break;
    }
    if (done) continue;
    const gaps = cols.slice(1).map((c, i) => c.x - cols[i].x), even = Math.max(...gaps) < 1.6 * Math.min(...gaps);
    const hit = Object.entries(BASE).flatMap(([duration, q]) => [{ duration, tuplet: 0, q }, { duration, tuplet: 3, q: (q * 2) / 3 }]).find((v) => near(v.q * n, ctx.want));
    // Gefüllte Köpfe sind höchstens Viertel
    if (even && hit && !BIG.has(hit.duration)) push(build(cols.map(() => ({ duration: hit.duration, tuplet: hit.tuplet }))), hit.tuplet ? tr`${n} gleiche ${word(hit.duration)} in Triolen` : tr`${n} gleiche ${word(hit.duration)}`, tr`${n} gedruckte Spalten in gleichen Abständen füllen genau den Takt`, 84);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Tonhöhen

/** Steht hier ein Schlüssel? Sein Bauch und sein Fuß sehen aus wie ein Vorzeichen und ein kleiner Kopf. */
const inClef = (ctx, staff, x0, x1) => ctx.clefs.some((c) => c.staff === staff && c.x > x0 && c.x < x1);

const CLEAR = 0.8, FAINT = 0.5; // ab hier ist ein gelesenes Zeichen sicher bzw. einen Hinweis wert
/**
 * Vorzeichen: Welche Alteration verlangt der Druck? Ein gelesenes Zeichen gilt auf seiner Stufe bis zum
 * Taktende (Druckstelle, nicht Tonhöhe: unter 8va steht dieselbe Stufe eine Oktave höher).
 */
export function accidentalRepairs(ctx) {
  const change = new Map(), state = new Map();
  const later = new Set(clefRepairs(ctx).flatMap((r) => r.notes)); // erst der Schlüssel, dann die Vorzeichen
  const notes = E.allNotes(ctx.reading).filter((x) => !E.isRest(x.n) && !x.n.grace && !later.has(x.n.u) && ctx.pos.has(x.n.u) && ctx.pos.get(x.n.u).check !== 'nohead')
    .map((x) => ({ ...x, x: ctx.pos.get(x.n.u).x, k: E.stepOf(x.n.pitch, x.n.clef), p: parsePitch(x.n.pitch) })).sort((a, b) => a.x - b.x);
  // Bei Sekunden im Akkord liest das Netz dasselbe Zeichen für beide Köpfe; es gehört zum besser passenden
  const own = (x) => { const g = ctx.signs.get(x.n.u); if (ctx.glyphs) return g || null; return g && !inClef(ctx, x.staff - 1, x.x - 3.2 * ctx.s, x.x) && !notes.some((o) => o !== x && o.staff === x.staff && Math.abs(o.x - x.x) < 1.6 * ctx.s && Math.abs(o.k - x.k) <= 2 && (ctx.signs.get(o.n.u)?.alter ?? null) !== null && (ctx.signs.get(o.n.u).p > g.p || ctx.signs.get(o.n.u).alter !== g.alter)) ? g : null; };
  for (const x of notes) {
    // Aus der PDF ist der Schlüssel sicher, dann gilt ein Zeichen für den Ton auch über einen Schlüsselwechsel hinweg
    const key = ctx.glyphs ? `${x.staff}:${x.p.step}${x.p.octave}` : `${x.staff}:${x.k}:${x.n.clef.sign}`, sign = own(x);
    // Undeutlich, ob hier ein neues Zeichen steht: Das frühere gilt dann nicht sicher weiter
    if (state.has(key) && !(sign && (sign.alter === -2 || sign.p > (sign.alter === null ? 0.9 : CLEAR)))) { state.delete(key); continue; }
    // Überbundene Noten tragen kein Zeichen und erben den Ton davor
    if (sign && sign.alter !== null && (sign.p > FAINT || sign.alter === -2) && ctx.pos.get(x.n.u).check === 'ok') state.set(key, { alter: sign.alter, p: sign.alter === -2 ? 1 : sign.p });
    // Aus den Zeichen der PDF ist auch sicher, dass keines dasteht: Dann gilt die Vorzeichnung (außer an einem Haltebogen)
    const bare = ctx.glyphs && !state.has(key) && !['stop', 'both'].includes(x.n.tie), st = bare ? { alter: E.keyAlter(x.p.step, ctx.fifths), p: 1 } : state.get(key);
    if (!st || st.alter === x.p.alter) continue;
    const id = `${x.p.step}|${st.alter}|${st.p > CLEAR}|${bare}`;
    if (!change.has(id)) change.set(id, { step: x.p.step, alter: st.alter, bare, p: 1, notes: [] });
    const c = change.get(id);
    c.notes.push(x); c.p = Math.min(c.p, st.p);
  }
  return [...change.values()].map((c) => {
    const n = c.notes.length, from = [...new Set(c.notes.map((x) => stepName(x.p.step, x.p.alter)))];
    const to = stepName(c.step, c.alter), sure = c.p > CLEAR;
    return { kind: 'sign', key: `${c.step}${c.alter}${sure ? '' : '?'}${c.bare ? '-' : ''}`, reading: E.setAlter(ctx.reading, new Set(c.notes.map((x) => x.n.u)), c.alter), rank: sure ? 92 : 66, sure, title: `${n > 1 ? `${n} × ` : ''}${tr`${list(from)} wird ${to} (${signName(c.alter)})`}`, why: c.bare ? tr('Im Druck steht davor kein Vorzeichen, es gilt die Vorzeichnung') : (sure ? tr`${signName(c.alter)} im Bild gelesen` : tr`${signName(c.alter)} im Bild vielleicht gelesen`) + (n > 1 ? tr(', gilt auf dieser Stufe bis zum Taktende') : '') };
  });
}

/** Kopf auf Stufe k in der Spalte x? */
const headAt = (ctx, staff, x, k, r = 1.5) => ctx.printed.some((h) => h.staff === staff - 1 && h.k === k && Math.abs(h.x - x) < r * ctx.s && h.score >= 0.93) || ctx.hollow.some((h) => h.staff === staff - 1 && h.k === k && Math.abs(h.x - x) < r * ctx.s);

/** 8va-Strichlinie im Bild: Noten darunter klingen eine Oktave höher als gedruckt, die übrigen nicht. */
export function ottavaRepairs(ctx) {
  const out = [];
  for (const d of ctx.dashes) {
    const rows = E.allNotes(ctx.reading).filter((x) => x.staff === d.staff && !E.isRest(x.n) && ctx.pos.has(x.n.u)).map((x) => ({ ...x, x: ctx.pos.get(x.n.u).x })).sort((a, b) => a.x - b.x);
    const under = (x) => x.x > d.x0 - 2.6 * ctx.s && x.x < d.x1 + 0.6 * ctx.s;
    const next = new Map();
    for (const x of rows) {
      const by = under(x) ? d.dir : 0, clef = { ...x.n.clef, octaveChange: by }, p = parsePitch(x.n.pitch);
      // Die Oktave nehmen, in der die Note unter diesem Schlüssel auf einem gedruckten Kopf sitzt
      const hit = [0, 1, -1].map((o) => E.pitchName({ ...p, octave: p.octave + o })).find((q) => headAt(ctx, x.staff, x.x, E.stepOf(q, clef)));
      next.set(x.n.u, { clef, pitch: hit || E.pitchAtStep(E.stepOf(x.n.pitch, x.n.clef), clef, ctx.fifths, p.alter) });
    }
    const n = rows.filter(under).length;
    const changed = rows.filter((x) => next.get(x.n.u).pitch !== x.n.pitch || (next.get(x.n.u).clef.octaveChange || 0) !== (x.n.clef.octaveChange || 0));
    if (!changed.length || !n) continue;
    const all = new Set(rows.map((x) => x.n.u)), hits = rows.filter((x) => headAt(ctx, x.staff, x.x, E.stepOf(next.get(x.n.u).pitch, next.get(x.n.u).clef))).length;
    const label = d.dir > 0 ? '8va' : '8vb', inside = rows.filter(under);
    const title = n === rows.length ? tr`${label} über dem ganzen Takt` : inside[0] === rows[0] ? tr`${label} nur bis zur ${n}. Note` : inside[n - 1] === rows[rows.length - 1] ? (n === 1 ? tr`${label} über der letzten Note` : tr`${label} über den letzten ${n} Noten`) : n === 1 ? tr`${label} nur über ${name(inside[0].n.pitch)}` : tr`${label} über ${n} Noten ab ${name(inside[0].n.pitch)}`;
    out.push({ kind: 'ottava', staff: d.staff, key: `${d.staff}${d.dir}${Math.round(d.x0)}`, reading: E.mapNotes(ctx.reading, all, (x) => next.get(x.u) || {}), rank: 94, sure: hits >= 0.85 * rows.length, title, why: `${d.dir > 0 ? tr`Strichlinie im Bild über Zeile ${d.staff}` : tr`Strichlinie im Bild unter Zeile ${d.staff}`}, ${changed.length === 1 ? tr('1 Note ändert sich') : tr`${changed.length} Noten ändern sich`}` });
  }
  return out;
}

const CLEF_NAME = marked({ G: 'Violinschlüssel', F: 'Bassschlüssel' });
const clefName = (sign) => tr(CLEF_NAME[sign]);
/** Schlüssel im Bild, der beim Lesen übergangen wurde. */
export function clefRepairs(ctx) {
  const out = [];
  for (const staff of [...new Set(ctx.clefs.map((c) => c.staff))]) {
    const marks = ctx.clefs.filter((c) => c.staff === staff).sort((a, b) => a.x - b.x);
    const rows = E.allNotes(ctx.reading).filter((x) => x.staff === staff + 1 && !E.isRest(x.n) && ctx.pos.has(x.n.u)).map((x) => ({ ...x, x: ctx.pos.get(x.n.u).x })).sort((a, b) => a.x - b.x);
    // Folgt die Lesung einem Schlüssel und wechselt erst später, steht dort ein weiterer, den die Bildsuche nicht fand
    const kept = new Set(marks.filter((c) => rows.find((x) => x.x > c.x)?.n.clef.sign === c.sign));
    const off = rows.filter((x) => {
      const m = marks.filter((c) => c.x < x.x).pop();
      return m && !kept.has(m) && m.sign !== x.n.clef.sign;
    });
    for (const sign of new Set(off.map((x) => (x.n.clef.sign === 'G' ? 'F' : 'G')))) {
      const wrong = off.filter((x) => x.n.clef.sign !== sign);
      const total = E.allNotes(ctx.reading).filter((x) => x.staff === staff + 1 && !E.isRest(x.n)).length;
      const clef = { sign, line: E.lineClef({ sign }), octaveChange: 0 }, ids = new Set(wrong.map((x) => x.n.u));
      // Hat das Notenlesen nur den Schlüssel vergessen (Köpfe stimmen, Töne falsch) oder schon richtig umgerechnet?
      const hits = (f) => wrong.filter((x) => headAt(ctx, staff + 1, ctx.pos.get(x.n.u).x, f(x.n))).length;
      const stay = hits((n) => E.stepOf(n.pitch, n.clef)), same = hits((n) => E.stepOf(n.pitch, { ...clef, octaveChange: n.clef.octaveChange || 0 }));
      const which = wrong.length === total ? tr`Zeile ${staff + 1}` : wrong.length === 1 ? tr`Zeile ${staff + 1}, letzte Note` : tr`Zeile ${staff + 1}, letzte ${wrong.length} Noten`, by = (n) => ({ ...clef, octaveChange: n.clef.octaveChange || 0 });
      out.push(same > stay
        ? { kind: 'clef', staff: staff + 1, notes: [...ids], reading: E.setClef(ctx.reading, ids, by), rank: 95, sure: same > wrong.length / 2, title: tr`${which}: ${clefName(sign)} setzen`, why: tr`${clefName(sign)} im Bild gefunden. Die Töne stimmen schon, mit ihm sitzen sie auf den Köpfen` }
        : { kind: 'clef', staff: staff + 1, notes: [...ids], reading: E.readWithClef(ctx.reading, ids, by, ctx.fifths), rank: 95, sure: stay > same, title: tr`${which} im ${clefName(sign)} lesen`, why: tr`${clefName(sign)} im Bild gefunden. Die Köpfe bleiben, wo sie sind, die Töne ändern sich` });
    }
  }
  return out;
}

/** Gedruckte Spalten einer Zeile (0-basiert), von links nach rechts: [{x, ks:Set}] */
function printedColumns(ctx, staff) {
  const out = [];
  for (const h of [...ctx.printed.filter((o) => o.score >= 0.95 && o.clear), ...ctx.hollow].filter((o) => o.staff === staff).sort((a, b) => a.x - b.x)) {
    const c = out[out.length - 1];
    if (c && h.x - c.x < colWidth(ctx)) c.ks.add(h.k); else out.push({ x: h.x, ks: new Set([h.k]) });
  }
  return out;
}
/**
 * Gelesene Anschläge einer Zeile nur nach Reihenfolge und Stufe auf die gedruckten Spalten legen.
 * @param {Array<{ks:number[]}>} evs @returns {Array<number>} je Anschlag, wie viele seiner Töne einen eigenen Kopf haben
 */
function matchColumns(evs, cols) {
  const N = evs.length, C = cols.length, hit = (i, j) => evs[i].ks.filter((k) => cols[j].ks.has(k)).length;
  const dp = Array.from({ length: N + 1 }, () => new Float64Array(C + 1));
  for (let i = 1; i <= N; i++) for (let j = 1; j <= C; j++) { const h = hit(i - 1, j - 1); dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1], h ? dp[i - 1][j - 1] + h - 0.1 * (cols[j - 1].ks.size - h) : 0); }
  const out = evs.map(() => 0);
  for (let i = N, j = C; i && j;) { if (dp[i][j] === dp[i - 1][j]) i--; else if (dp[i][j] === dp[i][j - 1]) j--; else { i--; j--; out[i] = hit(i, j); } }
  return out;
}

/** Mehrere Anschläge nebeneinander sitzen alle um dieselbe Oktave neben den Köpfen. */
export function octaveRepairs(ctx) {
  const out = [];
  for (const st of ctx.reading.staves) {
    const at = new Map();
    for (const x of ctx.voices.filter((o) => o.staff === st.staff)) for (const e of events(x.v)) {
      if (e.rest || e.grace) continue;
      const id = Math.round(e.on * 960);
      if (!at.has(id)) at.set(id, { on: e.on, notes: [] });
      at.get(id).notes.push(...e.notes);
    }
    const evs = [...at.values()].sort((a, b) => a.on - b.on).map((e) => ({ ...e, ks: [...new Set(e.notes.map((n) => E.stepOf(n.pitch, n.clef)))] })), cols = printedColumns(ctx, st.staff - 1);
    const total = (a) => a.reduce((p, q) => p + q, 0), was = matchColumns(evs, cols), before = total(was);
    let best = null;
    for (const by of [1, -1]) for (let i = 0; i < evs.length; i++) for (let j = i; j < evs.length; j++) {
      const list = evs.map((e, q) => (q >= i && q <= j ? { ks: e.ks.map((k) => k - 7 * by) } : e)), hits = matchColumns(list, cols), all = total(hits);
      const mine = total(hits.slice(i, j + 1)), size = total(evs.slice(i, j + 1).map((e) => e.ks.length));
      // Am besten passt der Bereich, der die meisten Köpfe trifft; bei Gleichstand der längere, damit nichts dazwischen übrig bleibt
      if (all - before >= 2 && (!best || all > best.all || (all === best.all && size > best.size))) best = { by, i, j, all, mine, size, gain: all - before };
    }
    if (!best || best.mine < 0.6 * best.size) continue;
    const part = evs.slice(best.i, best.j + 1), ids = new Set(part.flatMap((e) => e.notes.map((n) => n.u))), notes = part.flatMap((e) => e.notes), whole = best.i === 0 && best.j === evs.length - 1;
    // Am Rand des Bereichs muss jeder Anschlag selbst sitzen, sonst ist unklar, wo er endet
    const hits = matchColumns(evs.map((e, q) => (q >= best.i && q <= best.j ? { ks: e.ks.map((k) => k - 7 * best.by) } : e)), cols), edge = (hits[best.i] || !best.i) && (hits[best.j] || best.j === evs.length - 1);
    const rest = total(evs.map((e, q) => (q >= best.i && q <= best.j ? 0 : e.ks.length))) - total(hits.map((h, q) => (q >= best.i && q <= best.j ? 0 : h)));
    out.push({ kind: 'octave', staff: st.staff, reading: E.moveOctave(ctx.reading, ids, best.by), rank: 86, sure: !!edge && best.gain > 2 && best.mine >= 0.8 * best.size && rest <= 1 && best.gain >= 0.6 * best.size, title: octaveTitle(whole ? tr`Zeile ${st.staff}` : tr`${notes.length} Noten ab ${name(notes[0].pitch)}`, best.by), why: tr('Dann sitzen sie auf den gedruckten Köpfen') });
  }
  return out;
}

/** Einzelne Köpfe: verrückt, fehlend, zu viel. */
export function headRepairs(ctx) {
  const out = [], { byNote, near: beside } = claims(ctx), free = freeHeads(ctx), used = new Set();
  const notes = E.allNotes(ctx.reading).filter((x) => !E.isRest(x.n) && ctx.pos.has(x.n.u));
  const lost = notes.filter((x) => !x.n.grace && !byNote.has(x.n.u) && (['nohead', 'offstep'].includes(ctx.pos.get(x.n.u).check)
    || (!BIG.has(x.n.duration) && free.some((h) => !h.hollow && h.staff === x.staff - 1 && h.k >= -1 && h.k <= 9 && Math.abs(h.x - ctx.pos.get(x.n.u).x) < 1.6 * ctx.s && Math.abs(h.k - E.stepOf(x.n.pitch, x.n.clef)) === 1))));
  for (const x of lost) {
    const p = ctx.pos.get(x.n.u), k = E.stepOf(x.n.pitch, x.n.clef);
    const h = free.filter((o) => !used.has(o) && !o.hollow && o.staff === x.staff - 1 && Math.abs(o.x - p.x) < 1.6 * ctx.s && Math.abs(o.k - k) <= 4).sort((a, b) => Math.abs(a.k - k) - Math.abs(b.k - k))[0];
    if (h) {
      used.add(h); x.moved = true;
      const pitch = pitchOfHead(ctx, h).pitch, d = Math.abs(h.k - k);
      out.push({ kind: 'move', staff: x.staff, reading: E.mapNotes(ctx.reading, new Set([x.n.u]), () => ({ pitch })), rank: 80, sure: d <= 2 && h.k >= -1 && h.k <= 9 && ctx.exact(h), title: tr`${name(x.n.pitch)} auf ${name(pitch)} rücken`, why: stepText(d, h.k < k) });
    }
  }
  // Außerhalb der Zeile ist eine Stufe Unterschied nicht sicher zu sehen
  for (const { n, h } of beside) { const pitch = pitchOfHead(ctx, h).pitch; out.push({ kind: 'move', staff: h.staff + 1, reading: E.mapNotes(ctx.reading, new Set([n.u]), () => ({ pitch })), rank: 58, sure: false, title: tr`${name(n.pitch)} auf ${name(pitch)} rücken`, why: h.k < E.stepOf(n.pitch, n.clef) ? tr('Der gedruckte Kopf sitzt vielleicht eine Stufe höher') : tr('Der gedruckte Kopf sitzt vielleicht eine Stufe tiefer') }); }
  // Akkordton ohne eigenen Kopf, obwohl seine Nachbarn im Akkord gefunden sind
  const solo = new Set();
  for (const x of notes.filter((o) => !o.n.grace && !o.moved && !byNote.has(o.n.u) && !BIG.has(o.n.duration))) {
    const mates = E.groups(ctx.reading.staves.find((s) => s.staff === x.staff).voices[x.voice]).find((g) => g.notes.includes(x.n)).notes.filter((n) => n !== x.n), k = E.stepOf(x.n.pitch, x.n.clef), check = ctx.pos.get(x.n.u).check;
    if (!mates.length || !mates.every((n) => byNote.has(n.u) && Math.abs(E.stepOf(n.pitch, n.clef) - k) > 1) || beside.some((o) => o.n === x.n)) continue;
    solo.add(x);
    out.push({ kind: 'delete', staff: x.staff, reading: E.removeNotes(ctx.reading, new Set([x.n.u])), rank: check === 'ok' ? 54 : 79, sure: check !== 'ok', vague: check === 'ok', title: tr`${name(x.n.pitch)} aus dem Akkord löschen`, why: tr('Die anderen Köpfe des Akkords sind gedruckt, dieser nicht') });
  }
  // Fehlen gleich mehrere, findet die Bildsuche hier schlecht (Scan); dann sagt keiner davon etwas
  if (out.filter((o) => o.vague).length > 1) for (let i = out.length - 1; i >= 0; i--) if (out[i].vague) out.splice(i, 1);
  const gone = lost.filter((x) => !x.moved && !solo.has(x) && ctx.pos.get(x.n.u).check === 'nohead' && !BIG.has(x.n.duration));
  for (const x of gone.slice(0, 3)) out.push({ kind: 'delete', staff: x.staff, reading: E.removeNotes(ctx.reading, new Set([x.n.u])), rank: 62, sure: false, title: tr`${name(x.n.pitch)} löschen`, why: tr('Hier ist kein Kopf gedruckt') });
  // Solange der Rhythmus nicht aufgeht, ist die Zählzeit des Kopfs unsicher
  const steady = !conflicts(ctx.reading, ctx) && ctx.voices.every((x) => x.sum <= ctx.want + EPS);
  for (const h of free.filter((o) => !used.has(o)).slice(0, 4)) {
    const t = takeHead(ctx, h), value = valueName({ dots: 0, ...t.value });
    // Gehört er in den Akkord, hängt er am selben Hals
    const mates = notes.filter((x) => x.staff === h.staff + 1 && !x.n.grace && ctx.pos.get(x.n.u).check === 'ok' && Math.abs(ctx.pos.get(x.n.u).x - h.x) < 1.5 * ctx.s).map((x) => ctx.pos.get(x.n.u)).sort((a, b) => Math.abs(a.y - h.y) - Math.abs(b.y - h.y));
    const tied = mates.length > 0 && ctx.stem(mates[0], h);
    out.push({ kind: 'add', staff: h.staff + 1, head: h, reading: t.reading, rank: h.hollow ? 71 : steady ? 78 : 64, sure: steady && t.column && t.same && tied && !h.hollow && (h.ledger ?? 2) > 1 && ctx.exact(h), title: tr`${name(t.pitch)} ergänzen`, why: t.column && t.same && !h.hollow ? tr`Kopf ohne gelesene Note, im Akkord auf Zählzeit ${ctx.beat(t.at)}` : tr`Kopf ohne gelesene Note, als ${value} auf Zählzeit ${ctx.beat(t.at)}` });
  }
  return out;
}

/** Kleine Köpfe im Druck ohne gelesene Vorschlagsnote (free) und Vorschlagsnoten ohne kleinen Kopf (extra). */
function graceHeads(ctx) {
  // Kleine Köpfe an einer gelesenen gewöhnlichen Note sind deren Kopf, dünn gedruckt
  const read = E.allNotes(ctx.reading).filter((o) => !o.n.grace && !E.isRest(o.n) && ctx.pos.has(o.n.u)).map((o) => ctx.pos.get(o.n.u));
  const free = ctx.small.filter((h) => !inClef(ctx, h.staff, h.x - 1.8 * ctx.s, h.x + 1.8 * ctx.s) && !read.some((p) => Math.abs(p.x - h.x) < 1.1 * ctx.s && Math.abs(p.y - h.y) < 0.8 * ctx.s)), extra = [];
  for (const x of E.allNotes(ctx.reading).filter((o) => o.n.grace && !E.isRest(o.n) && ctx.pos.has(o.n.u))) {
    const p = ctx.pos.get(x.n.u), k = E.stepOf(x.n.pitch, x.n.clef);
    const i = free.map((h, j) => ({ h, j })).filter(({ h }) => h.staff === x.staff - 1 && (Math.abs(h.x - p.x) < 4 * ctx.s || (h.k === k && Math.abs(h.x - p.x) < 8 * ctx.s)) && Math.abs(h.k - k) <= 1).sort((a, b) => Math.abs(a.h.k - k) - Math.abs(b.h.k - k) || Math.abs(a.h.x - p.x) - Math.abs(b.h.x - p.x))[0]?.j;
    if (i !== undefined) free.splice(i, 1); else extra.push(x);
  }
  return { free, extra };
}
export const freeSmall = (ctx) => graceHeads(ctx).free.map((h) => ({ ...h, small: true }));

/** Vorschlagsnoten: gedruckte kleine Köpfe ohne gelesene Note und umgekehrt. */
export function graceRepairs(ctx) {
  const out = [], { free, extra } = graceHeads(ctx);
  const none = extra.filter((x) => !ctx.pos.get(x.n.u).small), title = (l) => (l.length > 1 ? tr`${l.length} Vorschlagsnoten löschen` : tr`Vorschlagsnote ${name(l[0].n.pitch)} löschen`);
  const drop = (l) => E.removeNotes(ctx.reading, new Set(l.map((x) => x.n.u)));
  if (none.length) out.push({ kind: 'grace', reading: drop(none), rank: 82, sure: true, title: title(none), why: tr('Kein kleiner Kopf an dieser Stelle zu erkennen') });
  if (extra.length > none.length) out.push({ kind: 'grace', reading: drop(extra), rank: 57, sure: false, title: title(extra), why: tr('Kein kleiner Kopf deutlich zu erkennen') });
  // Fehlende: aufeinanderfolgende kleine Köpfe gehören zur selben Hauptnote
  const runs = [];
  for (const h of free.sort((a, b) => a.staff - b.staff || a.x - b.x)) { const r = runs[runs.length - 1], l = r?.[r.length - 1]; if (l && l.staff === h.staff && h.x - l.x < 3 * ctx.s) r.push(h); else runs.push([h]); }
  for (const run of runs) {
    const staff = run[0].staff + 1, right = run[run.length - 1].x;
    const main = ctx.voices.filter((o) => o.staff === staff).flatMap((o) => events(o.v).filter((e) => !e.rest && !e.grace).map((e) => ({ ...o, e, x: median(e.notes.map((n) => ctx.pos.get(n.u)?.x).filter((v) => v !== undefined)) })))
      .filter((o) => o.x !== null && o.x > right + 0.4 * ctx.s && o.x < right + 4.5 * ctx.s).sort((a, b) => a.x - b.x)[0];
    if (!main) continue;
    const cols = [];
    for (const h of run) { const c = cols[cols.length - 1]; if (c && h.x - c[0].x < 0.6 * ctx.s) c.push(h); else cols.push([h]); }
    const duration = cols.length > 1 ? '16th' : 'eighth';
    const add = cols.flatMap((c) => c.map((h, j) => { const p = pitchOfHead(ctx, h); return { pitch: p.pitch, clef: p.clef, duration, dots: 0, chord: j > 0, grace: true, tuplet: 0, tie: 'none' }; }));
    const odd = !ctx.glyphs && run.some((h) => { const g = ctx.signAt(h.staff, h.x, h.y); return g.alter !== null || g.p < 0.9; }), note = odd ? ` ${tr('Davor steht vielleicht ein Vorzeichen, bitte selbst prüfen.')}` : '';
    const v = main.v.slice(); v.splice(v.indexOf(main.e.notes[0]), 0, ...add);
    out.push({ kind: 'grace', staff, reading: E.tag(replaceVoice(ctx.reading, staff, main.voice, v)), rank: 81, sure: !odd && !run.some((h) => h.short) && main.e.notes.some((n) => ctx.pos.get(n.u)?.check === 'ok'), title: add.length > 1 ? tr`${add.length} Vorschlagsnoten vor ${name(main.e.notes[0].pitch)} ergänzen` : tr`Vorschlagsnote ${name(add[0].pitch)} vor ${name(main.e.notes[0].pitch)} ergänzen`, why: (add.length > 1 ? tr`Kleine Köpfe im Druck: ${list(add.map((n) => name(n.pitch)))}.` : tr`Kleiner Kopf im Druck: ${name(add[0].pitch)}.`) + note });
  }
  return out;
}
const BIG = new Set(['half', 'whole']); // hohle Köpfe findet die Pixelprüfung nicht sicher

/** Stimme, die nichts Eigenes enthält. */
export function voiceRepairs(ctx) {
  const out = [], { free } = claims(ctx);
  // Lange Note, wo ein gefüllter Kopf gedruckt ist
  const filled = (n) => BIG.has(n.duration) && ctx.printed.some((h) => h.score >= 0.97 && h.clear && h.k === E.stepOf(n.pitch, n.clef) && Math.abs(h.x - ctx.pos.get(n.u).x) < 0.8 * ctx.s);
  for (const x of ctx.voices) {
    const st = ctx.reading.staves.find((s) => s.staff === x.staff);
    if (st.voices.length < 2) continue;
    const mine = x.v.filter((n) => !E.isRest(n) && !n.grace), on = onsets(x.v);
    const others = ctx.voices.filter((y) => y.staff === x.staff && y !== x), rest = !mine.length;
    // doppelt: derselbe Ton in derselben Spalte in einer anderen Stimme
    const twice = mine.filter((n) => others.some((y) => y.v.some((m) => m.pitch === n.pitch && ctx.pos.has(m.u) && ctx.pos.has(n.u) && Math.abs(ctx.pos.get(m.u).x - ctx.pos.get(n.u).x) < 0.8 * ctx.s))
      && !free.some((h) => h.staff === x.staff - 1 && h.k === E.stepOf(n.pitch, n.clef) && Math.abs(h.x - ctx.pos.get(n.u).x) < 5 * ctx.s));
    const none = mine.filter((n) => !twice.includes(n) && (ctx.pos.get(n.u)?.check === 'nohead' || (BIG.has(n.duration) && ctx.pos.get(n.u)?.check !== 'ok')));
    const broken = !near(x.sum, ctx.want) && others.some((y) => near(y.sum, ctx.want));
    if (!rest && twice.length + none.length < mine.length) continue;
    if (!rest && !broken && twice.length) continue; // zwei volle Stimmen dürfen sich einen Kopf teilen
    out.push({ kind: 'voice', reading: E.removeVoice(ctx.reading, x.staff, x.voice), rank: rest ? 55 : 85, sure: !rest && broken && (none.length > 0 || twice.every(filled)), title: tr`Zeile ${x.staff}: Stimme ${x.voice + 1} löschen`, why: rest ? tr('Sie enthält nur Pausen') : tr`${list(mine.map((n) => name(n.pitch)))} auf Zählzeit ${ctx.beat(on[x.v.indexOf(mine[0])])}: ${twice.length ? tr('schon in der anderen Stimme') : tr('kein Kopf gedruckt')}` });
  }
  return out;
}

/** Haltebögen: Bogen im Bild zwischen zwei gleichen Tönen, oder ein Akkord ist nur teilweise übergebunden. */
export function tieRepairs(ctx) {
  const open = [], arcs = [];
  for (const x of ctx.voices) {
    const evs = events(x.v).filter((e) => !e.grace);
    evs.forEach((e, i) => {
      const next = evs[i + 1];
      for (const n of e.notes) {
        if (E.isRest(n) || n.tie === 'start' || n.tie === 'both' || ctx.pos.get(n.u)?.check !== 'ok') continue;
        const m = next?.notes.find((o) => o.pitch === n.pitch), a = ctx.pos.get(n.u), b = m && ctx.pos.get(m.u);
        if (next ? b?.check === 'ok' && b.x - a.x > 1.5 * ctx.s && ctx.arc(x.staff - 1, a, b) : near(e.on + e.q, ctx.want) && ctx.arc(x.staff - 1, a, null)) arcs.push({ n, last: !next });
      }
      if (!next || !e.notes.some((n) => n.tie === 'start' || n.tie === 'both')) return;
      for (const n of e.notes) if (n.tie !== 'start' && n.tie !== 'both' && next.notes.some((m) => m.pitch === n.pitch)) open.push(n);
    });
  }
  const out = arcs.length ? [{ kind: 'tie', reading: E.setTies(ctx.reading, new Set(arcs.map((a) => a.n.u)), true), rank: 63, sure: false, title: tr`Haltebogen ab ${list([...new Set(arcs.map((a) => name(a.n.pitch)))])}`, why: arcs.every((a) => a.last) ? tr('Im Bild geht ein Bogen in den nächsten Takt') : tr('Bogen zwischen zwei gleichen Tönen im Bild; könnte auch ein Bindebogen sein') }] : [];
  const more = open.filter((n) => !arcs.some((a) => a.n === n));
  if (more.length) out.push({ kind: 'tie', reading: E.setTies(ctx.reading, new Set(more.map((n) => n.u)), true), rank: 60, sure: false, title: tr`Haltebogen auch für ${list([...new Set(more.map((n) => name(n.pitch)))])}`, why: tr('Der andere Ton im Akkord ist schon übergebunden') });
  return out;
}

/**
 * Vorzeichen und 8va hängen an der Lage der Köpfe; ändert sich die durch den Vorschlag, kann derselbe Vorschlag
 * noch einmal nötig sein. Deshalb wiederholen, bis er nichts mehr ändert. `facts(reading)` legt neu.
 */
export function settle(repair, facts) {
  let r = repair.reading;
  if (!repair.key) return r;
  for (let i = 0; i < 3; i++) {
    const ctx = makeContext(facts(r)), again = (repair.kind === 'sign' ? accidentalRepairs : ottavaRepairs)(ctx).find((o) => o.key === repair.key);
    if (!again) break;
    r = again.reading;
  }
  return r;
}

/** Alle Vorschläge, der am besten belegte zuerst. Vorschläge, die zum selben Ergebnis führen, nur einmal. */
export function findRepairs(input) {
  const ctx = makeContext(input), all = [];
  for (const f of [clefRepairs, accidentalRepairs, ottavaRepairs, joinRepairs, tupletRepairs, rebuildRepairs, octaveRepairs, voiceRepairs, secondVoiceRepairs, headRepairs, graceRepairs, smallNoteRepairs, valueRepairs, tieRepairs]) all.push(...f(ctx));
  // Ist die Stelle gefunden, an der die Zeit fehlt, führen andere Notenwerte und Füllpausen nur in die Irre
  if (all.some((r) => r.kind === 'small' && r.sure)) for (let i = all.length - 1; i >= 0; i--) if (all[i].kind === 'value') all.splice(i, 1);
  // Liegt eine ganze Zeile daneben, sind fehlende und überzählige Einzelköpfe nur Folgen davon
  const big = new Set(all.filter((r) => r.sure && ['ottava', 'octave', 'clef', 'rebuild', 'join'].includes(r.kind)).map((r) => r.staff));
  for (let i = all.length - 1; i >= 0; i--) if (['add', 'delete', 'move'].includes(all[i].kind) && big.has(all[i].staff)) all.splice(i, 1);
  const same = JSON.stringify(plain(ctx.reading)), seen = new Set([same]), out = [];
  for (const r of all.sort((a, b) => (b.sure ? 100 : 0) + b.rank - (a.sure ? 100 : 0) - a.rank)) {
    const key = JSON.stringify(plain(r.reading));
    if (seen.has(key)) continue;
    seen.add(key); out.push(r);
  }
  return out;
}
const plain = (r) => r.staves.map((s) => s.voices.map((v) => v.map((n) => [n.pitch, n.duration, n.dots, n.chord, n.grace, n.tuplet, n.tie, n.clef?.sign, n.clef?.octaveChange || 0])));
