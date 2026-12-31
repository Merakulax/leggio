/**
 * Leggio – wo im gedruckten Takt steht welcher Schlag?
 *
 * Noten stehen nicht im Verhältnis ihrer Dauer im Takt: vorn ist Platz für Taktstrich, Schlüssel und Vorzeichen, kurze
 * Noten sind breiter gesetzt. Damit die Markierung beim Spielen über den Noten läuft, werden die gelesenen Einsätze an
 * den gedruckten Köpfen ausgerichtet (layoutNotes, wie beim Einlesen). Einmal je Layout, Ergebnis ist `layout.spots`.
 * Läuft ohne DOM.
 */

import { SPOTS_VERSION } from '../score/layout.js';
import { layoutNotes } from './geometry.js';
import { analyzePage } from './staffdetect.js';

const r5 = (v) => Math.round(v * 1e5) / 1e5;

/** Von links nach rechts und in der Zeit vorwärts; stört ein Einsatz die Reihe, gehen am Druck gefundene vor. */
function inOrder(spots) {
  const out = [];
  for (const s of spots) {
    while (out.length && out.at(-1).x >= s.x && s.sure && !out.at(-1).sure) out.pop();
    if (!out.length || out.at(-1).x < s.x) out.push(s);
  }
  return out;
}

/** Sucht Seite für Seite. */
export function createSpotter(layout, extracted) {
  const bars = layout.measures.map(() => null);
  return {
    /** @param {number} num  @param {{data:Uint8Array,width:number,height:number}} gray  @param {Array} [marks] Zeichen der PDF in Bildpixeln */
    page(num, gray, marks = []) {
      const { width: W, height: H } = gray, found = analyzePage(gray).staves;
      const pg = { width: W, height: H, staves: [], systems: [] }, at = new Map();
      layout.systems.forEach((s, k) => {
        if (s.page !== num) return;
        const sp = s.spacing * H, x0 = s.x0 * W, x1 = s.x1 * W;
        const staffIdx = (s.staves?.length ? s.staves : [s]).map((t) => {
          const top = t.top * H, bottom = t.bottom * H;
          // Frisch erkannte Zeilen kennen auch die Wölbung schiefer Scans
          const near = found.find((f) => Math.abs(f.top - top) < sp && Math.abs(f.bottom - bottom) < sp);
          return pg.staves.push(near || { top, bottom, spacing: (bottom - top) / 4, x0, x1 }) - 1;
        });
        at.set(k, pg.systems.push({ staffIdx, spacing: sp, x0, x1, top: s.top * H, bottom: s.bottom * H }) - 1);
      });
      const boxes = layout.measures.map((m) => (m && at.has(m.system) ? { page: 1, system: at.get(m.system), x0: m.x0 * W, x1: m.x1 * W } : null));
      for (const pm of layoutNotes(extracted, [pg], [gray], { boxes }, [marks])) {
        const m = layout.measures[pm.measureIndex], byOnset = new Map();
        for (const n of pm.notes) {
          if (n.note.grace || n.note.measureRest) continue;
          const s = byOnset.get(n.note.onset), sure = !!n.onPrint && !n.rest;
          if (!s || (sure && !s.sure) || (sure === s.sure && n.x < s.x)) byOnset.set(n.note.onset, { beat: n.note.onset, x: n.x / W, sure });
        }
        const list = inOrder([...byOnset.values()].filter((s) => s.x > m?.x0 && s.x < m?.x1).sort((a, b) => a.beat - b.beat));
        // Passt kaum etwas in den Kasten, gehört er zu einem anderen Takt
        if (list.length && list.length > byOnset.size / 2) bars[pm.measureIndex] = list.map((s) => [r5(s.beat), r5(s.x)]);
      }
    },
    /** @returns {import('../score/layout.js').BeatSpots} */
    finish: () => ({ version: SPOTS_VERSION, bars }),
  };
}
