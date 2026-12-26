/**
 * Leggio – Notenzeilen einer MusicXML: welche gibt es, welche sind leer, und eine Fassung ohne bestimmte Zeilen.
 *
 * Zeilen sind über alle Stimmen (Parts) durchgezählt, 0 = oberste, wie `staff` in extractNotes. Was für das ganze Stück
 * gilt und nur in einer weggelassenen Zeile steht (Tempo, Sprünge, Wiederholungszeichen), kommt an dieselbe Stelle der
 * obersten Zeile, die bleibt. Taktzahl, Taktlängen und Töne der anderen Zeilen ändern sich nicht. Läuft ohne DOM.
 */

import { parseXML } from './musicxml.js';
import { readTempoWord } from './tempomap.js';
import { serializeXML } from '../omr/edit.js';

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const child = (n, name) => n?.children.find((c) => c.name === name) || null;
const txt = (n, name) => child(n, name)?.text.trim() || '';
const el = (name, children = [], text = '') => ({ name, attrs: {}, children, text: String(text) });
const has = (n, name) => n.children.some((c) => c.name === name);
const staffOf = (n) => Math.max(1, parseInt(txt(n, 'staff') || '1', 10) || 1);
const lengthOf = (n) => (has(n, 'chord') || has(n, 'grace') ? 0 : Number(txt(n, 'duration')) || 0);

function partwise(xml) {
  const doc = parseXML(xml), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  return root?.name === 'score-partwise' ? root : null;
}

function list(root) {
  const names = new Map(kids(child(root, 'part-list'), 'score-part').map((p) => [p.attrs.id, txt(p, 'part-name')]));
  const out = [];
  kids(root, 'part').forEach((p, part) => {
    const bars = kids(p, 'measure');
    const count = Math.max(1, ...bars.flatMap((m) => kids(m, 'attributes')).map((a) => parseInt(txt(a, 'staves'), 10) || 1));
    const mine = Array.from({ length: count }, (_, k) => ({ row: out.length + k, part, staff: k + 1, name: names.get(p.attrs.id) || '', notes: 0, hidden: false }));
    const print = mine.map(() => []);
    for (const m of bars) for (const c of m.children) {
      if (c.name === 'note' && !has(c, 'rest')) { const r = mine[staffOf(c) - 1]; if (r) r.notes++; }
      if (c.name === 'attributes') for (const d of kids(c, 'staff-details')) print[(parseInt(d.attrs.number, 10) || 1) - 1]?.push(d.attrs['print-object']);
    }
    mine.forEach((r, k) => { r.hidden = print[k].length > 0 && print[k].every((v) => v === 'no'); });
    out.push(...mine);
  });
  return out;
}

/**
 * @param {string} xml MusicXML (partwise)
 * @returns {{row:number, part:number, staff:number, name:string, notes:number, hidden:boolean}[]}
 *   notes = Zahl der Töne (0 = nur Pausen); hidden = die Datei selbst sagt durchgehend, dass die Zeile nicht gedruckt wird
 */
export function rowsOf(xml) { const root = partwise(xml); return root ? list(root) : []; }

const JUMPS = ['dacapo', 'dalsegno', 'segno', 'coda', 'tocoda', 'fine', 'forward-repeat'];
/** Gilt diese Angabe für das ganze Stück und nicht nur für ihre Zeile? */
function forAll(d) {
  const sounds = d.name === 'sound' ? [d] : kids(d, 'sound'), types = kids(d, 'direction-type').flatMap((t) => t.children);
  return sounds.some((s) => s.attrs.tempo || JUMPS.some((j) => s.attrs[j])) || types.some((t) => ['metronome', 'segno', 'coda', 'rehearsal'].includes(t.name) || (t.name === 'words' && !!readTempoWord(t.text)));
}
const same = (a, b) => a.name === b.name && a.text.trim() === b.text.trim() && a.children.length === b.children.length && a.children.every((c, i) => same(c, b.children[i])) && JSON.stringify(a.attrs) === JSON.stringify(b.attrs);

