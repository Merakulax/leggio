/**
 * Leggio – nach dem Einlesen eines Scans Haltebögen und 8va-Linien mit dem Bild vergleichen.
 *
 * homr kennt nur einen Bogen für Binde- und Haltebögen und verliert Haltebögen oft am Taktstrich und am Zeilenende. Und es
 * meldet mitunter eine 8va, wo keine gedruckt ist; dann steht der Rest der Zeile eine Oktave zu hoch. Beides sieht man im
 * Bild. Geändert wird nur, was dort eindeutig ist (Messwerte: docs/WERKSTATT.md, „Scanprobe“). Läuft ohne DOM.
 */
import { writeClefs } from './clefmarks.js';
import { applyCorrection, diffReadings, parsePitch, quarters } from './correct.js';
import { dashChains } from './printmarks.js';
import { allNotes, groups, isRest, mapNotes, setAlter, setOttava, setTies, stepOf } from './readingedit.js';
import { makeContext, octaveRepairs } from './repairs.js';
import { factsFor } from './scanfix.js';
import { staffAt } from './staffdetect.js';

const EPS = 1e-6;
const ties = (n) => n.tie === 'start' || n.tie === 'both';
/** Anschläge einer Stimme mit Einsatz und Ende. */
function spans(v) {
  let t = 0;
  return groups(v).filter((g) => !g.grace).map((g) => { const on = t; t += quarters(g.notes[0]); return { notes: g.notes, on, end: t }; });
}

/** Strichlinien über (dir 1) oder unter (−1) einer Zeile (1-basiert) eines Takts. */
function chainsAt({ pm, pages, images }, staff, dir) {
  const pg = pages[pm.page - 1], sys = pg.systems[pm.system], s = sys.spacing, x = (pm.box.x0 + pm.box.x1) / 2;
  const own = staffAt(pg.staves[sys.staffIdx[staff - 1]], x), k = staff - 1 - dir, beside = sys.staffIdx[k] === undefined ? null : staffAt(pg.staves[sys.staffIdx[k]], x);
  const outer = pg.systems[pm.system - dir];
  const [y0, y1] = dir > 0
    ? [Math.max(own.top - 9 * s, beside ? beside.bottom + 0.6 * s : outer ? outer.bottom + s : 0), own.top - 0.6 * s]
    : [own.bottom + 0.6 * s, Math.min(own.bottom + 9 * s, beside ? beside.top - 0.6 * s : outer ? outer.top - s : Infinity)];
  return dashChains(images[pm.page - 1], pm.box.x0 - 2 * s, pm.box.x1 + 2 * s, y0, y1, s);
}

/**
 * 8va und 8vb, zu denen im Bild keine Strichlinie steht, zurücknehmen; hört die Linie mitten im Takt auf, gilt sie bis dort.
 * @returns {Map<number, object>} Takt → neue Lesung
 */
export function falseOctaves({ extracted, placed, pages, images }, factsOf) {
  const out = new Map(), count = extracted.measures.length;
  for (let staff = 1; staff <= extracted.staffCount; staff++) for (const dir of [1, -1]) {
    const under = (mi) => { const f = factsOf(mi); return f ? allNotes(f.reading).filter((x) => x.staff === staff && !isRest(x.n) && Math.sign(x.n.clef?.octaveChange || 0) === dir) : []; };
    for (let from = 0; from < count; from++) {
      if (!under(from).length) continue;
      let to = from;
      while (to + 1 < count && under(to + 1).length) to++;
      const chains = [];
      for (let mi = from; mi <= to; mi++) chains.push(chainsAt({ pm: placed[mi], pages, images }, staff, dir));
      let last = chains.findLastIndex((c) => c.length);
      // Steht nur am Ende etwas Gestricheltes, war es die Wellenlinie eines Trillers
      if (chains.slice(0, last + 1).filter((c) => c.length).length < (last + 1) / 2) last = -1;
      for (let mi = from; mi <= to; mi++) {
        const f = factsOf(mi), i = mi - from, x1 = i === last ? Math.max(...chains[i].map((c) => c.x1)) + 0.9 * f.s : i < last ? Infinity : -Infinity;
        // Ein kurzer Rest einer Linie sagt nichts darüber, wo sie endet
        if (i === last && !chains[i].some((c) => c.n >= 5)) continue;
        const drop = under(mi).filter((x) => { const p = f.pos.get(x.n.u); return p && p.x > x1; });
        if (drop.length) out.set(mi, setOttava(out.get(mi) || f.reading, new Set(drop.map((x) => x.n.u)), 0, f.fifths));
      }
      from = to;
    }
  }
  return out;
}

/**
 * Haltebögen über den Taktstrich, die im Bild stehen, aber nicht gelesen sind. Innerhalb eines Takts ist ein Bogen
 * zwischen zwei gleichen Tönen meist ein Bindebogen, dort bleibt es bei der Lesung.
 * @returns {Array<{mi:number, u:number, pitch:string}>}  Note, die gebunden wird; pitch: So heißt der Ton danach auch
 */
