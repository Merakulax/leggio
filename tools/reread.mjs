/**
 * Zeilen, in denen homr etwas übersehen hat, einzeln noch einmal lesen.
 *
 * homr lässt mitunter still einen Takt weg, meist den ersten der Zeile. Mit ihm fallen Schlüssel und Vorzeichen weg, und die
 * ganze Zeile steht falsch da. Der Anlass war die Mondscheinsonate (67 statt 69 Takte). Bekommt homr nur diese eine Zeile zu
 * sehen, eventuell etwas verkleinert, liest es sie meistens richtig. Woran die Zeile auffällt:
 *  - Leggio hat im Bild mehr Takte gezählt, als homr gelesen hat (staffdetect.js), oder
 *  - nur diese Zeile der Seite steht in einer anderen Tonart.
 * Übernommen wird die neue Lesart nur, wenn sie den Grund beseitigt. Sonst bleibt alles, wie es war.
 * Vorher fallen Zeilen weg, die homr aus der durchscheinenden Rückseite erfunden hat (dropGhosts), und Klavierzeilen kommen zusammen,
 * deren Klammer homr übersehen hat (joinStaves).
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseXML } from '../src/score/musicxml.js';
import { serializeXML } from '../src/omr/edit.js';
import { readGray, strip, writeGray } from './graypng.mjs';

/** Verkleinerungen in dieser Reihenfolge. 90 % half, wo 100 %, 80 % und Vergrößern es nicht taten. */
const SCALES = [1, 0.9];
/** Rand über und unter der Zeile, in Notenlinien-Abständen: Platz für Hilfslinien. */
const AROUND = 7, APART = 2;
const MARGIN = 100;
/** So viele Zeilen je Seite höchstens. Fallen mehr auf, hat eher Leggio falsch gezählt, und jede kostet einige Sekunden. */
const MOST = 5;

const kids = (n, name) => n.children.filter((c) => c.name === name);
const kid = (n, name) => n.children.find((c) => c.name === name) || null;
const el = (name, children) => ({ name, attrs: {}, children, text: '' });
const copy = (n) => ({ ...n, attrs: { ...n.attrs }, children: n.children.map(copy) });
const keyOf = (c) => `${c.name}#${c.attrs.number || ''}`;
const textOf = (n) => n.text.trim() + n.children.map((c) => `${c.name}:${textOf(c)}`).join();

function rootOf(xml) {
  const doc = parseXML(xml), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') throw new Error('Keine MusicXML (score-partwise)');
  return root;
}

/** Takte einer Stimme je Zeile, nach den Umbrüchen von homr. */
function linesOf(part) {
  const lines = [];
  for (const m of kids(part, 'measure')) {
    if (!lines.length || kids(m, 'print').some((p) => p.attrs['new-system'] === 'yes' || p.attrs['new-page'] === 'yes')) lines.push([]);
    lines.at(-1).push(m);
  }
  return lines;
}

/** Was nach diesen Takten gilt (Tonart, Schlüssel, Taktart, divisions …). */
function follow(state, measures) {
  for (const m of measures) for (const a of kids(m, 'attributes')) for (const c of a.children) state.set(keyOf(c), c);
  return state;
}
/** Tonart, in der jede Zeile beginnt. */
function keysOf(lines) {
  const state = new Map();
  return lines.map((line) => {
    const first = kids(line[0], 'attributes').flatMap((a) => kids(a, 'key'))[0] || state.get('key#');
    follow(state, line);
    return Number(first && kid(first, 'fifths')?.text) || 0;
  });
}
const stavesOf = (part) => Number(kids(part, 'measure').flatMap((m) => kids(m, 'attributes')).flatMap((a) => kids(a, 'staves'))[0]?.text) || 1;

/**
 * Welche Zeilen verdienen einen zweiten Blick?
 * @param {string} xml  homrs Ergebnis für eine Seite
 * @param {Array<{measures:number}>} systems  im Bild gezählte Zeilen
 * @returns {Array<{line:number, had:number, want:number, key:number|null}>}  key: Tonart der übrigen Zeilen, wenn diese abweicht
 */
export function doubtfulLines(xml, systems) {
  const lines = linesOf(kids(rootOf(xml), 'part')[0]);
  if (lines.length !== systems.length) return []; // Zeile ist nicht zuzuordnen
  const keys = keysOf(lines);
  return lines.map((line, i) => {
    const near = [keys[i - 1], keys[i + 1]].filter((k) => k !== undefined);
    const odd = near.length === 2 && near[0] === near[1] && near[0] !== keys[i];
    return { line: i, had: line.length, want: systems[i].measures, key: odd ? near[0] : null };
  }).filter((d) => d.want > d.had || d.key !== null);
}

