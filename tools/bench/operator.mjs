/**
 * Leggio-Hill-Climb – der Operator: ein Sprachmodell, das aus den Messwerten der Trainingsstücke
 * genau eine Änderung am Rezept vorschlägt (Hypothese + Pfade/Werte aus dem Katalog).
 *
 * Mehrere Operatoren laufen je Runde parallel, jeder mit einem anderen Schwerpunkt, damit die
 * Kandidaten verschieden sind. Der Operator sieht NIE Holdout-Stücke oder deren Zahlen und auch nicht
 * den Prüf-Teil des Trainings (tools/bench/annahme.mjs) – nur Werte und Fehlerbeispiele aus dem
 * Zeige-Teil und die Historie der Versuche (Deltas im Zeige-Teil, vom Prüf-Teil nur das Urteil).
 *
 * Modell einstellbar (--operator). Standard ist claude-fable-5-2; ist es auf dem Schlüssel nicht
 * verfügbar oder lehnt es ab, übernimmt das Ersatzmodell (--operator-ersatz, Standard
 * claude-opus-5-6, mit eigenem Effort) – das steht dann im Bericht.
 */

export const DEFAULT_OPERATOR = 'claude-fable-5-2';
export const DEFAULT_OPERATOR_ERSATZ = 'claude-opus-5-6';

export const SCHWERPUNKTE = [
  'Kostenlose Stufen zuerst: Erkennungsschalter, Basis, Konsens mit homr, Pixel-Auto-Fix. Welche Fehlerart (Stufen-Tabelle, Fehlerbeispiele) lässt sich ohne KI-Kosten reparieren?',
  'KI-Korrektur je Takt: Welche Takte erreicht sie nicht (fehlerOhneVerdacht, minQuellen, maxTakte), welche verschlechtert sie (Annahmeregel, Kontext, Modell, Prompt-Zusatz)?',
  'Verdachtsquellen und Schiedsrichter: Treffen die Quellen die echten Fehler (Verdacht-Tabelle)? Fehlt eine Quelle, ist eine zu laut, hilft der Schiedsrichter?',
  'Freie Wahl: Größter verbleibender Hebel laut Zahlen – auch eine mutige Änderung, die bisher niemand probiert hat.',
  'Kontext der KI-Korrektur: Welche Zusatzangaben (homr-Lesart, Befunde, Overlay-Bild, Nachbartakte) helfen dem Modell, welche verwirren es?',
  'Häufigste Fehlerart im Endstand (Fehlerarten, Fehlerbeispiele): eine Änderung oder ein allgemein formulierter Prompt-Zusatz genau dafür.',
  'Schwächste Kategorie (je Kategorie): Was hilft dort, ohne die anderen Kategorien zu verschlechtern?',
  'Kosten senken bei gleicher Genauigkeit: billigeres Modell, weniger Effort, weniger oder gezieltere Takte – ohne richtige Takte zu verlieren.',
];

export function operatorSchema(pfade) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['hypothese', 'aenderungen', 'erwartung', 'risiko'],
    properties: {
      hypothese: { type: 'string', description: 'German, 1–3 sentences: which failure behaviour you target and why this change should fix it, citing the numbers.' },
      aenderungen: {
        type: 'array',
        description: '1–4 changes that together serve this one hypothesis.',
        items: {
          type: 'object', additionalProperties: false, required: ['pfad', 'wert'],
          properties: {
            pfad: { type: 'string', enum: pfade },
            wert: { type: 'string', description: 'New value as JSON text: "true", "3", "\\"regel\\"", "[\\"smallHeads\\"]", or for text fields the plain text.' },
          },
        },
      },
      erwartung: { type: 'string', description: 'German: expected effect in measures on the training set (e.g. "+5 bis +10 Takte"), and expected extra cost per piece.' },
      risiko: { type: 'string', description: 'German: which correct measures might break, and why.' },
    },
  };
}

export const OPERATOR_SYSTEM = [
  'You are the operator of a hill-climbing loop that tunes an optical-music-recognition (OMR) correction pipeline for printed piano scores.',
  'Each round you propose exactly ONE change to the pipeline recipe (a JSON config). It is measured on the training pieces you see and, when there are enough pieces, on further training pieces you do not see. It is kept only if more measures come out exactly right and that gain is consistent across pieces, not carried by one or two of them.',
  'Ground rules: generalise, never memorise. Prompt additions must describe failure behaviour in general musical terms (e.g. "dotted rhythms in the left hand"), never mention piece names, measure numbers or specific notes from the examples — a held-out set you never see decides whether a change generalises.',
  'Prefer changes that help many pieces, with an effect large enough to show up (several measures), and do not repeat a change that already failed unless you change something essential.',
  'Watch the cost: the recipe runs on every piece; a change that adds many model calls must buy a clear gain.',
  'Answer in the requested JSON format; free-text fields in German.',
].join(' ');

