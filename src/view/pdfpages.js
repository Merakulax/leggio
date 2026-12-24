// Seiten einer PDF mit pdf.js zeichnen. Läuft im Worker (OffscreenCanvas) oder im Hauptthread.

import { openPdfDocument } from './pdfjs.js';

const KEEP_PAGES = 4; // so viele Seiten behalten ihre dekodierten Bilder (ein Scan braucht leicht 30 MB)

export class PdfPages {
  static async open(bytes, extra) {
    const p = new PdfPages();
    p.doc = await openPdfDocument(bytes, extra);
    p.numPages = p.doc.numPages;
    const pages = await Promise.all(Array.from({ length: p.numPages }, (_, i) => p.doc.getPage(i + 1)));
    p.sizes = pages.map((pg) => { const vp = pg.getViewport({ scale: 1 }); return { w: vp.width, h: vp.height }; });
    p.recent = [];
    p.last = Promise.resolve();
    return p;
  }

  /** @returns {Promise<ImageBitmap>} Seite 1..n, `scale` = Pixel je PDF-Punkt */
  render(num, scale) {
    const job = this.last.then(() => this._render(num, scale));
    this.last = job.catch(() => {});
    return job;
  }

  async _render(num, scale) {
    const page = await this.doc.getPage(num);
    const viewport = page.getViewport({ scale });
    const w = Math.max(1, Math.round(viewport.width)), h = Math.max(1, Math.round(viewport.height));
    const offscreen = typeof OffscreenCanvas !== 'undefined';
    const canvas = offscreen ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    await page.render({ canvas, viewport, background: 'rgb(255,255,255)' }).promise;
    this.recent = [num, ...this.recent.filter((n) => n !== num)];
    for (const old of this.recent.splice(KEEP_PAGES)) (await this.doc.getPage(old)).cleanup();
    if (offscreen) return canvas.transferToImageBitmap();
    const bmp = await createImageBitmap(canvas);
    canvas.width = canvas.height = 0;
    return bmp;
  }

  /** Die PDF selbst (Kopie), z. B. zum Weitergeben ans Tablet. */
  async getData() { return (await this.doc.getData()).slice(); }

  destroy() { this.doc?.loadingTask.destroy(); this.doc = null; }
}
