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

import { lang, tr } from '../i18n.js';

const KEYS = {
  de: { major: ['Ces', 'Ges', 'Des', 'As', 'Es', 'B', 'F', 'C', 'G', 'D', 'A', 'E', 'H', 'Fis', 'Cis'], minor: ['as', 'es', 'b', 'f', 'c', 'g', 'd', 'a', 'e', 'h', 'fis', 'cis', 'gis', 'dis', 'ais'] },
  en: { major: ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'], minor: ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'] },
};

/** Tonart aus Vorzeichenzahl, z. B. 3 → "3♯ (A-Dur / fis-Moll)". */
export function keyLabel(fifths) {
  const f = Math.max(-7, Math.min(7, Math.round(fifths || 0)));
  const acc = f === 0 ? tr('ohne Vorzeichen') : f > 0 ? `${f}♯` : `${-f}♭`;
  const { major, minor } = KEYS[lang()];
  return tr`${acc} (${major[f + 7]}-Dur / ${minor[f + 7]}-Moll)`;
}

/** Taktarten oder Tonarten mit ihren Wechseln: „4/4, 3/4 ab T. 17“. */
export const changesText = (list) => list.map((t, k) => (k ? tr`${t.label} ab T. ${t.number}` : t.label)).join(', ');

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
 * Spielreihenfolge als Abschnitte, die am Stück gespielt werden.
 * @param {object} score  Ergebnis von parseMusicXML
 * @returns {Array<{from:number, to:number, a:string, b:string, toEnd:boolean, how:'first'|'again'|'on'|'dacapo'|'dalsegno'|'coda', ending:number[]|null}>}
 *   from/to: Takt-Indizes, a/b: ihre Nummern; how: wie es zu diesem Abschnitt kommt; ending: Klammer, mit der er beginnt
 */
export function playRuns(score) {
  const ms = score.measures, out = [];
  const num = (i) => String(ms[i]?.number ?? i + 1);
  let prev = null;
  for (const p of score.performanceMeasures) {
    const i = p.measureIndex, last = out[out.length - 1];
    const jumped = p.after && !prev?.after;
    if (last && i === last.to + 1 && !jumped) last.to = i;
    else {
      const how = !last ? 'first' : jumped ? p.after : i <= last.to ? 'again' : (p.after && !ms[i].ending) || (ms[last.to].jump?.tocoda && ms[i].jump?.coda) ? 'coda' : 'on';
      out.push({ from: i, to: i, how, ending: how === 'on' ? ms[i].ending : null });
    }
    prev = p;
  }
  return out.map((r) => ({ ...r, a: num(r.from), b: num(r.to), toEnd: r.to === ms.length - 1 }));
}

