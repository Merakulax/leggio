/**
 * Leggio – Ausschnitte einer MusicXML: der Anfang, oder ein einzelner Takt einer MusicXML als eigene kleine Partitur, damit er sich allein setzen lässt. Schlüssel,
 * Tonart, Taktart und eine laufende 8va gelten so, wie sie an dieser Stelle im Stück gelten. Läuft ohne DOM.
 */

import { parseXML } from './musicxml.js';
import { serializeXML } from '../omr/edit.js';

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const child = (n, name) => n?.children.find((c) => c.name === name) || null;
const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });
const shiftOf = (d) => kids(d, 'direction-type').flatMap((t) => kids(t, 'octave-shift'))[0] || null;
const staffOf = (d) => child(d, 'staff')?.text.trim() || '1';
const shiftNode = (staff, attrs) => el('direction', {}, [el('direction-type', {}, [el('octave-shift', attrs)]), el('staff', {}, [], staff)]);

/** Angaben, die weitergelten, übernehmen. */
function take(state, a) {
  for (const c of a.children) {
    if (['divisions', 'staves', 'time'].includes(c.name)) state[c.name] = c;
    else if (c.name === 'key' && !c.attrs.number) state.keys = new Map([['', c]]);
    else if (c.name === 'key') state.keys.set(c.attrs.number, c);
    else if (c.name === 'clef') state.clefs.set(c.attrs.number || '1', c);
    else if (c.name === 'transpose') state.transpose = c;
  }
}

/**
 * @param {string} xml MusicXML (partwise)
 * @param {number} mi Takt-Index
 * @returns {string} Partitur aus nur diesem Takt, mit Noten und Lautstärken, ohne Text, Bögen und Klammern, die in
 *   andere Takte reichen können
 */
export function measureAlone(xml, mi) {
  const doc = parseXML(xml), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  const parts = kids(root, 'part').map((p) => {
    const bars = kids(p, 'measure'), state = { keys: new Map(), clefs: new Map() }, open = new Map();
    for (const m of bars.slice(0, mi)) for (const c of m.children) {
      if (c.name === 'attributes') take(state, c);
      const o = c.name === 'direction' && shiftOf(c);
      if (o && o.attrs.type === 'stop') open.delete(staffOf(c)); else if (o) open.set(staffOf(c), o);
    }
    // Eine Klammer ohne Ende gilt nur in ihrem Takt, wie in extractNotes
    const later = bars.slice(mi).flatMap((m) => kids(m, 'direction')).filter(shiftOf);
    for (const staff of [...open.keys()]) if (later.find((d) => staffOf(d) === staff) === undefined || shiftOf(later.find((d) => staffOf(d) === staff)).attrs.type !== 'stop') open.delete(staff);
    const body = [];
    let started = false;
    const shifts = new Map([...open].map(([staff, o]) => [staff, o]));
    for (const c of bars[mi]?.children || []) {
      if (['note', 'backup', 'forward'].includes(c.name)) started = true;
      if (c.name === 'attributes' && !started) { take(state, c); continue; }
      if (c.name === 'direction') {
        const o = shiftOf(c), loud = kids(c, 'direction-type').some((t) => child(t, 'dynamics'));
        if (!o && !loud) continue;
        if (o?.attrs.type === 'stop') { if (!shifts.delete(staffOf(c))) continue; } else if (o) shifts.set(staffOf(c), o);
      } else if (c.name === 'note') {
        // Halte- und Bindebögen zeichnet der Takt-Editor selbst, auch die über den Taktstrich
        c.children = c.children.filter((x) => x.name !== 'tie');
        for (const n of kids(c, 'notations')) n.children = n.children.filter((x) => !['tied', 'slur'].includes(x.name));
        c.children = c.children.filter((x) => x.name !== 'notations' || x.children.length);
      } else if (c.name === 'barline') c.children = c.children.filter((x) => x.name !== 'ending');
      else if (!['backup', 'forward', 'attributes', 'harmony'].includes(c.name)) continue;
      body.push(c);
    }
    const attributes = el('attributes', {}, [state.divisions, ...state.keys.values(), state.time, state.staves, ...state.clefs.values(), state.transpose].filter(Boolean));
    const measure = el('measure', { number: '1' }, [attributes, ...[...open].map(([staff, o]) => shiftNode(staff, o.attrs)), ...body, ...[...shifts].map(([staff, o]) => shiftNode(staff, { type: 'stop', size: o.attrs.size || '8' }))]);
    return el('part', p.attrs, [measure]);
  });
  return serializeXML(el('score-partwise', { version: '4.0' }, [child(root, 'part-list') || el('part-list'), ...parts]));
}

/** Nur die ersten n Takte jeder Stimme. Schneidet im Text, denn große Partituren ganz zu zerlegen dauert. */
export function firstMeasures(xml, n) {
  return xml.replace(/(<part\s[^>]*>)([\s\S]*?)(<\/part>)/g, (all, open, body, close) => {
    let end = 0;
    for (let i = 0; i < n; i++) {
      const at = body.indexOf('</measure>', end);
      if (at < 0) return all;
      end = at + 10;
    }
    return open + body.slice(0, end) + close;
  });
}
