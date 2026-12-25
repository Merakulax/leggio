#!/usr/bin/env node
/**
 * Leggio – Reparaturvorschläge (src/omr/repairs.js) an Stücken mit bekannter MusicXML messen. Ohne Browser, ohne KI.
 *
 *   node tools/reparaturen.mjs <ordner> [<pdf>:<musicxml> …]     Paare <name>.pdf / <name>.musicxml
 *     --je 6           höchstens so viele Takte je Stück für die Fehlalarme (0 = alle)
 *     --fehler 3       höchstens so viele künstliche Fehler je Stück und Fehlerart
 *     --kerne 3        Prozesse
 *     --cache <ordner> gerenderte Seiten merken (Standard .leggio/reparaturen)
 *     --json <datei>   alle Einzelergebnisse; --nur <text> nur Stücke, deren Name den Text enthält
 *
 * (1) Fehlalarme: richtige Takte unverändert prüfen; jeder Vorschlag ist dann falsch.
 * (2) Treffer: in dieselben Takte je einen typischen Lesefehler einbauen, „alle passt übernehmen“ nachstellen und mit
 *     der MusicXML vergleichen. Es zählen klingende Noten (Zeile, Einsatz, Ton, Dauer, Bogen, Vorschlag) und die Länge
 *     jeder Zeile; Pausen und die Aufteilung auf Stimmen nicht.
 *
 * Gemessen wird nur, wo der Taktkasten sicher zum Takt gehört (gedruckte und gelesene Köpfe stimmen überwiegend überein).
 * Dafür zählen nur Köpfe aus geometry.js, die Auswahl hängt also nicht von den Vorschlägen ab.
 */

import { fork } from 'node:child_process';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import v8 from 'node:v8';
import { renderPdf } from './bench/render.mjs';
import { pixelDetector } from './bench/detectors.mjs';
import { parseXML } from '../src/score/musicxml.js';
import { serializeXML } from '../src/omr/edit.js';
import { extractNotes } from '../src/omr/notes.js';
import { stepBelowTop } from '../src/omr/inkcheck.js';
import { layoutNotes } from '../src/omr/geometry.js';
import { applyCorrection, currentReading, onsets, parsePitch, quarters } from '../src/omr/correct.js';
import { writeClefs } from '../src/omr/clefmarks.js';
import { gatherFacts, readMarks } from '../src/omr/editfacts.js';
import * as E from '../src/omr/readingedit.js';
import * as R from '../src/omr/repairs.js';

const SELF = fileURLToPath(import.meta.url), VERSION = 6, PAGES = 2, SHOWN = 50; // SHOWN wie MIN_RANK im Editor

// ---------------------------------------------------------------------------------------------
// Stück vorbereiten: rendern, Takte zuordnen, je Takt eine kleine MusicXML

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const clefXml = (c, k) => `<clef number="${k + 1}"><sign>${c.sign}</sign><line>${c.line}</line>${c.octaveChange ? `<clef-octave-change>${c.octaveChange}</clef-octave-change>` : ''}</clef>`;

