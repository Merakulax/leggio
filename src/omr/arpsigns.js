/**
 * Leggio – Wellenlinien vor gebrochenen Akkorden (Arpeggio) aus der PDF.
 *
 * Audiveris übersieht viele davon. In einer PDF aus einem Notensatzprogramm ist jede Linie eine Säule kleiner
 * Wellenzeichen mit genauer Lage; hier kommt sie an die Töne, neben denen sie steht. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { serializeXML } from './edit.js';

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);

/** Wellenzeichen einer Seite zu Säulen verbinden: { x, top, bottom, down }. */
function columnsOf(glyphs, s) {
  const out = [];
  for (const g of glyphs.filter((q) => q.type === 'arpeggio').map((q) => ({ x: q.x, top: Math.min(q.y, q.y1), bottom: Math.max(q.y, q.y1), down: q.value < 0 })).sort((a, b) => a.top - b.top)) {
    const c = out.find((q) => Math.abs(q.x - g.x) < 0.4 * s && g.top - q.bottom < 0.5 * s);
    if (c) { c.bottom = Math.max(c.bottom, g.bottom); c.down ||= g.down; } else out.push(g);
  }
  return out;
}

/**
 * @param {object} extracted  extractNotes(xml)
 * @param {Array<{glyphs?:Array}>} pages  je Seite, in Pixeln der Seitenanalyse
 * @param {Array} placed  layoutNotes(...)
 * @returns {{rolls:Array<{measureIndex:number, noteIds:string[], number:number, down:boolean}>, sure:Set<number>}}
 *   number: gleiche Nummer = eine Linie durch beide Notenzeilen; sure = Takte, deren Wellenlinien alle aus der PDF bekannt sind
 */
export function readArpeggios(extracted, pages, placed) {
  const rolls = [], sure = new Set();
  // Ohne ein einziges Wellenzeichen kann es auch an einer unbekannten Notenschrift liegen
  if (!pages.some((pg) => pg.glyphs?.some((g) => g.type === 'arpeggio'))) return { rolls, sure };
  pages.forEach((pg, pi) => {
    const mine = placed.filter((m) => m.page === pi + 1 && m.box && m.staves?.length);
    if (!mine.length || !pg.glyphs?.some((g) => g.type === 'head')) return;
    for (const m of mine) sure.add(m.measureIndex);
    for (const c of columnsOf(pg.glyphs, mine[0].staves[0].spacing)) {
      const mid = (c.top + c.bottom) / 2, away = (m) => Math.max(0, m.staves[0].top - mid, mid - m.staves.at(-1).bottom);
      const m = mine.filter((q) => c.x > q.box.x0 - q.staves[0].spacing && c.x < q.box.x1).sort((a, b) => away(a) - away(b) || b.box.x0 - a.box.x0)[0];
      if (!m) continue;
      const s = m.staves[0].spacing, heads = m.notes.filter((n) => !n.rest && !n.note.grace && !n.note.hidden), beside = (n) => n.y > c.top - 0.8 * s && n.y < c.bottom + 0.8 * s;
      const next = heads.filter((n) => beside(n) && n.x > c.x && n.x < c.x + 8 * s).sort((a, b) => a.x - b.x)[0];
      const now = next ? heads.filter((n) => Math.abs(n.note.onset - next.note.onset) < 1e-6) : [];
      // Die Linie gilt dem ganzen Akkord, auch wenn sie etwas zu kurz gezeichnet ist
      const chordOf = (n) => now.filter((q) => q.staff === n.staff && q.note.voice === n.note.voice);
      const hit = now.filter((n) => beside(n) || 2 * chordOf(n).filter(beside).length >= chordOf(n).length);
      if (hit.length < 2) { sure.delete(m.measureIndex); continue; } // gedruckt, aber kein Akkord dazu gefunden: nichts wegnehmen
      rolls.push({ measureIndex: m.measureIndex, noteIds: hit.map((n) => n.id), number: Math.min(...hit.map((n) => n.staff)) + 1, down: c.down });
    }
  });
  return { rolls, sure };
}

/**
 * Wellenlinien in die MusicXML schreiben; in Takten, die aus der PDF vollständig bekannt sind, fallen andere weg.
 * @returns {{xml:string, changed:number}} dieselbe Zeichenkette, wenn nichts zu tun war
 */
export function writeArpeggios(xmlText, { rolls, sure }) {
  if (!rolls.length && !sure.size) return { xml: xmlText, changed: 0 };
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') return { xml: xmlText, changed: 0 };
  const parts = kids(root, 'part').map((p) => kids(p, 'measure')), want = new Map();
  for (const r of rolls) for (const id of r.noteIds) {
    const [mi, pi, seq] = id.split(':').map(Number), note = kids(parts[pi]?.[mi], 'note')[seq];
    if (note) want.set(note, { number: String(r.number), ...(r.down ? { direction: 'down' } : {}) });
  }
  let changed = 0;
  for (const p of parts) p.forEach((measure, mi) => {
    for (const note of kids(measure, 'note')) {
      const have = kids(note, 'notations').flatMap((n) => kids(n, 'arpeggiate')), attrs = want.get(note);
      if (attrs ? have.length === 1 && have[0].attrs.number === attrs.number && have[0].attrs.direction === attrs.direction : !have.length || !sure.has(mi)) continue;
      changed++;
      for (const n of kids(note, 'notations')) n.children = n.children.filter((c) => c.name !== 'arpeggiate');
      if (attrs) {
        let n = kids(note, 'notations')[0];
        if (!n) {
          const at = note.children.findIndex((c) => ['lyric', 'play', 'listen'].includes(c.name));
          note.children.splice(at < 0 ? note.children.length : at, 0, n = { name: 'notations', attrs: {}, children: [], text: '' });
        }
        n.children.push({ name: 'arpeggiate', attrs, children: [], text: '' });
      }
      note.children = note.children.filter((c) => c.name !== 'notations' || c.children.length);
    }
  });
  return { xml: changed ? serializeXML(root) : xmlText, changed };
}
