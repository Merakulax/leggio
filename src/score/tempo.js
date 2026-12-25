/**
 * Leggio – Stücktempo mit Bezugsnote („♪. = 92“), wie es über den Noten steht.
 *
 * Gespeichert wie in MusicXML (<metronome>): { bpm, beatUnit: 'whole'|'half'|'quarter'|'eighth'|'16th', dots: 0|1 }.
 * Intern rechnen Follower und Simulator in Vierteln pro Minute; `quarterBpm` rechnet um.
 * Läuft ohne DOM.
 */

import { marked, num, tr } from '../i18n.js';

const QUARTERS = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 };
const GLYPH = { whole: '𝅝', half: '𝅗𝅥', quarter: '♩', eighth: '♪', '16th': '𝅘𝅥𝅯' };
const NAME = marked({ whole: 'Ganze', half: 'Halbe', quarter: 'Viertel', eighth: 'Achtel', '16th': 'Sechzehntel' });

/** Die Bezugsnoten, die man in der Leiste wählen kann (Reihenfolge = Anzeige). */
export const BEAT_UNITS = [
  { beatUnit: 'eighth', dots: 0 },
  { beatUnit: 'eighth', dots: 1 },
  { beatUnit: 'quarter', dots: 0 },
  { beatUnit: 'quarter', dots: 1 },
  { beatUnit: 'half', dots: 0 },
  { beatUnit: 'half', dots: 1 },
  { beatUnit: '16th', dots: 0 },
  { beatUnit: 'whole', dots: 0 },
];

/** Länge der Bezugsnote in Vierteln. */
export function unitQuarters(beatUnit, dots = 0) {
  const q = QUARTERS[beatUnit] ?? 1;
  return dots ? q * 1.5 : q;
}

/** Viertel pro Minute für ein Stücktempo. */
export function quarterBpm(t) {
  return t.bpm * unitQuarters(t.beatUnit, t.dots);
}

/** Stücktempo in einer anderen Bezugsnote ausdrücken (gleiche Geschwindigkeit). */
export function convertTempo(t, beatUnit, dots = 0) {
  return { bpm: roundBpm(quarterBpm(t) / unitQuarters(beatUnit, dots)), beatUnit, dots: dots ? 1 : 0 };
}

/** Gedruckte Metronomzahl („80“, „ca. 80“) in Vierteln pro Minute; null, wenn sie nicht zu lesen ist. */
export function quartersPerMinute(beatUnit, dots, perMinute) {
  const n = parseFloat(/\d+(?:[.,]\d+)?/.exec(String(perMinute))?.[0]?.replace(',', '.'));
  return QUARTERS[beatUnit] && n > 0 ? n * unitQuarters(beatUnit, dots) : null;
}

export function roundBpm(v) { return Math.round(v * 2) / 2; }

/** Schlüssel für <select>: "eighth.1" */
export const unitKey = (beatUnit, dots) => `${beatUnit}.${dots ? 1 : 0}`;
export function parseUnitKey(k) {
  const [beatUnit, d] = String(k).split('.');
  return { beatUnit: QUARTERS[beatUnit] ? beatUnit : 'quarter', dots: d === '1' ? 1 : 0 };
}

/** „♪.“ */
export function unitGlyph(beatUnit, dots = 0) { return (GLYPH[beatUnit] || '♩') + (dots ? '.' : ''); }
/** „punktierte Achtel“ */
export function unitName(beatUnit, dots = 0) {
  const n = tr(NAME[beatUnit] || 'Viertel');
  return dots ? tr`punktierte ${n}` : n;
}
/** „♪. = 92“ */
export function tempoLabel(t) {
  return `${unitGlyph(t.beatUnit, t.dots)} = ${num(t.bpm)}`;
}

