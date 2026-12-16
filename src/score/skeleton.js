/**
 * Leggio – Taktgerüst: die Eckdaten eines Stücks, die vor den einzelnen Noten stimmen müssen.
 *
 * Idee aus dem Prüfprozess der MirrorMind Public Shelf („physical score lock“): Zuerst wird aus dem
 * Druck festgehalten, wie viele Takte es gibt, welche Taktart und Tonart gilt, wo Wiederholungen,
 * Volten und Sprünge stehen und welche Takte auf welchem System liegen. Erst danach lohnt sich der
 * Vergleich Note für Note. Für Leggio ist das doppelt wichtig: Der Blattwender folgt der
 * Spielreihenfolge. Fehlt ein Wiederholungszeichen, blättert er an der falschen Stelle.
 *
 * `buildSkeleton` fasst das aus dem Score-Modell (parseMusicXML), der Notenliste (extractNotes) und
 * – falls vorhanden – der Seitenzuordnung (assignMeasures) zusammen. `signature` ändert sich genau
 * dann, wenn sich eine dieser Eckdaten ändert; damit verfällt eine Bestätigung von Hand.
 * Läuft ohne DOM.
 */

const MAJOR = ['Ces', 'Ges', 'Des', 'As', 'Es', 'B', 'F', 'C', 'G', 'D', 'A', 'E', 'H', 'Fis', 'Cis'];
const MINOR = ['as', 'es', 'b', 'f', 'c', 'g', 'd', 'a', 'e', 'h', 'fis', 'cis', 'gis', 'dis', 'ais'];

/** Tonart aus Vorzeichenzahl, z. B. 3 → "3♯ (A-Dur / fis-Moll)". */
export function keyLabel(fifths) {
  const f = Math.max(-7, Math.min(7, Math.round(fifths || 0)));
  const acc = f === 0 ? 'ohne Vorzeichen' : f > 0 ? `${f}♯` : `${-f}♭`;
  return `${acc} (${MAJOR[f + 7]}-Dur / ${MINOR[f + 7]}-Moll)`;
}

/** Folge von Taktnummern als Bereiche: ["1","2","3","1","2","4"] → "1–3, 1–2, 4". */
export function compressRanges(numbers) {
  const out = [];
  let start = null, prev = null;
  const isNext = (a, b) => /^\d+$/.test(a) && /^\d+$/.test(b) && Number(b) === Number(a) + 1;
  for (const n of numbers) {
    if (start !== null && isNext(prev, n)) { prev = n; continue; }
    if (start !== null) out.push(start === prev ? start : `${start}–${prev}`);
    start = n; prev = n;
  }
  if (start !== null) out.push(start === prev ? start : `${start}–${prev}`);
  return out.join(', ');
}

/**
 * @param {object} score       Ergebnis von parseMusicXML
 * @param {object} [extracted] Ergebnis von extractNotes (für Tonarten und Systemumbrüche)
 * @param {object} [assignment] Ergebnis von assignMeasures (Takt → Seite/System im PDF)
 * @param {{rhythm?: ReturnType<import('./rhythmcheck.js').checkRhythm>}} [opts]
 */
