/**
 * Leggio-Benchmark – die Prüfungen aus „Noten einlesen“ ohne Browser, plus optionale neue Varianten.
 *
 * Jede Prüfung liefert die Menge der Kandidaten-Taktindizes, die sie als verdächtig markiert, und
 * je Takt kurze Befunde (für den Bericht und für „KI gezielt“).
 *
 *   regel          Taktlängen-Prüfung (src/score/rhythmcheck.js), kostenlos
 *   pixel          Geisterköpfe gegen gedruckte Köpfe (src/omr/geometry.js), kostenlos
 *   verdacht       alle kostenlosen Hinweise zu einer Zahl verbunden (src/omr/suspicion.js), kostenlos
 *   ki             Validator wie in der App: System-Ausschnitt + Overlay + Text (tools/prompts.mjs)
 *   ki-gezielt     NEU, optional: nur verdächtige Takte, Takt-Ausschnitt in hoher Auflösung und die
 *                  Befunde von Regel/Pixel/homr im Prompt
 *   homr-diff      NEU, optional: zweite Notenerkennung (homr), Abweichung je Takt
 *   schiedsrichter NEU, optional: Vision-Modell entscheidet bei Abweichung zwischen beiden Lesarten
 */

import { checkRhythm } from '../../src/score/rhythmcheck.js';
import { compareScores } from '../../src/score/compare.js';
import { extractNotes, measureToText, noteLabel } from '../../src/omr/notes.js';
import { assignMeasures, layoutNotes, refineAssignment } from '../../src/omr/geometry.js';
import { assessMeasures } from '../../src/omr/suspicion.js';
import { STYLE_HINTS, VALIDATE_SCHEMA, validatePrompt } from '../prompts.mjs';
import { cropSystem, cropMeasure } from './render.mjs';

const addFinding = (map, mi, text) => { if (!map.has(mi)) map.set(mi, []); map.get(mi).push(text); };

/**
 * Fehlerverdacht: Regel-, Pixel- und Gegenprobe zu einer Zahl je Takt verbunden.
 * @param {ReturnType<typeof pixelDetector>} px
 */
export function suspicionDetector(candText, pages, px) {
  const flagged = new Set(), findings = new Map();
  const measures = assessMeasures(px.extracted, checkRhythm(candText), pages.map((p) => p.analysis), pages.map((p) => p.gray), px.placed);
  measures.forEach((m, mi) => {
    if (!m.level) return;
    flagged.add(mi);
    for (const h of m.hints) addFinding(findings, mi, `Verdacht: ${h.text}`);
    if (!m.hints.length) addFinding(findings, mi, `Verdacht: ${Math.round(100 * m.p)} %`);
  });
  return { flagged, findings, measures };
}

// ---------------------------------------------------------------------------------------------
// Kostenlose Prüfungen

/** Taktlängen-Prüfung. Hinweise mit Schwere „low“ (Lücken, Schlusstakt) markieren nicht. */
export function ruleDetector(candText) {
  const flagged = new Set(), findings = new Map();
  const r = checkRhythm(candText);
  for (const i of r.issues) {
    if (i.severity === 'low') continue;
    flagged.add(i.measureIndex);
    addFinding(findings, i.measureIndex, `Regel: ${i.title}`);
  }
  return { flagged, findings, summary: r.summary };
}

/**
 * Pixelprüfung wie recompute()/rebuildIssues() in src/omr/studio.js.
 * @param {string} candText
 * @param {Array} pages aus renderPdf
 */
