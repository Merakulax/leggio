/**
 * Leggio – Schlüsselwechsel und 8va-Linien eines Takts schreiben. applyCorrection (correct.js) schreibt nur
 * Noten; im Takt-Editor weiß jede Note außerdem, unter welchem Schlüssel sie gedruckt steht (`clef`, siehe
 * readingedit.js). Weicht das von der Partitur ab, werden hier <clef> und <octave-shift> dieses Takts für die
 * betroffene Zeile neu gesetzt. Die Takte danach behalten ihren Schlüssel. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { serializeXML } from './edit.js';
import { extractNotes } from './notes.js';
import { idsOf } from './readingedit.js';

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n, name) => n?.children.find((c) => c.name === name)?.text.trim() || '';
const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });
export const sameClef = (a, b) => a.sign === b.sign && a.line === b.line && (a.octaveChange || 0) === (b.octaveChange || 0);

const clefNo = (c) => parseInt(c.attrs.number || '1', 10);
const shiftOf = (d) => kids(d, 'direction-type').flatMap((t) => kids(t, 'octave-shift'))[0] || null;
const staffNo = (d) => parseInt(txt(d, 'staff') || '1', 10);
const isMover = (c) => ['note', 'backup', 'forward'].includes(c.name);

/** Schlüssel zu Beginn von Takt mi (ohne Wechsel im Kopf dieses Takts). */
function clefBefore(measures, mi, sn) {
  let c = null;
  for (let i = 0; i < mi; i++) for (const a of kids(measures[i], 'attributes')) for (const x of kids(a, 'clef')) if (clefNo(x) === sn) c = x;
  const sign = txt(c, 'sign') || (sn === 2 ? 'F' : 'G');
  return { sign, line: Number(txt(c, 'line')) || (sign === 'F' ? 4 : sign === 'C' ? 3 : 2), octaveChange: Number(txt(c, 'clef-octave-change')) || 0 };
}
/** Oktavierung, die in Takt mi hineinreicht. Klammern ohne Ende gelten nur in ihrem Takt (wie in notes.js). */
function shiftBefore(measures, mi, sn) {
  const ev = [];
  measures.forEach((m, i) => { for (const d of kids(m, 'direction')) { const o = shiftOf(d); if (o && staffNo(d) === sn && ['up', 'down', 'stop'].includes(o.attrs.type)) ev.push({ i, o }); } });
  const k = ev.findLastIndex((e) => e.i < mi);
  if (k < 0 || ev[k].o.attrs.type === 'stop' || ev[k + 1]?.o.attrs.type !== 'stop') return 0;
  return Math.round((parseInt(ev[k].o.attrs.size || '8', 10) - 1) / 7) * (ev[k].o.attrs.type === 'down' ? 1 : -1);
}
const clefNode = (c, sn, own) => el('clef', { number: String(sn) }, [el('sign', {}, [], c.sign), el('line', {}, [], c.line), ...(own ? [el('clef-octave-change', {}, [], own)] : [])]);
const shiftNode = (by, sn) => el('direction', { placement: by < 0 ? 'below' : 'above' }, [el('direction-type', {}, [el('octave-shift', by ? { type: by > 0 ? 'down' : 'up', size: String(Math.abs(by) * 7 + 1) } : { type: 'stop', size: '8' })]), el('staff', {}, [], sn)]);

/** Element an den Taktanfang, hinter <print> und vorhandene <attributes>. */
function putFirst(measure, node) {
  const at = measure.children.findIndex((c) => c.name !== 'print' && c.name !== 'attributes');
  measure.children.splice(at < 0 ? measure.children.length : at, 0, node);
}

/**
 * @param {string} xml Partitur, in der die Noten der Lesung schon stehen
 * @param {number} mi Takt-Index
 * @param {object} reading Lesung mit `clef` je Note
 * @returns {string} dieselbe Partitur, wenn die Schlüssel schon stimmen
 */
export function writeClefs(xml, mi, reading) {
  const ex = extractNotes(xml), m = ex.measures[mi], ids = idsOf(reading, m), byId = new Map(m.notes.map((n) => [n.id, n]));
  const want = new Map(), wrong = new Set();
  for (const s of reading.staves) s.voices.forEach((v, voice) => v.forEach((n, i) => {
    const id = ids.get(`${s.staff}:${voice}:${i}`);
    if (!id || n.pitch === 'rest' || !n.clef) return;
    want.set(id, n.clef);
    if (!sameClef(byId.get(id).clef, n.clef)) wrong.add(s.staff - 1);
  }));
  if (!wrong.size) return xml;
  const root = parseXML(xml);
  ex.parts.forEach((part, pi) => {
    const measures = kids(kids(root, 'part')[pi], 'measure'), measure = measures[mi], next = measures[mi + 1];
    for (let sn = 1; sn <= part.staves; sn++) {
      if (!wrong.has(part.firstStaff + sn - 1)) continue;
      const outClef = clefBefore(measures, mi + 1, sn), outShift = shiftBefore(measures, mi + 1, sn);
      const cur = { clef: clefBefore(measures, mi, sn), shift: shiftBefore(measures, mi, sn) };
      const own = cur.clef.octaveChange; // Oktavierung des Schlüssels selbst, z. B. Tenorschlüssel
      let last = -1;
      measure.children.forEach((c, i) => { if (isMover(c)) last = i; });
      const tailClef = measure.children.slice(last + 1).some((a) => kids(a, 'clef').some((c) => clefNo(c) === sn));
      measure.children = measure.children.filter((c, i) => {
        if (c.name === 'attributes' && i <= last) { c.children = c.children.filter((x) => x.name !== 'clef' || clefNo(x) !== sn); return c.children.length > 0; }
        return !(c.name === 'direction' && shiftOf(c) && staffNo(c) === sn);
      });
      const notes = kids(measure, 'note'), out = [];
      let lastNote = null, atStart = null;
      for (const c of measure.children) {
        if (c.name === 'note') {
          const id = `${mi}:${pi}:${notes.indexOf(c)}`, w = want.get(id), n = byId.get(id);
          if (w && n?.staff === part.firstStaff + sn - 1 && !kids(c, 'chord').length) {
            if (w.sign !== cur.clef.sign || w.line !== cur.clef.line) {
              // Am Taktanfang vor alle Noten, auch die der oberen Zeile: Dann gilt er als Schlüssel des Takts
              const node = el('attributes', {}, [clefNode(w, sn, own)]);
              if (!lastNote && n.onset < 1e-6) atStart = node; else out.push(node);
              cur.clef = { ...w, octaveChange: own };
            }
            const by = (w.octaveChange || 0) - own;
            if (by !== cur.shift) { if (cur.shift) out.push(shiftNode(0, sn)); if (by) out.push(shiftNode(by, sn)); cur.shift = by; }
          }
          if (n?.staff === part.firstStaff + sn - 1) lastNote = c;
        }
        out.push(c);
      }
      if (cur.shift && lastNote) out.splice(out.indexOf(lastNote) + 1, 0, shiftNode(0, sn));
      measure.children = out;
      if (atStart) putFirst(measure, atStart);
      if (!next) continue;
      if (!tailClef && !kids(next, 'attributes').some((a) => next.children.indexOf(a) < next.children.findIndex(isMover) && kids(a, 'clef').some((c) => clefNo(c) === sn))
        && (outClef.sign !== cur.clef.sign || outClef.line !== cur.clef.line)) putFirst(next, el('attributes', {}, [clefNode(outClef, sn, outClef.octaveChange)]));
      if (outShift) putFirst(next, shiftNode(outShift, sn));
    }
  });
  return serializeXML(root);
}
