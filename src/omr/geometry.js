/**
 * Leggio – erkannte/geladene Noten auf die Seiten legen.
 *
 * 1. `assignMeasures`: Takte der MusicXML den im Bild gefundenen Taktkästen zuordnen (in
 *    Lesereihenfolge; überzählige Kopf-Kästen vor einem Wiederholungsbeginn werden erkannt;
 *    wenn die MusicXML Systemumbrüche hat – Audiveris schreibt sie –, wird systemweise abgeglichen).
 * 2. `layoutNotes`: jede Note bekommt x/y auf der Seite (x aus `default-x` oder aus dem Einsatz,
 *    y aus Tonhöhe + Schlüssel auf den gefundenen Notenlinien).
 * 3. Pixelprüfung je Note: Ist an der Stelle wirklich ein Notenkopf? Sitzt er eher eine Stufe
 *    höher/tiefer? Das kostet nichts und fängt die häufigsten OMR-Fehler, bevor ein Sprachmodell
 *    gefragt wird.
 *
 * Alle Koordinaten hier in Pixeln des Analysebildes der jeweiligen Seite; `toPageFractions`
 * rechnet für Anzeige und Speicherung auf 0..1 um. Läuft ohne DOM.
 */

import { tr } from '../i18n.js';
import { headPlace } from './glyphmarks.js';
import { barRepeats, bySystem } from './printlayers.js';
import { alignColumns, readPrinted, stepBelowTop } from './inkcheck.js';
import { pitchToY, noteheadEvidence, staffAt, staffDrift, yToPitch } from './staffdetect.js';

const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

/**
 * @param {Array<{systems:Array}>} pages   Ergebnis von analyzePage je Seite (Pixel)
 * @param {{measures:Array}} xml           Ergebnis von extractNotes
 * @returns {{boxes:Array<null|{page:number, system:number, x0:number, x1:number}>, pageMap:Array<{page:number, firstMeasureIndex:number}>, notes:string[]}}
 *          page 1-basiert; boxes[measureIndex]
 */
export function assignMeasures(pages, xml) {
  const M = xml.measures.length;
  const systems = [];
  pages.forEach((pg, pi) => pg.systems.forEach((sys, si) => systems.push({ page: pi + 1, system: si, sys, boxes: sys.measures.map((m) => ({ ...m })) })));
  const all = systems.flatMap((s) => s.boxes);
  const med = median(all.map((b) => b.x1 - b.x0));
  const log = [];
  // Taktstriche aus der PDF und je gedrucktem Takt ein Takt der Partitur (printmeasures.js): Da gibt es nichts zu raten
  if (all.length === M && systems.every((s) => s.sys.exact)) {
    const boxes = systems.flatMap((s) => s.boxes.map((b) => ({ page: s.page, system: s.system, x0: b.x0, x1: b.x1 })));
    return { boxes, pageMap: pageMapOf(boxes, pages.length), log: [tr('Taktstriche stehen in der PDF: jeder gedruckte Takt hat seinen Takt.')], exact: true, printed: true };
  }

  // Kopf-Kästen (Schlüssel/Vorzeichen/Taktart vor einem Wiederholungsbeginn) erkennen
  const isHeader = (s) => {
    const b = s.boxes[0];
    if (!b || s.boxes.length < 2) return false;
    if (b.header) return true;
    const bar = s.sys.barlines.find((x) => Math.abs(x.x - b.x1) < 3);
    if (!bar) return false;
    const heavy = bar.double || (bar.x1 - bar.x0 + 1) >= 0.25 * s.sys.spacing; // Doppel- oder dicker Strich
    const w = b.x1 - b.x0;
    return heavy && (w < 11 * s.sys.spacing || w < 0.6 * med);
  };

  // Systemweiser Abgleich, wenn die Quelle Umbrüche kennt und die Zahl der Systeme passt
  const xmlSystems = [];
  xml.measures.forEach((m, i) => { if (i === 0 || m.newSystem) xmlSystems.push([]); xmlSystems[xmlSystems.length - 1].push(i); });
  const hasBreaks = xml.measures.some((m, i) => i > 0 && m.newSystem);
  const boxes = new Array(M).fill(null);
  let exact = true; // so viele Kästen wie Takte, ohne auszuwählen

  if (hasBreaks && xmlSystems.length === systems.length) {
    log.push(tr('Systemumbrüche aus der MusicXML passen zur Seite: systemweiser Abgleich.'));
    systems.forEach((s, k) => {
      let bx = s.boxes;
      const want = xmlSystems[k].length;
      if (bx.length === want + 1 && isHeader(s)) bx = bx.slice(1);
      if (bx.length !== want) exact = false;
      if (bx.length > want) {
        const before = bx.length;
        bx = chooseBoxes(bx, xmlSystems[k].map((mi) => xml.measures[mi]), s.sys.spacing);
        log.push(tr`Seite ${s.page}, System ${s.system + 1}: ${before} Kästen für ${want} Takte – überzählige Striche (vermutlich Hälse) nach Taktbreiten übergangen.`);
      } else if (bx.length !== want) log.push(tr`Seite ${s.page}, System ${s.system + 1}: ${bx.length} Kästen für ${want} Takte.`);
      xmlSystems[k].forEach((mi, j) => { const b = bx[j]; if (b) boxes[mi] = { page: s.page, system: s.system, x0: b.x0, x1: b.x1 }; });
    });
  } else {
    let excess = all.length - M;
    const dropped = new Set();
    if (excess > 0) {
      const cands = systems.filter(isHeader).sort((a, b) => (a.boxes[0].x1 - a.boxes[0].x0) - (b.boxes[0].x1 - b.boxes[0].x0));
      for (const s of cands) { if (excess <= 0) break; dropped.add(s.boxes[0]); excess--; }
      if (dropped.size) log.push(tr`${dropped.size} Kopfbereich(e) vor Wiederholungszeichen übersprungen.`);
    }
    let mi = 0;
    for (const s of systems) for (const b of s.boxes) {
      if (dropped.has(b)) continue;
      if (mi < M) boxes[mi++] = { page: s.page, system: s.system, x0: b.x0, x1: b.x1 };
    }
    exact = all.length - dropped.size === M;
    if (!exact) log.push(tr`Takte gefunden: ${all.length - dropped.size}, in der Partitur: ${M}. Zuordnung kann ab der ersten Abweichung verrutschen.`);
  }

  return { boxes, pageMap: pageMapOf(boxes, pages.length), log, exact };
}

