/**
 * Leggio – Marken eines Takts für den Takt-Editor direkt aus den Notenzeichen einer exportierten PDF (pdfglyphs.js),
 * in derselben Form wie die Bildsuche in editfacts.js. Köpfe, Vorzeichen und Schlüssel sind damit genau; Bögen,
 * Hälse, Pausen und 8va-Linien liest weiter die Bildsuche. Läuft ohne DOM.
 */

import { ledgered } from './printmarks.js';
import { staffAt, stepAt } from './staffdetect.js';

/** Zeile und Stufe eines gedruckten Kopfs: Zwischen zwei Zeilen entscheiden die Hilfslinien, sonst (und ohne Bild) der Abstand. */
export function headPlace(img, staves) {
  const step = (staff, x, y) => Math.round(stepAt(staffAt(staves[staff], x), y));
  return (x, y) => {
    const c = staves.map((_, staff) => { const k = step(staff, x, y); return { staff, k, far: Math.max(-k, k - 8, 0) }; }).sort((a, b) => a.far - b.far);
    const { staff, k } = c.find((o) => o.far <= 1) || (img && c.find((o) => ledgered(img, staves[o.staff], o.k, x))) || c[0];
    return { staff, k };
  };
}

/**
 * @param {Array} list Zeichen dieses Systems (systemGlyphs in printcheck.js)
 * @param {number} size übliche Kopfgröße; deutlich kleinere Köpfe sind Vorschlagsnoten
 * @param {{img:object, staves:Array, s:number, box:object}} o
 * @returns {{printed:Array, hollow:Array, small:Array, clefs:Array, cues:Array, signs:Array<{x:number, y:number, alter:number}>}}
 */
export function glyphMarks(list, size, { img, staves, s, box }) {
  const place = headPlace(img, staves);
  const out = { printed: [], hollow: [], small: [], clefs: [], cues: [], signs: [] };
  for (const g of list) {
    const x = g.x + g.w / 2;
    if (g.type === 'head' && x > box.x0 - 0.3 * s && x < box.x1 - 0.3 * s) {
      const { staff, k } = place(x, g.y), h = { staff, k, x, y: g.y };
      if (g.size < 0.8 * size) out.small.push({ ...h, small: true });
      else if (g.shape === 'head') out.printed.push({ ...h, score: 1, clear: true });
      else out.hollow.push({ ...h, stem: g.shape === 'half' });
    } else if (g.type === 'accidental' && x > box.x0 - 0.5 * s && x < box.x1) out.signs.push({ x, y: g.y, alter: g.alter });
  }
  const heads = [...out.printed, ...out.hollow, ...out.small];
  staves.forEach((st, staff) => {
    const mid = (x) => { const o = staffAt(st, x); return (o.top + o.bottom) / 2; };
    const mine = list.filter((g) => g.type === 'clef' && Math.abs(g.y - mid(g.x)) < 3 * s).map((g) => ({ x: g.x + g.w / 2, sign: g.sign, score: 1, staff })).filter((c) => c.x < box.x1).sort((a, b) => a.x - b.x);
    // Am Taktende steht der Schlüssel des nächsten Takts
    const cue = (c) => c.x > box.x1 - 4 * s && !heads.some((h) => h.staff === staff && h.x > c.x);
    out.cues.push(...mine.filter(cue));
    const here = mine.filter((c) => !cue(c)), before = here.filter((c) => c.x < box.x0).pop();
    out.clefs.push(...(before ? [before] : []), ...here.filter((c) => c.x >= box.x0));
  });
  return out;
}

/** Vorzeichen, das zu einem Kopf gehört: links davon auf gleicher Höhe, ohne einen anderen Kopf dazwischen. */
export function glyphSign(marks, x, y, s) {
  const row = (o) => Math.abs(o.y - y) < 0.35 * s, heads = [...marks.printed, ...marks.hollow, ...marks.small];
  const g = marks.signs.filter((o) => o.x < x && x - o.x < 6 * s && row(o) && !heads.some((h) => row(h) && h.x > o.x && h.x < x - 0.5 * s)).sort((a, b) => b.x - a.x)[0];
  return { alter: g ? g.alter : null, p: 1 };
}