export function pixelDetector(candText, pages) {
  const extracted = extractNotes(candText);
  const analyses = pages.map((p) => p.analysis);
  const images = pages.map((p) => p.gray);
  const assignment = refineAssignment(extracted, analyses, images, assignMeasures(analyses, extracted));
  const placed = layoutNotes(extracted, analyses, images, assignment);
  const flagged = new Set(), findings = new Map();
  let notesAll = 0, notesOk = 0;
  for (const pm of placed) {
    if (pm.status === 'missing') { flagged.add(pm.measureIndex); addFinding(findings, pm.measureIndex, 'Pixel: kein Taktkasten auf der Seite gefunden'); continue; }
    if (pm.status === 'staves') { flagged.add(pm.measureIndex); addFinding(findings, pm.measureIndex, `Pixel: Zahl der Notenzeilen passt nicht (${pm.staves.length} statt ${extracted.staffCount})`); }
    for (const n of pm.notes) {
      if (n.rest) continue;
      notesAll++;
      if (n.check === 'ok') notesOk++;
      if (n.check !== 'offstep' && n.check !== 'nohead') continue;
      flagged.add(pm.measureIndex);
      addFinding(findings, pm.measureIndex, n.check === 'offstep'
        ? `Pixel: Zeile ${n.staff + 1}, ${noteLabel(n.note)} – gedruckter Kopf sitzt eher auf ${n.suggest}`
        : `Pixel: Zeile ${n.staff + 1}, ${noteLabel(n.note)} – an der erwarteten Stelle kein Notenkopf`);
    }
  }
  return { flagged, findings, extracted, assignment, placed, headsFound: notesAll ? notesOk / notesAll : null, log: assignment.log || [] };
}

// ---------------------------------------------------------------------------------------------
// Kosten

/**
 * Gemeinsames Budget für alle KI-Schritte eines Laufs. Überschreitet ein Schritt das Limit, werden
 * alle weiteren übersprungen (und im Bericht gezählt).
 */
export function createBudget(limitUsd) {
  return { limitUsd, spentUsd: 0, calls: 0, failed: 0, skipped: 0, unknownCost: 0, stopped: false, errors: [] };
}

/** Grobe Preise ($ je 1 Mio. Token rein/raus) als Rückfall, wenn der Provider keine Kosten liefert. */
const FALLBACK_PRICES = { 'claude-sonnet-5-6': [2, 10], 'claude-opus-5-6': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20] };

/** Preis eines Modells, auch mit Anbieter-Präfix („openai:gpt-…“, „anthropic:claude-…“). */
export function priceOf(model, providerPrices = {}) {
  const name = String(model || '').replace(/^(anthropic|claude|openai|gemini|google):/i, '');
  return providerPrices[name] || FALLBACK_PRICES[name] || null;
}

async function askBudgeted(provider, budget, req) {
  if (budget.stopped || budget.spentUsd >= budget.limitUsd) { budget.stopGrund ||= 'Kostengrenze erreicht'; budget.stopped = true; budget.skipped++; return null; }
  try {
    const r = await provider.ask(req);
    budget.calls++;
    let cost = r.costUsd;
    if (cost === null || cost === undefined) {
      const p = priceOf(provider.model, provider.prices);
      if (p && r.usage) cost = ((r.usage.input || 0) * p[0] + (r.usage.output || 0) * p[1]) / 1e6;
      else { cost = 0; budget.unknownCost++; }
    }
    budget.spentUsd += cost;
    return r;
  } catch (e) {
    // Kostengrenze, erst beim Start des eigentlichen Aufrufs erkannt (Hill-Climb: tools/hillclimb.mjs)
    if (e?.budgetStop) { budget.stopGrund ||= 'Kostengrenze erreicht'; budget.stopped = true; budget.skipped++; return null; }
    budget.failed++;
    budget.errors.push(e.message || String(e));
    // Nur fehlender/ungültiger Schlüssel stoppt alles; 403 (Modell nicht freigeschaltet) betrifft nur diesen Aufruf
    const auth = e?.status === 401 || (e?.status === undefined && /\b401\b|Schlüssel ungültig|Kein Claude-Zugang|api key|credential|authentication/i.test(String(e?.message)));
    if (auth) { budget.stopped = true; budget.stopGrund ||= `KI-Zugang fehlt: ${String(e.message).slice(0, 160)}`; }
    return null;
  }
}