/**
 * Seitenzuordnung für das Blättern.
 * Seiten ohne Takte (Titelblatt, Vorwort) erben den Anfang der folgenden Seite (der Blätterer
 * wählt bei Gleichstand die spätere Seite); leere Seiten am Ende bekommen M (nie angesteuert).
 */
function pageMapOf(boxes, pageCount) {
  const pageMap = [];
  let next = boxes.length;
  for (let p = pageCount; p >= 1; p--) {
    const first = boxes.findIndex((b) => b && b.page === p);
    if (first >= 0) next = first;
    pageMap.unshift({ page: p, firstMeasureIndex: next });
  }
  return pageMap;
}

/** Übereinstimmung zweier Mengen aus Zeile und Stufe (F1); zwei leere passen zueinander. */
function headF1(a, b) {
  if (!a.length && !b.length) return 1;
  const left = new Map();
  for (const x of a) left.set(x, (left.get(x) || 0) + 1);
  let hit = 0;
  for (const x of b) { const c = left.get(x) || 0; if (c) { hit++; left.set(x, c - 1); } }
  return (2 * hit) / (a.length + b.length);
}

/**
 * Gelesene Zeile → Zeile im System. Trennt die Erkennung das Klavier seitenweise in verschiedene Parts,
 * hat die Partitur mehr Zeilen als das Bild; entscheidend sind dann die Zeilen, die im Takt vorkommen.
 * @returns {null|((staff:number) => number)} null = passt nicht zusammen
 */
function staffMap(xml, m, count) {
  if (xml.staffCount === count) return (staff) => staff;
  if (xml.staffCount < count) return null;
  const used = (list) => [...new Set(list.map((n) => n.staff))].sort((a, b) => a - b);
  const pitched = used(m.notes.filter((n) => !n.rest));
  // ein Part mit genau so vielen Zeilen, der alle Noten enthält (die übrigen haben nur Pausen)
  const part = xml.parts.find((p) => p.staves === count && pitched.every((k) => k >= p.firstStaff && k < p.firstStaff + count));
  const rows = part ? Array.from({ length: count }, (_, i) => part.firstStaff + i) : [pitched, used(m.notes)].find((r) => r.length === count);
  return rows ? (staff) => rows.indexOf(staff) : null;
}

/**
 * Zuordnung am Inhalt prüfen: Liest die Notenerkennung einen Takt nicht mit (oder einen doppelt), oder
 * fehlt im Bild ein Taktstrich, verrutscht `assignMeasures` ab dort. Hier werden die gelesenen Köpfe je
 * Takt mit den gedruckten je Kasten verglichen und beide Folgen ausgerichtet; ein Takt darf auch zwei
 * Kästen füllen (überzähliger Strich). Die neue Zuordnung gilt nur, wenn sie klar besser passt.
 * @returns {ReturnType<typeof assignMeasures> & {unread?:Array<{page:number, system:number, x0:number, x1:number, before:number}>}}
 *   `unread`: gedruckte Takte, zu denen es keinen gelesenen gibt; `before` = Index des nächsten gelesenen Takts
 */
