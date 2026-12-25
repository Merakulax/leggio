/**
 * Leggio – Tempowörter („rit.“, „a tempo“, „rubato“), Swing, Metronomangaben mitten im Stück und Fermaten aus der PDF.
 *
 * Audiveris lässt solche Wörter weg und hält N-tolen-Klammern mitunter für Fermaten. In einer PDF aus einem
 * Notensatzprogramm stehen sie als Text und Zeichen mit Lage; hier kommen sie an die richtige Zählzeit der MusicXML.
 * Geschrieben wird nur, was fehlt, im gedruckten Wortlaut. Wie stark ein „rit.“ bremst, entscheidet erst das Abspielen.
 * Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { quarterBpm, tempoFromText } from '../score/tempo.js';
import { readSwingWord } from '../score/swing.js';
import { serializeXML } from './edit.js';

const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const plain = (t) => String(t).toLowerCase().replace(/[()[\].,]/g, ' ').replace(/\s+/g, ' ').trim();

const HOW = '(?:(?:un|poco|molto|sempre|pi[uù]|meno|assai|subito|sub|e|ed|a|ma|non|troppo|con|quasi) )*';
const CHANGE = 'rit|ritard|ritardando|riten|ritenuto|rall|rallentando|allarg|allargando|slentando|calando|morendo|smorz|smorzando|accel|accelerando|string|stringendo|stretto|affrett|affrettando'
  + '|a tempo|al tempo|in tempo|tempo primo|tempo (?:i|1)|tempo (?:di|giusto|rubato)(?: \\p{L}+)?|l[\'’]istesso tempo|lo stesso tempo|rubato|ad lib|ad libitum|colla parte|liberamente|freely|pi[uù] mosso|meno mosso|mosso|pi[uù] lento|doppio movimento';
const BASE = 'larghissimo|largo|larghetto|grave|lento|adagio|adagietto|andante|andantino|moderato|allegretto|allegro|vivace|vivo|vivacissimo|presto|prestissimo';
const PHRASE = `${HOW}(?:${CHANGE}|${BASE})(?: ${HOW}(?:\\p{L}+))?`;
const TEMPO_WORD = new RegExp(`^${PHRASE}(?: ${PHRASE})*$`, 'iu');

/** Ist dieser Text, für sich gelesen, eine Tempoangabe? „ritmico“ und „decresc.“ sind keine. */
export function isTempoWord(text) { const t = plain(text); return t.length > 0 && t.length < 45 && TEMPO_WORD.test(t); }

const isMarkWord = (text) => isTempoWord(text) || !!readSwingWord(text);
/** „♫ = ♩♪“ mit Triolenklammer, wie Finale es in seiner Textschrift schreibt. */
const SWING_NOTES = /ŒÂ\s*=\s*Œ\s*Ç‰/u;

const UNIT = /^[whqex𝅝♩♪\uECA2-\uECAA]\s?[.·\uECB7]?$/u;

/** Textstücke einer Seite, die in einer Zeile dicht nebeneinander stehen, zu Wendungen verbinden. */
function phrases(texts) {
  const out = [];
  for (const t of texts.filter((q) => q.text.trim() && !q.music && Number.isFinite(q.x0)).sort((a, b) => a.x0 - b.x0)) {
    const h = Math.max(6, t.size || 0);
    const p = out.filter((q) => Math.abs(q.y - t.y) < 0.6 * h && t.x0 - q.x1 < 0.7 * h && t.x0 - q.x1 > -0.6 * h).sort((a, b) => b.x1 - a.x1)[0];
    if (p) { p.parts.push(t); p.x1 = Math.max(p.x1, t.x1); } else out.push({ parts: [t], x0: t.x0, x1: t.x1, y: t.y });
  }
  return out;
}
const joined = (parts) => parts.reduce((s, t, i) => s + (i && t.x0 - parts[i - 1].x1 > 0.15 * (t.size || 10) && !/\s$/.test(s) ? ' ' : '') + t.text, '').replace(/\s+/g, ' ').trim();