/** Nur Takt mi, davor und dahinter ein leerer Takt mit dem Stand (Schlüssel, Tonart, 8va): rechnet schneller als das ganze Stück. */
export function smallScore(root, ex, mi) {
  const parts = kids(root, 'part').map((part, pi) => {
    const info = ex.parts[pi], measures = kids(part, 'measure');
    let divisions = 1, fifths = 0, time = null;
    // Klammern ohne Ende gelten nur in ihrem Takt (wie in notes.js)
    const open = new Map(), endless = new Set();
    for (const m of measures) for (const d of kids(m, 'direction')) for (const t of kids(d, 'direction-type')) for (const x of kids(t, 'octave-shift')) {
      const k = kids(d, 'staff')[0]?.text || '1';
      if (open.has(k) && x.attrs.type !== 'stop') endless.add(open.get(k));
      if (x.attrs.type === 'stop') open.delete(k); else open.set(k, x);
    }
    for (const x of open.values()) endless.add(x);
    const clefs = Array.from({ length: info.staves }, (_, k) => (k === 1 ? { ...E.BASS } : { ...E.TREBLE })), shift = Array(info.staves).fill(0);
    for (const m of measures.slice(0, mi)) for (const el of m.children) {
      if (el.name === 'attributes') for (const a of el.children) {
        if (a.name === 'divisions') divisions = Number(a.text);
        if (a.name === 'key') fifths = Number(kids(a, 'fifths')[0]?.text || 0);
        if (a.name === 'time') time = a;
        if (a.name === 'clef') { const k = Number(a.attrs.number || 1) - 1, t = (n) => kids(a, n)[0]?.text.trim(); if (clefs[k]) clefs[k] = { sign: t('sign'), line: Number(t('line')) || E.lineClef({ sign: t('sign') }), octaveChange: Number(t('clef-octave-change')) || 0 }; }
      }
      if (el.name === 'direction') for (const t of kids(el, 'direction-type')) for (const o of kids(t, 'octave-shift')) {
        if (endless.has(o)) continue;
        const k = Number(kids(el, 'staff')[0]?.text || 1) - 1, n = Math.round((Number(o.attrs.size || 8) - 1) / 7);
        shift[k] = o.attrs.type === 'down' ? n : o.attrs.type === 'up' ? -n : 0;
      }
    }
    const dir = (type, k, n = 1) => `<direction><direction-type><octave-shift type="${type}" size="${Math.abs(n) * 7 + 1}"/></direction-type><staff>${k + 1}</staff></direction>`;
    const empty = clefs.map((_, k) => `${k ? `<backup><duration>${divisions}</duration></backup>` : ''}<note><rest measure="yes"/><duration>${divisions}</duration><voice>${k * 4 + 1}</voice><staff>${k + 1}</staff></note>`).join('');
    // Beginnt im Takt eine 8va, die weiterläuft, braucht sie ein Ende; ein überzähliges Ende schadet nicht
    return `<part id="${part.attrs.id}"><measure number="0"><attributes><divisions>${divisions}</divisions><key><fifths>${fifths}</fifths></key>${time ? serializeXML(time).replace(/^[^<]*<\?xml[^>]*>\s*(<!DOCTYPE[^>]*>)?/, '') : ''}<staves>${info.staves}</staves>${clefs.map(clefXml).join('')}</attributes>${empty}${shift.map((n, k) => (n ? dir(n > 0 ? 'down' : 'up', k, n) : '')).join('')}</measure>${measures[mi] ? serializeXML(measures[mi]).replace(/^[^<]*<\?xml[^>]*>\s*(<!DOCTYPE[^>]*>)?/, '') : ''}<measure number="999">${clefs.map((_, k) => dir('stop', k)).join('')}${empty}</measure></part>`;
  });
  return `<score-partwise version="4.0"><part-list>${ex.parts.map((p) => `<score-part id="${p.id}"><part-name>x</part-name></score-part>`).join('')}</part-list>${parts.join('')}</score-partwise>`;
}

/** Übereinstimmung gelesener und gedruckter gefüllter Köpfe eines gelegten Takts (F1). */
function headMatch(pm) {
  if (!pm?.box || !pm.printed) return null;
  const s = pm.staves[0].spacing, mine = pm.notes.filter((n) => !n.rest && !n.grace && !['half', 'whole', 'breve'].includes(n.note.type));
  const free = pm.printed.filter((h) => h.score >= 0.95 && h.clear), all = free.length;
  const found = new Set();
  let hit = 0;
  for (const n of mine) { const i = free.findIndex((h) => h.staff === n.staff && h.k === stepBelowTop(n.note, n.note.clef) && Math.abs(h.x - n.x) < 1.5 * s); if (i >= 0) { free.splice(i, 1); found.add(n); hit++; } }
  // Eine Zeile ganz ohne Treffer: In der MusicXML steht dort etwas anderes als im Druck (z. B. fehlender Schlüssel)
  const rows = pm.staves.map((_, k) => mine.filter((n) => n.staff === k)).filter((l) => l.length), lost = rows.some((l) => !l.some((n) => found.has(n)));
  if (lost) return { n: mine.length, f1: 0 };
  return { n: mine.length, f1: mine.length + all ? (2 * hit) / (mine.length + all) : 1 };
}

