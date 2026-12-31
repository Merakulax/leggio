/**
 * Leggio – „Takt genauer scannen“: ein Foto aus der Nähe wird gelesen und ersetzt nach dem Ansehen genau einen Takt.
 * Hier steht, was dabei ohne Oberfläche passiert. Ohne DOM (Node und Browser).
 */
import { analyzePage } from '../omr/staffdetect.js';
import { applyCorrection, currentReading, describeChanges, diffReadings, parsePitch } from '../omr/correct.js';
import { extractNotes } from '../omr/notes.js';
import { keyAlter } from '../omr/printcheck.js';
import { pitchName } from '../omr/readingedit.js';
import { readingToText } from '../score/takt.js';
import { locate, readingStrip } from './closeup.js';

/** Auf ein n-tel verkleinert, Mittel über n × n Pixel. */
function shrink(img, n) {
  if (n === 1) return img;
  const width = Math.floor(img.width / n), height = Math.floor(img.height / n), data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let v = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) v += img.data[(y * n + j) * img.width + x * n + i];
    data[y * width + x] = v / (n * n);
  }
  return { data, width, height };
}

/**
 * Den Takt auf dem Foto suchen und die Bilder zum Lesen schneiden: erst die ganze Zeile, zur Not der Takt allein.
 * @param {object} o
 * @param {object} o.page    Graubild der Seite, 1800 Pixel breit
 * @param {object} o.photo   Graubild des geradegerückten Fotos
 * @param {object} o.layout  Takt-Layout des Stücks (score/layout.js)
 * @param {number} o.mi
 * @param {string} o.xml     die Partitur bisher
 * @returns {{strips:{img:object, bars:number[], lines:object[], start:boolean}[]}|{problem:string}}  place: wo auf dem Foto (nur zum Auswerten), bars: welche Takte auf dem Streifen sind,
 *   start: Der Zeilenanfang ist mit auf dem Foto
 */
export function prepareBar({ page, photo, layout, mi, xml }) {
  const box = layout.measures[mi], line = box && layout.systems[box.system];
  if (!line) return { problem: 'page' };
  const seen = analyzePage(page), mid = ((line.top + line.bottom) / 2) * page.height;
  const sys = seen.systems.find((s) => s.top < mid && s.bottom > mid);
  if (!sys) return { problem: 'page' };
  // Der erste Takt einer Zeile beginnt hier hinter Schlüssel und Vorzeichen: Fehlen sie auf dem Foto, kommen sie von der Seite
  const W = page.width, scaled = (m) => ({ x0: (m.x0 < line.headerX1 && m.x1 > line.headerX1 ? line.headerX1 : m.x0) * W, x1: m.x1 * W });
  // Aus der Nähe sind die Notenzeilen für staffdetect.js zu groß, dann hilft ein kleineres Bild
  let near = null, place = null;
  for (const n of [1, 2, 3]) {
    const img = shrink(photo, n), a = analyzePage(img), at = locate({ img: page, sys, staves: seen.staves }, { img, staves: a.staves }, scaled(box));
    if (!place || (place.problem && (!at.problem || place.problem === 'lines'))) { place = at; near = { img, staves: a.staves }; }
    if (!place.problem) break;
  }
  if (place.problem) return place;
  const row = layout.measures.flatMap((m, i) => (m?.system === box.system ? [i] : [])), boxes = row.map((i) => scaled(layout.measures[i]));
  const { measures } = extractNotes(xml), signs = (i) => JSON.stringify([measures[i]?.clefs, measures[i]?.staffFifths]), sameAsStart = (i) => signs(row[i]) === signs(row[0]);
  const cut = (alone) => {
    const strip = readingStrip({ page: { img: page, sys, staves: seen.staves }, photo: near, place, boxes, index: row.indexOf(mi), headerX1: line.headerX1 * W, sameAsStart, alone });
    const lines = analyzePage(strip.img).systems.map(({ top, bottom, spacing, staffIdx }) => ({ top, bottom, spacing, measures: strip.count, staves: staffIdx.length }));
    return { img: strip.img, bars: row.slice(strip.first, strip.first + strip.count), lines, start: strip.start };
  };
  const strips = [cut(false)];
  if (strips[0].bars.length > 1) strips.push(cut(true));
  return { strips, place: { score: place.score, x0: place.at(boxes[row.indexOf(mi)].x0), x1: place.at(boxes[row.indexOf(mi)].x1), photo: [near.img.width, near.img.height] } };
}

const pitches = (reading) => reading.staves.flatMap((s) => s.voices.flat().filter((n) => n.pitch !== 'rest').map((n) => `${s.staff}${n.pitch}`));
/** Wie viele Töne haben zwei Lesungen gemeinsam? @returns {[number, number]} gemeinsame, alle zusammen */
function shared(a, b) {
  const left = pitches(b), all = pitches(a), n = left.length;
  let same = 0;
  for (const p of all) { const at = left.indexOf(p); if (at >= 0) { left.splice(at, 1); same++; } }
  return [2 * same, all.length + n];
}