/** Ein Abschnitt in Worten: „noch einmal Takt 5 bis zum Schluss“. */
export function runText(r) {
  const bars = r.from === r.to ? tr`Takt ${r.a}` : r.toEnd && r.how !== 'first' ? tr`Takt ${r.a} bis zum Schluss` : tr`Takt ${r.a} bis ${r.b}`;
  switch (r.how) {
    case 'again': return tr`noch einmal ${bars}`;
    case 'dacapo': return tr`D.C., von vorn: ${bars}`;
    case 'dalsegno': return tr`D.S., ab dem Segno: ${bars}`;
    case 'coda': return tr`Coda: ${bars}`;
    case 'on': return r.ending ? tr`weiter mit ${bars} (${r.ending.join('./')}. Klammer)` : tr`weiter mit ${bars}`;
    default: return bars;
  }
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
    if (m.repeat?.forward) marks.push({ measureIndex: i, number: n, kind: 'repeat-start', text: tr`Wiederholung ab Takt ${n}` });
    if (m.ending && (i === 0 || ms[i - 1].endingGroup !== m.endingGroup || String(ms[i - 1].ending) !== String(m.ending))) {
      let j = i;
      while (j + 1 < ms.length && !ms[j].endingEnd && ms[j + 1].ending && ms[j + 1].endingGroup === m.endingGroup && String(ms[j + 1].ending) === String(m.ending)) j++;
      marks.push({ measureIndex: i, number: n, kind: 'ending', detail: `${m.ending.join(',')}:${j - i + 1}`, last: j, text: j > i ? tr`${m.ending.join('./')}. Klammer: Takt ${n} bis ${num(j)}` : tr`${m.ending.join('./')}. Klammer: Takt ${n}` });
    }
    if (m.repeat?.backward) marks.push({ measureIndex: i, number: n, kind: 'repeat-end', detail: String(m.repeat.times || 2), text: tr`Wiederholung endet mit Takt ${n}` + (m.repeat.times > 2 ? ` (${m.repeat.times}×)` : '') });
    const j = m.jump || {};
    if (j.segno) marks.push({ measureIndex: i, number: n, kind: 'segno', text: tr`Segno in Takt ${n}` });
    if (j.coda) marks.push({ measureIndex: i, number: n, kind: 'coda', text: tr`Coda ab Takt ${n}` });
    if (j.tocoda) marks.push({ measureIndex: i, number: n, kind: 'tocoda', text: tr`„zur Coda“ in Takt ${n}` });
    if (j.fine) marks.push({ measureIndex: i, number: n, kind: 'fine', text: tr`Fine in Takt ${n}` });
    if (j.dacapo) marks.push({ measureIndex: i, number: n, kind: 'dacapo', text: tr`D.C. am Ende von Takt ${n}` });
    if (j.dalsegno) marks.push({ measureIndex: i, number: n, kind: 'dalsegno', text: tr`D.S. am Ende von Takt ${n}` });
  });

  const perf = Array.isArray(score.performanceMeasures) ? score.performanceMeasures.map((p) => p.measureIndex) : ms.map((_, i) => i);
  const orderNumbers = perf.map(num);
  const order = { performed: orderNumbers.length, text: compressRanges(orderNumbers), runs: Array.isArray(score.performanceMeasures) ? playRuns(score) : [] };

  // Systeme im PDF (falls zugeordnet), sonst Umbrüche der MusicXML. Takte ohne Platz im PDF
  // unterbrechen ein System sichtbar und stehen zusätzlich in `gaps`.
  let systems = null;
  const gaps = [];
  const placedAny = !!(assignment && Array.isArray(assignment.boxes) && assignment.boxes.some(Boolean));
  const pushRun = (page, system, i) => {
    const last = systems[systems.length - 1];
    if (last && last.page === page && last.system === system && last.lastIndex === i - 1) { last.to = num(i); last.count++; last.lastIndex = i; }
    else systems.push({ page, system, from: num(i), to: num(i), count: 1, firstIndex: i, lastIndex: i });
  };
  if (placedAny) {
    systems = [];
    assignment.boxes.forEach((b, i) => {
      if (b) { pushRun(b.page, b.system, i); return; }
      const g = gaps[gaps.length - 1];
      if (g && g.lastIndex === i - 1) { g.to = num(i); g.lastIndex = i; } else gaps.push({ from: num(i), to: num(i), firstIndex: i, lastIndex: i });
    });
  } else if (extracted && extracted.measures.some((m, i) => i > 0 && m.newSystem)) {
    systems = [];
    let page = 1, sys = 0;
    extracted.measures.forEach((m, i) => {
      if (i > 0 && m.newPage) { page++; sys = 0; } else if (i > 0 && m.newSystem) sys++;
      pushRun(page, sys, i);
    });
  }
  const unplaced = placedAny ? assignment.boxes.filter((b) => !b).length : 0;

  facts.push(pickup ? tr`${ms.length} Takte mit Auftakt` : tr`${ms.length} Takte`);
  facts.push(tr`Taktart ${changesText(timeSigs)}`);
  if (keys.length) facts.push(tr`Tonart ${changesText(keys)}`);
  facts.push(marks.length ? tr`${marks.length} Wiederholungs-/Sprungzeichen` : tr('keine Wiederholungen oder Sprünge'));
  facts.push(tr`gespielt ${order.performed} Takte`);

  const signature = JSON.stringify({
    n: ms.length, pickup,
    nums: ms.map((_, i) => num(i)),
    t: timeSigs.map((t) => [t.measureIndex, t.label]),
    k: keys.map((t) => [t.measureIndex, t.fifths]),
    r: marks.map((m) => [m.measureIndex, m.kind, m.detail || '']),
    o: order.text,
    s: systems ? systems.map((s) => [s.page, s.system, s.firstIndex, s.lastIndex, s.count]) : null,
    u: unplaced,
  });

  return { measures: ms.length, pickup, timeSigs, keys, marks, order, systems, gaps, unplaced, facts, signature };
}
