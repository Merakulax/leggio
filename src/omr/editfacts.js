/**
 * Leggio – sammelt für den Takt-Editor, was im Bild steht, und bringt es mit der Lesung zusammen (Eingabe
 * für repairs.js). Marken, die nicht von der Lesung abhängen, werden je Takt einmal gelesen. Ohne DOM.
 */

import { parsePitch } from './correct.js';
import { allNotes, idsOf, keyAlter, stepOf } from './readingedit.js';
import { glyphMarks, glyphSign } from './glyphmarks.js';
import { printedHeads } from './inkcheck.js';
import { clefMarks, clefTemplates, dashedLines, exactStep, hollowHeads, ledgered, longArc, middleSigns, signAt, smallHead, smallHeads, stemBetween, tieArc } from './printmarks.js';
import { staffAt } from './staffdetect.js';

const DARK = 128;
/** Liegt der Fleck auf dem Ende eines Balkens? Ein Balken läuft waagerecht oder schräg weiter und ist dick. */
function onBeamEnd(img, s, x, y) {
  const at = (px, py) => px >= 0 && px < img.width && py >= 0 && py < img.height && img.data[Math.round(py) * img.width + Math.round(px)] < DARK;
  for (const dir of [-1, 1]) for (let m = -0.5; m <= 0.51; m += 0.05) for (const dy of [-0.2, 0, 0.2]) {
    let on = 0, all = 0;
    for (let d = 0.75 * s; d <= 2.4 * s; d += 2) for (const w of [-0.16, 0, 0.16]) { all++; if (at(x + dir * d, y + (dy + w) * s + m * d)) on++; }
    if (on >= 0.95 * all) return true;
  }
  return false;
}

const templates = new WeakMap();
/** Schlüssel an den Zeilenanfängen einer Seite als Muster. */
function pageTemplates(img, pg, starts) {
  if (!templates.has(img)) templates.set(img, clefTemplates(img, starts()));
  return templates.get(img);
}

/**
 * @param {{pm:object, img:object, pg:object, starts:() => Array<{sign:string, st:object, x0:number}>}} o
 *   pm = gelegter Takt (layoutNotes), pg = Seite aus analyzePage, glyphs = Notenzeichen der PDF (systemGlyphs) oder null
 */
export function readMarks({ pm, img, pg, starts, glyphs = null }) {
  const sys = pg.systems[pm.system], s = sys.spacing, box = pm.box, first = Math.abs(box.x0 - sys.x0) < 2 * s, tpl = glyphs ? null : pageTemplates(img, pg, starts);
  const staves = sys.staffIdx.map((k, i) => ({ ...pg.staves[k], ledger: pm.staves[i].ledger }));
  const out = { s, staves, hollow: [], clefs: [], cues: [], dashes: [], far: [], beams: new Set() };
  const bare = (h) => (h.k < -1 || h.k > 9) && !(h.ledger = ledgered(img, staves[h.staff], h.k, h.x));
  const from = pm.printed?.length ? Math.min(...pm.printed.map((h) => h.x)) - 2 * s : box.x0;
  if (glyphs) Object.assign(out, glyphMarks(glyphs.list, glyphs.size, { img, staves, s, box }), { exact: true });
  else staves.forEach((st, staff) => {
    out.hollow.push(...hollowHeads(img, st, Math.max(box.x0 + 0.4 * s, first ? from : 0), box.x1 - 0.3 * s).map((h) => ({ ...h, staff })));
    // readPrinted sucht nur bis zur dritten Hilfslinie
    for (const range of [...(staff === 0 ? [[-12, -8]] : []), ...(staff === staves.length - 1 ? [[16, 20]] : [])]) out.far.push(...printedHeads(img, st, Math.max(box.x0 + 0.5 * s, first ? from : 0), box.x1 - 0.3 * s, range).map((h) => ({ ...h, staff })));
    for (const c of clefMarks(img, st, first ? box.x0 + 7 * s : box.x0 - 4.5 * s, box.x1, tpl)) {
      // Am Taktende steht der Schlüssel des nächsten Takts
      const cue = c.x > box.x1 - 4 * s && !(pm.printed || []).some((h) => h.staff === staff && h.x > c.x && h.clear);
      (cue ? out.cues : out.clefs).push({ ...c, staff });
    }
  });
  if (!glyphs) {
  out.hollow = out.hollow.filter((h) => !bare(h));
  for (const h of [...(pm.printed || []), ...out.far]) if (onBeamEnd(img, s, h.x, h.y) || bare(h)) out.beams.add(`${Math.round(h.x)}:${Math.round(h.y)}`);
  out.small = smallHeads(img, staves, s, first ? from - 1.5 * s : box.x0, box.x1, [...pm.notes.filter((n) => !n.rest && !n.grace && n.check === 'ok').map((n) => ({ x: n.x, y: n.y, staff: n.staff, score: 1 })), ...(pm.printed || []), ...out.far].filter((h) => h.score >= 0.9 && !out.beams.has(`${Math.round(h.x)}:${Math.round(h.y)}`)), [...out.hollow, ...pm.notes.filter((n) => !n.rest && !n.grace)]);
  }
  const mid = staves.map((st) => staffAt(st, (box.x0 + box.x1) / 2));
  for (const d of dashedLines(img, box.x0 - 2 * s, box.x1 + 2 * s, sys.top - 10 * s, sys.bottom + 8 * s, s)) {
    if (mid.some((m) => d.y > m.top - 0.6 * s && d.y < m.bottom + 0.6 * s)) continue;
    // über der nächsten Zeile = 8va, unter der letzten = 8vb
    const below = mid.findIndex((m) => m.top > d.y);
    out.dashes.push(below >= 0 ? { ...d, staff: below + 1, dir: 1 } : { ...d, staff: mid.length, dir: -1 });
  }
  return out;
}