/** Kleine Arbeitswarteschlange mit `n` parallelen Anfragen. */
async function pool(items, n, fn) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

/** Rechtes Ende des Systemkopfs: kurz vor der ersten Note im ersten Takt dieses Systems. */
export function headerEnd(px, pm) {
  const first = px.placed.filter((p) => p.page === pm.page && p.system === pm.system && p.box).sort((a, b) => a.box.x0 - b.box.x0)[0];
  const s = pm.staves?.[0]?.spacing || 10;
  const xs = (first?.notes || []).map((n) => n.x).filter(Number.isFinite);
  return xs.length ? Math.min(...xs) - 1.1 * s : null;
}

const staffNamesOf = (extracted) => Array.from({ length: extracted.staffCount }, (_, k) => `Zeile ${k + 1}`);

// ---------------------------------------------------------------------------------------------
// KI wie in der App

/** Wie viele System-Anfragen würde die KI-Prüfung stellen? (für die Kostenschätzung) */
export function kiSystemJobs(pages, px) {
  const jobs = [];
  for (const pg of pages) {
    pg.analysis.systems.forEach((sys, si) => {
      const placed = px.placed.filter((p) => p.page === pg.num && p.system === si);
      if (placed.length) jobs.push({ pg, sys, si, placed });
    });
  }
  return jobs;
}

/**
 * KI-Prüfung aller Systeme (oder nur verdächtiger, `onlySuspect`) wie runCheck()/ingestClaude().
 * @param {{provider, pages, px, style?:string, budget, onlySuspect?:Set<number>|null, concurrency?:number}} o
 */
export async function kiDetector({ provider, pages, px, style = 'engraved', budget, onlySuspect = null, concurrency = 2 }) {
  const flagged = new Set(), findings = new Map();
  let jobs = kiSystemJobs(pages, px);
  if (onlySuspect) jobs = jobs.filter((j) => j.placed.some((p) => onlySuspect.has(p.measureIndex) || p.status !== 'ok'));
  const names = staffNamesOf(px.extracted);
  let checked = 0, unassigned = 0;
  const checkedMeasures = new Set();
  await pool(jobs, concurrency, async (j) => {
    const orig = await cropSystem(j.pg, j.sys);
    const over = await cropSystem(j.pg, j.sys, { overlay: true, placed: j.placed });
    const text = j.placed.map((p) => measureToText(px.extracted.measures[p.measureIndex], names)).join('\n');
    const content = [
      { type: 'text', text: 'Bild 1 – Original-Ausschnitt aus der PDF:' }, orig.image,
      { type: 'text', text: 'Bild 2 – derselbe Ausschnitt mit eingeblendeter Erkennung (farbige Punkte = erkannte Notenköpfe, kleine Felder mit Pausenzeichen = erkannte Pausen, große Kästen = erkannte Takte):' }, over.image,
      { type: 'text', text: validatePrompt({ text, style, pageInfo: `page ${j.pg.num}, system ${j.si + 1}` }) },
    ];
    const r = await askBudgeted(provider, budget, { system: STYLE_HINTS.system, content, schema: VALIDATE_SCHEMA, maxTokens: 16000, effort: 'medium' });
    if (!r) return;
    checked++;
    for (const p of j.placed) checkedMeasures.add(p.measureIndex);
    const byNumber = new Map(j.placed.map((p) => [String(p.number), p]));
    for (const iss of r.data?.issues || []) {
      const pm = byNumber.get(String(iss.measure).trim());
      if (!pm) { unassigned++; continue; }
      flagged.add(pm.measureIndex);
      addFinding(findings, pm.measureIndex, `KI: ${iss.kind} – ${iss.description}${iss.expected ? ` (im Bild: ${iss.expected})` : ''}`);
    }
  });
  return { flagged, findings, systems: jobs.length, checked, checkedMeasures, unassigned };
}

// ---------------------------------------------------------------------------------------------
// NEU: KI gezielt (Takt-Ausschnitt + Befunde im Prompt)

