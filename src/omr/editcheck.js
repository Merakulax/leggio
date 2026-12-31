/**
 * Leggio – was zwischen Lesung und Druck noch offen ist, für die Zeile unter dem Bild im Takt-Editor. Rechnet auf
 * dem Kontext aus repairs.js (makeContext). Hier wird gezählt und nichts entwarnt: Vorschlagsnoten, Bögen und
 * Pausen prüft niemand. Läuft ohne DOM.
 */

import { parsePitch } from './correct.js';
import * as E from './readingedit.js';
import { accidentalRepairs, conflicts } from './repairs.js';

const EPS = 1e-6;

/**
 * Noten, vor denen im Druck ein anderes Vorzeichen gilt als gelesen. Mehr als die Vorschläge aus repairs.js: Ein
 * gedrucktes Zeichen gilt auch dann weiter, wenn vor einer späteren Note nur undeutlich etwas zu sehen ist.
 * @returns {Map<string, number>} Kennung → Alteration laut Druck
 */
export function signDiffs(ctx) {
  const out = new Map(), state = new Map(), now = new Map(E.allNotes(ctx.reading).map(({ n }) => [n.u, n.pitch]));
  const notes = E.allNotes(ctx.reading).filter(({ n }) => !E.isRest(n) && !n.grace && !['nohead', 'offstep', undefined].includes(ctx.pos.get(n.u)?.check))
    .map((o) => ({ ...o, x: ctx.pos.get(o.n.u).x, k: E.stepOf(o.n.pitch, o.n.clef), p: parsePitch(o.n.pitch), sign: ctx.signs.get(o.n.u) || { alter: null, p: 0 } })).sort((a, b) => a.x - b.x);
  // Zwei Köpfe dicht übereinander: Das Zeichen des einen wird leicht auch beim anderen gelesen
  const shared = (o) => !ctx.glyphs && notes.some((q) => q !== o && q.staff === o.staff && Math.abs(q.x - o.x) < 1.6 * ctx.s && Math.abs(q.k - o.k) <= 2 && q.sign.alter !== null);
  for (const o of notes) {
    const key = `${o.staff}:${o.k}:${o.n.clef.sign}`, { alter, p } = o.sign;
    if (alter !== null && (p > 0.8 || alter === -2) && !shared(o)) state.set(key, alter);
    else if (!state.has(key) || o.p.alter !== E.keyAlter(o.p.step, ctx.fifths) || (alter !== null && alter !== state.get(key) && p > 0.5)) continue;
    if (state.get(key) !== o.p.alter) out.set(o.n.u, state.get(key));
  }
  for (const r of accidentalRepairs(ctx)) for (const { n } of E.allNotes(r.reading)) if (now.has(n.u) && now.get(n.u) !== n.pitch) out.set(n.u, parsePitch(n.pitch).alter);
  return out;
}

/**
 * Offene Abweichungen.
 * @param {Array} free gedruckte Köpfe ohne Note (freeHeads)
 * @param {Map} signs aus signDiffs
 * @returns {{heads:Array, lost:string[], signs:string[], length:Array<{staff:number, voice:number, d:number}>, order:boolean, none:boolean}}
 *   order = im Bild steht nacheinander, was gleichzeitig klingt, oder umgekehrt
 */
export function openPoints(ctx, free, signs) {
  const lost = E.allNotes(ctx.reading).filter(({ n }) => !E.isRest(n) && ['nohead', 'offstep'].includes(ctx.pos.get(n.u)?.check)).map(({ n }) => n.u);
  const length = [];
  for (const st of ctx.reading.staves) {
    const mine = ctx.voices.filter((v) => v.staff === st.staff), full = mine.some((v) => Math.abs(v.sum - ctx.want) < EPS);
    // Eine Nebenstimme darf früher aufhören, aber keine darf über den Takt hinausgehen
    for (const v of mine) if (v.sum > ctx.want + EPS || (!full && v.sum < ctx.want - EPS)) length.push({ staff: v.staff, voice: v.voice, d: v.sum - ctx.want });
  }
  const order = conflicts(ctx.reading, ctx) > 0;
  return { heads: free, lost, signs: [...signs.keys()], length, order, none: !order && !free.length && !lost.length && !signs.size && !length.length };
}

/** Kennung eines Vorschlags, die eine Neuberechnung übersteht (der Name einer Vorschlagsnote ändert sich mit Oktave und Vorzeichen). */
export const repairId = (f) => [f.kind, f.staff ?? '', f.key ?? (f.kind === 'grace' ? '' : f.title)].join('|');

/**
 * Genau die angezeigten sicheren Vorschläge nacheinander anwenden. Nach jedem ändert sich die Lage, deshalb wird neu
 * gerechnet; was dabei erst neu entsteht oder nicht mehr als sicher gilt, bleibt liegen.
 * @param {Array} shown sichere Vorschläge aus der Liste
 * @param {(reading:object) => Array} find Vorschläge zu einer Lesung
 * @param {(repair:object) => object} apply fertige Lesung eines Vorschlags
 */
export function applyShown(reading, shown, find, apply) {
  const left = new Set(shown.map(repairId));
  let r = reading, todo = shown;
  while (left.size) {
    const f = todo.find((x) => x.sure && left.has(repairId(x)));
    if (!f) break;
    left.delete(repairId(f));
    r = apply(f);
    if (left.size) todo = find(r);
  }
  return r;
}
