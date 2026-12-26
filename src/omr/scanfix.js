/**
 * Leggio – nach dem Einlesen eines Scans die Triolen ohne gedruckte 3 ergänzen, Takt für Takt (Rechnung: scanrhythm.js).
 *
 * Angefasst werden nur Takte, die nicht aufgehen oder in denen Untereinanderstehendes nicht zugleich klingt. Übernommen
 * wird eine Lesung nur, wenn sie danach überall zum Bild passt, mit wenigen Eingriffen auskommt und keine zweite fast
 * genauso gut ist. Außerdem muss das Stück mehrere solche Triolen haben: Eine einzelne ist meist ein anderer Lesefehler.
 * Rechnet einige Sekunden je Stück und macht darum zwischen den Takten Pausen. Läuft ohne DOM.
 */

import { applyCorrection, currentReading, diffReadings } from './correct.js';
import { writeClefs } from './clefmarks.js';
import { gatherFacts, readMarks } from './editfacts.js';
import { extractNotes } from './notes.js';
import { writeHeads } from './printhead.js';
import { idsOf, tag } from './readingedit.js';
import { conflicts, makeContext } from './repairs.js';
import { solveRhythm } from './scanrhythm.js';

export const ACCEPT = { cost: 4, margin: 0.25, measures: 3, alone: 2 };
const LENGTH = new Set(['over', 'short', 'voice']), FAIL = 8, LOOK = 6;

const quartersOf = ([beats, type]) => (beats * 4) / type;
/** In 3/8, 6/8, 9/8, 12/8 ist die Dreierteilung der Normalfall und steht ohne Triolen da. */
const binary = ([beats, type]) => type <= 4 || beats % 3 !== 0;

/** Lesung mit dem Schlüssel je Note, wie im Takt-Editor. */
function readingOf(xmlText, extracted, mi) {
  const m = extracted.measures[mi], reading = tag(currentReading(xmlText, extracted, mi), m.clefs), ids = idsOf(reading, m), byId = new Map(m.notes.map((n) => [n.id, n]));
  for (const s of reading.staves) s.voices.forEach((v, voice) => v.forEach((n, i) => { const o = byId.get(ids.get(`${s.staff}:${voice}:${i}`)); if (o?.clef) n.clef = { ...o.clef }; }));
  return reading;
}

/**
 * Was im Bild steht, je Takt einmal zusammengetragen (gatherFacts).
 * @returns {(mi:number) => object|null}  null: Der Takt hat keinen Platz auf der Seite
 */
export function factsFor({ xmlText, extracted, placed, pages, images, assignment }) {
  const cache = new Map();
  const starts = (page) => () => pages[page - 1].systems.flatMap((sys, si) => {
    const first = assignment.boxes.findIndex((b) => b && b.page === page && b.system === si);
    return first < 0 ? [] : sys.staffIdx.map((k, i) => ({ sign: extracted.measures[first].clefs[i]?.sign, st: pages[page - 1].staves[k], x0: sys.x0 })).filter((q) => q.sign);
  });
  return (mi) => {
    if (!cache.has(mi)) {
      const pm = placed[mi], m = extracted.measures[mi], img = pm?.box && images[pm.page - 1];
      const ok = img && pm.staves.length === extracted.staffCount && pm.status !== 'staves';
      const reading = ok && readingOf(xmlText, extracted, mi);
      cache.set(mi, ok ? gatherFacts({ reading, timeSig: m.timeSig, fifths: m.keyFifths || 0, pm, measure: m, img, marks: readMarks({ pm, img, pg: pages[pm.page - 1], starts: starts(pm.page) }) }) : null);
    }
    return cache.get(mi);
  };
}

/**
 * Taktarten, die homr nur aus zu langen Takten geschlossen hat (4/4 mit Triolen wird 5/4 oder 11/8): Sind mehr
 * Takte so lang wie nach der vorigen Taktart, oder geht mit ihr alles deutlich leichter auf, gilt sie weiter.
 * @returns {Array<{measureIndex:number, beats:number, type:number}>|null} alle gültigen Taktarten, null = nichts zu ändern
 */