/** Tempoangaben einer Wendung: „Moderato ♩ = 104“ enthält zwei. */
function marksOf(phrase, timeSig) {
  const out = [], drawn = phrase.parts.filter((t) => SWING_NOTES.test(t.text));
  const parts = phrase.parts.map((t) => (drawn.includes(t) ? { ...t, text: t.text.replace(SWING_NOTES, '').trimEnd() } : t)).filter((t) => t.text.trim());
  if (drawn.length && !parts.some((t) => readSwingWord(t.text))) out.push({ kind: 'words', text: 'Swing', x0: drawn[0].x0, x1: drawn[0].x1 });
  const eq = parts.findIndex((t) => /=\s*(?:ca?\.?\s*)?\d*/.test(t.text));
  if (eq >= 0) {
    const from = !/^\s*\(?\s*=/.test(parts[eq].text) ? eq : eq && UNIT.test(parts[eq - 1].text.trim()) ? eq - 1 : eq > 1 && UNIT.test((parts[eq - 2].text + parts[eq - 1].text).trim()) ? eq - 2 : eq;
    const tempo = tempoFromText(parts.slice(from).map((t) => t.text).join(''), timeSig);
    if (tempo) out.push({ kind: 'metronome', tempo, x0: parts[from].x0, x1: phrase.x1 });
    const behind = /=\s*(?:ca?\.?\s*)?\d+(?:[.,]\d+)?(.*)$/u.exec(joined(parts.slice(from)))?.[1].trim();
    if (behind && readSwingWord(behind)) out.push({ kind: 'words', text: behind, x0: parts[from].x0, x1: phrase.x1 });
    if (from > 0 && isMarkWord(joined(parts.slice(0, from)))) out.push({ kind: 'words', text: joined(parts.slice(0, from)), x0: phrase.x0, x1: parts[from - 1].x1 });
    return out;
  }
  if (parts.length && isMarkWord(joined(parts))) return [...out, { kind: 'words', text: joined(parts), x0: parts[0].x0, x1: parts.at(-1).x1 }];
  return [...out, ...parts.filter((t) => isMarkWord(t.text)).map((t) => ({ kind: 'words', text: t.text.trim(), x0: t.x0, x1: t.x1 }))];
}

/**
 * Tempoangaben und Fermaten aus der PDF, jeweils mit der Note, zu der sie gehören.
 * @param {object} extracted  extractNotes(xml)
 * @param {Array<{texts?:Array<{text:string, x0:number, x1:number, y:number, size:number, music?:boolean}>, glyphs?:Array}>} pages  je Seite, in Pixeln der Seitenanalyse
 * @param {Array} placed  layoutNotes(...)
 * @returns {{marks:Array<{kind:'words'|'metronome', measureIndex:number, noteId:string, text?:string, tempo?:object, until?:object}>,
 *   fermatas:Array<{measureIndex:number, noteId?:string, barline?:boolean, below:boolean}>, sure:Set<number>}}
 *   sure = Takte, deren Fermaten vollständig aus der PDF bekannt sind
 */
export function readTempoSigns(extracted, pages, placed) {
  const marks = [], fermatas = [], sure = new Set();
  pages.forEach((pg, pi) => {
    const mine = placed.filter((m) => m.page === pi + 1 && m.box && m.staves?.length);
    if (!mine.length) return;
    const systems = [...new Set(mine.map((m) => m.system))].map((k) => {
      const ms = mine.filter((m) => m.system === k), staves = ms[0].staves;
      return { ms, staves, s: staves[0].spacing, top: staves[0].top, bottom: staves.at(-1).bottom };
    });
    // Einsätze eines Systems von links nach rechts; oben steht bei gleicher Spalte zuerst
    const columns = (sys) => sys.ms.flatMap((m) => m.notes.filter((n) => !n.note.grace && !n.note.chord && !n.note.hidden).map((n) => ({ m, n, x: n.x })))
      .sort((a, b) => a.x - b.x || a.n.staff - b.n.staff);

    for (const phrase of phrases(pg.texts || [])) {
      // Wörter stehen meist über ihrem System; ein Titel ist weiter weg
      const near = systems.map((sys) => ({ sys, d: phrase.y < sys.top ? sys.top - phrase.y : phrase.y > sys.bottom ? 1.5 * (phrase.y - sys.bottom) : 0 }))
        .filter(({ sys, d }) => d < 9 * sys.s).sort((a, b) => a.d - b.d)[0]?.sys;
      if (!near) continue;
      const cols = columns(near);
      if (!cols.length) continue;
      const over = near.ms.find((m) => phrase.x0 < m.box.x1) || near.ms.at(-1);
      for (const mark of marksOf(phrase, extracted.measures[over.measureIndex].timeSig)) {
        // Ein Wort hinter einem Taktstrich gehört nicht mehr zur letzten Note davor
        const after = cols.filter((c) => c.m.box.x1 > mark.x0), from = after.length ? after : cols;
        const best = Math.min(...from.map((c) => Math.abs(c.x - mark.x0)));
        const hits = from.filter((c) => Math.abs(c.x - mark.x0) < best + 0.5 * near.s);
        // Pausen zählen nur, wenn dort keine Note steht
        const at = hits.filter((c) => !c.n.rest).sort((a, b) => a.n.staff - b.n.staff)[0] || hits.sort((a, b) => a.n.staff - b.n.staff)[0];
        const out = { kind: mark.kind, measureIndex: at.m.measureIndex, noteId: at.n.id, ...(mark.text ? { text: mark.text } : {}), ...(mark.tempo ? { tempo: mark.tempo } : {}) };
        const line = mark.kind === 'words' && (pg.glyphs || []).filter((g) => g.type === 'line' && g.dashed && Math.abs(g.y1 - g.y) < 0.2 * near.s && Math.abs(g.y - phrase.y) < near.s && g.x > mark.x1 - 0.5 * near.s && g.x - mark.x1 < 2.5 * near.s).sort((a, b) => b.x1 - a.x1)[0];
        if (line) {
          const next = cols.find((c) => c.x > line.x1 - 0.3 * near.s);
          out.until = next ? { measureIndex: next.m.measureIndex, noteId: next.n.id } : { measureIndex: near.ms.at(-1).measureIndex };
        }
        marks.push(out);
      }
    }

    if (!(pg.glyphs || []).some((g) => g.type === 'head')) return;
    for (const m of mine) sure.add(m.measureIndex);
    for (const g of pg.glyphs.filter((q) => q.type === 'fermata')) {
      const below = g.value < 0, x = g.x + g.w / 2;
      const spot = systems.flatMap((sys) => sys.staves.map((st, staff) => ({ sys, staff, d: below ? g.y - st.bottom : st.top - g.y })))
        .filter(({ sys, d }) => d > -4 * sys.s && d < 9 * sys.s).sort((a, b) => Math.abs(a.d) - Math.abs(b.d))[0];
      if (!spot) continue;
      const { sys, staff } = spot, near = sys.ms.map((m) => ({ m, notes: m.notes.filter((n) => n.staff === staff && !n.note.grace && !n.note.chord && !n.note.hidden) }));
      const dist = ({ m, n }) => Math.abs((n.rest && (n.note.measureRest || n.note.dur >= extracted.measures[m.measureIndex].lenBeats) ? (m.box.x0 + m.box.x1) / 2 : n.x + 0.6 * sys.s) - x);
      const hit = near.flatMap(({ m, notes }) => notes.map((n) => ({ m, n }))).map((c) => ({ ...c, d: dist(c) })).sort((a, b) => a.d - b.d)[0];
      const bar = sys.ms.map((m) => ({ m, d: Math.abs(m.box.x1 - x) })).sort((a, b) => a.d - b.d)[0];
      if (bar.d < sys.s && !(hit && hit.d < bar.d)) fermatas.push({ measureIndex: bar.m.measureIndex, barline: true, below });
      else if (hit && hit.d < 3 * sys.s) fermatas.push({ measureIndex: hit.m.measureIndex, noteId: hit.n.id, below });
      else for (const m of sys.ms) if (x > m.box.x0 && x < m.box.x1) sure.delete(m.measureIndex); // gedruckt, aber keiner Note zuzuordnen: nichts wegnehmen
    }
  });
  return { marks, fermatas, sure };
}

/** Die Spielweise auch für andere Programme (MusicXML 4). */
function swingSound(text) {
  const s = readSwingWord(text);
  if (!s) return [];
  if (s.style === 'straight') return [el('sound', {}, [el('swing', {}, [el('straight')])])];
  const [first, second] = s.ratio === 0.6 ? [3, 2] : s.ratio === 0.75 ? [3, 1] : [2, 1];
  return [el('sound', {}, [el('swing', {}, [el('first', {}, [], first), el('second', {}, [], second), el('swing-type', {}, [], s.style)])])];
}

const directionTypes = (d) => kids(d, 'direction-type');
/** <notations> einer Note, vor lyric, play und listen. */
function notationsOf(note) {
  const have = kids(note, 'notations')[0];
  if (have) return have;
  const at = note.children.findIndex((c) => ['lyric', 'play', 'listen'].includes(c.name)), nt = el('notations');
  note.children.splice(at < 0 ? note.children.length : at, 0, nt);
  return nt;
}

/**
 * Fehlendes in die MusicXML schreiben und Fermaten entfernen, die nicht gedruckt sind. Ein zweiter Lauf ändert nichts mehr.
 * @returns {{xml:string, changed:number}} dieselbe Zeichenkette, wenn nichts zu tun war
 */
export function writeTempoSigns(xmlText, { marks, fermatas, sure }) {
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') return { xml: xmlText, changed: 0 };
  const parts = kids(root, 'part').map((p) => kids(p, 'measure'));
  // Erst alle Stellen nachschlagen, dann schreiben: Die Kennungen zählen Noten, keine anderen Elemente
  const spot = (id) => { const [mi, pi, seq] = id.split(':').map(Number), measure = parts[pi]?.[mi]; return { measure, note: kids(measure, 'note')[seq] }; };
  let changed = 0;
  const insert = ({ measure, note }, node) => { measure.children.splice(note ? measure.children.indexOf(note) : endOf(measure), 0, node); changed++; };
  const endOf = (m) => m.children.findLastIndex((c) => ['note', 'backup', 'forward', 'direction', 'harmony'].includes(c.name)) + 1;
  const staffOf = (note) => kids(note, 'staff').map((c) => el('staff', {}, [], c.text.trim()));

  for (const k of marks) {
    const at = spot(k.noteId), there = parts.flatMap((p) => kids(p[k.measureIndex], 'direction')).flatMap(directionTypes);
    if (!at.note) continue;
    if (k.kind === 'metronome') {
      // Das Tempo in Takt 1 setzt writeTempo
      if (k.measureIndex === 0 || there.some((t) => kids(t, 'metronome').length)) continue;
      const { bpm, beatUnit, dots } = k.tempo;
      insert(at, el('direction', { placement: 'above' }, [
        el('direction-type', {}, [el('metronome', { parentheses: 'no' }, [el('beat-unit', {}, [], beatUnit), ...(dots ? [el('beat-unit-dot')] : []), el('per-minute', {}, [], bpm)])]),
        ...staffOf(at.note), el('sound', { tempo: String(Math.round(quarterBpm(k.tempo) * 100) / 100) }),
      ]));
      continue;
    }
    if (there.some((t) => kids(t, 'words').some((w) => plain(w.text) === plain(k.text)))) continue;
    insert(at, el('direction', { placement: 'above' }, [
      el('direction-type', {}, [el('words', {}, [], k.text)]), ...(k.until ? [el('direction-type', {}, [el('dashes', { type: 'start', number: '1' })])] : []), ...staffOf(at.note), ...swingSound(k.text),
    ]));
    if (k.until) {
      const end = k.until.noteId ? spot(k.until.noteId) : { measure: parts[Number(k.noteId.split(':')[1])][k.until.measureIndex], note: null };
      insert(end, el('direction', {}, [el('direction-type', {}, [el('dashes', { type: 'stop', number: '1' })]), ...(end.note ? staffOf(end.note) : [])]));
    }
  }

  // Ein Akkord trägt die Fermate an irgendeinem seiner Töne
  const chordOf = (measure, note) => {
    const all = measure.children, out = [note];
    for (let i = all.indexOf(note) + 1; i < all.length && all[i].name === 'note' && kids(all[i], 'chord').length; i++) out.push(all[i]);
    return out;
  };
  const has = (note) => kids(note, 'notations').some((x) => kids(x, 'fermata').length), keep = new Set();
  for (const f of fermatas) {
    const node = el('fermata', { type: f.below ? 'inverted' : 'upright' });
    if (f.barline) {
      const m = parts[0][f.measureIndex];
      let b = kids(m, 'barline').find((c) => (c.attrs.location || 'right') === 'right');
      if (b && kids(b, 'fermata').length) continue;
      if (!b) m.children.push(b = el('barline', { location: 'right' }));
      const at = b.children.findIndex((c) => ['ending', 'repeat'].includes(c.name));
      b.children.splice(at < 0 ? b.children.length : at, 0, node); changed++;
      continue;
    }
    const { measure, note } = spot(f.noteId);
    if (!note) continue;
    const chord = chordOf(measure, note);
    chord.forEach((n) => keep.add(n));
    if (chord.some(has)) continue;
    notationsOf(note).children.push(node); changed++;
  }
  for (const p of parts) for (const mi of sure) for (const note of kids(p[mi], 'note')) {
    if (keep.has(note) || !has(note)) continue;
    for (const x of kids(note, 'notations')) x.children = x.children.filter((c) => c.name !== 'fermata');
    note.children = note.children.filter((c) => c.name !== 'notations' || c.children.length);
    changed++;
  }
  return { xml: changed ? serializeXML(root) : xmlText, changed };
}
