/**
 * Leggio – kleine Korrekturen an einer MusicXML (Tonhöhe ändern, Note löschen, Akkordsymbol).
 *
 * Arbeitet auf dem Baum von parseXML und schreibt ihn wieder als Text. Kommentare und die
 * DOCTYPE-Zeile werden dabei neu erzeugt; der musikalische Inhalt bleibt unverändert.
 * Note-IDs wie in extractNotes: "<takt>:<stimme>:<lfd. <note> im Takt>".
 */

import { parseXML } from '../score/musicxml.js';

const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');

export function serializeXML(root) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>'];
  if (root.name === 'score-partwise') out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  const walk = (n, ind) => {
    const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
    const text = n.text.trim();
    if (!n.children.length) {
      out.push(text ? `${ind}<${n.name}${attrs}>${escText(text)}</${n.name}>` : `${ind}<${n.name}${attrs}/>`);
      return;
    }
    // Elemente, deren Kinder kurz sind, kompakt in eine Zeile (wie <pitch>)
    const flat = n.children.every((c) => !c.children.length) && n.children.length <= 4;
    if (flat) {
      const inner = n.children.map((c) => {
        const a = Object.entries(c.attrs).map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
        const t = c.text.trim();
        return t ? `<${c.name}${a}>${escText(t)}</${c.name}>` : `<${c.name}${a}/>`;
      }).join('');
      out.push(`${ind}<${n.name}${attrs}>${text ? escText(text) : ''}${inner}</${n.name}>`);
      return;
    }
    out.push(`${ind}<${n.name}${attrs}>${text ? escText(text) : ''}`);
    for (const c of n.children) walk(c, ind + '  ');
    out.push(`${ind}</${n.name}>`);
  };
  const top = root.name === '#document' ? root.children : [root];
  for (const c of top) walk(c, '');
  return out.join('\n') + '\n';
}

const el = (name, text = '', children = [], attrs = {}) => ({ name, attrs, children, text: String(text) });
const child = (n, name) => n.children.find((c) => c.name === name) || null;

function findNote(root, id) {
  const [mi, pi, seq] = id.split(':').map(Number);
  const part = root.children.filter((c) => c.name === 'part')[pi];
  const measure = part?.children.filter((c) => c.name === 'measure')[mi];
  const note = measure?.children.filter((c) => c.name === 'note')[seq];
  if (!note) throw new Error(`Note ${id} nicht gefunden`);
  return { part, measure, note };
}

function keyAlter(fifths, step) {
  const sharps = 'FCGDAEB', flats = 'BEADGCF';
  if (fifths > 0 && sharps.slice(0, fifths).includes(step)) return 1;
  if (fifths < 0 && flats.slice(0, -fifths).includes(step)) return -1;
  return 0;
}

/** Aktuelle Tonart einer Zeile vor einem Takt (letztes <key><fifths> davor oder darin; mit number nur für diese Zeile). */
function fifthsAt(part, measure, staff) {
  let f = 0;
  for (const m of part.children.filter((c) => c.name === 'measure')) {
    for (const a of m.children.filter((c) => c.name === 'attributes')) for (const k of a.children.filter((c) => c.name === 'key')) {
      const fi = (k.attrs.number || staff) === staff && child(k, 'fifths');
      if (fi) f = parseInt(fi.text, 10) || 0;
    }
    if (m === measure) break;
  }
  return f;
}

/**
 * Welches Vorzeichen gilt vor dieser Note für step+octave? Ein früheres Vorzeichen im selben Takt
 * (gleiche Notenzeile) gilt bis zum Taktstrich, sonst die Tonart.
 */
function alterInEffect(part, measure, note, step, octave) {
  const staffOf = (n) => child(n, 'staff')?.text.trim() || '1';
  const staff = staffOf(note);
  let alter = keyAlter(fifthsAt(part, measure, staff), step);
  for (const n of measure.children) {
    if (n === note) break;
    if (n.name !== 'note' || staffOf(n) !== staff) continue;
    const p = child(n, 'pitch');
    if (!p || child(p, 'step')?.text.trim() !== step || Number(child(p, 'octave')?.text) !== octave) continue;
    alter = Number(child(p, 'alter')?.text || 0);
  }
  return alter;
}

/** Alles entfernen, was zu einer klingenden Note gehört, damit eine saubere Pause übrig bleibt. */
function toRest(note) {
  const p = child(note, 'pitch') || child(note, 'unpitched');
  if (p) note.children.splice(note.children.indexOf(p), 1, el('rest'));
  note.children = note.children.filter((c) => !['accidental', 'stem', 'beam', 'tie', 'notehead', 'lyric'].includes(c.name));
  for (const n of note.children.filter((c) => c.name === 'notations')) n.children = n.children.filter((c) => !['tied', 'slur', 'arpeggiate'].includes(c.name));
  note.children = note.children.filter((c) => c.name !== 'notations' || c.children.length);
}

/**
 * Änderungen anwenden.
 * @param {string} xmlText
 * @param {Array<{id:string, op:'pitch', step:string, alter:number, octave:number} | {id:string, op:'delete'} | {id:string, op:'rest'}>} edits
 * @returns {string}
 */