export function refineAssignment(xml, pages, images, assignment) {
  if (assignment.printed || !images?.length || !images.every(Boolean)) return assignment;
  const M = xml.measures.length;
  const boxes = [];
  const printed = readPrinted(images, pages);
  pages.forEach((pg, pi) => pg.systems.forEach((sys, si) => {
    const heads = printed.pages[pi];
    sys.measures.forEach((b, i) => {
      const from = b.x0 + (i === 0 ? 5 : 0.5) * sys.spacing;
      boxes.push({ page: pi + 1, system: si, ...b, staves: sys.staffIdx.length, heads: sys.staffIdx.flatMap((k, staff) => heads[k].filter((h) => h.x > from && h.x < b.x1 && h.score >= 0.95 && h.clear).map((h) => `${staff}:${h.k}`)) });
    });
  }));
  const read = xml.measures.map((m) => {
    const heads = m.notes.filter((n) => !n.rest && !n.grace && !isHollow(n)).map((n) => ({ staff: n.staff, k: stepBelowTop(n, n.clef || m.clefs[n.staff]) }));
    const byCount = new Map();
    return (count) => {
      if (!byCount.has(count)) { const to = staffMap(xml, m, count); byCount.set(count, to && heads.map((h) => `${to(h.staff)}:${h.k}`)); }
      return byCount.get(count);
    };
  });
  const fit = (mi, ...bs) => { const r = read[mi](bs[0].staves); return r ? 2 * headF1(r, bs.flatMap((b) => b.heads)) - 1 : 0; };
  const B = boxes.length, LOST = -0.7, band = Math.abs(B - M) + 12;
  // Güte der bisherigen Zuordnung
  const at = new Map(boxes.map((b, j) => [`${b.page}:${b.system}:${Math.round(b.x0)}`, j]));
  let now = LOST * Math.max(0, B - boxes.filter((b) => b.header).length - M);
  assignment.boxes.forEach((b, mi) => { const j = b ? at.get(`${b.page}:${b.system}:${Math.round(b.x0)}`) : undefined; now += j === undefined ? LOST : fit(mi, boxes[j]); });

  const W = B + 1, score = new Float64Array((M + 1) * W).fill(-Infinity), move = new Uint8Array((M + 1) * W);
  score[0] = 0;
  for (let i = 0; i <= M; i++) for (let j = 0; j <= B; j++) {
    if (!i && !j) continue;
    if (Math.abs(i - j) > band) continue;
    let best = -Infinity, mv = 0;
    const take = (v, m) => { if (v > best) { best = v; mv = m; } };
    if (i && j) take(score[(i - 1) * W + j - 1] + fit(i - 1, boxes[j - 1]), 1);
    if (i) take(score[(i - 1) * W + j] + LOST, 2);
    if (j) take(score[i * W + j - 1] + (boxes[j - 1].header ? -0.1 : LOST), 3);
    if (i && j > 1) {
      const a = boxes[j - 2], b = boxes[j - 1];
      if (a.page === b.page && a.system === b.system) take(score[(i - 1) * W + j - 2] + fit(i - 1, a, b) - 0.4, 4);
    }
    score[i * W + j] = best; move[i * W + j] = mv;
  }
  if (!(score[M * W + B] > now + 1.5)) return assignment;
  const out = new Array(M).fill(null), unread = [];
  const pick = ({ page, system, x0, x1 }) => ({ page, system, x0, x1 });
  for (let i = M, j = B; i || j;) {
    const mv = move[i * W + j];
    if (mv === 1) { out[--i] = pick(boxes[--j]); } else if (mv === 2) i--;
    else if (mv === 3) { j--; if (!boxes[j].header) unread.unshift({ ...pick(boxes[j]), before: i }); } else { j -= 2; i--; out[i] = { ...pick(boxes[j]), x1: boxes[j + 1].x1 }; }
  }
  const lost = out.filter((b) => !b).length;
  const log = [`${[
    tr('Zuordnung nach den gedruckten Köpfen ausgerichtet'),
    unread.length && tr`${unread.length} gedruckte Takte ohne gelesene Noten`,
    lost && tr`${lost} gelesene Takte ohne Kasten`,
  ].filter(Boolean).join('; ')}.`];
  return { boxes: out, pageMap: pageMapOf(out, pages.length), log, unread };
}

/**
 * Mehr Kästen als Takte in einem System: wähle die Taktstriche (je want−1 aus den inneren Grenzen),
 * deren Abstände am besten zu den erwarteten Taktbreiten passen. Erwartet wird die Breite aus der
 * Quelle (`<measure width>` von Audiveris/Notensatz), sonst die Taktlänge in Schlägen (gedämpft).
 * Durchgehende Striche und Doppelstriche sind wahrscheinlicher echte Taktstriche.
 * Kleine dynamische Programmierung: dp[j][k] = beste Kosten, die ersten j Kästen auf k Takte zu verteilen.
 * @param {Array<{x0:number,x1:number,endThrough?:boolean,endDouble?:boolean}>} bx
 * @param {Array<{widthTenths:number|null,lenBeats:number}>} measures
 */