export async function prepare(pdf, xmlFile, cache) {
  const name = basename(pdf, '.pdf'), file = join(cache, `${name}.bin`);
  try { const c = v8.deserialize(await readFile(file)); if (c.version === VERSION && c.pdf === pdf && c.time === (await stat(xmlFile)).mtimeMs) return c; } catch { /* neu rechnen */ }
  const xml = await readFile(xmlFile, 'utf8'), pages = await renderPdf(await readFile(pdf)), px = pixelDetector(xml, pages), ex = px.extracted;
  const match = px.placed.map(headMatch), good = [];
  px.placed.forEach((pm, i) => {
    const m = match[i];
    // Ausgeblendete Zeilen: Zeilennummern im Bild und in der Partitur passen dann nicht zusammen, der Editor kann das auch nicht
    if (!m || pm.staves.length !== ex.staffCount || !m.n || m.f1 < 0.7) return;
    // Wenige Köpfe sind Zufall; dann müssen auch die Nachbarn passen
    if (m.n < 5 && [i - 1, i + 1].some((j) => match[j] && match[j].n && match[j].f1 < 0.7)) return;
    good.push(i);
  });
  const count = new Map();
  for (const i of good) count.set(px.placed[i].page, (count.get(px.placed[i].page) || 0) + 1);
  const chosen = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, PAGES).map((c) => c[0]).sort((a, b) => a - b);
  const root = parseXML(xml);
  const out = {
    version: VERSION, pdf, name, time: (await stat(xmlFile)).mtimeMs, measures: ex.measures.length, onPages: px.placed.filter((p) => chosen.includes(p.page)).length,
    pages: chosen.map((p) => {
      const { gray, analysis } = pages[p - 1];
      const starts = analysis.systems.flatMap((sys, si) => {
        const first = px.assignment.boxes.findIndex((b) => b && b.page === p && b.system === si);
        return first < 0 ? [] : sys.staffIdx.map((k, i) => ({ sign: ex.measures[first].clefs[i]?.sign, k, x0: sys.x0 })).filter((o) => o.sign);
      });
      return { num: p, gray, analysis, starts };
    }),
    good: good.filter((i) => chosen.includes(px.placed[i].page)).map((i) => ({ index: i, number: ex.measures[i].number, xml: smallScore(root, ex, i), box: { ...px.assignment.boxes[i], page: chosen.indexOf(px.placed[i].page) + 1 } })),
  };
  await mkdir(cache, { recursive: true });
  await writeFile(file, v8.serialize(out));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Ein Takt wie im Editor (studio.js: begin und render)

export function openMeasure(piece, g) {
  const ex = extractNotes(g.xml), m = ex.measures[1], pages = piece.pages.map((p) => p.analysis), images = piece.pages.map((p) => p.gray), pg = piece.pages[g.box.page - 1];
  const lay = (reading) => {
    const xml = writeClefs(applyCorrection(g.xml, ex, 1, reading).xml, 1, reading), extracted = extractNotes(xml);
    return { measure: extracted.measures[1], pm: layoutNotes(extracted, pages, images, { boxes: [null, g.box, null] })[1] };
  };
  const reading = E.tag(currentReading(g.xml, ex, 1), m.clefs), ids = E.idsOf(reading, m), byId = new Map(m.notes.map((n) => [n.id, n]));
  for (const s of reading.staves) s.voices.forEach((v, voice) => v.forEach((n, i) => { const o = byId.get(ids.get(`${s.staff}:${voice}:${i}`)); if (o?.clef) n.clef = { ...o.clef }; }));
  const { pm } = lay(reading);
  const marksOf = (p) => readMarks({ pm: p, img: pg.gray, pg: pg.analysis, starts: () => pg.starts.map((o) => ({ ...o, st: pg.analysis.staves[o.k] })) });
  const facts = (marks) => (r) => { const { pm: p, measure } = lay(r); return gatherFacts({ reading: r, timeSig: m.timeSig, fifths: m.keyFifths || 0, pm: p, measure, img: pg.gray, marks }); };
  return { reading, facts: facts(marksOf(pm)), want: (m.timeSig[0] * 4) / m.timeSig[1], fifths: m.keyFifths || 0 };
}