export function targetedPromptAddon(findings) {
  return [
    '',
    'Automatic checks (rule check for measure durations, pixel check of noteheads, and/or a second OMR engine) flagged this measure:',
    ...findings.map((f) => `- ${f}`),
    'These hints can be false alarms. Verify them against the image, and also report any other discrepancy in this measure.',
    'The image shows the system header (clef, key signature) on the left, separated by a blue bar, and the one measure to check on the right. Image 2 has the transcription drawn on top.',
  ].join('\n');
}

/**
 * Nur verdächtige Takte, je Takt eine Anfrage mit hochaufgelöstem Takt-Ausschnitt und den Befunden.
 * Markiert einen Takt, wenn das Modell dort mindestens eine Abweichung meldet.
 * @param {{provider, pages, px, suspects:Map<number,string[]>, style?:string, budget, concurrency?:number}} o
 */
export async function kiTargetedDetector({ provider, pages, px, suspects, style = 'engraved', budget, concurrency = 3 }) {
  const flagged = new Set(), findings = new Map();
  const names = staffNamesOf(px.extracted);
  const jobs = [];
  for (const [mi, f] of suspects) {
    const pm = px.placed.find((p) => p.measureIndex === mi);
    if (!pm?.box) continue; // ohne Kasten kein Ausschnitt
    const pg = pages.find((p) => p.num === pm.page);
    const sys = pg.analysis.systems[pm.system];
    jobs.push({ mi, pm, pg, sys, f });
  }
  let checked = 0;
  await pool(jobs, concurrency, async (j) => {
    const headerX1 = headerEnd(px, j.pm);
    const orig = await cropMeasure(j.pg, j.sys, j.pm.box, { headerX1 });
    const over = await cropMeasure(j.pg, j.sys, j.pm.box, { placed: [j.pm], headerX1 });
    const text = measureToText(px.extracted.measures[j.mi], names);
    const content = [
      { type: 'text', text: 'Bild 1 – Systemkopf und ein Takt aus der PDF:' }, orig.image,
      { type: 'text', text: 'Bild 2 – derselbe Ausschnitt mit eingeblendeter Erkennung:' }, over.image,
      { type: 'text', text: validatePrompt({ text, style, pageInfo: `page ${j.pg.num}, measure ${j.pm.number}` }) + targetedPromptAddon(j.f) },
    ];
    const r = await askBudgeted(provider, budget, { system: STYLE_HINTS.system, content, schema: VALIDATE_SCHEMA, maxTokens: 8000, effort: 'medium' });
    if (!r) return;
    checked++;
    const issues = r.data?.issues || [];
    if (issues.length) {
      flagged.add(j.mi);
      for (const iss of issues) addFinding(findings, j.mi, `KI gezielt: ${iss.kind} – ${iss.description}`);
    }
  });
  return { flagged, findings, requested: jobs.length, checked };
}

// ---------------------------------------------------------------------------------------------
// NEU: Zweit-OMR (homr) und Schiedsrichter

/**
 * Audiveris-Takte markieren, in denen homr etwas anderes liest. Vergleich wie im Prüfstand:
 * homr spielt die Rolle der „Referenz“, Audiveris ist der Kandidat.
 */
export function homrDiffDetector(audText, homrText, { threshold = 0.999 } = {}) {
  const cmp = compareScores(homrText, audText);
  const flagged = new Set(), findings = new Map(), pairs = new Map();
  let agree = 0;
  for (const pm of cmp.perMeasure) {
    if (pm.candIndex === null) continue;
    if (pm.refIndex === null) { flagged.add(pm.candIndex); addFinding(findings, pm.candIndex, 'homr: Takt fehlt in der zweiten Erkennung'); continue; }
    pairs.set(pm.candIndex, pm.refIndex);
    if (pm.f1 < threshold) {
      flagged.add(pm.candIndex);
      addFinding(findings, pm.candIndex, `homr liest diesen Takt anders (Übereinstimmung ${Math.round(pm.f1 * 100)} %)`);
    } else agree++;
  }
  return { flagged, findings, pairs, agree, measuresHomr: cmp.measures.ref, measuresAud: cmp.measures.cand };
}

