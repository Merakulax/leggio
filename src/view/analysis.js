// Der rechnende Teil der Takt-Suche: läuft im Worker, notfalls im Hauptthread.
import { describePage } from '../omr/pieces.js';
import { barsFromPrint, dropPictures } from '../omr/printbars.js';
import { analyzePage, toGray } from '../omr/staffdetect.js';
import { assignMeasures } from '../omr/geometry.js';
import { createSpotter } from '../omr/beatspots.js';
import { extractNotes } from '../omr/notes.js';
import { buildMeasureLayout } from '../score/layout.js';
import { createCutter } from '../score/rowcut.js';

export function createAnalysis() {
  const pages = [], glyphs = [];
  let cutter = null, spotter = null;
  return {
    /** Nächste Seite: Bild → Notenlinien, Systeme, Taktstriche; `marks` = Zeichen der PDF in Bildpixeln, [] bei Scans */
    page(bitmap, marks = []) {
      const { width, height } = bitmap;
      const found = analyzePage({ data: toGray(pixels(bitmap), width, height), width, height });
      barsFromPrint(found, marks);
      pages.push(found); glyphs.push(marks);
    },
    /** Notenzeilen, Überschriften und Schnittstellen einer Seite, um Stücke in einer großen PDF zu finden */
    describe(bitmap, texts) {
      const { width, height } = bitmap, gray = { data: toGray(pixels(bitmap), width, height), width, height };
      return describePage(gray, analyzePage(gray), texts);
    },
    /** Schnittstellen für die Ansicht „Zeilen“ (rowcut.js): erst cutStart, dann jede Seite, dann cutEnd */
    cutStart(layout, xmlText) { cutter = createCutter(layout, extractNotes(xmlText)); },
    cutPage(num, bitmap, marks) {
      const { width, height } = bitmap;
      cutter.page(num, { data: toGray(pixels(bitmap), width, height), width, height }, marks);
    },
    cutEnd() { return cutter.finish(); },
    /** Wo die Schläge im Druck stehen (beatspots.js), genauso Seite für Seite */
    spotStart(layout, xmlText) { spotter = createSpotter(layout, extractNotes(xmlText)); },
    spotPage(num, bitmap, marks) {
      const { width, height } = bitmap;
      spotter.page(num, { data: toGray(pixels(bitmap), width, height), width, height }, marks);
    },
    spotEnd() { return spotter.finish(); },
    /** Takte der MusicXML auf die gefundenen Kästen verteilen */
    layout(xmlText, scoreKey) {
      const extracted = extractNotes(xmlText);
      dropPictures(pages, glyphs);
      return buildMeasureLayout(pages, assignMeasures(pages, extracted), extracted, { source: 'berechnet', scoreKey });
    },
  };
}

function pixels(bitmap) {
  const { width, height } = bitmap;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, width, height).data;
}
