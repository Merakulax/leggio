/**
 * Leggio – Vorschlag zum Vergleichen: der Takt, wie er jetzt gelesen ist, und wie Claude ihn liest, beide frisch
 * gesetzt. So steht neben dem Druck etwas, das genauso aussieht, statt farbiger Köpfe, die ihn verdecken.
 * Hinter jeder geänderten Note liegt ein Fleck: rot in der alten Fassung, grün in der neuen.
 */

import { createEngraver } from '../edit/engrave.js';
import { bowCurve, bowsOf, compareBows, curvePath } from './bows.js';
import { applyCorrection, findNote } from './correct.js';
import { extractNotes } from './notes.js';

const NS = 'http://www.w3.org/2000/svg';
const draw = (name, attrs) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
let engraver = null;

/** Gesetzte Köpfe den Noten der Partitur zuordnen, in der Form, die bows.js kennt. */
function layOut({ staves, heads }, measure) {
  const left = new Set(heads);
  const notes = measure.notes.flatMap((n) => {
    const off = (h) => Math.abs(h.onset - n.onset);
    const near = [...left].filter((h) => h.staff === n.staff && h.rest === n.rest && h.grace === n.grace && (n.grace || off(h) < 1e-2) && (n.rest || h.midi === n.midi)).sort((a, b) => off(a) - off(b))[0];
    if (!near) return [];
    left.delete(near);
    return [{ id: n.id, note: n, staff: n.staff, rest: n.rest, grace: n.grace, x: near.x, y: near.y }];
  });
  return { notes, staves };
}

/**
 * @param {{xml:string, extracted:object, mi:number, reading:object, diff:Array}} o  xml und extracted: jetziger Stand
 * @returns {Promise<{now:string, then:string}>} zwei SVG als Text
 */
export async function proofPictures({ xml, extracted, mi, reading, diff }) {
  engraver ??= createEngraver({ autoBeam: true }).catch((e) => { engraver = null; throw e; });
  const engrave = await engraver, next = applyCorrection(xml, extracted, mi, reading).xml, sides = [[xml, extracted, 'from'], [next, extractNotes(next), 'to']];
  const pics = sides.map(([text, ex]) => { const pic = engrave(text, mi); return { ...pic, measure: ex.measures[mi], pm: layOut(pic, ex.measures[mi]) }; });
  const { extra, fresh } = compareBows(pics[0].pm, pics[1].pm);
  const [now, then] = pics.map(({ canvas, view, measure, pm }, i) => {
    const side = sides[i][2], used = new Set(), back = draw('g', { class: 'proof-marks' });
    for (const d of diff) {
      if (d.kind === 'moved' && d.from.value === d.to.value) continue; // rückt nur mit
      if (d.kind === 'tie' || !d[side]) continue; // den Bogen selbst sieht man unten
      const note = findNote(measure, d.staff, d[side], used), at = note && pm.notes.find((n) => n.id === note.id);
      if (!at) continue;
      used.add(note.id);
      back.append(draw('ellipse', { cx: at.x, cy: at.rest ? (pm.staves[at.staff].top + pm.staves[at.staff].bottom) / 2 : at.y, rx: 13, ry: at.rest ? 18 : 11 }));
    }
    canvas.prepend(back);
    for (const bow of bowsOf(pm)) if (bow.kind === 'tie') canvas.append(draw('path', { d: curvePath(bowCurve(bow, view.box, view.s)), class: (i ? fresh : extra).has(bow.key) ? 'proof-tie changed' : 'proof-tie' }));
    canvas.setAttribute('class', `proof-${i ? 'then' : 'now'}`);
    canvas.setAttribute('aria-hidden', 'true');
    return canvas.outerHTML;
  });
  return { now, then };
}