export function applyEdits(xmlText, edits) {
  const doc = parseXML(xmlText);
  const root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  // Löschungen zuletzt und von hinten, damit IDs der übrigen Noten stimmen
  const ordered = [...edits.filter((e) => e.op !== 'delete'), ...edits.filter((e) => e.op === 'delete').sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))];
  for (const e of ordered) {
    const { part, measure, note } = findNote(root, e.id);
    if (e.op === 'pitch') {
      let p = child(note, 'pitch');
      const rest = child(note, 'rest');
      if (!p) {
        p = el('pitch');
        const idx = rest ? note.children.indexOf(rest) : note.children.findIndex((c) => c.name === 'duration');
        note.children.splice(Math.max(0, idx), rest ? 1 : 0, p);
      }
      p.children = [el('step', e.step)];
      if (e.alter) p.children.push(el('alter', e.alter));
      p.children.push(el('octave', e.octave));
      // Vorzeichen-Anzeige: nur wenn es von dem abweicht, was an dieser Stelle ohnehin gilt
      const acc = child(note, 'accidental');
      const want = (e.alter || 0) !== alterInEffect(part, measure, note, e.step, e.octave);
      const name = { 2: 'double-sharp', 1: 'sharp', 0: 'natural', '-1': 'flat', '-2': 'flat-flat' }[e.alter] || 'natural';
      if (want) {
        if (acc) acc.text = name;
        else {
          const before = note.children.findIndex((c) => ['time-modification', 'stem', 'notehead', 'staff', 'beam', 'notations', 'lyric'].includes(c.name));
          note.children.splice(before < 0 ? note.children.length : before, 0, el('accidental', name));
        }
      } else if (acc) {
        note.children.splice(note.children.indexOf(acc), 1);
      }
    } else if (e.op === 'rest') {
      toRest(note);
    } else if (e.op === 'delete') {
      // Akkordton: einfach entfernen; Hauptnote eines Akkords: nächster Akkordton übernimmt
      const idx = measure.children.indexOf(note);
      const next = measure.children[idx + 1];
      if (!child(note, 'chord') && next && next.name === 'note' && child(next, 'chord')) {
        next.children.splice(next.children.indexOf(child(next, 'chord')), 1);
        measure.children.splice(idx, 1);
      } else if (child(note, 'chord')) {
        measure.children.splice(idx, 1);
      } else {
        // Einzelnote: in Pause umwandeln, damit die Taktdauer stimmt
        toRest(note);
      }
    }
  }
  return serializeXML(root);
}

/** Tonhöhe um diatonische Stufen verschieben (Vorzeichen auf Tonart zurücksetzen). */
export function shiftStep(note, steps, fifths = 0) {
  const order = 'CDEFGAB';
  let idx = order.indexOf(note.step) + steps;
  let octave = note.octave + Math.floor(idx / 7);
  idx = ((idx % 7) + 7) % 7;
  const step = order[idx];
  return { step, octave, alter: keyAlter(fifths, step) };
}

const CLEF_AFTER = new Set(['staff-details', 'transpose', 'directive', 'measure-style']);

/**
 * Schlüssel einer Zeile ab einem Takt durch die gedruckten ersetzen. Tonhöhen bleiben, wie sie sind.
 * @param {string} xmlText
 * @param {{part:number, staff:number, from:number, clefs:Array<{measureIndex:number, noteId:string|null, sign:string, line:number, octaveChange:number}>}} o
 *   part = Index des Parts, staff = Zeile im Part (ab 1), noteId = Note, vor der der Schlüssel steht (null = Taktanfang)
 */
export function replaceClefs(xmlText, { part: pi, staff, from, clefs }) {
  const doc = parseXML(xmlText);
  const root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  const measures = root.children.filter((c) => c.name === 'part')[pi].children.filter((c) => c.name === 'measure');
  const places = clefs.map((c) => ({ c, note: c.noteId ? findNote(root, c.noteId).note : null }));
  for (const m of measures.slice(from)) {
    for (const a of m.children.filter((c) => c.name === 'attributes')) a.children = a.children.filter((c) => !(c.name === 'clef' && (c.attrs.number || '1') === String(staff)));
    m.children = m.children.filter((c) => c.name !== 'attributes' || c.children.length);
  }
  for (const { c, note } of places) {
    const m = measures[c.measureIndex];
    const node = el('clef', '', [el('sign', c.sign), el('line', c.line), ...(c.octaveChange ? [el('clef-octave-change', c.octaveChange)] : [])], { number: String(staff) });
    if (note) {
      let at = m.children.indexOf(note);
      while (at > 0 && child(m.children[at], 'chord')) at--;
      m.children.splice(at, 0, el('attributes', '', [node]));
      continue;
    }
    const first = m.children.findIndex((x) => ['note', 'backup', 'forward'].includes(x.name));
    let a = m.children.slice(0, first < 0 ? m.children.length : first).find((x) => x.name === 'attributes');
    if (!a) { a = el('attributes'); m.children.splice(m.children.findIndex((x) => x.name === 'print') + 1, 0, a); }
    const k = a.children.findIndex((x) => CLEF_AFTER.has(x.name));
    a.children.splice(k < 0 ? a.children.length : k, 0, node);
  }
  return serializeXML(root);
}