/** Übliche Zählzeit zu einer Taktart: 6/8 → punktierte Viertel, 3/8 → Achtel, 2/2 → Halbe, sonst Viertel. */
export function naturalUnit([num, den] = [4, 4]) {
  if (den === 8 && num % 3 === 0 && num > 3) return { beatUnit: 'quarter', dots: 1 };
  if (den === 8) return { beatUnit: 'eighth', dots: 0 };
  if (den === 16) return { beatUnit: '16th', dots: 0 };
  if (den === 2) return { beatUnit: 'half', dots: 0 };
  if (den === 4 && num % 3 === 0 && num > 3) return { beatUnit: 'half', dots: 1 };
  return { beatUnit: 'quarter', dots: 0 };
}

/**
 * Metronomangabe am Stückanfang aus MusicXML-Text (<metronome><beat-unit>…<per-minute>…).
 * Nur der erste Takt zählt: ein Tempowechsel in Takt 50 ist nicht das Tempo des Stücks.
 */
export function metronomeFromXml(xmlText) {
  if (!xmlText) return null;
  const end = xmlText.indexOf('</measure>');
  const head = end >= 0 ? xmlText.slice(0, end) : xmlText;
  // „♫ = ♩♪“ (Swing) ist auch ein <metronome>, nennt aber kein Tempo
  const m = [...head.matchAll(/<metronome\b[^>]*>([\s\S]*?)<\/metronome>/g)].find((x) => x[1].includes('<per-minute'));
  if (!m) return null;
  const unit = /<beat-unit>\s*([a-z0-9]+)\s*<\/beat-unit>/.exec(m[1])?.[1];
  const dots = (m[1].match(/<beat-unit-dot\s*\/>/g) || []).length;
  const per = parseFloat(/<per-minute>\s*([\d.,]+)/.exec(m[1])?.[1]?.replace(',', '.') || '');
  if (!QUARTERS[unit] || !(per > 0)) return null;
  return { bpm: per, beatUnit: unit, dots: dots ? 1 : 0 };
}

// Notenzeichen vor dem Gleichheitszeichen: Unicode, SMuFL (MuseScore, Dorico) und die Buchstaben der Sibelius-Textschriften
const UNIT_SIGNS = [['whole', 'w𝅝\uECA2'], ['half', 'h\uECA3\uECA4'], ['quarter', 'q♩\uECA5\uECA6'], ['eighth', 'e♪\uECA7\uECA8'], ['16th', 'x\uECA9\uECAA']];

/**
 * Metronomangabe aus dem Text der PDF („♩ = 120“, „q=86“). Ohne lesbares Notenzeichen gilt die Zählzeit der Taktart.
 * Die erste Angabe zählt, auch wenn sie erst nach ein paar freien Takten kommt.
 * @param {string} text  Text der ersten Notenseite
 * @param {[number, number]} [timeSig]
 */
export function tempoFromText(text, timeSig) {
  const m = /(?:(?<![\p{L}\d])([whqex𝅝♩♪\uECA2-\uECAA])\s?([.·\uECB7])?)?\s*=\s*(?:ca?\.?\s*)?(\d{2,3})(?![\d/:])/u.exec(String(text || ''));
  const bpm = m ? Number(m[3]) : 0;
  if (bpm < 20 || bpm > 400) return null;
  const beatUnit = m[1] && UNIT_SIGNS.find(([, signs]) => [...signs].includes(m[1]))?.[0];
  return beatUnit ? { bpm, beatUnit, dots: m[2] ? 1 : 0 } : { bpm, ...naturalUnit(timeSig) };
}

/**
 * Vorschlag fürs Stücktempo: Metronomangabe der Partitur, sonst Partiturtempo in der zur Taktart
 * passenden Zählzeit.
 * @param {{tempoBpm?:number, measures?:Array<{timeSig?:[number,number]}>}} score
 */
export function defaultTempo(score, xmlText = '') {
  const met = metronomeFromXml(xmlText);
  if (met) return met;
  const u = naturalUnit(score?.measures?.[0]?.timeSig);
  const q = score?.tempoBpm > 0 ? score.tempoBpm : 100;
  return { bpm: roundBpm(q / unitQuarters(u.beatUnit, u.dots)), beatUnit: u.beatUnit, dots: u.dots };
}
