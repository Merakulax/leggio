/**
 * Leggio – Partitur mit den Notenzeichen der PDF abgleichen (siehe pdfglyphs.js).
 *
 * Audiveris hat die Lage eines Kopfs meist richtig, liest aber Vorzeichen und Schlüssel falsch. Hier wird jede
 * Note ihrem gedruckten Kopf zugeordnet und die Tonhöhe aus Lage, gedrucktem Schlüssel und Vorzeichen bestimmt.
 * Notenwerte stehen nicht in der PDF; Rhythmus und Stimmen bleiben unberührt.
 */

import { applyEdits, replaceClefs } from './edit.js';
import { barRepeats, bySystem } from './printlayers.js';
import { yToPitch } from './staffdetect.js';

export const keyAlter = (fifths, step) => (fifths > 0 && 'FCGDAEB'.slice(0, fifths).includes(step) ? 1 : fifths < 0 && 'BEADGCF'.slice(0, -fifths).includes(step) ? -1 : 0);
const sameClef = (a, b) => a.sign === b.sign && a.line === b.line && (a.octaveChange || 0) === (b.octaveChange || 0);
const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** Notenzeichen eines Systems und die übliche Kopfgröße des Stücks, für den Takt-Editor (glyphmarks.js). */
export function systemGlyphs(pages, glyphs, page, system) {
  const sizes = glyphs.flatMap((g) => g || []).filter((g) => g.type === 'head').map((g) => g.size);
  return { list: bySystem(pages[page], glyphs[page] || [])[system], size: median(sizes) };
}

/** Schlüssel eines Systems je Zeile, von links nach rechts; Linie aus der Höhe des Zeichens. */
export function clefsOf(page, sys, glyphs) {
  const staves = sys.staffIdx.map((k) => page.staves[k]);
  const out = staves.map(() => []);
  for (const g of glyphs) {
    if (g.type !== 'clef') continue;
    const k = staves.reduce((b, st, i) => (Math.abs(g.y - (st.top + st.bottom) / 2) < Math.abs(g.y - (staves[b].top + staves[b].bottom) / 2) ? i : b), 0);
    const line = 1 + ((staves[k].bottom - g.y) / (staves[k].bottom - staves[k].top)) * 4;
    if (line < 0.7 || line > 5.3 || Math.abs(line - Math.round(line)) > 0.3) continue; // kein Schlüssel dieser Zeile
    out[k].push({ x: g.x, sign: g.sign, line: Math.round(line), octaveChange: g.octaveChange });
  }
  for (const l of out) l.sort((a, b) => a.x - b.x);
  return out;
}

/**
 * @param {ReturnType<import('./notes.js').extractNotes>} extracted
 * @param {Array} pages   Seiten wie für layoutNotes
 * @param {Array} placed  layoutNotes(...)
 * @param {Array<Array>} glyphs  readPageGlyphs je Seite
 * @param {{own?:boolean}} [options]  own: Die Partitur stammt aus dieser PDF (printengine.js), sie passt also zu ihr, auch wenn viele Takte leer blieben
 * @returns {null|{ok:boolean, heads:number, notes:number, matched:number,
 *   diffs:Array<{noteId:string, measureIndex:number, staff:number, x:number, y:number, clef:boolean, sure:boolean, to:{step,alter,octave}}>,
 *   octaves:Array<{noteId, measureIndex, staff, x, y, to}>, noHead:Array<{noteId, measureIndex, staff, x, y}>, noNote:Array<{measureIndex, staff, x, y, small:boolean}>,
 *   clefs:Array<{staff:number, from:number, list:Array}>, confirmed:Set<string>}}
 *   null = keine Notenzeichen in der PDF (Scan); ok = false: Zeichen und Partitur passen nicht zusammen
 */
