/**
 * Leggio – Vorabscan: Claude schaut vor dem Audiveris-Lauf kurz auf einige Seiten und meldet, welche
 * Notationsmerkmale vorkommen (Vorschlagsnoten, Fingersatz, Tremolo, Tabulatur …). Daraus werden die
 * Audiveris-„Processing switches“ abgeleitet, die ab Werk aus sind und sonst nichts erkannt wird.
 *
 * Schalter und Standardwerte geprüft am Audiveris-Quelltext (master, Dezember 2026):
 *   app/src/main/java/org/audiveris/omr/sheet/ProcessingSwitch.java   (Liste der Schalter)
 *   app/src/main/java/org/audiveris/omr/sheet/ProcessingSwitches.java (Konstanten + Standardwerte)
 * Gesetzt werden sie über die Kommandozeile als Anwendungskonstante, gültig nur für diesen Lauf:
 *   -constant org.audiveris.omr.sheet.ProcessingSwitches.smallHeads=true
 * („-option“ ist der alte Name; Audiveris 5 wandelt ihn selbst in „-constant“ um.)
 * Die Schalter eines Buchs starten mit dem Wert dieser Konstanten, darum wirkt das auf jede Seite.
 */

import { marked, tr } from '../src/i18n.js';

export const SWITCH_PREFIX = 'org.audiveris.omr.sheet.ProcessingSwitches.';

/**
 * Schalter, die Leggio steuert. `audiveris` = Standardwert in Audiveris.
 * `feature` = Merkmal aus dem Vorabscan, das den Schalter einschaltet (null = nie automatisch).
 */
export const SWITCHES = {
  smallHeads:           { label: marked('Kleine Notenköpfe (Vorschlags- und Stichnoten)'), audiveris: false, feature: 'small_noteheads' },
  smallBeams:           { label: marked('Kleine Balken (gebalkte Vorschläge, Stichnoten)'), audiveris: false, feature: 'small_beams' },
  fingerings:           { label: marked('Fingersatz-Ziffern'), audiveris: false, feature: 'fingerings' },
  tremolos:             { label: marked('Tremolo-Striche'), audiveris: false, feature: 'tremolos' },
  crossHeads:           { label: marked('Kreuz-Notenköpfe (x)'), audiveris: false, feature: 'cross_noteheads' },
  chordNames:           { label: marked('Akkordsymbole (Cmaj7, F#m …)'), audiveris: false, feature: 'chord_symbols' },
  lyrics:               { label: marked('Liedtext unter den Noten'), audiveris: true, feature: 'lyrics' },
  // Wird vom Vorabscan kaum erkannt (Messung: 0 von 4) – meist von Hand setzen.
  implicitTuplets:      { label: marked('Triolen ohne gedruckte „3“'), audiveris: false, feature: 'implicit_tuplets' },
  sixStringTablatures:  { label: marked('Gitarren-Tabulatur (6 Linien)'), audiveris: false, feature: 'guitar_tablature' },
  fourStringTablatures: { label: marked('Bass-Tabulatur (4 Linien)'), audiveris: false, feature: 'bass_tablature' },
  oneLineStaves:        { label: marked('Einlinien-Schlagzeugsysteme'), audiveris: false, feature: 'one_line_percussion' },
  drumNotation:         { label: marked('Schlagzeug auf 5 Linien'), audiveris: false, feature: 'drum_notation' },
};

/** Merkmale, nach denen Claude sucht – mit Beschreibung für das Modell (englisch, weil präziser). */
export const FEATURES = {
  small_noteheads: 'Grace notes or cue notes: noteheads visibly SMALLER than normal noteheads (acciaccatura with slash, appoggiatura, small notes before a main note, ossia/cue-size notes).',
  small_beams: 'Small (cue-size) beams: two or more SMALL noteheads joined by a thin/short beam, typically beamed grace-note groups (e.g. small 16ths before a main note).',
  fingerings: 'Fingering digits: small numbers 1–5 printed directly above or below individual noteheads (not measure numbers, not tuplet numbers).',
  tremolos: 'Tremolo strokes: short slanted slashes drawn THROUGH a stem or between two notes (not beams, not grace-note slashes).',
  cross_noteheads: 'Cross / x-shaped noteheads instead of oval noteheads.',
  chord_symbols: 'Chord symbols written as text above the staff (e.g. C, Am7, F#m7b5, Bbmaj7, G/B).',
  lyrics: 'Lyrics / sung text syllables below (or between) staves.',
  implicit_tuplets: 'Triplet rhythms printed WITHOUT a "3" (e.g. continuous groups of three eighths in 2/4 or 4/4 with no tuplet number).',
  guitar_tablature: 'Six-line guitar tablature staff with fret numbers on the lines (often labelled TAB).',
  bass_tablature: 'Four-line bass tablature staff with fret numbers on the lines.',
  one_line_percussion: 'Single-line percussion staves.',
  drum_notation: 'Five-line drum-set notation (percussion clef, unpitched instruments).',
};

