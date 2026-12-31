/**
 * Leggio – Lautstärkezeichen, Artikulation und Verzierungen aus der PDF: p, mf, sfz, Gabeln, Akzente, Staccato, Triller.
 *
 * Audiveris erfindet mitunter ein p, wo keines steht, und übersieht Akzente. In einer PDF aus einem Notensatzprogramm
 * steht jedes Zeichen mit genauer Lage; hier fällt weg, was nicht gedruckt ist, und kommt dazu, was fehlt. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { readDynamicWord, readTouchWord } from '../score/dynamics.js';
import { serializeXML } from './edit.js';

const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const SIGN = /^(?:p{1,6}|m[pf]|f{1,6}|pf|s?f{1,2}p{1,2}|s?f{1,2}z(?:p{1,2})?|sf|rfz?)$/;
/** Name in <articulations> → Zeichenart. Was hier fehlt (Atemzeichen …), bleibt unberührt; Tenuto kommt dazu, fällt aber nicht weg */
const ARTICULATION = { accent: 'accent', 'strong-accent': 'strong-accent', staccato: 'staccato', staccatissimo: 'staccato', tenuto: 'tenuto' };
/** Beiwerk, das über und unter Noten steht (pdfglyphs.js, lilypond.js) → Namen in <articulations> und <ornaments> */
const TOUCH = { tenuto: ['tenuto'], 'scripts.tenuto': ['tenuto'], portato: ['tenuto', 'staccato'], 'scripts.uportato': ['tenuto', 'staccato'], 'scripts.dportato': ['tenuto', 'staccato'], staccatissimo: ['staccatissimo'], 'scripts.ustaccatissimo': ['staccatissimo'], 'scripts.dstaccatissimo': ['staccatissimo'],
  trill: ['trill-mark'], 'scripts.trill': ['trill-mark'], turn: ['turn'], 'scripts.turn': ['turn'], 'scripts.reverseturn': ['inverted-turn'],
  'scripts.mordent': ['mordent'], 'scripts.prall': ['inverted-mordent'] }; // „mordent“ von shapemarks.js kann beides sein und zählt darum nicht
/** Verzierungen stehen in <ornaments>; sie kommen dazu, fallen aber nicht weg */
const ORNAMENT = new Set(['trill-mark', 'turn', 'inverted-turn', 'mordent', 'inverted-mordent']);

/** Buchstaben einer Notenschrift („m“, „f“) zu Zeichen verbinden. */
function dynamicsOn(glyphs, s) {
  const out = [];
  for (const g of glyphs.filter((q) => q.type === 'dynamic').sort((a, b) => a.x - b.x)) {
    const p = out.find((q) => Math.abs(q.y - g.y) < 0.3 * s && g.x - q.x1 < 0.7 * s && g.x - q.x1 > -s);
    if (p) { p.text += g.text; p.x1 = g.x + g.w; } else out.push({ text: g.text, x: g.x, x1: g.x + g.w, y: g.y });
  }
  return out.filter((d) => SIGN.test(d.text));
}

/** Gabeln: zwei gerade Linien, die an einem Ende zusammenlaufen. */
function wedgesOn(glyphs, s) {
  const lines = glyphs.filter((g) => g.type === 'line' && !g.dashed && g.x1 - g.x > 1.5 * s && Math.abs(g.y1 - g.y) > 0.1 * s && Math.abs(g.y1 - g.y) < 2 * s), out = [], used = new Set();
  lines.forEach((a, i) => lines.forEach((b, k) => {
    if (k <= i || used.has(i) || used.has(k) || Math.abs(a.x - b.x) > 0.4 * s || Math.abs(a.x1 - b.x1) > 0.4 * s) return;
    const left = Math.abs(a.y - b.y), right = Math.abs(a.y1 - b.y1);
    if (Math.max(left, right) > 3 * s || Math.abs(right - left) < 0.4 * s) return;
    used.add(i); used.add(k);
    out.push({ way: right > left ? 1 : -1, x: Math.min(a.x, b.x), x1: Math.max(a.x1, b.x1), y: (a.y + b.y + a.y1 + b.y1) / 4 });
  }));
  return out;
}