export function comparePrint(extracted, pages, placed, glyphs, { own = false } = {}) {
  const all = glyphs.flatMap((g) => g || []).filter((g) => g.type === 'head');
  if (all.length < 4) return null;
  const size = median(all.map((g) => g.size));
  const sorted = pages.map((p, i) => bySystem(p, glyphs[i] || []));
  const clefs = pages.map((p, i) => p.systems.map((sys, k) => clefsOf(p, sys, sorted[i][k])));
  const res = { ok: false, heads: 0, notes: 0, matched: 0, diffs: [], octaves: [], noHead: [], noNote: [], clefs: [], confirmed: new Set() };
  let prev = new Map(); // Ton → Vorzeichen am Ende des vorigen Takts (für Haltebögen über den Taktstrich)
  const running = Array(extracted.staffCount).fill(null); // gedruckter Schlüssel je Zeile
  const printed = running.map(() => []), wrongFrom = running.map(() => null);
  const complete = running.map(() => true); // jedes System der Zeile beginnt mit einem lesbaren Schlüssel

  const repeats = barRepeats(placed, sorted);

  for (const pm of placed) {
    if (!pm.box || pm.status === 'staves') { prev = new Map(); if (pm.status === 'staves') complete.fill(false); continue; }
    const m = extracted.measures[pm.measureIndex], pi = pm.page - 1, sys = pages[pi].systems[pm.system], s = sys.spacing;
    const inBox = (x) => x > pm.box.x0 - 0.3 * s && x < pm.box.x1 - 0.3 * s;
    const here = sorted[pi][pm.system];
    const heads = here.filter((g) => g.type === 'head' && inBox(g.x + g.w / 2)).map((g) => ({ x: g.x + g.w / 2, y: g.y, small: g.size < 0.8 * size, note: null }));
    const signs = here.filter((g) => g.type === 'accidental' && g.x > pm.box.x0 - 0.5 * s && g.x < pm.box.x1);
    const again = repeats.get(pm.measureIndex); // Zeilen mit Wiederholungszeichen: Ihre Töne stehen anderswo
    const notes = pm.notes.filter((n) => !n.rest && !again?.has(n.staff));

    // 1. Note ↔ Kopf: gleiche Höhe und nächste Lage, dann übrige in derselben Reihenfolge, wenn die Zahl stimmt
    const of = new Map(); // Note → { head, octaveSure }
    const pair = (n, h, octaveSure) => { of.set(n, { head: h, octaveSure }); h.note = n; };
    const near = (dy, octaveSure) => {
      const c = [];
      for (const n of notes) if (!of.has(n) && (octaveSure || n.note.shift)) for (const h of heads) {
        if (!h.note && Math.abs(h.y - (n.y + dy(n))) < 0.3 * s && Math.abs(h.x - n.x) < 1.2 * s && (h.small ? n.note.grace || Math.abs(h.x - n.x) < 0.5 * s : true)) c.push([Math.abs(h.x - n.x), n, h]);
      }
      for (const [, n, h] of c.sort((a, b) => a[0] - b[0])) if (!of.has(n) && !h.note) pair(n, h, octaveSure);
    };
    near(() => 0, true);
    near((n) => -3.5 * s * n.note.shift, false); // unter einer 8va, die Audiveris nicht in die Tonhöhe eingerechnet hat
    for (const n of notes) {
      if (of.has(n)) continue;
      const row = (y) => Math.abs(y - n.y) < 0.3 * s;
      const a = notes.filter((o) => !of.has(o) && row(o.y)).sort((p, q) => p.x - q.x), b = heads.filter((h) => !h.note && row(h.y)).sort((p, q) => p.x - q.x);
      if (a.length === b.length) a.forEach((o, i) => pair(o, b[i], true));
    }

    // 2. gedruckte Schlüssel dieses Takts
    for (let k = 0; k < pm.staves.length && k < running.length; k++) {
      const list = clefs[pi][pm.system][k];
      const mine = notes.filter((n) => n.staff === k).map((n) => ({ n, x: of.get(n)?.head.x ?? n.x, seq: +n.id.split(':')[2] })).sort((a, b) => a.x - b.x || a.seq - b.seq);
      for (const c of list) {
        if (c.x >= pm.box.x1 || c.x < pm.box.x0 - 0.5 * s) continue;
        const next = mine.find((o) => o.x > c.x);
        if (running[k] && sameClef(running[k], c)) continue;
        running[k] = c;
        const before = mine.some((o) => o.x < c.x);
        if (next || !mine.length) printed[k].push({ measureIndex: pm.measureIndex, noteId: next && before ? next.n.id : null, ...c });
        else if (pm.measureIndex + 1 < extracted.measures.length) printed[k].push({ measureIndex: pm.measureIndex + 1, noteId: null, ...c });
      }
      const first = placed.find((o) => o.box && o.page === pm.page && o.system === pm.system);
      if (first === pm && !(list[0] && list[0].x < sys.x0 + 6 * s)) complete[k] = false;
    }

    // 3. Tonhöhe aus dem Druck
    const now = new Map(), inForce = new Map(); // Zeile und Ton → Vorzeichen in diesem Takt
    for (const n of [...of.keys()].sort((a, b) => of.get(a).head.x - of.get(b).head.x)) {
      const { head, octaveSure } = of.get(n), o = n.note;
      const list = clefs[pi][pm.system][n.staff].filter((c) => c.x < head.x);
      const raw = { ...o.clef, octaveChange: (o.clef.octaveChange || 0) - (o.shift || 0) };
      const clef = list.length ? list[list.length - 1] : raw;
      const p = yToPitch(pm.staves[n.staff], head.y, { ...clef, octaveChange: (clef.octaveChange || 0) + (o.shift || 0) });
      const octave = octaveSure ? p.octave : o.octave;
      // Ein Zeichen auf gleicher Höhe gilt nur bis zum nächsten Schlüssel: Dahinter liegt dort ein anderer Ton. Der Ton selbst behält sein Vorzeichen
      const sign = signs.filter((g) => g.x < head.x && !list.some((c) => c.x > g.x) && Math.abs(g.y - head.y) < 0.35 * s).sort((a, b) => b.x - a.x)[0];
      const key = `${p.step}${p.octave}`, byKey = keyAlter(o.fifths, p.step);
      const own = `${n.staff}|${key}`, given = sign ? sign.alter : inForce.get(own), signed = given !== undefined;
      if (sign) inForce.set(own, sign.alter);
      let alter = signed ? given : byKey, sure = true;
      if (!signed && prev.has(key) && prev.get(key) !== byKey && !now.has(key)) {
        // ohne Vorzeichen nach einem veränderten Ton: übergebunden gilt es weiter, sonst nicht; der Bogen ist nicht prüfbar
        if (o.tieStop) alter = prev.get(key); else sure = false;
      } else if (!signed && o.tieStop && o.alter !== byKey) sure = false;
      now.set(key, alter);
      const clefWrong = !sameClef({ ...raw, octaveChange: raw.octaveChange || 0 }, clef);
      if (clefWrong && wrongFrom[n.staff] === null) wrongFrom[n.staff] = pm.measureIndex;
      if (p.step !== o.step || octave !== o.octave || alter !== (o.alter || 0)) res.diffs.push({ noteId: n.id, measureIndex: pm.measureIndex, staff: n.staff, x: head.x, y: head.y, clef: clefWrong, sure, to: { step: p.step, alter, octave } });
      else if (sure && !clefWrong) res.confirmed.add(n.id);
      // Kopf passt nur, wenn die 8va noch nicht eingerechnet ist; wie weit sie reicht, steht nicht als Zeichen in der PDF
      if (!octaveSure && p.octave !== o.octave) { res.octaves.push({ noteId: n.id, measureIndex: pm.measureIndex, staff: n.staff, x: head.x, y: head.y, to: { step: p.step, alter, octave: p.octave } }); res.confirmed.delete(n.id); }
    }
    prev = now;
    res.heads += heads.length; res.notes += notes.length; res.matched += of.size;
    for (const n of notes) if (!of.has(n)) res.noHead.push({ noteId: n.id, measureIndex: pm.measureIndex, staff: n.staff, x: n.x, y: n.y });
    for (const h of heads) if (!h.note) {
      const k = pm.staves.reduce((b, st, i) => (Math.abs(h.y - (st.top + st.bottom) / 2) < Math.abs(h.y - (pm.staves[b].top + pm.staves[b].bottom) / 2) ? i : b), 0);
      res.noNote.push({ measureIndex: pm.measureIndex, staff: k, x: h.x, y: h.y, small: h.small });
    }
  }
  wrongFrom.forEach((from, staff) => {
    if (from === null) return;
    if (!complete[staff]) { for (const d of res.diffs) if (d.staff === staff && d.clef) d.sure = false; return; }
    const before = printed[staff].filter((c) => c.measureIndex < from).pop();
    const list = printed[staff].filter((c) => c.measureIndex >= from);
    if (before && !list.some((c) => c.measureIndex === from && !c.noteId)) list.unshift({ ...before, measureIndex: from, noteId: null });
    res.clefs.push({ staff, from, list });
  });
  // Eine leere Partitur aus den Taktstrichen der PDF (printskeleton.js) passt immer, ihr fehlen nur alle Noten
  const blank = pages.every((p) => p.systems.every((sys) => sys.exact)) && !extracted.measures.some((m) => m.notes.some((n) => !n.rest));
  res.ok = own || blank || (res.notes > 0 && res.matched >= 0.6 * res.notes && res.matched >= 0.6 * res.heads);
  return res;
}

