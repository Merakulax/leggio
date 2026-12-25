// Der rechnende Teil der Takt-Suche: läuft im Worker, notfalls im Hauptthread.
import { describePage } from '../omr/pieces.js';
import { analyzePage, toGray } from '../omr/staffdetect.js';
import { assignMeasures } from '../omr/geometry.js';
import { extractNotes } from '../omr/notes.js';
import { buildMeasureLayout } from '../score/layout.js';

export function createAnalysis() {
  const pages = [];
  return {
    /** Nächste Seite: Bild → Notenlinien, Systeme, Taktstriche */
    page(bitmap) {
      const { width, height } = bitmap;
      pages.push(analyzePage({ data: toGray(pixels(bitmap), width, height), width, height }));
    },
    /** Notenzeilen, Überschriften und Schnittstellen einer Seite, um Stücke in einer großen PDF zu finden */
    describe(bitmap, texts) {
      const { width, height } = bitmap, gray = { data: toGray(pixels(bitmap), width, height), width, height };
      return describePage(gray, analyzePage(gray), texts);
    },
    /** Takte der MusicXML auf die gefundenen Kästen verteilen */
    layout(xmlText, scoreKey) {
      const extracted = extractNotes(xmlText);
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
