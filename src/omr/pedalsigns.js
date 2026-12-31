/**
 * Leggio – Haltepedal aus der PDF: „Ped.“ und Stern, Pedallinien mit Haken. Läuft ohne DOM.
 *
 * Beim Abspielen klingen Töne unter dem Pedal weiter (dynamics.js). Das Pedal gilt für beide Hände, darum zählt der nächste
 * Einsatz in der Zeile über dem Zeichen und in der darüber.
 */

import { parseXML } from '../score/musicxml.js';
import { serializeXML } from './edit.js';

const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const DOWN = new Set(['pedal', 'pedal.Ped']), UP = new Set(['pedal-up', 'pedal.*']);

/** Pedallinien unter einer Zeile: waagerecht, am Ende ein Haken nach oben. `open`: sie fängt ohne Haken an, also hinter „Ped.“ */
function linesOn(glyphs, s) {
  const lines = glyphs.filter((g) => g.type === 'line' && !g.dashed), uprights = lines.filter((g) => Math.abs(g.x1 - g.x) < 0.1 * s && Math.abs(g.y1 - g.y) > 0.5 * s && Math.abs(g.y1 - g.y) < 2.5 * s);
  const hook = (x, y) => uprights.some((g) => Math.abs(g.x - x) < 0.3 * s && Math.abs(Math.max(g.y, g.y1) - y) < 0.3 * s);
  return lines.filter((g) => Math.abs(g.y1 - g.y) < 0.1 * s && Math.abs(g.x1 - g.x) > 2 * s).map((g) => ({ x: Math.min(g.x, g.x1), x1: Math.max(g.x, g.x1), y: g.y }))
    .map((l) => ({ ...l, from: hook(l.x, l.y), to: hook(l.x1, l.y) })).filter((l) => l.to);
}

/**
 * @param {Array<{glyphs?:Array}>} pages  je Seite, in Pixeln der Seitenanalyse
 * @param {Array} placed  layoutNotes(...)
 * @returns {Array<{measureIndex:number, noteId:string|null, type:'start'|'stop'}>}  noteId null: am Ende des Takts
 */
export function readPedals(pages, placed) {
  const out = [];
  pages.forEach((pg, pi) => {
    const mine = placed.filter((m) => m.page === pi + 1 && m.box && m.staves?.length), glyphs = pg.glyphs || [];
    if (!mine.length) return;
    for (const k of [...new Set(mine.map((m) => m.system))].sort((a, b) => a - b)) {
      const row = mine.filter((m) => m.system === k), s = row[0].staves[0].spacing, top = row[0].staves[0].top, bottom = row[0].staves.at(-1).bottom;
      const below = Math.min(bottom + 14 * s, ...mine.filter((m) => m.system !== k && m.staves[0].top > bottom).map((m) => m.staves[0].top)); // nicht bis in die nächste Zeile
      const here = glyphs.filter((g) => g.y > top && g.y < below), marks = here.filter((g) => g.type === 'sign' && (DOWN.has(g.name) || UP.has(g.name)));
      const cols = row.flatMap((m) => m.notes.filter((n) => !n.note?.grace && !n.note?.hidden).map((n) => ({ m, id: n.id, x: n.x, staff: n.staff, onset: n.note?.onset ?? 0 }))).sort((a, b) => a.x - b.x);
      const staves = row[0].staves, over = (y) => Math.max(0, staves.findLastIndex((st) => st.bottom < y)); // Zeile über dem Zeichen
      const barAt = (x) => row.find((m) => x < m.box.x1) || row.at(-1);
      // LilyPond setzt den Stern unter die Note, mit der das Pedal wieder oben ist; sonst endet er vor ihr oder vor dem Taktstrich
      const spots = marks.map((g) => ({ x: g.x + (g.name === 'pedal-up' ? 0.5 * (g.w || 0) : (g.w || 0) / 2 - 0.8 * s), left: g.x, staff: over(g.y), type: DOWN.has(g.name) ? 'start' : 'stop' }));
      for (const l of linesOn(here, s)) {
        const staff = over(l.y);
        if (l.y < staves[staff].bottom + 0.5 * s || (staves[staff + 1] && l.y > staves[staff + 1].top - 0.5 * s)) continue; // in einer Notenzeile
        const word = marks.find((g) => DOWN.has(g.name) && Math.abs(g.y - l.y) < 1.5 * s && l.x > g.x && l.x - g.x - (g.w || 0) < 3 * s);
        if (!word && !l.from) continue; // eine andere Linie, etwa unter einer N-tole
        if (!word) spots.push({ x: l.x, left: l.x, staff, type: 'start' });
        spots.push({ x: l.x1 - 0.8 * s, left: l.x1 - 0.8 * s, staff, type: 'stop' });
      }
      for (const p of spots.sort((a, b) => a.left - b.left || (a.type === 'stop' ? -1 : 1))) {
        const bar = barAt(p.type === 'start' ? p.left + 0.5 * s : p.left), inside = cols.filter((c) => c.m === bar && (c.staff === p.staff || c.staff === p.staff - 1));
        const next = p.type === 'start' ? inside.filter((c) => Math.abs(c.x - p.left) < 3 * s || c.x > p.left).sort((a, b) => Math.abs(a.x - p.left - 0.5 * s) - Math.abs(b.x - p.left - 0.5 * s))[0] : inside.find((c) => c.x > p.x);
        if (next || p.type === 'stop') out.push({ measureIndex: bar.measureIndex, noteId: next?.id ?? null, type: p.type, at: next?.onset ?? Infinity });
      }
    }
  });
  // Ein Stern ohne „Ped.“ davor sagt nichts. „Ped.“ ohne Stern löst im selben oder nächsten Takt das nächste „Ped.“ ab;
  // steht lange keines mehr, heißt es nur „mit Pedal“, und wo es wechselt, bleibt den Spielenden überlassen
  // Zeitlich ordnen: Beim Wechsel steht das neue „Ped.“ manchmal schon links vom alten Stern
  out.sort((a, b) => a.measureIndex - b.measureIndex || a.at - b.at || (a.type === b.type ? 0 : a.type === 'stop' ? -1 : 1));
  const ends = out.map(() => true);
  for (let i = out.length - 1; i >= 0; i--) if (out[i].type === 'start') ends[i] = !!out[i + 1] && ends[i + 1] && (out[i + 1].type === 'stop' || out[i + 1].measureIndex - out[i].measureIndex < 2);
  let down = false;
  return out.filter((p, i) => { const keep = p.type === 'start' ? ends[i] : down; down = p.type === 'start' && keep; return keep; }).map(({ measureIndex, noteId, type }) => ({ measureIndex, noteId, type }));
}

