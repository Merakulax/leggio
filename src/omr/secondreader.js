/**
 * Leggio – lohnt sich ein zweites Leseprogramm, und welche Lesung ist die bessere? Rein rechnend, ohne DOM.
 *
 * Steht in der PDF jede Note als Zeichen, lässt sich eine Lesung daran messen: Wie viele der gedruckten Takte stehen nach
 * dem Abgleich genau so in der Partitur? Audiveris verliert sich in dichten Quartetten manchmal ganz, dann passt kein
 * einziger Takt. Nur in solchen Fällen liest auch das andere Programm, denn es nutzt alle Kerne und braucht Minuten.
 */

/** Darunter liest das andere Programm auch noch. Gemessen: brauchbare Lesungen lagen bei 85 % und mehr, misslungene bei 0 und 74 %. */
export const WEAK = 0.8;

/**
 * @param {Array} readDiff  comparePrintReadings(...); leer, wenn Partitur und PDF gar nicht zusammenpassen
 * @param {number} measures  Takte der Partitur
 * @param {number} printed   Takte auf den Seiten
 * @returns {{proven:number, printed:number, share:number}}  share: 0 bis 1; erfundene Takte zählen gegen die Lesung
 */
export function rateReading(readDiff, measures, printed) {
  const proven = readDiff.filter((d) => d?.same).length;
  return { proven, printed, share: proven / Math.max(measures, printed, 1) };
}
export const isWeak = (rating) => rating.share < WEAK;
/** Bei Gleichstand bleibt die erste Lesung. */
export const isBetter = (second, first) => second.share > first.share;