export function missingTies({ extracted, placed }, factsOf) {
  const out = [];
  for (let mi = 0; mi + 1 < extracted.measures.length; mi++) {
    const f = factsOf(mi), g = factsOf(mi + 1);
    if (!f || !g) continue;
    const ctx = makeContext(f), next = makeContext(g), a = placed[mi], b = placed[mi + 1], line = a.page === b.page && a.system === b.system;
    const firsts = g.reading.staves.flatMap((s) => s.voices.flatMap((v) => (spans(v)[0]?.notes || []).filter((n) => !isRest(n)).map((n) => ({ n, staff: s.staff }))));
    for (const s of f.reading.staves) for (const v of s.voices) for (const e of spans(v)) {
      // Nach Vorschlagsnoten (Nachschlag eines Trillers) ist der Bogen ein Bindebogen
      if (Math.abs(e.end - ctx.want) > EPS || groups(v).at(-1).grace) continue;
      for (const n of e.notes) {
        const p = ctx.pos.get(n.u);
        if (isRest(n) || ties(n) || p?.check !== 'ok') continue;
        const to = firsts.find((o) => o.staff === s.staff && o.n.clef.sign === n.clef.sign && stepOf(o.n.pitch, o.n.clef) === stepOf(n.pitch, n.clef)), q = to && next.pos.get(to.n.u);
        if (!to || q?.check !== 'ok') continue;
        const seen = ctx.arc(s.staff - 1, p, line ? q : null) || (line && to.n.pitch === n.pitch && ctx.longArc(s.staff - 1, p, q));
        if (!seen) continue;
        // Nur am Zeilenende fällt das Vorzeichen des ersten Tons weg, ohne dass es neu gedruckt wäre
        if (to.n.pitch !== n.pitch && (line || next.signs.get(to.n.u)?.alter != null)) continue;
        out.push({ mi, u: n.u, to: to.n.u, pitch: n.pitch });
      }
    }
  }
  return out;
}

/** So sicher muss das Netz sein, um homr zu widersprechen: darunter hatte homr fast immer recht (docs/WERKSTATT.md). */
const SURE = 0.99;
/**
 * Vorzeichen, die im Bild deutlich ein anderes sind als gelesen; es gilt auf der Stufe bis zum nächsten im Takt.
 * Wo das Netz gar keines sieht, bleibt es bei der Lesung.
 */
export function wrongSigns(f, reading) {
  const now = new Map(); // Zeile:Stufe:Schlüssel → {was, is}
  const notes = allNotes(reading).filter((x) => !isRest(x.n) && f.pos.has(x.n.u)).map((x) => ({ ...x, x: f.pos.get(x.n.u).x })).sort((a, b) => a.x - b.x);
  let out = reading;
  for (const x of notes) {
    const key = `${x.staff}:${stepOf(x.n.pitch, x.n.clef)}:${x.n.clef.sign}`, g = f.signs.get(x.n.u), alter = parsePitch(x.n.pitch).alter;
    if (g && g.alter !== null) now.set(key, g.alter !== alter && g.p > SURE && !x.n.grace && f.pos.get(x.n.u).check === 'ok' ? { was: alter, is: g.alter } : null);
    const c = now.get(key);
    if (c && alter === c.was) out = setAlter(out, new Set([x.n.u]), c.is);
  }
  return out === reading ? null : out;
}

/** Alles zusammen. @returns {Map<number, object>} Takt → neue Lesung */
export function marksAtImage(o, factsOf, use = () => true) {
  const out = falseOctaves(o, factsOf);
  for (const mi of [...out.keys()]) if (!use(mi)) out.delete(mi);
  for (let mi = 0; mi < o.extracted.measures.length; mi++) {
    const f = use(mi) && factsOf(mi);
    if (!f) continue;
    // Liegen mehrere Anschläge um dieselbe Oktave neben den gedruckten Köpfen, sitzen sie dort
    const high = !out.has(mi) && octaveRepairs(makeContext(f)).find((r) => r.sure), r = high ? high.reading : wrongSigns(f, out.get(mi) || f.reading);
    if (r) out.set(mi, r);
  }
  for (const t of missingTies(o, factsOf)) {
    if (!use(t.mi) || !use(t.mi + 1)) continue;
    const now = (mi) => out.get(mi) || factsOf(mi).reading;
    out.set(t.mi, setTies(now(t.mi), new Set([t.u]), true));
    out.set(t.mi + 1, mapNotes(now(t.mi + 1), new Set([t.to]), (n) => ({ pitch: allNotes(now(t.mi)).find((x) => x.n.u === t.u).n.pitch, tie: ties(n) ? 'both' : 'stop' })));
  }
  return out;
}

/**
 * @param {{xmlText:string, extracted:object, placed:Array, pages:Array, images:Array, assignment:object, skip?:(mi:number)=>boolean, pause?:(done:number)=>Promise<void>}} o
 *   wie bei restoreTriplets; skip: Takte, die so bleiben, wie sie sind
 * @returns {Promise<{xml:string, changed:Map<number, {before:object, reading:object, diff:Array}>}>}
 */
export async function restoreMarks({ skip = () => false, pause = async () => {}, ...o }) {
  const factsOf = factsFor(o), count = o.extracted.measures.length, changed = new Map();
  for (let mi = 0; mi < count; mi++) { factsOf(mi); await pause((mi + 1) / count); }
  let xml = o.xmlText;
  for (const [mi, reading] of [...marksAtImage(o, factsOf, (mi) => !skip(mi))].sort((a, b) => a[0] - b[0])) {
    const before = factsOf(mi).reading, diff = diffReadings(before, reading);
    if (!diff.length) continue;
    changed.set(mi, { before, reading, diff });
    xml = writeClefs(applyCorrection(xml, o.extracted, mi, reading).xml, mi, reading);
  }
  return { xml, changed };
}