/** Klingende Ereignisse und Länge jeder Zeile. */
function sounds(r) {
  const out = [];
  for (const s of r.staves) {
    let len = 0;
    for (const v of s.voices) {
      const on = onsets(v), lone = v.length === 1 && v[0].pitch === 'rest' && v[0].duration === 'whole';
      len = Math.max(len, lone ? 99 : v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0));
      v.forEach((n, i) => { if (n.pitch !== 'rest') out.push(`${s.staff}|${on[i].toFixed(3)}|${n.pitch}|${n.grace ? 'g' : quarters(n).toFixed(3)}|${n.tie === 'start' || n.tie === 'both' ? '~' : ''}`); });
    }
    out.push(`${s.staff}|Länge|${len.toFixed(3)}`);
  }
  return out;
}
/** Zahl der Abweichungen zwischen zwei Lesungen; Töne einer Stelle, die nur doppelt stehen, zählen einmal. */
export function distance(a, b) {
  const x = new Set(sounds(a)), y = new Set(sounds(b));
  let n = 0;
  for (const e of x) if (!y.has(e)) n++;
  for (const e of y) if (!x.has(e)) n++;
  return n;
}

/** „Alle passt übernehmen“ wie applySure() im Editor. */
export function applySure(reading, facts) {
  let r = reading;
  const seen = new Set(), done = [];
  for (let i = 0; i < 12; i++) {
    const f = R.findRepairs(facts(r)).find((x) => x.sure && !seen.has(x.title));
    if (!f) break;
    seen.add(f.title); done.push(f); r = R.settle(f, facts);
  }
  return { reading: r, done };
}

// ---------------------------------------------------------------------------------------------
// Künstliche Lesefehler. Jede Funktion liefert alle möglichen Stellen: [() => Lesung]

const at = (r, staff, voice) => r.staves.find((s) => s.staff === staff).voices[voice];
const withVoice = (r, staff, voice, v) => { const c = structuredClone(r); c.staves.find((s) => s.staff === staff).voices[voice] = v; return E.tag(c); };
const everyVoice = (r) => r.staves.flatMap((s) => s.voices.map((v, voice) => ({ staff: s.staff, voice, v, gs: E.groups(v) })));
const notesOf = (r) => E.allNotes(r).filter((x) => !E.isRest(x.n) && !x.n.grace);
const UP = { '64th': '32nd', '32nd': '16th', '16th': 'eighth', eighth: 'quarter', quarter: 'half', half: 'whole' }, DOWN = Object.fromEntries(Object.entries(UP).map(([a, b]) => [b, a]));

