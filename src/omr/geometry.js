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

  if (hasBreaks && xmlSystems.length === systems.length) {
    log.push('Systemumbrüche aus der MusicXML passen zur Seite: systemweiser Abgleich.');
    systems.forEach((s, k) => {
      let bx = s.boxes;
      const want = xmlSystems[k].length;
      if (bx.length === want + 1 && isHeader(s)) bx = bx.slice(1);
      if (bx.length > want) {
        const before = bx.length;
        bx = chooseBoxes(bx, xmlSystems[k].map((mi) => xml.measures[mi]), s.sys.spacing);
        log.push(`Seite ${s.page}, System ${s.system + 1}: ${before} Kästen für ${want} Takte – überzählige Striche (vermutlich Hälse) nach Taktbreiten übergangen.`);
      } else if (bx.length !== want) log.push(`Seite ${s.page}, System ${s.system + 1}: ${bx.length} Kästen für ${want} Takte.`);
      xmlSystems[k].forEach((mi, j) => { const b = bx[j]; if (b) boxes[mi] = { page: s.page, system: s.system, x0: b.x0, x1: b.x1 }; });
    });
  } else {
    let excess = all.length - M;
    const dropped = new Set();
    if (excess > 0) {
      const cands = systems.filter(isHeader).sort((a, b) => (a.boxes[0].x1 - a.boxes[0].x0) - (b.boxes[0].x1 - b.boxes[0].x0));
      for (const s of cands) { if (excess <= 0) break; dropped.add(s.boxes[0]); excess--; }
      if (dropped.size) log.push(`${dropped.size} Kopfbereich(e) vor Wiederholungszeichen übersprungen.`);
    }
    let mi = 0;
    for (const s of systems) for (const b of s.boxes) {
      if (dropped.has(b)) continue;
      if (mi < M) boxes[mi++] = { page: s.page, system: s.system, x0: b.x0, x1: b.x1 };
    }
    if (all.length - dropped.size !== M) log.push(`Takte gefunden: ${all.length - dropped.size}, in der Partitur: ${M}. Zuordnung kann ab der ersten Abweichung verrutschen.`);
  }

  // Seitenzuordnung für das Blättern
  // Seiten ohne Takte (Titelblatt, Vorwort) erben den Anfang der folgenden Seite (der Blätterer
  // wählt bei Gleichstand die spätere Seite); leere Seiten am Ende bekommen M (nie angesteuert).
  const firsts = [];
  for (let p = 1; p <= pages.length; p++) firsts.push(boxes.findIndex((b) => b && b.page === p));
  const pageMap = [];
  let next = M;
  for (let p = pages.length; p >= 1; p--) {
    if (firsts[p - 1] >= 0) next = firsts[p - 1];
    pageMap.unshift({ page: p, firstMeasureIndex: next });
  }
  return { boxes, pageMap, log };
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

/** Grobe Breite des Systemkopfs (Schlüssel, Vorzeichen, ggf. Taktart) in Linienabständen. */
function headerSpaces(m, showTime) {
  return 3.6 + Math.abs(m.keyFifths || 0) * 1.05 + (showTime ? 2.6 : 0) + 0.8;
}

/**
 * Noten platzieren und pixelweise prüfen.
 * @param {{measures:Array, staffCount:number}} xml
 * @param {Array} pages   analyzePage-Ergebnisse (Pixel)
 * @param {Array<{data,width,height}|null>} images  Graustufenbilder je Seite (für die Pixelprüfung; null = ohne)
 * @param {ReturnType<typeof assignMeasures>} assignment
 */
