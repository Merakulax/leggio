/**
 * Leggio – Noten, die im Takt-Editor von Hand waagerecht verschoben wurden. Ton, Notenwert und Zählzeit bleiben; es geht
 * nur darum, wo die Note auf dem Blatt liegt. Das steht in der MusicXML an der Note selbst: `default-x` ist die Lage,
 * `relative-x="0"` daneben heißt „von Hand gesetzt“ (notes.js: `placed`). layoutNotes sucht solche Noten nicht mehr im
 * Bild. In der Lesung des Editors trägt die Note ihre Lage als `x` in Pixeln des Analysebilds. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { serializeXML } from './edit.js';
import { extractNotes } from './notes.js';
import { allNotes, idsOf } from './readingedit.js';

/** Abstand vom linken Rand des Kopfs (default-x) zu seiner Mitte, in Linienabständen; wie in layoutNotes. */
const half = (n) => (n.grace ? 0.4 : 0.6);

/** Von Hand gesetzte Lagen aus der Partitur an die Noten der Lesung schreiben. */
export function readPlaces(reading, measure, box, s) {
  const ids = idsOf(reading, measure), byId = new Map(measure.notes.map((n) => [n.id, n]));
  for (const st of reading.staves) st.voices.forEach((v, voice) => v.forEach((n, i) => {
    const o = byId.get(ids.get(`${st.staff}:${voice}:${i}`));
    if (o?.placed && measure.widthTenths) n.x = box.x0 + (o.defaultX / measure.widthTenths) * (box.x1 - box.x0) + half(o) * s;
  }));
  return reading;
}

/** Unterscheiden sich zwei Lesungen darin, wo Noten von Hand liegen? */
export const placesDiffer = (a, b) => {
  const list = (r) => allNotes(r).filter(({ n }) => n.x !== undefined && n.pitch !== 'rest').map(({ n, staff }) => `${staff}:${n.pitch}:${n.x.toFixed(1)}`).sort().join('|');
  return list(a) !== list(b);
};

/**
 * Lagen der Lesung in Takt mi schreiben. Der Takt muss schon so in der Partitur stehen wie in der Lesung.
 * @param {{x0:number, x1:number}} box  Taktkasten  @param {number} s  Linienabstand
 */
export function writePlaces(xmlText, mi, reading, box, s) {
  const moved = allNotes(reading).filter(({ n }) => n.x !== undefined && n.pitch !== 'rest');
  if (!moved.length || !box) return xmlText;
  const measure = extractNotes(xmlText).measures[mi], ids = idsOf(reading, measure);
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  const bars = root.children.filter((c) => c.name === 'part').map((p) => p.children.filter((c) => c.name === 'measure')[mi]);
  let width = measure.widthTenths;
  if (!width) {
    // Ohne Taktbreite sagt default-x nichts; bisher unbrauchbare Lagen der anderen Noten fallen dabei weg
    width = 1000;
    for (const b of bars) if (b) { b.attrs.width = String(width); for (const c of b.children) if (c.name === 'note') delete c.attrs['default-x']; }
  }
  for (const { n, staff, voice, index } of moved) {
    const id = ids.get(`${staff}:${voice}:${index}`);
    if (!id) continue;
    const [, pi, seq] = id.split(':').map(Number), node = bars[pi].children.filter((c) => c.name === 'note')[seq];
    node.attrs['default-x'] = String(Math.round(((n.x - half(n) * s - box.x0) / (box.x1 - box.x0)) * width * 100) / 100);
    node.attrs['relative-x'] = '0';
  }
  return serializeXML(root);
}