const pct = (x) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)} %` : '–');

/**
 * Prompt-Text für einen Operator.
 * @param {{rezept, kat, stand, jeKategorie, beispiele, historie, fokus, kostenGrenzeProStueck, runde}} o
 */
export function operatorPrompt(o) {
  const kat = Object.entries(o.kat).map(([p, s]) => `- ${p} (${s.typ}${s.werte ? `: ${s.werte.join(' | ')}` : ''}${s.min !== undefined ? `: ${s.min}–${s.max}` : ''}${s.max && s.typ === 'text' ? `, max ${s.max} Zeichen` : ''})${s.kosten ? ` [Kosten: ${s.kosten}]` : ''} – ${s.text}`).join('\n');
  const st = o.stand;
  const stufen = Object.entries(st.stufen || {}).map(([n, v]) => (n === 'erkennung'
    ? `- ${n}: ${v.korrekt ?? '?'} von ${v.nenner ?? '?'} Takten richtig (Ausgangsstand)`
    : `- ${n}: ${v.geaendert} Takte geändert, ${v.repariert} falsch→richtig, ${v.verschlechtert} richtig→falsch, ${v.falschGeblieben} falsch geblieben; danach ${v.korrekt ?? '?'} richtig`)).join('\n') || '- (nur Erkennung)';
  const verdacht = Object.entries(st.verdacht || {}).map(([n, v]) => `- ${n}: ${v.markiert} Takte markiert, davon ${v.davonFalschImEndstand} im Endstand falsch`).join('\n') || '- (keine)';
  const typen = Object.entries(st.byType || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || '–';
  const hist = (o.historie || []).slice(-40).map((h) => `- Runde ${h.runde}${h.kandidat !== undefined ? `/${h.kandidat}` : ''}: ${h.aenderung} → ${h.ergebnis}`).join('\n') || '- (noch nichts versucht)';
  const bsp = (o.beispiele || []).map((b) => `[${b.stueck} T.${b.takt} | ${b.art} | Verdacht: ${b.verdacht.join(',') || '–'} | geändert von: ${b.stufen.join(',') || '–'}]\n  erkannt:  ${b.erkannt.replace(/\n/g, '\n            ')}\n  richtig:  ${b.referenz.replace(/\n/g, '\n            ')}`).join('\n');
  return [
    `Runde ${o.runde}. Ziel: möglichst viele Takte exakt richtig (Taktgenauigkeit auf den Trainingsstücken), Kosten im Rahmen (Richtwert höchstens ${o.kostenGrenzeProStueck} $ je Stück für KI-Schritte).`,
    '',
    '## Änderbare Pfade (Katalog)',
    kat,
    '',
    '## Aktuelles Rezept (bisher bestes)',
    JSON.stringify(o.rezept, null, 2),
    '',
    '## Stand auf den Trainingsstücken (nur die, die du siehst)',
    `Taktgenauigkeit ${pct(st.taktGenau)} (${st.korrekt} von ${st.nenner} Takten), Ø Noten-F1 ${st.notenF1?.toFixed(3)}, fehlende Takte ${st.fehlend}, zusätzliche Takte ${st.extra}, Vorschlagsnoten ${st.vorschlagHit}/${st.vorschlagRef}, KI-Kosten ${st.kostenUsd?.toFixed(3)} $ für ${st.stuecke} Stücke${st.fehlerhafteLaeufe ? `, ${st.fehlerhafteLaeufe} Stücke mit Pipeline-Fehler` : ''}.`,
    `Fehlerarten im Endstand: ${typen}.`,
    `Fehlerhafte Takte, die keine Verdachtsquelle markiert: ${st.fehlerOhneVerdacht}.`,
    'Wirkung der Stufen:',
    stufen,
    'Verdachtsquellen gegen Endstand:',
    verdacht,
    o.jeKategorie?.length ? `Je Kategorie: ${o.jeKategorie.map((k) => `${k.kategorie} ${pct(k.taktGenau)} (${k.stuecke} St.)`).join('; ')}` : '',
    '',
    '## Bisherige Versuche (Takte auf den Stücken, die du siehst)',
    hist,
    '',
    '## Fehlerbeispiele aus dem Training (erkannt vs. richtig)',
    bsp || '(keine)',
    '',
    `## Dein Schwerpunkt in dieser Runde\n${o.fokus}`,
    '',
    'Schlage genau eine Änderung vor (1–4 Pfade, die einer Hypothese dienen).',
  ].filter((l) => l !== null && l !== undefined).join('\n');
}

const UNAVAILABLE = /not[_ ]found|404|does not exist|model.*(unavailable|not available|access)|permission|403|abgelehnt|422/i;

/**
 * Operator fragen, mit Ersatzmodell bei Nicht-Verfügbarkeit/Ablehnung (ersatzEffort: dessen Effort, sonst der aus req).
 * @param {(spec:string)=>Promise<{model, ask}>} getProvider
 * @returns {Promise<{data, usage, costUsd, model, ersatz?:string}>}
 */
export async function askOperator(getProvider, spec, ersatz, req, log = () => {}, { ersatzEffort = req.effort } = {}) {
  try {
    const p = await getProvider(spec);
    return await p.ask(req);
  } catch (e) {
    if (!ersatz || ersatz === spec || !UNAVAILABLE.test(String(e?.message))) throw e;
    log(`  Operator ${spec} nicht nutzbar (${String(e.message).slice(0, 160)}) – Ersatz ${ersatz}`);
    const p = await getProvider(ersatz);
    const r = await p.ask({ ...req, effort: ersatzEffort });
    return { ...r, ersatz: `${spec} → ${ersatz}` };
  }
}
