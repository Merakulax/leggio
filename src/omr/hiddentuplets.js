/**
 * Leggio – N-tolen, über denen keine Ziffer steht.
 *
 * Läuft eine Triolenbewegung weiter, lassen viele Ausgaben die 3 nach den ersten Gruppen weg. Dann geht der Takt mit den
 * gedruckten Werten nicht auf. Hier stehen die Annahmen, die printread.js der Reihe nach ausprobiert: Gruppen derselben
 * Art (Zeile, Halsrichtung, Notenwert) sind gemeinsam Triolen oder keine. Ob eine stimmt, entscheidet die Rechnung:
 * Der Takt muss genau aufgehen, und was untereinander steht, muss zugleich klingen. Läuft ohne DOM.
 */

const EPS = 1e-6;

/** Eine Folge restlos in Dreiergruppen des kleinsten Werts teilen: [[e, e, e], …], sonst null. */
function thirds(list, value) {
  const unit = Math.min(...list.map(value)), out = [];
  if (!list.length || unit > 1) return null;
  let run = [], sum = 0;
  for (const e of list) {
    run.push(e); sum += value(e);
    if (sum > 3 * unit + EPS) return null;
    if (sum > 3 * unit - EPS) { out.push(run); run = []; sum = 0; }
  }
  return run.length || out.some((r) => r.length < 2) ? null : out;
}

/** Alle Teilmengen (höchstens 8 Mengen), kleine zuerst. */
function* subsets(sets) {
  const n = Math.min(sets.length, 8), masks = Array.from({ length: 2 ** n - 1 }, (_, i) => i + 1), bits = (m) => m.toString(2).split('1').length;
  for (const m of masks.sort((a, b) => bits(a) - bits(b))) yield sets.filter((_, i) => m & (1 << i)).flat();
}

/**
 * Annahmen für Duolen in 6/8, 9/8 und 12/8: Welche Noten und Pausen ohne Punkt dauern in Wahrheit wie punktiert?
 * @returns {Iterable<Array>} je Annahme die Ereignisse
 */
export function* hiddenDuplets(events) {
  const kinds = new Map();
  for (const e of events) {
    if (e.dots || e.tuplet || e.slash || !['quarter', 'eighth', '16th'].includes(e.duration)) continue;
    const key = e.group || `${e.rest ? 'p' : e.up}|${e.rest ? e.staff : e.staff0}|${e.duration}`;
    kinds.set(key, [...(kinds.get(key) || []), e]);
  }
  yield* subsets([...kinds.values()]);
}

/**
 * @param {Array} events  Akkorde und Pausen eines Takts nach x
 * @param {Array<Array>} groups  Balkengruppen
 * @param {(e:object)=>number} value  gedruckter Wert in Vierteln
 * @returns {Iterable<Array<Array>>} Annahmen: jede eine Liste von Dreiergruppen, die wahrscheinlichsten zuerst
 */
export function* hiddenTuplets(events, groups, value) {
  const staffOf = (e) => (e.rest ? e.staff : e.staff0), kinds = new Map();
  for (const g of groups) {
    const own = g.filter((e) => !e.tuplet);
    if (!own.length) continue;
    const first = events.indexOf(own[0]), last = events.indexOf(own.at(-1)), free = (e) => e.rest && !e.slash && !e.tuplet && staffOf(e) === staffOf(own[0]);
    const inside = events.filter((e, i) => own.includes(e) || (i > first && i < last && free(e)));
    const before = events.slice(0, first).filter((e) => staffOf(e) === staffOf(own[0])).at(-1), after = events.slice(last + 1).find((e) => staffOf(e) === staffOf(own[0]));
    const parts = [own, inside, before && free(before) && [before, ...inside], after && free(after) && [...inside, after]].reduce((hit, l) => hit || (l && thirds(l, value)), null);
    if (!parts) continue;
    const kind = `${staffOf(own[0])}|${own[0].up}|${Math.min(...own.map(value))}`;
    kinds.set(kind, [...(kinds.get(kind) || []), parts]);
  }
  yield* subsets([...kinds.values()].map((l) => l.flat()));
  const single = [...kinds.values()].flat();
  if (single.length > kinds.size) yield* subsets(single);
}
