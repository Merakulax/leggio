/**
 * Leggio – mehrere Sätze zu einer Partitur zusammenfügen.
 *
 * Audiveris schreibt je Satz eine eigene MusicXML; einen neuen Satz erkennt es an der eingerückten ersten Zeile. In der PDF
 * stehen sie hintereinander, also braucht Leggio auch alle Takte hintereinander. Wo ein Satz beginnt, steht danach als
 * `id="satz-2"` am Takt: Wiederholungen und Da capo bleiben in ihrem Satz (unfoldSteps in playorder.js). Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { serializeXML } from './edit.js';
import { ORDER, el, evenParts, fullRest, kids, noteAttributes, value } from './printmeasures.js';

/**
 * Stimmen eines Satzes denen der ganzen Partitur zuordnen, der Reihe nach. Fehlen welche (tacet), entscheidet der Name,
 * sonst die Lage von unten: Die Streicher stehen dort und schweigen selten.
 * @param {Array<{name:string, staves:number}>} all
 * @param {Array<{name:string, staves:number}>} mine  höchstens so viele wie `all`
 * @returns {number[]} je Stimme aus `mine` ihre Stelle in `all`
 */
export function matchParts(all, mine) {
  const spare = all.length - mine.length, best = Array.from({ length: mine.length + 1 }, () => Array(all.length + 1).fill(-Infinity));
  const same = (a, b) => (a.name && a.name.toLowerCase() === b.name.toLowerCase() ? 2 : 0) + (a.staves === b.staves ? 1 : 0);
  const worth = (i, j) => same(mine[i], all[j]) + (j - i === spare ? 0.1 : 0);
  best[mine.length].fill(0);
  for (let i = mine.length - 1; i >= 0; i--) for (let j = all.length - 1; j >= i; j--) best[i][j] = Math.max(best[i][j + 1], worth(i, j) + best[i + 1][j + 1]);
  const at = [];
  for (let i = 0, j = 0; i < mine.length; j++) if (all.length - j === mine.length - i || worth(i, j) + best[i + 1][j + 1] > best[i][j + 1]) { at.push(j); i++; }
  return at;
}

/** Angaben am Satzanfang: Was hier fehlt, gälte sonst aus dem Satz davor weiter. */
function openMovement(measure, staves) {
  let a = kids(measure, 'attributes')[0];
  if (!a) { a = el('attributes'); measure.children.splice(measure.children.findIndex((c) => c.name === 'print') + 1, 0, a); }
  if (!kids(a, 'key').length) a.children.push(el('key', '', [el('fifths', 0)]));
  if (staves > 1) { a.children = a.children.filter((c) => c.name !== 'staves'); a.children.push(el('staves', staves)); }
  a.children.sort((x, y) => ORDER.indexOf(x.name) - ORDER.indexOf(y.name));
}

/**
 * @param {string[]} texts  je Satz eine MusicXML, in der Reihenfolge der PDF
 * @returns {string} eine MusicXML mit allen Takten, durchgezählt; bei einem einzigen Satz derselbe Text
 */
export function joinMovements(texts) {
  if (texts.length < 2) return texts[0];
  const roots = texts.map((t) => { const doc = parseXML(evenParts(t)); return doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc; })
    .filter((r) => r?.name === 'score-partwise' && kids(r, 'part').some((p) => kids(p, 'measure').length));
  if (!roots.length) return texts[0];
  const scores = roots.map((root) => {
    const names = new Map(kids(root, 'part-list').flatMap((l) => kids(l, 'score-part')).map((p) => [p.attrs.id, value(p, 'part-name') || '']));
    return kids(root, 'part').map((part) => ({ name: names.get(part.attrs.id) || '', bars: kids(part, 'measure'), staves: Math.max(1, ...kids(part, 'measure').flatMap((m) => kids(m, 'attributes')).map((a) => Number(value(a, 'staves')) || 1)) }));
  });
  // Die Stimmenliste kommt aus dem Satz mit den meisten Stimmen
  const main = scores.reduce((b, s, i) => (s.length > scores[b].length ? i : b), 0), parts = kids(roots[main], 'part');
  const at = scores.map((s) => matchParts(scores[main], s)), out = parts.map(() => []);
  const staves = parts.map((_, k) => Math.max(...scores.map((s, i) => s[at[i].indexOf(k)]?.staves || 1)));
  scores.forEach((score, i) => {
    const lead = score[0].bars, before = out[0].length;
    // Taktarten des Satzes, für Stimmen, die ganz schweigen
    const clock = { divisions: 1, time: [4, 4], staves: 1 }, times = lead.map((m) => { for (const a of kids(m, 'attributes')) noteAttributes(clock, a); return clock.time; });
    parts.forEach((_, k) => {
      const mine = score[at[i].indexOf(k)];
      const bars = mine ? mine.bars : times.map((time, n) => el('measure', '', [
        ...(!n || times[n - 1] !== time ? [el('attributes', '', [...(n ? [] : [el('divisions', 4)]), el('time', '', [el('beats', time[0]), el('beat-type', time[1])])])] : []),
        ...fullRest({ divisions: 4, time, staves: staves[k] })], { number: lead[n].attrs.number }));
      openMovement(bars[0], staves[k]);
      if (i) bars.forEach((m, n) => { m.attrs.number = String(before + n + 1); });
      if (i && !k) {
        bars[0].attrs.id = `satz-${i + 1}`;
        const print = kids(bars[0], 'print')[0];
        if (print) { if (print.attrs['new-page'] !== 'yes') print.attrs['new-system'] = 'yes'; } else bars[0].children.unshift(el('print', '', [], { 'new-system': 'yes' }));
      }
      out[k].push(...bars);
    });
  });
  parts.forEach((part, k) => { part.children = out[k]; });
  return serializeXML(roots[main]);
}
