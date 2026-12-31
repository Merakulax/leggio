/**
 * Leggio-Hill-Climb – KI-Korrektur einzelner Takte.
 *
 * Ein Vision-Modell bekommt den Takt-Ausschnitt (Systemkopf + Takt, hochaufgelöst), die aktuelle
 * Lesart (Audiveris nach Konsens/Auto-Fix), optional homrs Lesart, die Befunde der Prüfungen und die
 * Nachbartakte – und antwortet mit seiner Lesart des Takts im Format READING_SCHEMA
 * (tools/bench/takt.mjs). Die Pipeline schreibt sie mit applyReading in die Partitur, wenn die
 * Annahmeregel des Rezepts sie zulässt.
 *
 * Die Referenz sieht dieser Schritt nie – sie liegt nur bei der Bewertung.
 */

import { READING_SCHEMA, READING_TEXT_LEGEND } from './takt.mjs';
import { STYLE_HINTS } from '../prompts.mjs';
import { arbiterPrompt } from './detectors.mjs';

export const KORREKTUR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['unchanged', 'confidence', 'reading', 'note'],
  properties: {
    unchanged: { type: 'boolean', description: 'true if the current transcription of this measure already matches the image exactly (then "reading" may repeat it).' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: 'How sure you are that "reading" matches the printed measure.' },
    reading: READING_SCHEMA,
    note: { type: 'string', description: 'One short German sentence: what was wrong, or why you are unsure.' },
  },
};

const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const keyName = (fifths) => {
  if (!fifths) return 'no sharps or flats';
  const order = fifths > 0 ? 'FCGDAEB' : 'BEADGCF';
  return `${Math.abs(fifths)} ${fifths > 0 ? 'sharp' : 'flat'}${Math.abs(fifths) > 1 ? 's' : ''} (${order.slice(0, Math.abs(fifths)).split('').join(fifths > 0 ? '# ' : 'b ')}${fifths > 0 ? '#' : 'b'})`;
};
const clefName = (c) => (c ? `${c.sign === 'G' ? 'treble' : c.sign === 'F' ? 'bass' : c.sign === 'C' ? 'C' : c.sign}${c.line && !((c.sign === 'G' && c.line === 2) || (c.sign === 'F' && c.line === 4)) ? ` (line ${c.line})` : ''}${c.octaveChange ? ` (octave ${c.octaveChange > 0 ? '+' : ''}${c.octaveChange})` : ''}` : 'unknown');

/**
 * Prompt für einen Takt.
 * @param {{style?:string, number:string, timeSig:[number,number], keyFifths:number, clefs:Array, current:string,
 *   second?:string|null, befunde?:string[], prev?:string|null, next?:string|null, overlay?:boolean, zusatz?:string}} o
 */
export function korrekturPrompt(o) {
  const s = STYLE_HINTS[o.style] || STYLE_HINTS.engraved;
  const lines = [
    s.prompt,
    `Image 1 shows the system header (clefs, key signature) on the left, separated by a blue bar, and on the right exactly one measure (measure ${o.number}) of a piano score.`,
    o.overlay ? 'Image 2 shows the same measure with the CURRENT transcription drawn on top (coloured dots = transcribed noteheads). A dot on a different line/space than the printed head is a pitch error; a printed head without a dot is a missing note. Outlined boxes with a rest symbol = transcribed rests (value as drawn, position approximate); a printed rest without such a box is a missing rest.' : '',
    `Context: time signature ${o.timeSig?.[0] ?? '?'}/${o.timeSig?.[1] ?? '?'}, key signature ${keyName(o.keyFifths || 0)}, clefs ${(o.clefs || []).map((c, i) => `staff ${i + 1}: ${clefName(c)}`).join(', ')}.`,
    '',
    READING_TEXT_LEGEND,
    '',
    `Current machine transcription of this measure (may contain errors):\n${o.current}`,
    o.second ? `\nA second, independent OMR engine read this measure as:\n${o.second}` : '',
    o.befunde?.length ? `\nAutomatic checks flagged this measure (hints, may be false alarms):\n${o.befunde.map((b) => `- ${b}`).join('\n')}` : '',
    o.prev ? `\nPrevious measure (for context only, do not transcribe):\n${o.prev}` : '',
    o.next ? `\nNext measure (for context only, do not transcribe):\n${o.next}` : '',
    '',
    'Task: transcribe exactly what is printed in this one measure, staff by staff, voice by voice, and return it as "reading".',
    '- Pitches are sounding pitches including the key signature and any accidental printed earlier in the same measure on the same staff position (e.g. with one sharp in the key, a printed F is "F#4").',
    '- Each voice starts at the beginning of the measure; durations of each voice should add up to the measure length unless the print really leaves a voice incomplete (use rests the way they are printed).',
    '- Grace notes (small noteheads) get grace=true and come right before the note they belong to; chord notes after their main note with chord=true.',
    '- Triplets and other tuplets: tuplet = number of notes in the group (3 for a triplet), also when the "3" is not printed but the rhythm is obviously triplets.',
    '- Beamed groups that cross between the staves: write each note in the staff it is printed in and fill the time of the other notes with rests of the same tuplet, also after the last group, so that every voice still fills the measure.',
    '- Ties: tie="start" on the first note, "stop" on the continuation (also across the barline: a note tied from the previous measure gets "stop").',
    '- Keep staff numbers: staff 1 = upper staff, staff 2 = lower staff.',
    'If the current transcription is already exactly right, set unchanged=true and repeat it in "reading". If you cannot read something with confidence, give your best reading and set confidence accordingly.',
    o.zusatz ? `\nAdditional instructions:\n${o.zusatz}` : '',
  ];
  return lines.filter((l) => l !== '').join('\n');
}

/** Schiedsrichter-Prompt aus dem Benchmark, optional mit Zusatz aus dem Rezept. */
export function schiedsrichterPrompt(textA, textB, style, zusatz = '') {
  return arbiterPrompt(textA, textB, style) + (zusatz ? `\n\nAdditional instructions:\n${zusatz}` : '');
}

export const KORREKTUR_SYSTEM = [
  'You are a meticulous music engraver transcribing printed piano music for a pianist who needs an exact copy.',
  'You read pitches from staff position, clef, key signature and accidentals (including accidentals carried through the measure), and rhythms from noteheads, stems, flags, beams, dots and tuplet marks.',
  'Never guess silently: if the image is ambiguous, say so in "note" and lower "confidence".',
].join(' ');

/** Tonstufe aus „F#4“ (für die Pixel-Korrektur). */
export function parseSuggest(s) {
  const m = /^([A-G])(-?\d)$/.exec(String(s || '').trim());
  return m ? { step: m[1], octave: Number(m[2]) } : null;
}

export function diatonicDistance(a, b) {
  return (b.octave * 7 + STEPS.indexOf(b.step)) - (a.octave * 7 + STEPS.indexOf(a.step));
}