/** Beseitigt die neue Lesart den Grund? */
export function betterLine(xml, reading, { had, want, key }) {
  const old = kids(rootOf(xml), 'part'), parts = kids(rootOf(reading), 'part');
  if (parts.length !== old.length || parts.some((p, i) => stavesOf(p) !== stavesOf(old[i]))) return false;
  const lines = linesOf(parts[0]), n = lines.flat().length;
  if (lines.length !== 1) return false;
  if (key !== null && keysOf(lines)[0] !== key) return false;
  return want > had ? n > had && n <= want : n === had;
}

/**
 * Eine Zeile durch ihre neue Lesart ersetzen. Was danach kommt, behält Tonart, Schlüssel und Taktart.
 * @param {string} xml
 * @param {string} reading  homrs Ergebnis für diese Zeile allein
 * @param {number} line
 */
export function replaceLine(xml, reading, line) {
  const root = rootOf(xml), fresh = kids(rootOf(reading), 'part');
  kids(root, 'part').forEach((part, pi) => {
    const lines = linesOf(part), old = lines[line], now = kids(fresh[pi], 'measure').map(copy);
    // Eine Taktart steht fast nie am Zeilenanfang. homr nennt für eine einzelne Zeile immer eine, oft eine erfundene
    const times = old.map((m) => kids(m, 'attributes').flatMap((a) => kids(a, 'time')));
    const known = new Set(times.flat().map(textOf));
    now.forEach((m, i) => {
      for (const a of kids(m, 'attributes')) a.children = a.children.filter((c) => c.name !== 'time' || (i > 0 && known.has(textOf(c))));
    });
    if (times[0].length) now[0].children.unshift(el('attributes', times[0].slice(0, 1).map(copy)));
    now[0].children = [...kids(old[0], 'print'), ...now[0].children.filter((c) => c.name !== 'print')];
    const next = lines[line + 1]?.[0];
    if (next) {
      const before = follow(new Map(), lines.slice(0, line + 1).flat()), after = follow(follow(new Map(), lines.slice(0, line).flat()), now);
      const own = new Set(kids(next, 'attributes').flatMap((a) => a.children.map(keyOf)));
      const back = [...before].filter(([k, c]) => !own.has(k) && (!after.has(k) || textOf(after.get(k)) !== textOf(c))).map(([, c]) => copy(c));
      if (back.length) next.children.splice(kids(next, 'print').length, 0, el('attributes', back));
    }
    lines[line] = now;
    part.children = [...part.children.filter((c) => c.name !== 'measure'), ...lines.flat()];
    kids(part, 'measure').forEach((m, i) => { m.attrs = { ...m.attrs, number: String(i + 1) }; });
  });
  return serializeXML(root);
}

/**
 * Scheint auf einem Foto die Rückseite durch, liest homr dort mitunter eine Zeile, die es nicht gibt: als eigene Stimme neben dem
 * Klavier oder als Zeile dazwischen, in der nur ein System Noten hat. Stehen im Bild genau so viele weniger, fallen sie weg.
 * @param {string} xml
 * @param {Array<{staves:number}>} systems
 * @returns {string|null}  null: Das ist hier nicht der Fall
 */
export function dropGhosts(xml, systems) {
  const root = rootOf(xml), count = systems[0]?.staves;
  if (!(count > 1) || systems.some((s) => s.staves !== count)) return null;
  const parts = kids(root, 'part'), whole = parts.filter((p) => stavesOf(p) === count);
  if (whole.length !== 1) return null;
  const [part] = whole, lines = linesOf(part), extra = parts.length > 1;
  // Auch eine Zeile, in der eine Hand schweigt, hat dort Pausen
  const ghost = lines.map((line) => new Set(line.flatMap((m) => kids(m, 'note')).map((n) => kid(n, 'staff')?.text.trim() || '1')).size < 2);
  const some = lines.length > systems.length && ghost.filter(Boolean).length === lines.length - systems.length;
  if (!extra && !some) return null;
  if (extra) {
    const gone = new Set(parts.filter((p) => p !== part).map((p) => p.attrs.id)), list = kid(root, 'part-list');
    root.children = root.children.filter((c) => c.name !== 'part' || c === part);
    list.children = list.children.filter((c) => c.name === 'score-part' && !gone.has(c.attrs.id));
  }
  if (some) {
    const all = new Map(), real = new Map(), kept = [];
    lines.forEach((line, i) => {
      if (ghost[i]) { follow(all, line); return; }
      const own = new Set(kids(line[0], 'attributes').flatMap((a) => a.children.map(keyOf)));
      // Nach einer erfundenen Zeile gilt wieder, was davor galt; nur divisions zählt weiter, und am Anfang alles
      const held = [...all].filter(([k, c]) => !own.has(k) && textOf(real.get(k) || el('', [])) !== textOf(c)).map(([k, c]) => copy(k === 'divisions#' ? c : real.get(k) || c)).filter((c) => ghost[i - 1]);
      if (held.length) line[0].children.splice(kids(line[0], 'print').length, 0, el('attributes', held));
      follow(real, line); follow(all, line);
      kept.push(...line);
    });
    part.children = [...part.children.filter((c) => c.name !== 'measure'), ...kept];
  }
  kids(part, 'measure').forEach((m, i) => { m.attrs = { ...m.attrs, number: String(i + 1) }; });
  return serializeXML(root);
}