const FEATURE_KEYS = Object.keys(FEATURES);

export const PRESCAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['features', 'notes'],
  properties: {
    features: {
      type: 'object',
      additionalProperties: false,
      required: FEATURE_KEYS,
      properties: Object.fromEntries(FEATURE_KEYS.map((k) => [k, {
        type: 'object',
        additionalProperties: false,
        required: ['present', 'confidence', 'evidence'],
        properties: {
          present: { type: 'boolean' },
          confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
          evidence: { type: 'string', description: 'Where you saw it ("image 2, upper staff, before beat 1"), in German, max 15 words; empty if absent.' },
        },
      }])),
    },
    notes: { type: 'string', description: 'One short German sentence on anything else unusual for optical music recognition. Empty if nothing.' },
  },
};

export const PRESCAN_SYSTEM = [
  'You inspect sheet-music images before they are sent to an optical music recognition engine.',
  'Your only job is to report which notation features are visibly present. Look carefully at small details: grace notes are tiny noteheads right before a normal note.',
  'Report a feature as present only if you can actually see at least one instance. Do not guess from the style or genre of the music.',
  'Write free text in German.',
].join(' ');

export function prescanPrompt({ images }) {
  const list = FEATURE_KEYS.map((k) => `- ${k}: ${FEATURES[k]}`).join('\n');
  return [
    `The ${images} image(s) above are excerpts from one piece of sheet music (several pages, cut into horizontal bands).`,
    'For each feature below, say whether it appears anywhere in these images:',
    list,
    'Confidence: high = clearly seen several times; medium = seen once or small/unclear; low = unsure.',
  ].join('\n');
}

/**
 * Antwort des Modells → vorgeschlagene Schalter.
 * Eingeschaltet wird bei present + Konfidenz medium/high; bei „low“ bleibt der Audiveris-Standard,
 * der Fund steht aber im Grund und ist in der Oberfläche sichtbar.
 * @returns {{switches: Record<string, boolean>, reasons: Record<string, string>}}
 */
export function switchesFromFeatures(features = {}) {
  const switches = {}, reasons = {};
  for (const [key, sw] of Object.entries(SWITCHES)) {
    const f = sw.feature && features[sw.feature];
    if (f?.present && f.confidence !== 'low') {
      switches[key] = true;
      const sure = f.confidence === 'high' ? tr('sicher') : tr('wahrscheinlich');
      reasons[key] = f.evidence ? tr`erkannt (${sure}): ${f.evidence}` : tr`erkannt (${sure})`;
    } else {
      switches[key] = sw.audiveris;
      reasons[key] = !f?.present ? '' : f.evidence ? tr`unsicher gesehen: ${f.evidence} – nicht eingeschaltet` : tr('unsicher gesehen – nicht eingeschaltet');
    }
  }
  // Kleine Balken ohne kleine Köpfe gibt es nicht: gebalkte Vorschläge brauchen beides.
  if (switches.smallBeams && !switches.smallHeads) {
    switches.smallHeads = true;
    reasons.smallHeads = tr('eingeschaltet, weil kleine Balken erkannt wurden');
  }
  return { switches, reasons };
}

/** Nur bekannte Schalter mit echten Wahrheitswerten durchlassen (Eingaben aus der Oberfläche). */
export function sanitizeSwitches(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) if (Object.hasOwn(SWITCHES, k) && typeof v === 'boolean') out[k] = v;
  return out;
}

/**
 * Kommandozeilen-Argumente für Audiveris. Jeder von Leggio verwaltete Schalter wird ausdrücklich
 * gesetzt, damit ein in der Audiveris-Oberfläche geänderter Standard das Ergebnis nicht verfälscht.
 */
export function switchArgs(switches) {
  const s = sanitizeSwitches(switches);
  if (!Object.keys(s).length) return [];
  const args = [];
  for (const key of Object.keys(SWITCHES)) {
    const v = Object.hasOwn(s, key) ? s[key] : SWITCHES[key].audiveris;
    args.push('-constant', `${SWITCH_PREFIX}${key}=${v}`);
  }
  return args;
}