/**
 * Kommt der Zeilenanfang von der unscharfen Seite, übersieht homr darauf leicht ein Vorzeichen, und jeder Ton ohne eigenes Zeichen
 * wird falsch. Dann gilt die Tonart, die im Stück steht.
 */
function inKey(reading, { notes, staffFifths }, fifths) {
  const printed = new Set(notes.filter((n) => n.accidental).map((n) => `${n.staff + 1}${n.step}${n.octave}`));
  const staves = reading.staves.map((s) => {
    const is = staffFifths[s.staff - 1] ?? 0, want = fifths[s.staff - 1] ?? 0;
    if (is === want) return s;
    return { ...s, voices: s.voices.map((v) => v.map((n) => {
      const p = n.pitch === 'rest' ? null : parsePitch(n.pitch);
      return p && p.alter === keyAlter(is, p.step) && !printed.has(`${s.staff}${p.step}${p.octave}`) ? { ...n, pitch: pitchName({ ...p, alter: keyAlter(want, p.step) }) } : n;
    })) };
  });
  return { ...reading, staves };
}

/**
 * Den Takt aus dem holen, was homr vom Streifen gelesen hat. Zählt homr die Takte anders, ist nicht sicher, welcher es ist.
 * Und passen die Töne viel besser zu den Takten daneben, sitzen die Taktkästen der Seite falsch: Dann ist hier ein anderer
 * Takt zu sehen als der, den Leggio ändern würde.
 * @param {string} xml     homrs Lesung
 * @param {{bars:number[], start?:boolean}} strip
 * @param {string} now     die Partitur bisher
 * @returns {{reading:object}|{problem:'count'|'shifted'}} Lesung, Zeilen durchgezählt wie in correct.js
 */
export function barFrom(xml, { bars, start = false }, mi, now) {
  const extracted = extractNotes(xml), score = extractNotes(now);
  if (extracted.measures.length !== bars.length || extracted.staffCount !== score.staffCount) return { problem: 'count' };
  const fresh = bars.map((b, i) => (start ? (r) => r : (r) => inKey(r, extracted.measures[i], score.measures[b].staffFifths))(currentReading(xml, extracted, i))), old = new Map();
  const at = (i) => { if (!old.has(i)) old.set(i, currentReading(now, score, i)); return old.get(i); };
  const fit = (d) => { const s = bars.flatMap((b, i) => (score.measures[b + d] ? [shared(fresh[i], at(b + d))] : [])), all = s.reduce((n, x) => n + x[1], 0); return s.length === bars.length && all ? s.reduce((n, x) => n + x[0], 0) / all : 0; };
  if (Math.max(...[-2, -1, 1, 2].map(fit)) > fit(0) + 0.25) return { problem: 'shifted' };
  const reading = fresh[bars.indexOf(mi)];
  return reading.staves.some((s) => s.voices.some((v) => v.length)) ? { reading } : { problem: 'count' };
}

/** Was sich ändern würde. @returns {{reading:object, diff:object[], lines:string[]}} */
export function compareBar(xml, mi, reading) {
  const extracted = extractNotes(xml), diff = diffReadings(currentReading(xml, extracted, mi), reading);
  return { reading, diff, lines: describeChanges(diff, { timeSig: extracted.measures[mi].timeSig, staffCount: extracted.staffCount }).map((l) => l.text) };
}

/**
 * Den Takt in den gespeicherten Stand des Stücks schreiben (omr/store.js), so wie „Übernehmen“ beim Prüfen (writeMeasure in studio.js).
 * @param {object} entry
 * @param {(text:string) => Promise<string>} keyOf  Schlüssel, an dem das Takt-Layout seine Partitur erkennt
 */
export async function putBar(entry, mi, reading, keyOf, at = new Date().toISOString()) {
  const extracted = extractNotes(entry.xml), before = currentReading(entry.xml, extracted, mi), { lines } = compareBar(entry.xml, mi, reading);
  const xml = applyCorrection(entry.xml, extracted, mi, reading).xml, r = entry.review || {};
  const mine = (id) => String(id || '').startsWith(`${mi}:`), others = (list) => (list || []).filter((x) => x !== mi);
  const settled = (key) => /^(px|rh|acc|head|tie|clash|sus|pdf|open|fix):/.test(key) && key.split(':')[1] === String(mi);
  const review = {
    ...r,
    edited: (r.edited || []).filter((id) => !mine(id)),
    issueState: (r.issueState || []).filter(([k]) => !settled(k)),
    claudeIssues: (r.claudeIssues || []).filter((i) => i.measureIndex !== mi),
    proposals: (r.proposals || []).filter(([k]) => k !== mi),
    reviewed: [...others(r.reviewed), mi], kiReviewed: others(r.kiReviewed), // angesehen und bestätigt hat ihn eben jemand am Tablet
    corrections: [...(r.corrections || []), { measureIndex: mi, measure: extracted.measures[mi].number, at, source: 'foto', changes: lines, before: readingToText(before), after: readingToText(reading) }],
  };
  const same = (l) => l && l.measureCount === extracted.measures.length;
  return { ...entry, xml, review, layout: same(entry.layout) ? { ...entry.layout, scoreKey: await keyOf(xml) } : entry.layout };
}