/**
 * @param {object} extracted  extractNotes(xml)
 * @param {Array<{texts?:Array, glyphs?:Array}>} pages  je Seite, in Pixeln der Seitenanalyse
 * @param {Array} placed  layoutNotes(...)
 * @returns {{dynamics:Array<{measureIndex:number, noteId:string, text:string}>, words:Array<{measureIndex:number, noteId:string, text:string}>,
 *   wedges:Array<{measureIndex:number, noteId:string, way:1|-1, until:{measureIndex:number, noteId?:string}}>,
 *   touches:Array<{measureIndex:number, noteId:string, kind:string}>, sure:Set<number>}}
 *   sure = Takte, deren Zeichen vollständig aus der PDF bekannt sind
 */
export function readLoudness(extracted, pages, placed) {
  const dynamics = [], words = [], wedges = [], touches = [], sure = new Set();
  pages.forEach((pg, pi) => {
    const mine = placed.filter((m) => m.page === pi + 1 && m.box && m.staves?.length), glyphs = pg.glyphs || [];
    if (!mine.length || !glyphs.some((g) => g.type === 'head')) return;
    for (const m of mine) sure.add(m.measureIndex);
    const systems = [...new Set(mine.map((m) => m.system))].map((k) => { const ms = mine.filter((m) => m.system === k); return { ms, staves: ms[0].staves, s: ms[0].staves[0].spacing }; });
    /** Zeile, zu der etwas in Höhe y gehört: Lautstärke steht unter ihrer Zeile, über der obersten nur im Notfall */
    const lineAt = (y) => systems.flatMap((sys) => sys.staves.map((st, staff) => ({ sys, staff, d: y >= st.top ? Math.max(0, y - st.bottom) : 1.3 * (st.top - y) })))
      .filter(({ sys, d }) => d < 9 * sys.s).sort((a, b) => a.d - b.d)[0];
    const first = (sys, staff) => sys.ms.flatMap((m) => m.notes.filter((n) => n.staff === staff && !n.note.grace && !n.note.chord && !n.note.hidden).map((n) => ({ m, n, x: n.x }))).sort((a, b) => a.x - b.x);
    /** Einsatz bei x; ein Zeichen hinter einem Taktstrich gehört nicht mehr zur Note davor */
    const at = (x, y) => {
      const line = lineAt(y);
      if (!line) return null;
      let cols = first(line.sys, line.staff);
      if (!cols.length) cols = line.sys.staves.flatMap((_, k) => first(line.sys, k));
      const after = cols.filter((c) => c.m.box.x1 > x), hit = (after.length ? after : cols).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
      return hit && { ...line, hit };
    };
    const s0 = systems[0].s, spot = ({ hit }) => ({ measureIndex: hit.m.measureIndex, noteId: hit.n.id });
    const drawn = dynamicsOn(glyphs, s0);
    for (const d of drawn) { const p = at((d.x + d.x1) / 2, d.y); if (p) dynamics.push({ ...spot(p), text: d.text }); }
    // Als gewöhnlicher Text gesetzt: „p“ allein kann vieles heißen, „mf“ nicht
    for (const t of pg.texts || []) {
      const text = t.text.trim();
      if (t.music || !(SIGN.test(text) ? text.length > 1 : text.length < 30 && (readDynamicWord(text) || readTouchWord(text)))) continue;
      const p = at(SIGN.test(text) ? t.x : t.x0 + 0.5 * s0, t.y);
      const list = SIGN.test(text) ? dynamics : words;
      if (p && !drawn.some((d) => d.text === text && Math.abs((d.x + d.x1) / 2 - t.x) < 3 * s0 && Math.abs(d.y - t.y) < 3 * s0)) list.push({ ...spot(p), text });
    }
    for (const w of wedgesOn(glyphs, s0)) {
      const p = at(w.x, w.y);
      if (!p) continue;
      const next = first(p.sys, p.staff).find((c) => c.x > w.x1 - 0.3 * s0 && c.n.id !== p.hit.n.id), last = p.sys.ms.filter((m) => m.box.x0 < w.x1 - 0.3 * s0).at(-1) || p.hit.m;
      const same = next && next.m.measureIndex === last.measureIndex;
      wedges.push({ ...spot(p), way: w.way, until: same ? { measureIndex: next.m.measureIndex, noteId: next.n.id } : { measureIndex: last.measureIndex } });
    }
    /** Steht links davon auf gleicher Höhe ein Kopf, den der Punkt verlängern könnte? */
    const lengthens = (g) => mine.some((m) => m.notes.some((n) => n.x < g.x && g.x - n.x < 2.5 * s0 && Math.abs(n.y - g.y) < 0.8 * s0));
    // Akzente und Punkte stehen genau über oder unter ihrem Kopf, Verlängerungspunkte daneben
    for (const g of glyphs.filter((q) => ['accent', 'strong-accent', 'staccato', 'dot'].includes(q.type) || (q.type === 'sign' && TOUCH[q.name]))) {
      const x = g.x + g.w / 2, best = mine.flatMap((m) => m.notes.filter((n) => !n.rest && !n.note.grace && !n.note.hidden && Math.abs(n.x - x) < (g.type.endsWith('accent') || ORNAMENT.has(TOUCH[g.name]?.[0]) ? 0.8 : 0.45) * s0).map((n) => ({ m, n, d: Math.abs(n.y - g.y) })))
        .filter((c) => c.d > 0.6 * s0 && c.d < (g.type.endsWith('accent') ? 9 : lengthens(g) ? 3 : 7) * s0).sort((a, b) => a.d - b.d)[0];
      // Akzente über Rhythmusstrichen gelten der Begleitung, nicht der Melodie darunter
      if (!best || glyphs.some((q) => q.type === 'slash' && Math.abs(q.x + q.w / 2 - x) < 1.8 * s0 && Math.abs(q.y - g.y) < best.d + 2 * s0)) continue;
      for (const kind of TOUCH[g.name] || [g.type === 'dot' ? 'staccato' : g.type]) if (!touches.some((t) => t.noteId === best.n.id && t.kind === kind)) touches.push({ measureIndex: best.m.measureIndex, noteId: best.n.id, kind });
    }
  });
  return { dynamics, words, wedges, touches, sure };
}

