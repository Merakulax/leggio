// Seiten einer PDF mit pdf.js zeichnen. Läuft im Worker (OffscreenCanvas) oder im Hauptthread.

import { pageTexts, readPageGlyphs } from '../omr/pdfglyphs.js';
import { termsOnPage } from '../score/terms.js';
import { loadPdfjs, openPdfDocument } from './pdfjs.js';
import { whiten } from './whiten.js';

const KEEP_PAGES = 4; // so viele Seiten behalten ihre dekodierten Bilder (ein Scan braucht leicht 30 MB)

export class PdfPages {
  static async open(bytes, extra) {
    const p = new PdfPages();
    p.doc = await openPdfDocument(bytes, { fontExtraProperties: true, ...extra }); // Schriftnamen für die Notenzeichen
    p.numPages = p.doc.numPages;
    const pages = await Promise.all(Array.from({ length: p.numPages }, (_, i) => p.doc.getPage(i + 1)));
    p.sizes = pages.map((pg) => { const vp = pg.getViewport({ scale: 1 }); return { w: vp.width, h: vp.height }; });
    p.recent = [];
    p.last = Promise.resolve();
    return p;
  }

  /**
   * @param {number[]} [hide]  Zeichenbefehle, die ausgelassen werden (Bögen, siehe marks)
   * @returns {Promise<ImageBitmap>} Seite 1..n, `scale` = Pixel je PDF-Punkt
   */
  render(num, scale, hide) {
    const job = this.last.then(() => this._render(num, scale, hide));
    this.last = job.catch(() => {});
    return job;
  }

  /** Notenzeichen, Bögen und gedruckte Zahlen (type 'number') einer Seite in PDF-Punkten (pdfglyphs.js); leer bei Scans. */
  async marks(num) {
    const page = await this.doc.getPage(num);
    const view = page.getViewport({ scale: 1 }), glyphs = await readPageGlyphs(page, view, (await loadPdfjs()).OPS);
    const numbers = (await page.getTextContent()).items.filter((t) => /^\s*\d{1,3}\s*$/.test(t.str || '')).map((t) => {
      const [x, y] = view.convertToViewportPoint(t.transform[4], t.transform[5]), h = Math.hypot(t.transform[2], t.transform[3]);
      return { type: 'number', value: Number(t.str), x, y: y - 0.75 * h, w: t.width, h: 0.8 * h };
    });
    return [...glyphs, ...numbers];
  }

  /**
   * Gedruckte Spielanweisungen einer Seite (score/terms.js), Lage als Anteil der Seite.
   * @returns {Promise<{terms:Array, scan:boolean}>}  scan: keine Notenköpfe als Schrift, also ist die Seite ein Bild
   */
  async terms(num) {
    const page = await this.doc.getPage(num), view = page.getViewport({ scale: 1 });
    const marks = await readPageGlyphs(page, view, (await loadPdfjs()).OPS), texts = (await pageTexts(page, view)).filter((t) => !t.music);
    const terms = termsOnPage({ texts, marks }).map(({ ids, text, whole, x0, x1, y0, y1 }) => ({ ids, text, whole, box: [x0 / view.width, y0 / view.height, x1 / view.width, y1 / view.height] }));
    return { terms, scan: !marks.some((m) => m.type === 'head') };
  }

  async _render(num, scale, hide) {
    const page = await this.doc.getPage(num);
    const viewport = page.getViewport({ scale });
    const w = Math.max(1, Math.round(viewport.width)), h = Math.max(1, Math.round(viewport.height));
    const offscreen = typeof OffscreenCanvas !== 'undefined';
    const canvas = offscreen ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const skip = hide?.length ? new Set(hide) : null;
    await page.render({ canvas, viewport, background: 'rgb(255,255,255)', operationsFilter: skip && ((i) => !skip.has(i)) }).promise;
    this.recent = [num, ...this.recent.filter((n) => n !== num)];
    for (const old of this.recent.splice(KEEP_PAGES)) (await this.doc.getPage(old)).cleanup();
    if (offscreen) { whiten(canvas); return canvas.transferToImageBitmap(); }
    const bmp = await createImageBitmap(canvas);
    canvas.width = canvas.height = 0;
    return bmp;
  }

  /** Die PDF selbst (Kopie), z. B. zum Weitergeben ans Tablet. */
  async getData() { return (await this.doc.getData()).slice(); }

  destroy() { this.doc?.loadingTask.destroy(); this.doc = null; }
}