/** Kinder eines Takts mit ihrer Zeit in Vierteln. `divisions` gilt vom Takt davor weiter. */
function timed(measure, divisions) {
  let at = 0, div = divisions;
  const out = [];
  for (const c of measure.children) {
    if (c.name === 'attributes') div = Number(txt(c, 'divisions')) || div;
    out.push({ c, at });
    if (c.name === 'note' || c.name === 'forward') at += lengthOf(c) / div;
    else if (c.name === 'backup') at -= lengthOf(c) / div;
  }
  return { out, div };
}

/** Angaben für alle aus einem Takt in den gleichen Takt der Zeile setzen, die bleibt. */
function carry(found, measure, divisions, staff) {
  const there = timed(measure, divisions).out;
  for (const { c, at } of found) {
    if (there.some((o) => Math.abs(o.at - at) < 1e-6 && o.c.name === c.name && forAll(o.c) && same({ ...o.c, children: o.c.children.filter((x) => x.name !== 'staff') }, { ...c, children: c.children.filter((x) => x.name !== 'staff') }))) continue;
    c.children = c.children.filter((x) => x.name !== 'staff' && x.name !== 'offset' && x.name !== 'voice');
    let near = there.find((o) => ['note', 'forward'].includes(o.c.name) && !has(o.c, 'chord') && Math.abs(o.at - at) < 1e-6);
    if (!near) { // dort fängt nichts an: an die letzte Grenze davor, der Rest als Abstand
      near = there.filter((o) => o.c.name === 'note' && !has(o.c, 'chord') && o.at < at).sort((a, b) => b.at - a.at)[0];
      if (near && c.name === 'direction') c.children.splice(c.children.findLastIndex((x) => x.name === 'direction-type') + 1, 0, el('offset', [], Math.round((at - near.at) * divisions)));
    }
    if (c.name === 'direction' && staff > 1) c.children.splice(has(c, 'sound') ? c.children.findIndex((x) => x.name === 'sound') : c.children.length, 0, el('staff', [], staff));
    measure.children.splice(near ? measure.children.indexOf(near.c) : measure.children.length, 0, c);
  }
}

/** Wiederholungszeichen, Klammern und Doppelstriche stehen manchmal nur in der obersten Stimme. */
function carryBars(from, to) {
  for (const b of kids(from, 'barline')) {
    const side = b.attrs.location || 'right', mine = kids(to, 'barline').find((x) => (x.attrs.location || 'right') === side);
    if (!mine) { if (side === 'left') to.children.splice(to.children.findIndex((c) => c.name !== 'print') < 0 ? to.children.length : to.children.findIndex((c) => c.name !== 'print'), 0, b); else to.children.push(b); continue; }
    for (const name of ['ending', 'repeat']) if (has(b, name) && !has(mine, name)) mine.children.push(child(b, name));
  }
}

/** Zeilen innerhalb einer Stimme herausnehmen: Ihre Noten werden zu Zeit, die vergeht. */
function thin(part, gone) {
  const count = new Map(); // alte Zeilennummer → neue
  const top = Math.max(1, ...kids(part, 'measure').flatMap((m) => kids(m, 'attributes')).map((a) => parseInt(txt(a, 'staves'), 10) || 1));
  for (let k = 1, n = 1; k <= top; k++) if (!gone.has(k)) count.set(k, n++);
  const setStaff = (c) => { const s = child(c, 'staff'); if (s) s.text = String(count.get(staffOf(c)) || 1); return c; };
  for (const m of kids(part, 'measure')) {
    const out = [];
    let lost = false; // Hauptnote des Akkords ist weg: der nächste Ton, der bleibt, übernimmt ihre Zeit
    for (const c of m.children) {
      if (c.name === 'attributes') {
        for (const s of kids(c, 'staves')) s.text = String(count.size);
        c.children = c.children.filter((x) => x.name !== 'part-symbol' && !(x.attrs.number && ['key', 'time', 'clef', 'staff-details', 'transpose', 'for-part'].includes(x.name) && gone.has(Number(x.attrs.number))) && !(!x.attrs.number && ['clef', 'staff-details'].includes(x.name) && gone.has(1)));
        for (const x of c.children) if (x.attrs.number && count.has(Number(x.attrs.number))) x.attrs.number = String(count.get(Number(x.attrs.number)));
      } else if (c.name === 'note') {
        const chord = has(c, 'chord');
        if (!chord) lost = false;
        if (gone.has(staffOf(c))) {
          if (!chord && lengthOf(c)) { out.push(el('forward', [el('duration', [], txt(c, 'duration'))])); lost = true; }
          continue;
        }
        if (chord && lost) { c.children = c.children.filter((x) => x.name !== 'chord'); out.pop(); lost = false; }
      } else if ((c.name === 'direction' || c.name === 'harmony') && gone.has(staffOf(c)) && c.name !== 'harmony' && !forAll(c)) continue;
      out.push(setStaff(c));
    }
    m.children = out;
  }
}