/**
 * Der Vergleich Note für Note paart Köpfe nach Lage und Höhe und verwechselt dabei dichte Noten. Wo der ganze Takt Zeichen
 * für Zeichen gelesen ist und so in der Partitur steht (printread.js, printcover.js), weiß das mehr: Dort entfallen seine Befunde.
 * @param {(measureIndex:number) => boolean} proven
 */
export function dropProven(print, proven) {
  const left = (list) => list.filter((d) => !proven(d.measureIndex)), diffs = left(print.diffs), noNote = left(print.noNote);
  return { ...print, diffs, noNote, noHead: left(print.noHead), octaves: left(print.octaves), clefs: print.clefs.filter((c) => diffs.some((d) => d.clef && d.staff === c.staff)), matched: print.matched + print.noNote.length - noNote.length };
}

/** Abweichungen in die Partitur schreiben: erst die Schlüssel, dann die Tonhöhen aus `diffs`. */
export function applyPrint(xmlText, extracted, print, diffs = print.diffs.filter((d) => d.sure)) {
  let xml = xmlText;
  for (const { staff, from, list } of print.clefs) {
    if (!diffs.some((d) => d.clef && d.staff === staff)) continue;
    const part = extracted.parts.findIndex((p) => staff >= p.firstStaff && staff < p.firstStaff + p.staves);
    xml = replaceClefs(xml, { part, staff: staff - extracted.parts[part].firstStaff + 1, from, clefs: list });
  }
  const edits = diffs.map((d) => ({ id: d.noteId, op: 'pitch', ...d.to }));
  return edits.length ? applyEdits(xml, edits) : xml;
}
