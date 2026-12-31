/**
 * Leggio – Takte, die aus der PDF gelesen sind (printread.js), mit der Partitur vergleichen und eintragen.
 * Läuft ohne DOM (Node und Browser).
 */

import { parseXML } from '../score/musicxml.js';
import { checkRhythm } from '../score/rhythmcheck.js';
import { tr } from '../i18n.js';
import { setSlurs } from './bows.js';
import { applyCorrection, currentReading, describeDiff, diffReadings } from './correct.js';
import { serializeXML } from './edit.js';
import { extractNotes, noteLabel } from './notes.js';

const el = (name, text = '', children = [], attrs = {}) => ({ name, attrs, children, text: String(text) });
const has = (n, name) => n.children.some((c) => c.name === name);
const complete = (r) => !!r?.reading && !r.problems.length;
const LENGTH_BAD = new Set(['over', 'short', 'voice', 'empty']);
/** Eine Lesung, die den Takt nicht füllt, gilt nur, wo ein Teiltakt erklärt ist (Auftakt, Wiederholung, Schluss) oder der Takt frei ist. Sonst fehlt ihr etwas. */
const usable = (r, status) => complete(r) && !(!r.free && r.end < r.total - 1e-6 && LENGTH_BAD.has(status));
/** Alle Zeichen stimmen, nur die Dauern in der Datei sprengen den Takt (Audiveris schreibt eine Taktpause im 3/4 gern als vier Viertel). */
const overlong = (r, status) => !r.free && status === 'over' && Math.abs(r.end - r.total) < 1e-6;
const restOnly = (d) => (d.from?.pitch ?? 'rest') === 'rest' && (d.to?.pitch ?? 'rest') === 'rest';

/** Zu jedem Zeichen der Lesung die Note der Partitur; gleiche Zeile, Zählzeit und Tonstufe, Vorschläge der Reihe nach. `echo` = Noten unter einem Wiederholungszeichen, ohne Lage. */
function pairs(measure, { marks, graces = [], rests = [], echo = [] }) {
  const free = [...marks, ...echo.filter((h) => !h.grace)], small = [...graces, ...echo.filter((h) => h.grace)], pauses = [...rests], out = new Map();
  const take = (list, n, same) => { const k = list.findIndex((h) => h.staff === n.staff && same(h)); if (k >= 0) out.set(n, list.splice(k, 1)[0]); };
  const pitch = (n) => (h) => h.step === n.step && h.octave === n.octave, time = (n) => (h) => Math.abs(h.onset - n.onset) < 1e-3;
  for (const n of measure.notes) {
    if (n.rest) { if (!n.hidden && !n.measureRest) take(pauses, n, time(n)); } else if (n.grace) take(small, n, pitch(n));
    else take(free, n, (h) => pitch(n)(h) && time(n)(h));
  }
  return out;
}

/** Unterschiede eines Takts zur Lesung. Andere Pausen bei gleichen Noten zählen nur, wenn der Takt nicht aufgeht. */
function changesOf(before, read, lengthBad) {
  const diff = diffReadings(before, read.reading);
  return lengthBad || diff.some((d) => !restOnly(d)) ? diff : [];
}

const placeOf = (n) => `${n.staff}|${n.onset.toFixed(3)}|${n.step}${n.octave}${n.grace ? 'g' : ''}`;
/**
 * Bindebögen, die in Takt mi anfangen, im Vergleich zur PDF. Ende und Anfang zählen nach Zeile, Zählzeit und Tonstufe.
 * @returns {{extra:Array, missing:Array}|null} null: die PDF gibt es für diesen Takt nicht sicher her
 */
function slurDiff(extracted, reads, mi) {
  if (!complete(reads[mi]) || !reads[mi].slurs) return null;
  const note = (id) => extracted.measures[+id.split(':')[0]].notes.find((n) => n.id === id), full = (a, b) => `${placeOf(a)}>${b.mi}|${placeOf(b)}`;
  const want = new Map(reads[mi].slurs.filter(({ b }) => complete(reads[b.mi])).map(({ a, b }) => [full(a, b), { a, b }])), extra = [];
  for (const n of extracted.measures[mi].notes) for (const s of n.slurs || []) {
    if (s.type !== 'start') continue;
    const o = s.other && note(s.other);
    if (!o || !want.delete(full(n, { ...o, mi: +s.other.split(':')[0] }))) extra.push({ a: n, b: o || null });
  }
  return { extra, missing: [...want.values()] };
}
/** Bindebögen der genannten Takte nach der PDF setzen. */
function applySlurs(xml, reads, measures) {
  const ex = extractNotes(xml), gone = [], fresh = [];
  const idOf = ({ mi, ...at }) => ex.measures[mi].notes.find((n) => !n.rest && placeOf(n) === placeOf(at))?.id;
  for (const mi of measures) {
    const d = slurDiff(ex, reads, mi);
    if (!d) continue;
    for (const { a, b } of d.extra) gone.push([a.id, b?.id || null]);
    // Ein Ende ohne Anfang bleibt übrig, wenn der Takt davor neu geschrieben wurde
    for (const n of ex.measures[mi].notes) if ((n.slurs || []).some((s) => s.type === 'stop' && !s.other)) gone.push([null, n.id]);
    for (const { a, b } of d.missing) { const p = idOf(a), q = idOf(b); if (p && q) fresh.push([p, q]); }
  }
  return setSlurs(xml, ex, gone, fresh);
}