export const FAULTS = {
  'N-tole verloren': (r) => everyVoice(r).flatMap(({ staff, voice, v, gs }) => {
    const out = [];
    let ids = [], sum = 0, unit = Infinity;
    for (const g of gs) {
      const n = g.notes[0];
      if (g.grace) continue;
      if (!n.tuplet) { ids = []; sum = 0; unit = Infinity; continue; }
      ids.push(...g.notes.map((x) => x.u)); sum += quarters(n); unit = Math.min(unit, quarters({ ...n, tuplet: 0, dots: 0 }));
      if (Math.abs(sum - unit * 2 ** Math.floor(Math.log2(n.tuplet))) < 1e-6) { const set = new Set(ids); out.push(() => withVoice(r, staff, voice, v.map((x) => (set.has(x.u) ? { ...x, tuplet: 0 } : { ...x })))); ids = []; sum = 0; unit = Infinity; }
    }
    return out;
  }),
  ...Object.fromEntries([['Doppelvorzeichen verloren', (a) => Math.abs(a) === 2], ['Vorzeichen verloren', (a) => Math.abs(a) < 2]].map(([name, kind]) => [name, (r, o) => {
    // Ab der Note mit Zeichen gilt auf dieser Stufe wieder, was vorher galt, bis zum nächsten Zeichen
    const list = everyVoice(r).flatMap(({ staff, v }) => { const on = onsets(v); return v.map((n, i) => ({ n, staff, on: on[i], p: parsePitch(n.pitch) })); }).filter((x) => x.p && !x.n.grace).sort((a, b) => a.on - b.on);
    const out = [], state = new Map();
    list.forEach((x, i) => {
      const id = `${x.staff}:${x.p.step}${x.p.octave}`, was = state.get(id) ?? E.keyAlter(x.p.step, o.fifths);
      state.set(id, x.p.alter);
      if (x.p.alter === was || !kind(x.p.alter) || x.n.tie === 'stop' || x.n.tie === 'both') return;
      const ids = new Set();
      for (const y of list.slice(i)) if (`${y.staff}:${y.p.step}${y.p.octave}` === id) { if (y.p.alter !== x.p.alter) break; ids.add(y.n.u); }
      out.push(() => E.setAlter(r, ids, was));
    });
    return out;
  }])),
  'Oktave daneben': (r) => r.staves.flatMap((s) => {
    const list = notesOf(r).filter((x) => x.staff === s.staff);
    return list.length < 3 ? [] : [1, -1].flatMap((by) => [list, list.slice(-Math.ceil(list.length / 2))].map((part) => () => E.moveOctave(r, new Set(part.map((x) => x.n.u)), by)));
  }),
  '8va verloren': (r, o) => r.staves.flatMap((s) => {
    const ids = E.allNotes(r).filter((x) => x.staff === s.staff && !E.isRest(x.n) && x.n.clef.octaveChange).map((x) => x.n.u);
    return ids.length ? [() => E.setOttava(r, new Set(ids), 0, o.fifths)] : [];
  }),
  'Schlüssel übersehen': (r, o) => r.staves.flatMap((s) => {
    // Wechsel mitten im Takt oder gleich davor: Die Noten dahinter werden noch im alten Schlüssel gelesen
    const list = E.allNotes(r).filter((x) => x.staff === s.staff && !E.isRest(x.n)), last = list[list.length - 1]?.n.clef;
    const before = o.before[s.staff - 1], first = list[0]?.n.clef;
    if (!last) return [];
    const old = first.sign !== last.sign ? first : before && before.sign !== first.sign ? before : null, ids = new Set(list.filter((x) => x.n.clef.sign === last.sign).map((x) => x.n.u));
    return old ? [() => E.readWithClef(r, ids, old, o.fifths)] : [];
  }),
  'Vorschlag zu viel': (r) => notesOf(r).filter((x) => !x.n.chord).map(({ n, staff, voice, index }) => () => { const v = at(r, staff, voice).slice(); v.splice(index, 0, { ...n, u: undefined, pitch: E.pitchAtStep(E.stepOf(n.pitch, n.clef) + 1, n.clef, 0), duration: 'eighth', dots: 0, tuplet: 0, tie: 'none', chord: false, grace: true }); return withVoice(r, staff, voice, v); }),
  'Vorschlag fehlt': (r) => everyVoice(r).flatMap(({ gs }) => {
    const runs = [];
    gs.forEach((g, i) => { if (g.grace) { if (gs[i - 1]?.grace) runs[runs.length - 1].push(g); else runs.push([g]); } });
    return runs.map((run) => () => E.removeNotes(r, new Set(run.flatMap((g) => g.notes.map((n) => n.u)))));
  }),
  'Akkordton fehlt': (r) => everyVoice(r).flatMap(({ gs }) => gs.filter((g) => !g.grace && g.notes.length > 1).flatMap((g) => g.notes.map((n) => () => E.removeNotes(r, new Set([n.u]))))),
  'Akkordton zu viel': (r) => everyVoice(r).flatMap(({ staff, voice, v, gs }) => gs.filter((g) => !g.grace && !E.isRest(g.notes[0])).flatMap((g) => [2, -2].map((d) => () => {
    const n = g.notes[0], k = E.stepOf(n.pitch, n.clef);
    let q = k + d;
    while (g.notes.some((x) => E.stepOf(x.pitch, x.clef) === q)) q += d;
    const out = v.slice(); out.splice(v.indexOf(g.notes[g.notes.length - 1]) + 1, 0, { ...n, u: undefined, tie: 'none', chord: true, pitch: E.pitchAtStep(q, n.clef, 0) });
    return withVoice(r, staff, voice, out);
  }))),
  'Stufe daneben': (r, o) => notesOf(r).flatMap(({ n }) => [1, -1].map((d) => () => E.moveSteps(r, new Set([n.u]), d, o.fifths))),
  'Zweitstimme fehlt': (r, o) => everyVoice(r).filter((x) => r.staves.find((s) => s.staff === x.staff).voices.length > 1 && x.v.some((n) => !E.isRest(n) && ['half', 'whole'].includes(n.duration))
    && everyVoice(r).some((y) => y.staff === x.staff && y.voice !== x.voice && Math.abs(y.v.reduce((q, n) => q + (n.chord ? 0 : quarters(n)), 0) - o.want) < 1e-6)).map((x) => () => E.removeVoice(r, x.staff, x.voice)),
  'Endpause fehlt': (r) => everyVoice(r).filter((x) => x.v.length > 1 && E.isRest(x.v[x.v.length - 1]) && r.staves.find((s) => s.staff === x.staff).voices.length === 1).map((x) => () => withVoice(r, x.staff, x.voice, x.v.slice(0, -1))),
  'Notenwert falsch': (r) => everyVoice(r).flatMap(({ gs }) => gs.filter((g) => !g.grace && !E.isRest(g.notes[0])).flatMap((g) => {
    const n = g.notes[0], ids = new Set([n.u]);
    return n.dots ? [() => E.setValues(r, ids, { dots: 0 })] : [UP, DOWN].filter((t) => t[n.duration]).map((t) => () => E.setValues(r, ids, { duration: t[n.duration] }));
  })),
  'Stimme zerrissen': (r) => everyVoice(r).filter((x) => r.staves.find((s) => s.staff === x.staff).voices.length === 1 && x.gs.filter((g) => !g.grace).length > 3).flatMap((x) => [0.4, 0.6].map((q) => () => {
    // Der hintere Teil steht als eigene Stimme da, die fälschlich am Taktanfang beginnt
    const c = structuredClone(r), s = c.staves.find((y) => y.staff === x.staff), cut = Math.round(q * x.gs.length), size = x.gs.slice(0, cut).reduce((a, g) => a + g.notes.length, 0), v = s.voices[0];
    s.voices = [v.slice(0, size), v.slice(size)];
    return E.tag(c);
  })),
};