/**
 * Nicht gedruckte Zeichen aus der MusicXML nehmen und fehlende eintragen. Ein zweiter Lauf ändert nichts mehr.
 * @returns {{xml:string, changed:number}} dieselbe Zeichenkette, wenn nichts zu tun war
 */
export function writeLoudness(xmlText, { dynamics, words, wedges, touches, sure }) {
  if (!sure.size) return { xml: xmlText, changed: 0 };
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') return { xml: xmlText, changed: 0 };
  const parts = kids(root, 'part').map((p) => kids(p, 'measure'));
  const spot = (id) => { const [mi, pi, seq] = id.split(':').map(Number), measure = parts[pi]?.[mi]; return { measure, note: kids(measure, 'note')[seq] }; };
  // Erst alle Stellen nachschlagen: Die Kennungen zählen Noten, nicht andere Elemente
  const place = (list) => list.map((x) => ({ ...x, ...spot(x.noteId) })).filter((x) => x.note);
  const want = { dynamics: place(dynamics), words: place(words), wedges: place(wedges), touches: place(touches) };
  let changed = 0;
  const endOf = (m) => m.children.findLastIndex((c) => ['note', 'backup', 'forward', 'direction', 'harmony'].includes(c.name)) + 1;
  const insert = (measure, note, type) => {
    const staff = kids(note, 'staff').map((c) => el('staff', {}, [], c.text.trim()));
    measure.children.splice(note ? measure.children.indexOf(note) : endOf(measure), 0, el('direction', { placement: 'below' }, [el('direction-type', {}, [type]), ...staff])); changed++;
  };
  const nameOf = (d) => d.children.map((x) => (x.name === 'other-dynamics' ? x.text.trim() : x.name)).join('');
  const drop = (from, node) => { from.children.splice(from.children.indexOf(node), 1); changed++; };

  // Lautstärke: Was mit gleichem Namen im selben Takt schon steht, bleibt
  const stops = new Map(); // laufende Gabeln je Stimme und Nummer: bleiben sie stehen?
  parts.forEach((p, pi) => p.forEach((measure, mi) => {
    const open = want.dynamics.filter((d) => d.measure === measure), gabeln = want.wedges.filter((w) => w.measure === measure), known = sure.has(mi);
    for (const holder of measure.children.flatMap((c) => (c.name === 'direction' ? kids(c, 'direction-type').map((t) => [t, c]) : c.name === 'note' ? kids(c, 'notations').map((t) => [t, c]) : []))) {
      const [type, parent] = holder;
      for (const d of kids(type, 'dynamics')) {
        const i = open.findIndex((o) => o.text === nameOf(d));
        if (i >= 0) want.dynamics.splice(want.dynamics.indexOf(open.splice(i, 1)[0]), 1);
        else if (known) { drop(type, d); parent.children = parent.children.filter((c) => c.name !== 'sound' || c.attrs.dynamics === undefined); }
      }
      for (const w of kids(type, 'wedge')) {
        const key = `${pi}/${w.attrs.number || 1}`;
        if (w.attrs.type === 'crescendo' || w.attrs.type === 'diminuendo') {
          const i = gabeln.findIndex((g) => (g.way > 0) === (w.attrs.type === 'crescendo')), stays = i >= 0 || !known;
          if (i >= 0) want.wedges.splice(want.wedges.indexOf(gabeln.splice(i, 1)[0]), 1);
          if (!stays) drop(type, w);
          stops.set(key, stays);
        } else if (stops.get(key) === false) drop(type, w);
      }
      if (!type.children.length) parent.children = parent.children.filter((c) => c !== type);
    }
    measure.children = measure.children.filter((c) => c.name !== 'direction' || kids(c, 'direction-type').length);
  }));
  for (const d of want.dynamics) insert(d.measure, d.note, el('dynamics', {}, [/^(?:p{1,6}|m[pf]|f{1,6}|fp|sfp{0,2}|sfzp?|sffz|rfz?|fz|pf)$/.test(d.text) ? el(d.text) : el('other-dynamics', {}, [], d.text)]));
  for (const w of want.words) {
    const there = kids(w.measure, 'direction').flatMap((c) => kids(c, 'direction-type')).flatMap((t) => kids(t, 'words'));
    const same = (t) => (readDynamicWord(w.text) ? readDynamicWord(t.text) === readDynamicWord(w.text) : JSON.stringify(readTouchWord(t.text)) === JSON.stringify(readTouchWord(w.text)));
    if (!there.some(same)) insert(w.measure, w.note, el('words', { 'font-style': 'italic' }, [], w.text));
  }
  for (const w of want.wedges) {
    const pi = Number(w.noteId.split(':')[1]), end = w.until.noteId ? spot(w.until.noteId) : { measure: parts[pi][w.until.measureIndex], note: null };
    insert(w.measure, w.note, el('wedge', { type: w.way > 0 ? 'crescendo' : 'diminuendo', number: '1' }));
    insert(end.measure, end.note, el('wedge', { type: 'stop', number: '1' }));
  }

  // Artikulation: Ein Akkord trägt sie an irgendeinem seiner Töne
  parts.forEach((p) => p.forEach((measure, mi) => {
    if (!sure.has(mi)) return;
    const chords = [];
    for (const n of kids(measure, 'note')) if (kids(n, 'chord').length && chords.length) chords.at(-1).push(n); else chords.push([n]);
    for (const chord of chords) {
      const printed = new Set(want.touches.filter((t) => chord.includes(t.note)).map((t) => t.kind));
      for (const note of chord) for (const nt of kids(note, 'notations')) for (const a of kids(nt, 'articulations')) {
        for (const x of [...a.children]) {
          const kind = ARTICULATION[x.name];
          if (!kind) continue;
          const same = [...printed].find((k) => ARTICULATION[k] === kind);
          if (same) printed.delete(same); else if (kind !== 'tenuto') drop(a, x);
        }
        if (!a.children.length) nt.children = nt.children.filter((c) => c !== a);
      }
      for (const kind of [...printed]) if (ORNAMENT.has(kind) && chord.some((n) => kids(n, 'notations').some((nt) => kids(nt, 'ornaments').some((o) => kids(o, kind).length)))) printed.delete(kind);
      for (const kind of printed) {
        let nt = kids(chord[0], 'notations')[0];
        if (!nt) {
          const at = chord[0].children.findIndex((c) => ['lyric', 'play', 'listen'].includes(c.name));
          chord[0].children.splice(at < 0 ? chord[0].children.length : at, 0, nt = el('notations'));
        }
        const holder = ORNAMENT.has(kind) ? 'ornaments' : 'articulations';
        let a = kids(nt, holder)[0];
        if (!a) nt.children.push(a = el(holder));
        a.children.push(el(kind)); changed++;
      }
      for (const note of chord) note.children = note.children.filter((c) => c.name !== 'notations' || c.children.length);
    }
  }));
  return { xml: changed ? serializeXML(root) : xmlText, changed };
}