export function layoutNotes(xml, pages, images, assignment) {
  const placed = []; // je Takt: { measureIndex, page, box, staves:[...], notes:[...] }
  let prevTime = null;
  xml.measures.forEach((m, mi) => {
    const box = assignment.boxes[mi];
    const timeKey = m.timeSig.join('/');
    const timeChanged = timeKey !== prevTime;
    prevTime = timeKey;
    if (!box) { placed.push({ measureIndex: mi, page: null, notes: [], status: 'missing' }); return; }
    const pg = pages[box.page - 1];
    const sys = pg.systems[box.system];
    // Linienhöhen in der Taktmitte (für Anzeige und Ausschnitt); jede Note rechnet an ihrer eigenen Stelle
    const staves = sys.staffIdx.map((k) => staffAt(pg.staves[k], (box.x0 + box.x1) / 2));
    const img = images?.[box.page - 1] || null;
    const s = sys.spacing;
    // Kopf (Schlüssel/Tonart) nur, wenn der Kasten wirklich am Systemanfang beginnt – nicht nach einem ignorierten Kasten
    const firstInSystem = Math.abs(box.x0 - sys.x0) < 2 * s;
    const left = box.x0 + (firstInSystem ? headerSpaces(m, timeChanged || mi === 0) : 1.2) * s;
    const right = box.x1 - 1.0 * s;
    const len = m.lenBeats || m.nominalBeats || 4;
    const staffMismatch = staves.length !== xml.staffCount;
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
    }
    // Note waagerecht verschieben; auf schiefen Scans ändert sich dabei auch ihre Höhe
    const moveTo = (o, x) => { o.y += staffDrift(staves[o.staff], o.x, x); o.x = x; };
    const notes = [];
    const graces = [];
    // 1. Soll-Lage jeder Note (Vorschlagsnoten danach, relativ zu ihrer Hauptnote)
    for (const n of m.notes) {
      if (n.grace) { graces.push(n); continue; }
      const stIdx = staffMismatch ? Math.min(staves.length - 1, n.staff) : n.staff;
      const st = staves[stIdx];
      if (!st) continue;
      let x;
      const fromSource = n.defaultX !== null && m.widthTenths;
      if (fromSource) x = box.x0 + (n.defaultX / m.widthTenths) * (box.x1 - box.x0) + 0.6 * s;
      else if (n.measureRest) x = (box.x0 + box.x1) / 2;
      else x = (colX.get(Math.round(n.onset * 960) / 960) ?? left + (n.onset / len) * Math.max(s, right - left)) + 0.6 * s;
      const out = { id: n.id, staff: stIdx, x, rest: n.rest, note: n, fromSource };
      const here = staffAt(st, x);
      if (n.rest) { out.y = (here.top + here.bottom) / 2; out.check = 'rest'; notes.push(out); continue; }
      out.y = pitchToY(here, n.step, n.octave, n.clef || m.clefs[n.staff]);
      notes.push(out);
    }
    // 2. Pixelprüfung, je Notenzeile in Einsatzreihenfolge: das Suchfenster einer Anschlagsgruppe
    //    reicht nicht bis zur Nachbargruppe und beginnt hinter dem zuletzt gefundenen Kopf –
    //    so wird ein gedruckter Kopf nicht zweimal „gefunden“.
    if (img) {
      const byStaff = new Map();
      for (const o of notes) if (!o.rest) { if (!byStaff.has(o.staff)) byStaff.set(o.staff, []); byStaff.get(o.staff).push(o); }
      for (const [stIdx, list] of byStaff) {
        const st = staves[stIdx];
        const groups = [];
        for (const o of list.sort((a, b) => a.note.onset - b.note.onset)) {
          const g = groups[groups.length - 1];
          if (g && Math.abs(g.onset - o.note.onset) < 1e-6) g.items.push(o); else groups.push({ onset: o.note.onset, x: o.x, items: [o] });
        }
        let prevSnap = -Infinity;
        groups.forEach((g, gi) => {
          const base = g.items[0].fromSource ? 1.6 * s : Math.max(2 * s, 0.22 * (box.x1 - box.x0));
          const gapPrev = gi > 0 ? g.x - groups[gi - 1].x : Infinity;
          const gapNext = gi + 1 < groups.length ? groups[gi + 1].x - g.x : Infinity;
          let lo = g.x - Math.min(base, Math.max(s, 0.5 * gapPrev));
          const hi = g.x + Math.min(base, Math.max(s, 0.5 * gapNext));
          lo = Math.max(lo, Math.min(prevSnap + 0.9 * s, hi - s));
          let snap = null, snapScore = 0;
          for (const o of g.items) {
            const n = o.note;
            const hollow = n.type === 'whole' || n.type === 'half' || n.type === 'breve';
            const cx = (lo + hi) / 2;
            const here = noteheadEvidence(img, st, cx, o.y + staffDrift(st, o.x, cx), (hi - lo) / 2, { hollow });
            const yHere = o.y + staffDrift(st, o.x, here.x);
            const up = noteheadEvidence(img, st, here.x, yHere - s / 2, s * 0.6);
            const down = noteheadEvidence(img, st, here.x, yHere + s / 2, s * 0.6);
            const okThr = hollow ? 0.22 : 0.38;
            o.evidence = Math.round(here.score * 100) / 100;
            const alt = up.score > down.score ? { ...up, dir: -1 } : { ...down, dir: 1 };
            // Kopf ist da, sitzt aber deutlich besser eine Stufe daneben (z. B. fis'' statt g'')
            // (nur bei gefüllten Köpfen: bei hohlen liegt zwischen zwei Akkordköpfen oft mehr Tinte als im Kopf selbst)
            const shifted = !hollow && alt.score >= okThr + 0.1 && alt.score > here.score + 0.2;
            if (shifted) {
              const p = yToPitch(staffAt(st, here.x), yHere + alt.dir * s / 2, n.clef || m.clefs[n.staff]);
              o.check = 'offstep';
              o.suggest = `${p.step}${p.octave}`;
              moveTo(o, here.x);
            } else if (here.score >= okThr) {
              o.check = 'ok'; moveTo(o, here.x);
              if (here.score > snapScore) { snap = here.x; snapScore = here.score; }
            } else if (!hollow && alt.score >= okThr + 0.1 && alt.score > here.score * 1.8) {
              const p = yToPitch(staffAt(st, here.x), yHere + alt.dir * s / 2, n.clef || m.clefs[n.staff]);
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
      const seqs = new Map(); // Hauptnote → Vorschläge in Reihenfolge
      for (const g of graces) {
        const stIdx = staffMismatch ? Math.min(staves.length - 1, g.staff) : g.staff;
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
          if (img) {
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
      staves: staves.map((st) => ({ top: st.top, bottom: st.bottom, lines: st.lines, spacing: st.spacing })),
      notes, status, counts: { pitched, weak, bad },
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
      staves: pm.staves.map((s) => ({ top: s.top / H, bottom: s.bottom / H, lines: s.lines.map((y) => y / H), spacing: s.spacing / H })),
      notes: pm.notes.map((n) => ({ ...n, x: n.x / W, y: n.y / H })),
      spacing: pm.staves[0] ? pm.staves[0].spacing / H : 0.005,
    };
  });
}