/**
 * Hat homr die Klammer übersehen, stehen rechte und linke Hand als eigene Zeilen hintereinander in einer einzigen Stimme.
 * Stehen im Bild genau so viele Notenzeilen, kommen sie wieder untereinander.
 * @param {string} xml
 * @param {Array<{staves:number}>} systems
 * @returns {string|null}  null: Das ist hier nicht der Fall
 */
export function joinStaves(xml, systems) {
  const root = rootOf(xml), parts = kids(root, 'part'), count = systems[0]?.staves;
  if (parts.length !== 1 || !(count > 1) || systems.some((s) => s.staves !== count) || stavesOf(parts[0]) > 1) return null;
  const lines = linesOf(parts[0]);
  if (lines.length !== systems.length * count || lines.some((line, i) => line.length !== lines[i - (i % count)].length)) return null;
  // Vor jeder Zeile alles nennen, was dort gilt: Die Zeile davor gehört jetzt zu einer anderen Hand
  const state = new Map();
  for (const line of lines) {
    const own = new Set(kids(line[0], 'attributes').flatMap((a) => a.children.map(keyOf)));
    const held = [...state].filter(([k]) => !own.has(k)).map(([, c]) => copy(c));
    follow(state, line);
    if (held.length) line[0].children.splice(kids(line[0], 'print').length, 0, el('attributes', held));
  }
  const list = kid(root, 'part-list'), first = kids(list, 'score-part')[0];
  for (let i = 0; i < count; i++) {
    const measures = lines.filter((_, li) => li % count === i).flat();
    measures.forEach((m, mi) => { m.attrs = { ...m.attrs, number: String(mi + 1) }; });
    if (!i) { parts[0].children = measures; continue; }
    list.children.push({ ...el('score-part', kids(first, 'part-name').map(copy)), attrs: { id: `P${i + 1}` } });
    root.children.push({ ...el('part', measures), attrs: { id: `P${i + 1}` } });
  }
  return serializeXML(root);
}

/**
 * Eine gelesene Seite nachbessern.
 * @param {object} o
 * @param {string} o.xml
 * @param {Buffer} o.png  das Seitenbild, das homr gelesen hat
 * @param {Array<{top:number, bottom:number, spacing:number, measures:number, staves?:number}>} o.systems  Zeilen im Bild, in Pixeln
 * @param {string} o.dir  Ordner für die Ausschnitte
 * @param {(imagePath:string, name:string) => Promise<string>} o.read  liest ein Bild mit homr
 * @param {() => boolean} [o.stop]  abgebrochen?
 * @returns {Promise<{xml:string, asked:number, fixed:number}>}
 */
export async function rereadLines({ xml, png, systems, dir, read, stop = () => false }) {
  const tried = new Set();
  let page = null, fixed = 0;
  xml = dropGhosts(xml, systems) || xml;
  xml = joinStaves(xml, systems) || xml;
  // Nach jeder Zeile neu fragen: Neben einer berichtigten Zeile fällt die nächste mit falscher Tonart erst auf
  for (;;) {
    const d = doubtfulLines(xml, systems).find((x) => !tried.has(x.line));
    if (!d || tried.size >= MOST || stop()) return { xml, asked: tried.size, fixed };
    tried.add(d.line);
    page ||= await readGray(png);
    const s = systems[d.line], over = systems[d.line - 1], under = systems[d.line + 1];
    const top = Math.max(s.top - AROUND * s.spacing, over ? over.bottom + APART * s.spacing : 0);
    const bottom = Math.min(s.bottom + AROUND * s.spacing, under ? under.top - APART * s.spacing : page.height);
    let best = null;
    for (const scale of SCALES) {
      if (stop()) break;
      const name = `zeile-${d.line + 1}-${scale * 100}`, image = join(dir, `${name}.png`);
      await writeFile(image, await writeGray(strip(page, { top, bottom, margin: MARGIN, scale })));
      let reading;
      try { reading = await read(image, name); } catch { continue; } // eine Lesart weniger, die Seite steht ja schon
      if (!betterLine(xml, reading, d)) continue;
      const n = kids(kids(rootOf(reading), 'part')[0], 'measure').length;
      if (!best || n > best.n) best = { n, reading };
      if (n >= d.want) break;
    }
    if (best) { xml = replaceLine(xml, best.reading, d.line); fixed++; }
  }
}