export function chooseBoxes(bx, measures, spacing = 10) {
  const n = bx.length, want = measures.length;
  if (want === 0 || n <= want) return bx;
  const useWidth = measures.every((m) => Number.isFinite(m.widthTenths) && m.widthTenths > 0);
  const exp = measures.map((m) => (useWidth ? m.widthTenths : Math.pow(Math.max(0.25, m.lenBeats || 4), 0.7)));
  // Kopf (Schlüssel/Vorzeichen) steckt im ersten Kasten, aber nicht immer in der Quellbreite: etwas Spiel
  const expTotal = exp.reduce((a, b) => a + b, 0);
  const total = bx[n - 1].x1 - bx[0].x0;
  const anyThrough = bx.some((b) => b.endThrough);
  const cutCost = (j) => { // Grenze nach Kasten j−1 (rechter Strich von bx[j−1]) wird ein Taktstrich
    const b = bx[j - 1];
    if (b.endDouble) return -0.3;
    if (anyThrough && !b.endThrough) return 1.5;
    return 0;
  };
  const segCost = (i, j, k) => { // Kästen i..j−1 bilden Takt k
    const w = Math.max(spacing, bx[j - 1].x1 - bx[i].x0);
    const d = Math.log(w / total) - Math.log(exp[k] / expTotal);
    return d * d * 4;
  };
  const INF = Infinity;
  const dp = Array.from({ length: n + 1 }, () => new Array(want + 1).fill(INF));
  const from = Array.from({ length: n + 1 }, () => new Array(want + 1).fill(-1));
  dp[0][0] = 0;
  for (let k = 1; k <= want; k++) {
    for (let j = k; j <= n - (want - k); j++) {
      for (let i = k - 1; i < j; i++) {
        if (dp[i][k - 1] === INF) continue;
        const c = dp[i][k - 1] + segCost(i, j, k - 1) + (j < n ? cutCost(j) : 0);
        if (c < dp[j][k]) { dp[j][k] = c; from[j][k] = i; }
      }
    }
  }
  const out = [];
  for (let j = n, k = want; k > 0; k--) {
    const i = from[j][k];
    out.unshift({ ...bx[i], x1: bx[j - 1].x1, endThrough: bx[j - 1].endThrough, endDouble: bx[j - 1].endDouble, merged: j - i });
    j = i;
  }
  return out;
}

const isHollow = (n) => n.type === 'whole' || n.type === 'half' || n.type === 'breve';

/** Grobe Breite des Systemkopfs (Schlüssel, Vorzeichen, ggf. Taktart) in Linienabständen. */
function headerSpaces(m, showTime) {
  return 3.6 + Math.abs(m.keyFifths || 0) * 1.05 + (showTime ? 2.6 : 0) + 0.8;
}

/** Höhe einer Pause: laut Datei, sonst Zeilenmitte; bei zwei Stimmen rückt sie wie im Stich nach oben oder unten. */
function restY(m, n, staff, s) {
  const whole = n.measureRest || !n.type || n.type === 'whole'; // hängt eine Linie über der Mitte
  const mid = (staff.top + staff.bottom) / 2 - (whole ? s : 0);
  if (n.display) return pitchToY(staff, n.display.step, n.display.octave, n.clef || m.clefs[n.staff]);
  const voices = [...new Set(m.notes.filter((o) => o.staff === n.staff && !o.hidden).map((o) => o.voice))];
  if (voices.length < 2) return mid;
  return mid + (voices.indexOf(n.voice) === 0 ? -2 : 2) * s;
}

/**
 * Gedruckte Köpfe eines Takts aus den Zeichen der PDF, auch die hohlen; anders als im Bild kann hier weder ein
 * Vorzeichen noch ein Schlüssel für einen Kopf gelten. Der Finder gibt null zurück, wo es keine Zeichen gibt (Scan).
 * @returns {(box:{page:number, system:number, x0:number, x1:number}, graces:boolean|'only') => null|Array<{staff:number, k:number, x:number, y:number}>}
 *   graces = im Takt sind Vorschlagsnoten gelesen: dann gehören ihnen die kleinen Köpfe; 'only': nur diese
 */
function headFinder(pages, images, glyphs) {
  const sizes = (glyphs || []).flatMap((g) => g || []).filter((g) => g.type === 'head').map((g) => g.size);
  if (!sizes.length) return () => null;
  const size = median(sizes), sorted = pages.map(() => null);
  return (box, graces) => {
    const pi = box.page - 1, sys = pages[pi].systems[box.system], s = sys.spacing;
    sorted[pi] ||= bySystem(pages[pi], glyphs[pi] || []);
    const place = headPlace(images?.[pi], sys.staffIdx.map((k) => pages[pi].staves[k]));
    return sorted[pi][box.system].filter((g) => g.type === 'head' && (graces === 'only' ? g.size < 0.8 * size : !(graces && g.size < 0.8 * size)))
      .map((g) => ({ x: g.x + g.w / 2, y: g.y })).filter((h) => h.x > box.x0 - 0.3 * s && h.x < box.x1 - 0.3 * s).map((h) => ({ ...h, ...place(h.x, h.y) }));
  };
}

/**
 * Zeilen, in denen statt Noten ein Wiederholungszeichen steht. Was dort klingt, hat keinen Kopf im Druck; das Bild fände
 * sonst Köpfe im Zeichen selbst, im Schlüssel oder im Nachbartakt.
 * @returns {Map<number, Map<number, number>>} wie barRepeats
 */
function unprinted(pages, assignment, glyphs) {
  if (!glyphs?.some((g) => g?.some((o) => o.type === 'barrepeat'))) return new Map();
  const bars = assignment.boxes.flatMap((box, measureIndex) => (box ? [{ measureIndex, page: box.page, system: box.system, box, staves: pages[box.page - 1].systems[box.system].staffIdx.map((k) => pages[box.page - 1].staves[k]) }] : []));
  return barRepeats(bars, pages.map((p, i) => bySystem(p, glyphs[i] || [])));
}