/**
 * Lesungen mit der Partitur vergleichen.
 * @param {string} xmlText
 * @param {object} extracted extractNotes(xmlText)
 * @param {Array} reads readPrint(…)
 * @param {object} rhythm checkRhythm(xmlText)
 * @param {Map} [cache] merkt sich Ergebnisse unveränderter Takte
 * @returns {Array<null|{same:boolean, lines:string[], diff:Array, before:object}>} null: der Takt ließ sich nicht vollständig lesen
 */
export function comparePrintReadings(xmlText, extracted, reads, rhythm, cache = new Map()) {
  return extracted.measures.map((m, mi) => {
    const status = rhythm?.measures[mi]?.status, bad = LENGTH_BAD.has(status);
    if (!usable(reads?.[mi], status)) return null;
    const bows = slurDiff(extracted, reads, mi), key = JSON.stringify([m.timeSig, !!m.free, m.notes, bad, !!reads[mi].free, reads[mi].reading, bows]);
    if (cache.get(mi)?.key === key) return cache.get(mi).result;
    const before = currentReading(xmlText, extracted, mi), diff = changesOf(before, reads[mi], bad);
    const lines = describeDiff(diff, { timeSig: m.timeSig, staffCount: extracted.staffCount });
    if (!diff.length && [...pairs(m, reads[mi])].some(([n, h]) => !n.rest && (n.shift || 0) !== h.shift)) lines.push(tr('Die 8va reicht anders weit'));
    // Ein übersehener oder zu viel gelesener Bindebogen allein ist auch ein Unterschied
    const label = (n) => noteLabel({ alter: 0, ...m.notes.find((o) => !o.rest && placeOf(o) === placeOf(n)), ...n });
    for (const { a } of bows?.extra || []) lines.push(tr`Zeile ${a.staff + 1}: Bindebogen ab ${label(a)} steht nicht im Druck`);
    for (const { a } of bows?.missing || []) lines.push(tr`Zeile ${a.staff + 1}: Bindebogen ab ${label(a)} fehlt`);
    if (!lines.length && overlong(reads[mi], status)) lines.push(tr('Die Dauern sind länger als der Takt'));
    if (!!m.free !== !!reads[mi].free) lines.push(m.free ? tr('Der Takt hat wieder seine feste Länge') : tr('Freier Takt: so lang wie die Noten darin'));
    const result = { same: !lines.length, lines, diff, before };
    cache.set(mi, { key, result });
    return result;
  });
}

/**
 * Lesungen der genannten Takte eintragen, soweit sie abweichen, danach Lage der neuen Noten und Umfang der 8va aus der PDF.
 * @returns {{xml:string, changed:Map<number, {lines:string[], diff:Array, before:object}>}}
 */
export function applyPrintReadings(xmlText, reads, measures, placed) {
  let xml = xmlText, extracted = extractNotes(xml);
  const changed = new Map();
  // Erst wenn die Nachbarn stimmen, fallen manche zu kurzen Stimmen auf: deshalb ein zweiter Durchgang
  for (let round = 0; round < 2; round++) {
    const rhythm = checkRhythm(xml).measures;
    for (const mi of measures) {
      if (!usable(reads[mi], rhythm[mi]?.status)) continue;
      const before = currentReading(xml, extracted, mi), diff = changesOf(before, reads[mi], LENGTH_BAD.has(rhythm[mi]?.status));
      const long = !diff.length && overlong(reads[mi], rhythm[mi]?.status);
      if (!diff.length && !long) continue;
      const m = extracted.measures[mi];
      if (!changed.has(mi)) changed.set(mi, { before, diff, lines: long ? [tr('Die Dauern sind länger als der Takt')] : describeDiff(diff, { timeSig: m.timeSig, staffCount: extracted.staffCount }) });
      // Lässt sich eine Lesung nicht schreiben, bleibt dieser Takt, wie er war; die übrigen betrifft das nicht
      try { xml = applyCorrection(xml, extracted, mi, reads[mi].reading, { rewrite: long }).xml; } catch { changed.delete(mi); reads[mi] = { ...reads[mi], reading: null, problems: [...reads[mi].problems, 'write'] }; continue; }
      extracted = extractNotes(xml);
    }
  }
  xml = setFree(xml, extracted, reads, measures.filter((mi) => complete(reads[mi])));
  return { xml: applySlurs(setMarks(xml, extracted, reads, placed), reads, measures), changed };
}

/**
 * Freie Takte sind so lang wie ihr Inhalt. In der Datei steht dort „ohne Takt“ (senza misura), unsichtbar; im nächsten
 * gewöhnlichen Takt gilt wieder die Taktart von vorher, ebenso unsichtbar, denn beides ist nicht gedruckt.
 */