export const ARBITER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'audiveris_wrong', 'reason'],
  properties: {
    verdict: { type: 'string', enum: ['A', 'B', 'both_wrong', 'both_right', 'unclear'], description: 'Which reading matches the image: A, B, neither, both (they only differ in notation), or unclear.' },
    audiveris_wrong: { type: 'boolean', description: 'true if reading A contains at least one pitch, rhythm, missing or extra note error compared to the image.' },
    reason: { type: 'string', description: 'One short German sentence.' },
  },
};

export function arbiterPrompt(textA, textB, style = 'engraved') {
  const s = STYLE_HINTS[style] || STYLE_HINTS.engraved;
  return [
    s.prompt,
    'Two optical music recognition engines read the measure shown on the right of the image (the system header with clef and key signature is on the left, separated by a blue bar).',
    'Notation: pitch in scientific notation (C4 = middle C, key signature already applied), "/4" = quarter, "/8." = dotted eighth, [ … ] = chord.',
    '',
    `Reading A: ${textA}`,
    `Reading B: ${textB}`,
    '',
    'Compare both readings with the image. Decide which one is correct and whether reading A contains an error. Judge by pitches and rhythms that a pianist would play; ignore differences in voice assignment or spelling that sound the same.',
  ].join('\n');
}

/**
 * Für jeden abweichenden Takt: Takt-Ausschnitt + Lesart A (Audiveris) + Lesart B (homr) → Urteil.
 * Markiert den Takt, wenn das Modell Lesart A für fehlerhaft hält.
 */
export async function arbiterDetector({ provider, pages, px, homrText, diff, style = 'engraved', budget, concurrency = 3 }) {
  const flagged = new Set(), findings = new Map();
  const homrEx = extractNotes(homrText);
  const names = staffNamesOf(px.extracted);
  const namesB = staffNamesOf(homrEx);
  const jobs = [];
  for (const mi of diff.flagged) {
    const pm = px.placed.find((p) => p.measureIndex === mi);
    if (!pm?.box) continue;
    const ri = diff.pairs.get(mi);
    const textB = ri === undefined ? '(Takt fehlt in Lesart B)' : measureToText(homrEx.measures[ri], namesB);
    const pg = pages.find((p) => p.num === pm.page);
    jobs.push({ mi, pm, pg, sys: pg.analysis.systems[pm.system], textA: measureToText(px.extracted.measures[mi], names), textB });
  }
  const verdicts = {};
  let checked = 0;
  await pool(jobs, concurrency, async (j) => {
    const crop = await cropMeasure(j.pg, j.sys, j.pm.box, { headerX1: headerEnd(px, j.pm) });
    const content = [crop.image, { type: 'text', text: arbiterPrompt(j.textA, j.textB, style) }];
    const r = await askBudgeted(provider, budget, { system: STYLE_HINTS.system, content, schema: ARBITER_SCHEMA, maxTokens: 4000, effort: 'medium' });
    if (!r) return;
    checked++;
    const v = r.data || {};
    verdicts[v.verdict] = (verdicts[v.verdict] || 0) + 1;
    if (v.audiveris_wrong) { flagged.add(j.mi); addFinding(findings, j.mi, `Schiedsrichter: ${v.verdict} – ${v.reason}`); }
  });
  return { flagged, findings, requested: jobs.length, checked, verdicts };
}

/** Befunde mehrerer Prüfungen je Takt zusammenführen (für „KI gezielt“ und den Bericht). */
export function mergeFindings(...maps) {
  const out = new Map();
  for (const m of maps) if (m) for (const [mi, list] of m) for (const t of list) addFinding(out, mi, t);
  return out;
}