/**
 * Noten platzieren und pixelweise prüfen.
 * @param {{measures:Array, staffCount:number}} xml
 * @param {Array} pages   analyzePage-Ergebnisse (Pixel)
 * @param {Array<{data,width,height}|null>} images  Graustufenbilder je Seite (für die Pixelprüfung; null = ohne)
 * @param {ReturnType<typeof assignMeasures>} assignment
 * @param {Array<Array>|null} [glyphs]  Notenzeichen der PDF je Seite (readPageGlyphs). Sind Köpfe dabei, gilt ihre genaue
 *   Lage; im Bild gesucht wird nur noch, was dort keinen Kopf hat.
 */
export function layoutNotes(xml, pages, images, assignment, glyphs = null) {
  const exactHeads = headFinder(pages, images, glyphs), repeats = unprinted(pages, assignment, glyphs);
  const placed = []; // je Takt: { measureIndex, page, box, staves:[...], notes:[...] }
  let prevTime = null;
  const print = images?.some(Boolean) ? readPrinted(images, pages) : null;
  const ledger = print?.ledger || 1;
  xml.measures.forEach((m, mi) => {
    const box = assignment.boxes[mi];
    const timeKey = m.timeSig.join('/');
    const timeChanged = timeKey !== prevTime;
    prevTime = timeKey;
    if (!box) { placed.push({ measureIndex: mi, page: null, notes: [], status: 'missing' }); return; }
    const pg = pages[box.page - 1];
    const sys = pg.systems[box.system];
    // Linienhöhen in der Taktmitte (für Anzeige und Ausschnitt); jede Note rechnet an ihrer eigenen Stelle
    const img = images?.[box.page - 1] || null;
    const staves = sys.staffIdx.map((k) => ({ ...staffAt(pg.staves[k], (box.x0 + box.x1) / 2), ledger }));
    const s = sys.spacing;
    // Kopf (Schlüssel/Tonart) nur, wenn der Kasten wirklich am Systemanfang beginnt – nicht nach einem ignorierten Kasten
    const firstInSystem = Math.abs(box.x0 - sys.x0) < 2 * s;
    const left = box.x0 + (firstInSystem ? headerSpaces(m, timeChanged || mi === 0) : 1.2) * s;
    const right = box.x1 - 1.0 * s;
    const len = m.lenBeats || m.nominalBeats || 4;
    // Hat ein gedrucktes System weniger Zeilen als die Partitur, sind es deren erste; was in den übrigen steht, ist hier nicht gedruckt
    const toStaff = staffMap(xml, m, staves.length) || (assignment.printed && staves.length < xml.staffCount ? (staff) => staff : null);
    const staffMismatch = !toStaff;
    // Spaltenmodell wie im Notenstich: alle Einsätze des Takts (über alle Zeilen) bilden Spalten,
    // eine Spalte ist umso breiter, je länger es bis zur nächsten dauert – aber nicht proportional
    // (Achtel bekommen mehr als die Hälfte einer Viertel). Exponent 0,6 ≈ übliche Stichpraxis.
    const cols = [...new Set(m.notes.filter((n) => !n.grace).map((n) => Math.round(n.onset * 960) / 960))].sort((a, b) => a - b);
    const colX = new Map();
    {
      const w = cols.map((c, i) => Math.pow(Math.max(0.0625, (i + 1 < cols.length ? cols[i + 1] : len) - c), 0.6));
      const total = w.reduce((a, b) => a + b, 0) || 1;
      let acc = 0;
      cols.forEach((c, i) => { colX.set(c, left + (acc / total) * Math.max(s, right - left)); acc += w[i]; });
      // Lage aus der Quelle, soweit bekannt; neue Noten ohne eigene Lage im Verhältnis dazwischen
      if (m.widthTenths) {
        const known = [];
        for (const c of cols) {
          const o = m.notes.find((n) => !n.grace && n.defaultX !== null && Math.round(n.onset * 960) / 960 === c);
          const x = o && box.x0 + (o.defaultX / m.widthTenths) * (box.x1 - box.x0);
          if (o && x > (known.at(-1)?.x ?? -Infinity)) known.push({ c, model: colX.get(c), x });
        }
        const ends = [{ model: left, x: Math.min(left, known[0]?.x ?? left) }, ...known, { model: right, x: Math.max(right, known.at(-1)?.x ?? right) }];
        if (known.length) for (const c of cols) {
          const own = known.find((k) => k.c === c);
          if (own) { colX.set(c, own.x); continue; }
          const v = colX.get(c), i = Math.max(1, ends.findIndex((e, k) => k > 0 && e.model >= v)), a = ends[i - 1], b = ends[i];
          colX.set(c, a.x + (b.model > a.model ? (v - a.model) / (b.model - a.model) : 0.5) * (b.x - a.x));
        }
      }
    }
    // Spalten an den gedruckten Köpfen ausrichten; was keinen Partner hat, dazwischen einmitteln
    let printed = null, exact = null;
    const anchored = new Set();
    const echo = (staff) => !!repeats.get(mi)?.has(staff) && !exact?.some((h) => h.staff === staff); // nur ein Wiederholungszeichen, kein Kopf
    if (!staffMismatch) exact = exactHeads(box, m.notes.some((n) => n.grace));
    if (!staffMismatch && (img || exact)) {
      const from = firstInSystem ? left - 1.2 * s : box.x0 + 0.5 * s;
      printed = img && sys.staffIdx.flatMap((k, staff) => print.pages[box.page - 1][k].filter((h) => h.x > from && h.x < box.x1 - 0.3 * s).map((h) => ({ ...h, staff })));
      const guess = cols.map((c) => colX.get(c) + 0.6 * s);
      const want = cols.map((c) => ({ onset: c, heads: m.notes.filter((n) => !n.grace && !n.rest && Math.round(n.onset * 960) / 960 === c)
        .filter((n) => staves[toStaff(n.staff)] && !echo(toStaff(n.staff))).map((n) => ({ staff: toStaff(n.staff), k: stepBelowTop(n, n.clef || m.clefs[n.staff]), hollow: !exact && isHollow(n) })) }));
      const { x } = alignColumns(want, exact || printed, guess, s);
      cols.forEach((c, i) => {
        if (x[i] !== null) { colX.set(c, x[i] - 0.6 * s); anchored.add(c); return; }
        let a = i - 1, b = i + 1;
        while (a >= 0 && x[a] === null) a--;
        while (b < cols.length && x[b] === null) b++;
        const ga = a >= 0 ? guess[a] : left, gb = b < cols.length ? guess[b] : right, xa = a >= 0 ? x[a] : left, xb = b < cols.length ? x[b] : right;
        const t = gb - ga > 1 ? (guess[i] - ga) / (gb - ga) : 0.5;
        colX.set(c, xa + Math.min(1, Math.max(0, t)) * (xb - xa) - 0.6 * s);
      });
    }
    // Note waagerecht verschieben; auf schiefen Scans ändert sich dabei auch ihre Höhe
    const moveTo = (o, x) => { o.y += staffDrift(staves[o.staff], o.x, x); o.x = x; };
    const notes = [];
    const graces = [];
    // 1. Soll-Lage jeder Note (Vorschlagsnoten danach, relativ zu ihrer Hauptnote)
    for (const n of m.notes) {
      if (n.grace) { graces.push(n); continue; }
      const stIdx = staffMismatch ? Math.min(staves.length - 1, n.staff) : toStaff(n.staff);
      const st = staves[stIdx];
      if (!st) continue;
      let x;
      const onPrint = anchored.has(Math.round(n.onset * 960) / 960);
      const byHand = !!n.placed && !!m.widthTenths; // im Editor verschoben (places.js): gilt vor allem, was sich ausrechnen lässt
      const fromSource = byHand || (!onPrint && n.defaultX !== null && m.widthTenths);
      if (fromSource) x = box.x0 + (n.defaultX / m.widthTenths) * (box.x1 - box.x0) + 0.6 * s;
      else if (n.measureRest) x = (box.x0 + box.x1) / 2;
      else x = (colX.get(Math.round(n.onset * 960) / 960) ?? left + (n.onset / len) * Math.max(s, right - left)) + 0.6 * s;
      const out = { id: n.id, staff: stIdx, x, rest: n.rest, note: n, fromSource, onPrint: onPrint || byHand };
      const here = staffAt(st, x);
      if (n.rest) { out.y = restY(m, n, here, s); out.check = 'rest'; notes.push(out); continue; }
      out.y = pitchToY(here, n.step, n.octave, n.clef || m.clefs[n.staff]);
      out.outside = out.y < here.top - 0.75 * s || out.y > here.bottom + 0.75 * s; // braucht Hilfslinien
      if (byHand) { out.byHand = true; out.check = 'ok'; } else if (echo(stIdx)) out.check = 'repeat';
      notes.push(out);
    }
    // 2. Pixelprüfung, je Notenzeile in Einsatzreihenfolge: das Suchfenster einer Anschlagsgruppe
    //    reicht nicht bis zur Nachbargruppe und beginnt hinter dem zuletzt gefundenen Kopf –
    //    so wird ein gedruckter Kopf nicht zweimal „gefunden“.
    if (img || exact) {
      const byStaff = new Map();
      for (const o of notes) if (!o.rest && !o.byHand && o.check !== 'repeat') { if (!byStaff.has(o.staff)) byStaff.set(o.staff, []); byStaff.get(o.staff).push(o); }
      for (const [stIdx, list] of byStaff) {
        const st = staves[stIdx], taken = new Set();
        const groups = [];
        for (const o of list.sort((a, b) => a.note.onset - b.note.onset)) {
          const g = groups[groups.length - 1];
          if (g && Math.abs(g.onset - o.note.onset) < 1e-6) g.items.push(o); else groups.push({ onset: o.note.onset, x: o.x, items: [o] });
        }
        let prevSnap = -Infinity;
        groups.forEach((g, gi) => {
          const base = g.items[0].onPrint ? 1.3 * s : g.items[0].fromSource ? 1.6 * s : Math.max(2 * s, 0.22 * (box.x1 - box.x0));
          const gapPrev = gi > 0 ? g.x - groups[gi - 1].x : Infinity;
          const gapNext = gi + 1 < groups.length ? groups[gi + 1].x - g.x : Infinity;
          let lo = g.x - Math.min(base, Math.max(s, 0.5 * gapPrev));
          const hi = g.x + Math.min(base, Math.max(s, 0.5 * gapNext));
          lo = Math.max(lo, Math.min(prevSnap + 0.9 * s, hi - s));
          let snap = null, snapScore = 0;
          for (const o of g.items) {
            const n = o.note;
            // Köpfe einer Sekunde und zweier Stimmen stehen versetzt neben der Spalte
            const own = o.onPrint && exact ? exact.filter((h) => h.staff === stIdx && Math.abs(h.y - o.y) < 0.3 * s && Math.abs(h.x - g.x) < 1.5 * s).sort((a, b) => taken.has(a) - taken.has(b) || Math.abs(a.x - g.x) - Math.abs(b.x - g.x))[0] : null;
            if (own) {
              taken.add(own); // zwei Stimmen auf demselben Ton: jede bekommt ihren Kopf, wenn zwei gedruckt sind
              o.check = 'ok'; o.evidence = 1; o.x = own.x; o.y = own.y;
              if (snapScore < 1) { snap = own.x; snapScore = 1; }
              continue;
            }
            if (!img) continue;
            const hollow = isHollow(n);
            const cx = (lo + hi) / 2;
            let here = noteheadEvidence(img, st, cx, o.y + staffDrift(st, o.x, cx), (hi - lo) / 2, { hollow });
            const yHere = o.y + staffDrift(st, o.x, here.x);
            const half = (s / 2) * (o.outside ? ledger : 1);
            const up = noteheadEvidence(img, st, here.x, yHere - half, s * 0.6);
            const down = noteheadEvidence(img, st, here.x, yHere + half, s * 0.6);
            const okThr = hollow ? 0.22 : 0.38;
            o.evidence = Math.round(here.score * 100) / 100;
            const alt = up.score > down.score ? { ...up, dir: -1 } : { ...down, dir: 1 };
            // Noch einmal genau messen: Das Suchfenster kann mitten im Kopf enden, und Köpfe an mehreren
            // Hilfslinien sitzen oft etwas neben der gerechneten Höhe
            const slack = o.outside ? [0, -0.13, 0.13, -0.25, 0.25] : [0];
            for (const dy of slack) {
              const again = noteheadEvidence(img, st, alt.x, o.y + staffDrift(st, o.x, alt.x) + dy * s, s * 0.4, { hollow });
              if (again.score > here.score) here = again;
            }
            // Kopf ist da, sitzt aber deutlich besser eine Stufe daneben (z. B. fis'' statt g'')
            // (nur bei gefüllten Köpfen: bei hohlen liegt zwischen zwei Akkordköpfen oft mehr Tinte als im Kopf selbst)
            const shifted = !hollow && alt.score >= okThr + 0.1 && alt.score > here.score + 0.2;
            if (shifted) {
              const p = yToPitch(staffAt(st, here.x), yHere + alt.dir * half, n.clef || m.clefs[n.staff]);
              o.check = 'offstep';
              o.suggest = `${p.step}${p.octave}`;
              moveTo(o, here.x);
            } else if (here.score >= okThr) {
              o.check = 'ok'; moveTo(o, here.x);
              if (here.score > snapScore) { snap = here.x; snapScore = here.score; }
            } else if (!hollow && alt.score >= okThr + 0.1 && alt.score > here.score * 1.8) {
              const p = yToPitch(staffAt(st, here.x), yHere + alt.dir * half, n.clef || m.clefs[n.staff]);
              o.check = 'offstep';
              o.suggest = `${p.step}${p.octave}`;
              moveTo(o, here.x);
            } else {
              // praktisch keine Schwärzung → hier steht kein Kopf (falsche Tonhöhe, Oktave oder Stelle)
              o.check = here.score < okThr * 0.5 ? 'nohead' : 'weak';
            }
          }
          if (snap !== null) {
            prevSnap = snap;
            for (const o of g.items) if (o.check !== 'ok') moveTo(o, snap); // Geisterkopf in die Spalte des Akkords
          }
        });
      }
    }
    // 3. Vorschlagsnoten: kleine Köpfe links vor ihrer Hauptnote (gleiche Zeile, gleicher Einsatz).
    //    Die Pixelprüfung ist hier nur ein Hinweis: gefunden → ok, sonst „unsicher“, nie ein Fehlerbefund –
    //    kleine Köpfe schwärzen das Prüffenster für normale Köpfe zu wenig für ein sicheres „fehlt“.
    if (graces.length) {
      const small = staffMismatch ? null : exactHeads(box, 'only'), taken = new Set();
      const seqs = new Map(); // Hauptnote → Vorschläge in Reihenfolge
      for (const g of graces) {
        const stIdx = staffMismatch ? Math.min(staves.length - 1, g.staff) : toStaff(g.staff);
        const main = notes.filter((o) => !o.rest && o.staff === stIdx && Math.abs(o.note.onset - g.onset) < 1e-6)
          .sort((a, b) => (a.note.voice === g.voice ? 0 : 1) - (b.note.voice === g.voice ? 0 : 1))[0];
        const key = main ? main.id : `${stIdx}@${g.onset}`;
        if (!seqs.has(key)) seqs.set(key, { main, stIdx, list: [] });
        seqs.get(key).list.push(g);
      }
      for (const { main, stIdx, list } of seqs.values()) {
        const st = staves[stIdx];
        if (!st) continue;
        // ohne Hauptnote (z. B. Vorschlag am Taktende): an die Stelle des Einsatzes
        const anchor = main ? main.x : (colX.get(Math.round(list[0].onset * 960) / 960) ?? right) + 0.6 * s;
        list.forEach((g, k) => {
          const fromSource = g.defaultX !== null && m.widthTenths;
          const x = fromSource ? box.x0 + (g.defaultX / m.widthTenths) * (box.x1 - box.x0) + 0.4 * s : anchor - (list.length - k) * 1.3 * s;
          const out = { id: g.id, staff: stIdx, x, rest: g.rest, note: g, grace: true, fromSource };
          if (g.rest) return;
          out.y = pitchToY(staffAt(st, x), g.step, g.octave, g.clef || m.clefs[g.staff]);
          const own = !(g.placed && fromSource) && small?.filter((h) => !taken.has(h) && h.staff === stIdx && Math.abs(h.y - out.y) < 0.3 * s && Math.abs(h.x - x) < 4 * s && !(main && h.x > main.x)).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
          if (g.placed && fromSource) out.check = 'ok';
          else if (echo(stIdx)) out.check = 'repeat';
          else if (own) { taken.add(own); out.check = 'ok'; out.evidence = 1; out.x = own.x; out.y = own.y; }
          else if (img) {
            // Suchfenster endet vor dem Kopf der Hauptnote, sonst „findet“ man deren Kopf
            const lo = x - 0.7 * s, hi = main ? Math.min(x + 0.7 * s, main.x - 1.25 * s) : x + 0.7 * s;
            const here = hi > lo ? noteheadEvidence(img, st, (lo + hi) / 2, out.y + staffDrift(st, x, (lo + hi) / 2), (hi - lo) / 2) : { score: 0, x };
            out.evidence = Math.round(here.score * 100) / 100;
            if (here.score >= 0.25) { out.check = 'ok'; moveTo(out, here.x); } else out.check = 'weak';
          }
          notes.push(out);
        });
      }
    }
    // Akkordnachbarn: eine Stufe daneben ist oft der Nachbarton im Akkord, nicht ein Fehler
    for (const a of notes) {
      if (a.check !== 'offstep') continue;
      const neighbour = notes.find((b) => b !== a && !b.rest && !b.grace && b.staff === a.staff && Math.abs(b.x - a.x) < s * 1.5 && Math.abs(Math.abs(b.y - a.y) - s / 2) < s * 0.2);
      if (neighbour) a.check = 'weak';
    }
    // Nur ein Kopf von mehreren im Akkord fehlt und der Rest passt: oft verdeckt, daher abschwächen
    for (const a of notes) {
      if (a.check !== 'nohead' || !a.note.chord) continue;
      const mates = notes.filter((b) => b !== a && b.staff === a.staff && Math.abs(b.x - a.x) < s * 1.5 && b.check === 'ok');
      if (mates.length >= 2 && a.evidence > 0.1) a.check = 'weak';
    }
    const bad = notes.filter((n) => n.check === 'offstep' || n.check === 'nohead').length;
    // Vorschläge zählen für den Taktstatus nicht mit (siehe oben)
    const weak = notes.filter((n) => n.check === 'weak' && !n.grace).length;
    const pitched = notes.filter((n) => !n.rest && !n.grace).length;
    const status = staffMismatch ? 'staves' : bad ? 'suspect' : pitched && weak / pitched > 0.4 ? 'weak' : 'ok';
    placed.push({
      measureIndex: mi, number: m.number, page: box.page, system: box.system,
      box: { x0: box.x0, x1: box.x1, top: staves[0].top - 2 * s, bottom: staves[staves.length - 1].bottom + 2 * s },
      staves: staves.map((st) => ({ top: st.top, bottom: st.bottom, lines: st.lines, spacing: st.spacing, ledger: st.ledger })),
      notes, status, counts: { pitched, weak, bad }, printed,
    });
  });
  return placed;
}

/** Pixelkoordinaten → Seitenanteile (für Anzeige bei beliebigem Zoom und Speicherung). */
export function toPageFractions(placed, pages) {
  return placed.map((pm) => {
    if (!pm.page) return pm;
    const { width: W, height: H } = pages[pm.page - 1];
    return {
      ...pm,
      box: { x0: pm.box.x0 / W, x1: pm.box.x1 / W, top: pm.box.top / H, bottom: pm.box.bottom / H },
      staves: pm.staves.map((s) => ({ top: s.top / H, bottom: s.bottom / H, lines: s.lines.map((y) => y / H), spacing: s.spacing / H, ledger: s.ledger })),
      notes: pm.notes.map((n) => ({ ...n, x: n.x / W, y: n.y / H })),
      spacing: pm.staves[0] ? pm.staves[0].spacing / H : 0.005,
    };
  });
}