/** Pedal eintragen, wenn die Partitur noch keines hat. Ein zweiter Lauf ändert nichts mehr. */
export function writePedals(xmlText, pedals) {
  if (!pedals.length) return { xml: xmlText, changed: 0 };
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') return { xml: xmlText, changed: 0 };
  const parts = kids(root, 'part').map((p) => kids(p, 'measure'));
  if (parts.some((p) => p.some((m) => kids(m, 'direction').some((d) => kids(d, 'direction-type').some((t) => kids(t, 'pedal').length))))) return { xml: xmlText, changed: 0 };
  const spot = (id) => { const [mi, pi, seq] = id.split(':').map(Number); return { pi, note: kids(parts[pi]?.[mi], 'note')[seq] }; };
  // Erst alle Stellen nachschlagen: Die Kennungen zählen Noten. Das Ende gehört in die Stimme, in der das Pedal anfing
  let part = parts.length - 1, changed = 0;
  const places = pedals.map((p) => { const at = p.noteId ? spot(p.noteId) : null; if (p.type === 'start' && at) part = at.pi; return { ...p, measure: parts[at?.pi ?? part]?.[p.measureIndex], note: at?.note, pi: at?.pi ?? part }; });
  for (const p of places) {
    if (!p.measure || (p.noteId && !p.note)) continue;
    const first = p.note && kids(p.note, 'chord').length ? kids(p.measure, 'note').slice(0, kids(p.measure, 'note').indexOf(p.note)).findLast((n) => !kids(n, 'chord').length) : p.note;
    const staff = kids(first, 'staff').map((c) => el('staff', {}, [], c.text.trim()));
    const node = el('direction', { placement: 'below' }, [el('direction-type', {}, [el('pedal', { type: p.type, line: 'no', sign: 'yes' })]), ...staff]);
    p.measure.children.splice(first ? p.measure.children.indexOf(first) : p.measure.children.findLastIndex((c) => ['note', 'backup', 'forward', 'direction', 'harmony'].includes(c.name)) + 1, 0, node);
    changed++;
  }
  return { xml: changed ? serializeXML(root) : xmlText, changed };
}