/** Klammern um Stimmen, von denen weniger als zwei übrig sind, fallen weg. */
function tidyGroups(partList) {
  const open = [], drop = new Set();
  let n = 0;
  for (const c of partList.children) {
    if (c.name === 'score-part') n++;
    if (c.name !== 'part-group') continue;
    if (c.attrs.type === 'start') { open.push({ c, n }); continue; }
    const i = open.findLastIndex((o) => (o.c.attrs.number || '1') === (c.attrs.number || '1'));
    if (i < 0) continue;
    const [o] = open.splice(i, 1);
    if (n - o.n < 2) { drop.add(o.c); drop.add(c); }
  }
  partList.children = partList.children.filter((c) => !drop.has(c));
}

/**
 * Dieselbe Partitur ohne bestimmte Zeilen.
 * @param {string} xml
 * @param {Iterable<number>} rows  Nummern aus rowsOf
 * @returns {string} unverändert, wenn es nichts zu tun gibt; eine Zeile bleibt immer stehen
 */
export function dropRows(xml, rows) {
  const root = partwise(xml), want = new Set(rows);
  if (!root || !want.size) return xml;
  const all = list(root), gone = all.filter((r) => want.has(r.row)), left = all.filter((r) => !want.has(r.row));
  if (!gone.length || !left.length) return xml;
  const parts = kids(root, 'part'), host = parts[left[0].part], hostBars = kids(host, 'measure');
  const out = parts.filter((_, i) => !left.some((r) => r.part === i));
  parts.forEach((p, i) => { if (!out.includes(p) && gone.some((r) => r.part === i)) thin(p, new Set(gone.filter((r) => r.part === i).map((r) => r.staff))); });
  for (const p of out) {
    let mine = 1, theirs = 1;
    kids(p, 'measure').forEach((m, mi) => {
      const t = timed(m, mine), to = hostBars[mi];
      mine = t.div;
      if (!to) return;
      const empty = all.filter((r) => r.part === parts.indexOf(p)).every((r) => !r.notes);
      theirs = timed(to, theirs).div;
      // Akkordnamen über einer Zeile ohne Töne gelten dem ganzen Stück
      carry(t.out.filter(({ c }) => (['direction', 'sound'].includes(c.name) && forAll(c)) || (empty && c.name === 'harmony')), to, theirs, 1);
      carryBars(m, to);
      const print = child(m, 'print');
      if (print && !has(to, 'print')) to.children.unshift(print);
    });
  }
  const ids = new Set(out.map((p) => p.attrs.id)), partList = child(root, 'part-list');
  root.children = root.children.filter((c) => !out.includes(c));
  if (partList) { partList.children = partList.children.filter((c) => c.name !== 'score-part' || !ids.has(c.attrs.id)); tidyGroups(partList); }
  return serializeXML(root);
}

/**
 * Zeilen weglassen, in denen kein Ton steht und die die Datei selbst als nicht gedruckt kennzeichnet
 * (`<staff-details print-object="no"/>`). Notensatzprogramme halten sich daran, OSMD nicht: Es setzte leere Zeilen.
 */
export function dropHiddenRows(xml) {
  if (!/<staff-details\b[^>]*print-object="no"/.test(xml)) return xml;
  return dropRows(xml, rowsOf(xml).filter((r) => r.hidden && !r.notes).map((r) => r.row));
}