export function trueTimes(measures, rhythm, look, known = new Map()) {
  /** Wie viele Takte sind so, wie sie gelesen sind, in jeder Zeile genau so lang? */
  const fits = (from, to, q) => rhythm.measures.slice(from, to).filter((m, i) => { if (known.has(from + i)) return Math.abs(known.get(from + i) - q) < 1e-3; const ends = new Map(); for (const v of m.voices) ends.set(v.staff, Math.max(ends.get(v.staff) || 0, v.end)); return ends.size && [...ends.values()].every((e) => Math.abs(e - q) < 1e-3); }).length;
  const times = measures.flatMap((m, mi) => (mi && m.timeSig.join() === measures[mi - 1].timeSig.join() ? [] : [{ measureIndex: mi, beats: m.timeSig[0], type: m.timeSig[1] }]));
  const out = times.slice(0, 1);
  for (const [i, t] of times.entries()) {
    if (!i) continue;
    const was = out.at(-1), a = [was.beats, was.type], b = [t.beats, t.type], end = times[i + 1]?.measureIndex ?? measures.length;
    if (quartersOf(a) !== quartersOf(b) && binary(a)) {
      const asOld = fits(t.measureIndex, end, quartersOf(a)), asNow = fits(t.measureIndex, end, quartersOf(b));
      let old = 0, now = 0;
      if (asOld === asNow) for (let mi = t.measureIndex; mi < Math.min(end, t.measureIndex + LOOK); mi++) { old += Math.min(FAIL, look(mi, a)?.cost ?? FAIL); now += Math.min(FAIL, look(mi, b)?.cost ?? FAIL); }
      if (asOld > asNow || old < 0.75 * now) continue;
    }
    if (a.join() !== b.join()) out.push(t);
  }
  return out.length < times.length ? out : null;
}

/**
 * @param {{xmlText:string, extracted:object, placed:Array, pages:Array, images:Array, assignment:object, rhythm:object, skip?:(mi:number)=>boolean, keep?:(mi:number)=>boolean, known?:Map<number, number>, pause?:(done:number)=>Promise<void>}} o
 *   placed = layoutNotes, pages = Seitenanalysen, rhythm = checkRhythm; skip: Takte, an denen jemand gearbeitet hat;
 *   keep: Takte, die mitzählen, aber nicht geändert werden;
 *   known: Taktlängen in Vierteln, die schon eine andere Lesung ergeben hat (offene Vorschläge von Claude);
 *   pause: wird nach jedem Takt abgewartet, done = Anteil 0..1
 * @returns {Promise<{xml:string, changed:Map<number, {before:object, reading:object, diff:Array}>, times:Array<number>}>} times: Takte mit entfernter Taktart
 */
export async function restoreTriplets({ xmlText, extracted, placed, pages, images, assignment, rhythm, skip = () => false, keep = () => false, known = new Map(), pause = async () => {} }) {
  const none = { xml: xmlText, changed: new Map(), times: [] }, count = extracted.measures.length;
  if (!extracted.measures.some((m) => binary(m.timeSig))) return none;
  const factsOf = factsFor({ xmlText, extracted, placed, pages, images, assignment });
  const look = (mi, timeSig) => { const f = factsOf(mi); return f && solveRhythm(makeContext({ ...f, timeSig })); };

  for (let mi = 0; mi < count; mi++) { factsOf(mi); await pause((0.8 * (mi + 1)) / count); }
  let times = trueTimes(extracted.measures, rhythm, look, known);
  const found = new Map();
  let k = 0;
  for (const [mi, m] of extracted.measures.entries()) {
    await pause(0.8 + (0.2 * mi) / count);
    while (times?.[k + 1]?.measureIndex <= mi) k++;
    const timeSig = times ? [times[k].beats, times[k].type] : m.timeSig, moved = timeSig.join() !== m.timeSig.join();
    if (skip(mi) || !binary(timeSig) || m.implicit) continue;
    const wrong = moved || LENGTH.has(rhythm.measures[mi]?.status), f = placed[mi]?.box ? factsOf(mi) : null;
    if (!f || (!wrong && !conflicts(f.reading, makeContext({ ...f, timeSig })))) continue;
    const r = look(mi, timeSig);
    if (!r || r.clashes || r.cost > ACCEPT.cost || r.margin < ACCEPT.margin) continue;
    const diff = diffReadings(f.reading, r.reading);
    if (diff.some((d) => (d.from || d.to).pitch !== 'rest' || (d.to && d.to.pitch !== 'rest'))) found.set(mi, { before: f.reading, reading: r.reading, diff, triplets: r.triplets, alone: !moved && r.cost <= ACCEPT.alone && rhythm.measures[mi]?.status === 'over' });
  }
  // Ohne genug Triolen im Stück bleibt nur, was für sich allein sicher ist: ein zu langer Takt, der mit wenig Eingriff aufgeht
  if ([...found.values()].filter((r) => r.triplets).length < ACCEPT.measures) {
    times = null;
    for (const [mi, r] of [...found]) if (!r.alone) found.delete(mi);
    if (!found.size) return none;
  }
  let xml = times ? writeHeads(xmlText, extracted, { times, keys: [], clefs: [] }) : xmlText;
  for (const mi of [...found.keys()]) if (keep(mi)) found.delete(mi);
  for (const [mi, { reading }] of found) xml = writeClefs(applyCorrection(xml, extracted, mi, reading).xml, mi, reading);
  return { xml, changed: found, times: times ? extracted.measures.filter((m, mi) => mi && m.timeSig.join() !== extracted.measures[mi - 1].timeSig.join() && !times.some((t) => t.measureIndex === mi)).map((m) => m.index) : [] };
}