/** Fester Zufall je Stück und Fehlerart, damit jeder Lauf dieselben Stellen nimmt. */
export function random(text) {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
export const shuffled = (list, rnd) => list.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

function measurePiece(piece, o) {
  const alarms = [], hits = [], open = new Map(), t0 = Date.now();
  const measure = (g) => {
    if (!open.has(g)) {
      let x = null;
      try { x = openMeasure(piece, g); x.before = extractNotes(g.xml).measures[0].clefs; x.base = R.findRepairs(x.facts(x.reading)); } catch (e) { x = { error: e.message }; }
      open.set(g, x);
    }
    return open.get(g);
  };
  const brief = (f) => ({ kind: f.kind, title: f.title, why: f.why, sure: !!f.sure, rank: Math.round(f.rank) });
  const pool = shuffled(piece.good, random(piece.name)), some = o.je ? pool.slice(0, o.je) : pool;
  for (const g of some) {
    const x = measure(g);
    if (x.error) { alarms.push({ piece: piece.name, number: g.number, error: x.error }); continue; }
    const after = applySure(x.reading, x.facts);
    alarms.push({ piece: piece.name, number: g.number, fixes: x.base.filter((f) => f.sure || f.rank >= SHOWN).map(brief), weak: x.base.filter((f) => !f.sure && f.rank < SHOWN).length, changed: distance(after.reading, x.reading) });
  }
  if (o.fehler) for (const [fault, make] of Object.entries(FAULTS)) {
    const rnd = random(`${piece.name}|${fault}`);
    // Seltene Fehlerarten brauchen alle Takte, häufige nur die Stichprobe
    let left = o.fehler;
    for (const g of shuffled(piece.good, rnd)) {
      if (!left) break;
      const x = measure(g);
      if (x.error) continue;
      const spots = shuffled(make(x.reading, x), rnd);
      if (!spots.length) continue;
      const bad = spots[0](), d0 = distance(bad, x.reading);
      if (!d0) continue;
      left--;
      const row = { piece: piece.name, number: g.number, fault, d0 };
      try {
        const facts = x.facts(bad), all = R.findRepairs(facts), shown = all.filter((f) => f.sure || f.rank >= SHOWN), after = applySure(bad, x.facts);
        row.d1 = distance(after.reading, x.reading); row.done = after.done.map(brief);
        const right = (f) => { try { return distance(R.settle(f, x.facts), x.reading) === 0; } catch { return false; } };
        const hit = shown.find(right); // auch nach dem Übernehmen zählt, was dann noch in der Liste steht
        const later = hit || !row.d1 ? null : R.findRepairs(x.facts(after.reading)).filter((f) => f.rank >= SHOWN).find(right);
        row.offered = !!(hit || later); row.list = shown.map(brief);
      } catch (e) { row.error = e.message; row.d1 = d0; }
      hits.push(row);
    }
  }
  return { name: piece.name, good: piece.good.length, measures: piece.onPages, alarms, hits, ms: Date.now() - t0 };
}

// ---------------------------------------------------------------------------------------------

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(0)} %` : '–');
const table = (rows) => { const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length))); return rows.map((r) => r.map((c, i) => (i ? String(c).padStart(w[i]) : String(c).padEnd(w[i]))).join('  ')).join('\n'); };

export function summarize(results) {
  const alarms = results.flatMap((r) => r.alarms).filter((a) => !a.error), hits = results.flatMap((r) => r.hits), n = alarms.length, lines = [];
  const group = (name) => (/scan$/.test(name) ? 'Scan' : /verovio/.test(name) ? 'Verovio' : /original-druck/.test(name) ? 'MuseScore' : 'übrige');
  const row = (title, list) => { const f = list.flatMap((a) => a.fixes), s = f.filter((x) => x.sure).length; return [title, list.length, ((100 * s) / list.length).toFixed(1), ((100 * list.filter((a) => a.changed).length) / list.length).toFixed(1), ((100 * (f.length - s)) / list.length).toFixed(1)]; };
  const kinds = new Map();
  for (const f of alarms.flatMap((a) => a.fixes)) { const k = kinds.get(f.kind) || [0, 0]; k[f.sure ? 0 : 1]++; kinds.set(f.kind, k); }
  lines.push(`Fehlalarme in ${n} richtigen Takten (${results.length} Stücke; sicher zugeordnet ${results.reduce((a, r) => a + r.good, 0)} von ${results.reduce((a, r) => a + r.measures, 0)} Takten der gewählten Seiten)`);
  lines.push(table([['je 100 Takte', 'Takte', 'passt', 'verändert', 'unsicher'], row('gesamt', alarms), ...['Scan', 'MuseScore', 'Verovio', 'übrige'].map((g) => [g, alarms.filter((a) => group(a.piece) === g)]).filter((x) => x[1].length).map(([g, l]) => row(g, l))]));
  lines.push(`nach Art (passt/unsicher): ${[...kinds].sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', ')}`);
  if (hits.length) {
    const line = (title, l) => { const c = (f) => l.filter(f).length; return [title, l.length, pct(c((h) => !h.d1), l.length), pct(c((h) => h.d1 && h.d1 < h.d0), l.length), pct(c((h) => h.d1 > h.d0), l.length), pct(c((h) => h.d1 && h.offered), l.length), pct(c((h) => h.d1 && !h.offered), l.length)]; };
    lines.push('', table([['Fehlerart', 'Fälle', 'richtig', 'besser', 'falscher', 'nur dabei', 'fehlt'], ...Object.keys(FAULTS).map((f) => [f, hits.filter((h) => h.fault === f)]).filter((x) => x[1].length).map(([f, l]) => line(f, l)), line('gesamt', hits)]));
    lines.push('richtig/besser/falscher: Takt nach „alle passt übernehmen“; nur dabei: richtige Lösung steht als weiterer Vorschlag in der Liste');
  }
  const bad = [...results.flatMap((r) => r.alarms), ...hits].filter((x) => x.error);
  if (bad.length) lines.push(`${bad.length} Takte mit Fehlermeldung, z. B. ${bad[0].piece} Takt ${bad[0].number}: ${bad[0].error}`);
  return lines.join('\n');
}

async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { je: { type: 'string', default: '6' }, fehler: { type: 'string', default: '2' }, kerne: { type: 'string', default: '3' }, cache: { type: 'string', default: '.leggio/reparaturen' }, json: { type: 'string' }, nur: { type: 'string' } } });
  if (!positionals.length) throw new Error('Ordner mit Paaren <name>.pdf / <name>.musicxml angeben.');
  const pairs = [];
  for (const p of positionals) {
    if (p.includes(':')) { pairs.push(p.split(':').map((x) => resolve(x))); continue; }
    const files = await readdir(p);
    for (const f of files.filter((x) => x.endsWith('.pdf') && files.includes(x.replace(/\.pdf$/, '.musicxml')))) pairs.push([resolve(p, f), resolve(p, f.replace(/\.pdf$/, '.musicxml'))]);
  }
  const todo = pairs.filter((p) => !v.nur || p[0].includes(v.nur)), o = { je: Number(v.je), fehler: Number(v.fehler), cache: resolve(v.cache) }, results = [], t0 = Date.now();
  await Promise.all(Array.from({ length: Math.min(Number(v.kerne), todo.length) }, () => new Promise((done, fail) => {
    const w = fork(SELF, ['--arbeiter'], { serialization: 'advanced' });
    const next = () => { const pair = todo.shift(); if (pair) w.send({ pair, o }); else { w.disconnect(); done(); } };
    w.on('message', (m) => { if (m.error) console.error(`${m.name}: ${m.error}`); else results.push(m); next(); });
    w.on('error', fail);
    next();
  })));
  results.sort((a, b) => (a.name < b.name ? -1 : 1));
  console.log(summarize(results));
  console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (v.json) await writeFile(v.json, JSON.stringify(results, null, 1));
}

if (process.argv.includes('--arbeiter')) {
  process.on('message', async ({ pair, o }) => {
    try { process.send(measurePiece(await prepare(...pair, o.cache), o)); } catch (e) { process.send({ name: basename(pair[0]), error: e.stack }); }
  });
} else if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
