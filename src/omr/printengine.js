/**
 * Leggio – eine exportierte PDF allein lesen, ohne Leseprogramm.
 *
 * Alles, was Tonhöhe, Dauer und Takt bestimmt, steht in einer solchen PDF als Zeichen oder Linie mit genauer Lage. Die
 * Schritte: leere Partitur mit den gedruckten Takten (printskeleton.js), Taktart, Tonart und Schlüssel (printhead.js), dann
 * jeder Takt für sich (printread.js). Ein Takt, der nicht aufgeht, bleibt leer; geraten wird nicht. Welche Takte belegt sind,
 * sagt `covered`. Läuft ohne DOM, damit Leggio, Tests und die Leseprobe (tools/leseprobe.mjs) dasselbe rechnen.
 */

import { checkRhythm } from '../score/rhythmcheck.js';
import { readArpeggios, writeArpeggios } from './arpsigns.js';
import { fillEmpty } from './correct.js';
import { assignMeasures, layoutNotes } from './geometry.js';
import { readLoudness, writeLoudness } from './loudsigns.js';
import { extractNotes } from './notes.js';
import { readPedals, writePedals } from './pedalsigns.js';
import { applyPrintReadings, comparePrintReadings } from './printapply.js';
import { barSigns } from './printbars.js';
import { printedNumbers, uncovered } from './printcover.js';
import { readHeads, writeHeads } from './printhead.js';
import { readPrint } from './printread.js';
import { fitRests, numberBars, skeletonFromPrint } from './printskeleton.js';
import { readTempoSigns, writeTempoSigns } from './temposigns.js';

/** Ein Teiltakt hat im Druck einen Anlass: Auftakt, Schluss, Wiederholung oder Doppelstrich. Je gedrucktem Takt (readPrint, `partial`). */
export function partialBars(pages, glyphs) {
  const signs = barSigns(pages, glyphs);
  return signs.map((b, mi) => !mi || mi === signs.length - 1 || b.start || b.end || b.double || signs[mi - 1].end || signs[mi - 1].double || signs[mi + 1].start);
}

/**
 * @param {Array} pages   Seitenanalysen mit sicheren Taktstrichen (pageFromPrint, barsFromPrint)
 * @param {Array<Array>} glyphs  readPageGlyphs je Seite
 * @param {{texts?:Array<Array>}} [options]  pageTexts je Seite, für die gedruckten Taktzahlen
 * @returns {null|{xml:string, extracted:object, placed:Array, reads:Array, left:Array<Array>, covered:boolean[]}}
 *   left: je Takt die unerklärten Zeichen; covered: Takte, in denen jedes gedruckte Zeichen verstanden ist; null: Taktstriche stehen nicht fest
 */
export function readAlone(pages, glyphs, { texts = [] } = {}) {
  let xml = skeletonFromPrint(pages, glyphs);
  if (!xml) return null;
  const place = () => { const extracted = extractNotes(xml); return { extracted, placed: layoutNotes(extracted, pages, null, assignMeasures(pages, extracted), glyphs) }; };
  let { extracted, placed } = place();
  const takeHeads = (o) => { const heads = readHeads(extracted, pages, placed, glyphs, o); if (heads) { xml = writeHeads(xml, extracted, heads); ({ extracted, placed } = place()); } };
  takeHeads();
  xml = fitRests(xml);
  ({ extracted, placed } = place());
  const partial = partialBars(pages, glyphs);
  let reads = readPrint(extracted, pages, placed, glyphs, { partial });
  // Erst alles auf einmal; danach gleicht applyPrintReadings nur noch ab, was sich erst neben den Nachbarn zeigt
  xml = fillEmpty(xml, extracted, new Map(reads.flatMap((r, mi) => (r?.reading && !r.problems.length ? [[mi, r.reading]] : []))));
  xml = applyPrintReadings(xml, reads, extracted.measures.map((m) => m.index), placed).xml;
  ({ extracted, placed } = place());
  // Schlüsselwechsel hinter der letzten Note oder mitten im Takt finden ihre Stelle erst zwischen den Noten. Zweimal: Unter dem
  // falschen Schlüssel liegt eine Note im Bild daneben, und der Wechsel geriete hinter sie
  takeHeads({ allClefs: true });
  takeHeads({ allClefs: true });
  xml = numberBars(xml, extracted, printedNumbers(pages.map((analysis, i) => ({ analysis, texts: texts[i] })), placed));
  ({ extracted, placed } = place());
  reads = readPrint(extracted, pages, placed, glyphs, { partial });
  const diff = comparePrintReadings(xml, extracted, reads, checkRhythm(xml)), open = uncovered(extracted, pages, placed, glyphs, reads);
  return { xml, extracted, placed, reads, left: open, covered: diff.map((d, mi) => !!d?.same && !open[mi].length && !reads[mi]?.doubt) };
}

/**
 * Tempowörter, spätere Metronomangaben, Fermaten, Arpeggios, Lautstärke, Betonung und Pedal aus der PDF ergänzen. Alle Kennungen
 * zählen Noten, und davon kommt keine dazu: Die Läufe stören einander nicht.
 * @param {Array<{glyphs:Array, texts:Array, analysis:object}>} pages  je Seite, in Pixeln der Seitenanalyse
 * @returns {string} dieselbe Zeichenkette, wenn nichts zu ergänzen war
 */
export function addSigns(xmlText, extracted, pages, placed) {
  let xml = xmlText;
  for (const [read, write] of [[readTempoSigns, writeTempoSigns], [readArpeggios, writeArpeggios], [readLoudness, writeLoudness]]) xml = write(xml, read(extracted, pages, placed)).xml;
  return writePedals(xml, readPedals(pages, placed)).xml;
}