function setFree(xmlText, extracted, reads, measures) {
  const known = new Set(measures), want = extracted.measures.map((m, mi) => (known.has(mi) ? !!reads[mi].free : !!m.free));
  if (want.every((v, mi) => v === !!extracted.measures[mi].free)) return xmlText;
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  for (const part of root.children.filter((c) => c.name === 'part')) {
    part.children.filter((c) => c.name === 'measure').forEach((m, mi) => {
      const hidden = (c) => c.name === 'time' && (has(c, 'senza-misura') || c.attrs['print-object'] === 'no');
      for (const a of m.children) if (a.name === 'attributes') a.children = a.children.filter((c) => !hidden(c));
      m.children = m.children.filter((c) => c.name !== 'attributes' || c.children.length);
      if (want[mi] === (want[mi - 1] ?? false)) return;
      const first = m.children.findIndex((c) => ['note', 'backup', 'forward'].includes(c.name)), head = m.children.slice(0, first < 0 ? undefined : first);
      if (!want[mi] && head.some((c) => c.name === 'attributes' && has(c, 'time'))) return; // hier ist ohnehin eine Taktart gedruckt
      // Eigenes Element hinter den übrigen Angaben: Eine gedruckte Taktart im selben Takt bleibt stehen
      const [beats, type] = extracted.measures[mi].timeSig, time = el('time', '', want[mi] ? [el('senza-misura')] : [el('beats', beats), el('beat-type', type)], { 'print-object': 'no' });
      m.children.splice(head.findLastIndex((c) => ['print', 'attributes'].includes(c.name)) + 1, 0, el('attributes', '', [time]));
    });
  }
  return serializeXML(root);
}

function setMarks(xmlText, extracted, reads, placed) {
  const doc = parseXML(xmlText);
  const root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  const parts = root.children.filter((c) => c.name === 'part').map((p) => p.children.filter((c) => c.name === 'measure'));
  const shift = new Map(); // Note → gedruckte 8va
  const wrong = new Set(); // Zeilen, deren 8va-Klammern neu geschrieben werden
  extracted.measures.forEach((m, mi) => {
    const box = placed[mi]?.box, found = complete(reads[mi]) ? pairs(m, reads[mi]) : new Map();
    for (const n of m.notes) {
      const h = found.get(n);
      shift.set(n.id, h?.shift ?? n.shift ?? 0);
      if (!h) continue;
      if (!n.rest && h.shift !== (n.shift || 0)) wrong.add(n.staff);
      if (h.x !== undefined && n.defaultX === null && box && m.widthTenths) {
        const [, pi, seq] = n.id.split(':').map(Number);
        const node = parts[pi][mi].children.filter((c) => c.name === 'note')[seq];
        node.attrs['default-x'] = String(Math.round(((h.x - (n.grace ? 0.4 : 0.6) * h.s - box.x0) / (box.x1 - box.x0)) * m.widthTenths * 10) / 10);
      }
    }
  });
  for (const staff of wrong) {
    const pi = extracted.parts.findIndex((p) => staff >= p.firstStaff && staff < p.firstStaff + p.staves);
    rewriteShifts(parts[pi], String(staff - extracted.parts[pi].firstStaff + 1), extracted, pi, staff, shift);
  }
  return serializeXML(root);
}

/** Alle 8va-Klammern einer Zeile neu setzen. Sie gelten in Dokumentreihenfolge, so liest sie auch extractNotes. */
function rewriteShifts(measures, number, extracted, pi, staff, shift) {
  const own = (d) => (d.children.find((c) => c.name === 'staff')?.text.trim() || '1') === number;
  const mark = (type, value) => el('direction', '', [
    el('direction-type', '', [el('octave-shift', '', [], { type, size: String(7 * Math.abs(value) + 1) })]), el('staff', number),
  ], value > 0 ? { placement: 'above' } : { placement: 'below' });
  let open = 0, last = null; // offene Klammer und ihre letzte Note
  const stop = () => {
    const list = last.measure.children;
    let at = list.indexOf(last.node) + 1;
    while (at < list.length && list[at].name === 'note' && has(list[at], 'chord')) at++;
    list.splice(at, 0, mark('stop', open));
    open = 0;
  };
  measures.forEach((m, mi) => {
    for (const d of m.children.filter((c) => c.name === 'direction' && own(c))) {
      for (const t of d.children.filter((c) => c.name === 'direction-type')) t.children = t.children.filter((c) => c.name !== 'octave-shift');
      d.children = d.children.filter((c) => c.name !== 'direction-type' || c.children.length);
    }
    m.children = m.children.filter((c) => c.name !== 'direction' || has(c, 'direction-type'));
    const nodes = m.children.filter((c) => c.name === 'note');
    for (const n of extracted.measures[mi].notes) {
      const [, p, seq] = n.id.split(':').map(Number);
      if (p !== pi || n.staff !== staff || n.rest || has(nodes[seq], 'chord')) continue;
      const want = shift.get(n.id), node = nodes[seq];
      if (want !== open) {
        if (open) stop();
        if (want) { m.children.splice(m.children.indexOf(node), 0, mark(want > 0 ? 'down' : 'up', want)); open = want; }
      }
      if (open) last = { measure: m, node };
    }
  });
  if (open) stop();
}