export function buildSkeleton(score, extracted = null, assignment = null, opts = {}) {
  const ms = score.measures;
  const num = (i) => (ms[i] ? String(ms[i].number) : String(i + 1));
  const facts = [];

  // Taktarten und Tonarten (nur Wechsel)
  const timeSigs = [];
  ms.forEach((m, i) => {
    const label = `${m.timeSig[0]}/${m.timeSig[1]}`;
    if (!timeSigs.length || timeSigs[timeSigs.length - 1].label !== label) timeSigs.push({ measureIndex: i, number: num(i), label });
  });
  const keys = [];
  if (extracted) {
    extracted.measures.forEach((m, i) => {
      if (!keys.length || keys[keys.length - 1].fifths !== m.keyFifths) keys.push({ measureIndex: i, number: num(i), fifths: m.keyFifths, label: keyLabel(m.keyFifths) });
    });
  }

  // Auftakt: erster Takt kürzer als die Taktart
  const nominal0 = ms.length ? (ms[0].timeSig[0] * 4) / ms[0].timeSig[1] : 0;
  const rhythm0 = opts.rhythm?.measures?.[0];
  const pickup = !!ms.length && ((rhythm0 && rhythm0.status === 'pickup') || (!rhythm0 && ms[0].beats < nominal0 - 1e-6));

  // Wiederholungen, Volten, Sprünge
  const marks = [];
  ms.forEach((m, i) => {
    const n = num(i);
    if (m.repeat?.forward) marks.push({ measureIndex: i, number: n, kind: 'repeat-start', text: `‖: ab Takt ${n}` });
    if (m.ending && (i === 0 || ms[i - 1].endingGroup !== m.endingGroup || String(ms[i - 1].ending) !== String(m.ending))) {
      marks.push({ measureIndex: i, number: n, kind: 'ending', text: `${m.ending.join('./')}. Volte ab Takt ${n}` });
    }
    if (m.repeat?.backward) marks.push({ measureIndex: i, number: n, kind: 'repeat-end', text: `:‖ am Ende von Takt ${n}${m.repeat.times > 2 ? ` (${m.repeat.times}×)` : ''}` });
    const j = m.jump || {};
    if (j.segno) marks.push({ measureIndex: i, number: n, kind: 'segno', text: `Segno in Takt ${n}` });
    if (j.coda) marks.push({ measureIndex: i, number: n, kind: 'coda', text: `Coda ab Takt ${n}` });
    if (j.tocoda) marks.push({ measureIndex: i, number: n, kind: 'tocoda', text: `„zur Coda“ in Takt ${n}` });
    if (j.fine) marks.push({ measureIndex: i, number: n, kind: 'fine', text: `Fine in Takt ${n}` });
    if (j.dacapo) marks.push({ measureIndex: i, number: n, kind: 'dacapo', text: `D.C. am Ende von Takt ${n}` });
    if (j.dalsegno) marks.push({ measureIndex: i, number: n, kind: 'dalsegno', text: `D.S. am Ende von Takt ${n}` });
  });

  const orderNumbers = score.performanceMeasures.map((p) => num(p.measureIndex));
  const order = { performed: orderNumbers.length, text: compressRanges(orderNumbers) };

  // Systeme im PDF (falls zugeordnet), sonst Umbrüche der MusicXML
  let systems = null;
  if (assignment && assignment.boxes) {
    systems = [];
    assignment.boxes.forEach((b, i) => {
      if (!b) return;
      const last = systems[systems.length - 1];
      if (last && last.page === b.page && last.system === b.system) { last.to = num(i); last.count++; last.lastIndex = i; }
      else systems.push({ page: b.page, system: b.system, from: num(i), to: num(i), count: 1, firstIndex: i, lastIndex: i });
    });
  } else if (extracted && extracted.measures.some((m, i) => i > 0 && m.newSystem)) {
    systems = [];
    let page = 1, sys = 0;
    extracted.measures.forEach((m, i) => {
      if (i > 0 && m.newPage) { page++; sys = 0; } else if (i > 0 && m.newSystem) sys++;
      const last = systems[systems.length - 1];
      if (last && last.page === page && last.system === sys) { last.to = num(i); last.count++; last.lastIndex = i; }
      else systems.push({ page, system: sys, from: num(i), to: num(i), count: 1, firstIndex: i, lastIndex: i });
    });
  }
  const unplaced = assignment?.boxes ? assignment.boxes.filter((b) => !b).length : 0;

  facts.push(`${ms.length} Takte${pickup ? ' mit Auftakt' : ''}`);
  facts.push(`Taktart ${timeSigs.map((t, k) => (k ? `${t.label} ab T. ${t.number}` : t.label)).join(', ')}`);
  if (keys.length) facts.push(`Tonart ${keys.map((t, k) => (k ? `${t.label} ab T. ${t.number}` : t.label)).join(', ')}`);
  facts.push(marks.length ? `${marks.length} Wiederholungs-/Sprungzeichen` : 'keine Wiederholungen oder Sprünge');
  facts.push(`gespielt ${order.performed} Takte`);

  const signature = JSON.stringify({
    n: ms.length, pickup,
    t: timeSigs.map((t) => [t.measureIndex, t.label]),
    k: keys.map((t) => [t.measureIndex, t.fifths]),
    r: marks.map((m) => [m.measureIndex, m.kind]),
    s: systems ? systems.map((s) => [s.page, s.system, s.count]) : null,
  });

  return { measures: ms.length, pickup, timeSigs, keys, marks, order, systems, unplaced, facts, signature };
}