/** Lage der gelesenen Noten und ihre gedruckten Vorzeichen: Eingabe für findRepairs. Eine ausgeblendete Zeile hat kein Bild (marks.staves kürzer als die Lesung). */
export function gatherFacts({ reading, timeSig, fifths, pm, measure, img, marks }) {
  const ids = idsOf(reading, measure), at = new Map(pm.notes.map((n) => [n.id, n])), pos = new Map(), signs = new Map();
  const heads = pm.notes.filter((n) => !n.rest), printed = marks.exact ? marks.printed : [...(pm.printed || []), ...marks.far].filter((h) => h.score >= 0.93 && marks.staves[h.staff] && !marks.beams.has(`${Math.round(h.x)}:${Math.round(h.y)}`));
  /** Aus den Zeichen der PDF: Sitzt die Note auf einem gedruckten Kopf? */
  const exactPos = (p) => {
    const near = (list, d) => list.filter((o) => o.staff === p.staff && Math.abs(o.y - p.y) < 0.3 * marks.s && Math.abs(o.x - p.x) < d * marks.s).sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))[0];
    // Auch ein kleiner Kopf kann eine zählende Note sein (etwa „l.h.“ am normalen Balken), wenn er genau dort steht
    const h = near([...marks.printed, ...marks.hollow], 1.2) || near(marks.small || [], 0.6);
    return h ? { x: h.x, y: h.y, check: 'ok' } : { x: p.x, y: p.y, check: 'nohead' };
  };
  const sign = (staff, x, y, others, cross) => (marks.exact ? glyphSign(marks, x, y, marks.s) : signAt(img, marks.staves[staff], x, y, others, cross));
  /** Doppelkreuze liest homr meist als Auflöser: Ton ohne Vorzeichen auf einer Stufe, die in der Tonart erhöht ist. */
  const maybeCross = (n) => { const p = parsePitch(n.pitch); return p.alter === 0 && keyAlter(p.step, fifths) === 1; };
  /** Lage der Note, vor der ein Vorschlag steht; ohne sie ein Stück rechts von ihm. */
  const mainX = (v, i, staff, voice, p) => { const j = v.findIndex((o, q) => q > i && !o.grace), m = j < 0 ? null : at.get(ids.get(`${staff}:${voice}:${j}`)); return m && m.x > p.x ? m.x : p.x + 2 * marks.s; };
  for (const st of reading.staves) st.voices.forEach((v, voice) => v.forEach((n, i) => {
    const p = at.get(ids.get(`${st.staff}:${voice}:${i}`));
    if (!p) return;
    pos.set(n.u, { x: p.x, y: p.y, check: p.check || 'none', staff: st.staff, ...(marks.exact && !p.rest && !p.grace && !p.byHand ? exactPos(p) : {}), ...(p.grace ? { small: !marks.exact && smallHead(img, marks.s, p.x - 5 * marks.s, mainX(v, i, st.staff, voice, p) - 0.6 * marks.s, p.y, printed) } : {}) });
    if (!p.rest && !p.grace && marks.staves[p.staff]) signs.set(n.u, sign(p.staff, pos.get(n.u).x, pos.get(n.u).y, [...heads, ...printed.filter((h) => h.score >= 0.95 && h.clear)], maybeCross(n)));
  }));
  // Vorschlagsnoten legt die Seitenlage nur ungefähr vor die Hauptnote: Steht dort ein kleiner Kopf auf ihrer Stufe, ist er es
  const smalls = new Set(marks.small || []);
  for (const { n, staff } of allNotes(reading)) {
    const p = n.grace && n.x === undefined && pos.get(n.u);
    if (!p) continue;
    const h = [...smalls].filter((o) => o.staff === staff - 1 && o.k === stepOf(n.pitch, n.clef) && Math.abs(o.x - p.x) < 6 * marks.s).sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))[0];
    if (h) { smalls.delete(h); pos.set(n.u, { ...p, x: h.x, y: h.y, small: true }); }
  }
  return {
    reading, timeSig, fifths, s: marks.s, pos, signs, printed, hollow: marks.hollow, small: marks.small || [], clefs: marks.clefs, dashes: marks.dashes,
    arc: (staff, a, b) => !!marks.staves[staff] && tieArc(img, marks.staves[staff], a.x, b ? b.x : pm.box.x1, a.y, { open: !b }),
    longArc: (staff, a, b) => !!marks.staves[staff] && longArc(img, marks.staves[staff], a.x, b.x, a.y),
    glyphs: !!marks.exact,
    exact: (h) => { if (marks.exact) return true; const e = exactStep(img, marks.staves[h.staff], h); return e.k === h.k && Math.abs(e.off) < 0.3; },
    rests: (staff, x) => (marks.staves[staff] ? middleSigns(img, marks.staves[staff], x, pm.box.x1 - 0.6 * marks.s).length : 0),
    signsIn: (staff, x0, x1) => (marks.staves[staff] && x1 > x0 ? middleSigns(img, marks.staves[staff], x0, Math.min(x1, pm.box.x1 - 0.6 * marks.s)).length : 0),
    stem: (a, b) => stemBetween(img, marks.s, a, b),
    signAt: (staff, x, y) => sign(staff, x, y, [...heads, ...printed.filter((h) => h.clear)].filter((h) => h.x !== x || h.y !== y)),
  };
}
