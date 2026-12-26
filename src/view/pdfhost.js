// Eine geöffnete PDF: Seitengrößen und fertige Seitenbilder.
//
// Die ganze Arbeit mit pdf.js läuft in einem eigenen Worker (pdfhost.worker.js), der Hauptthread bekommt
// nur fertige Bilder. Grund: Selbst wenn pdf.js im Worker zeichnet, laufen dekodierte Scans sonst über den
// Hauptthread und blockieren ihn auf einem Tablet pro Seite fast eine Sekunde. Kann der Browser das nicht
// (kein OffscreenCanvas im Worker), übernimmt dieselbe Logik den Hauptthread.

import { marked } from '../i18n.js';
import { PdfPages } from './pdfpages.js';

class RemotePages {
  constructor(worker, info) {
    this.worker = worker;
    this.numPages = info.sizes.length;
    this.sizes = info.sizes;
    this.waiting = new Map();
    this.n = 0;
    worker.onmessage = (e) => {
      const w = this.waiting.get(e.data.id);
      this.waiting.delete(e.data.id);
      if (e.data.error) w?.reject(new Error(e.data.error)); else if (w) w.resolve(e.data.result); else e.data.result?.close?.();
    };
    worker.onerror = (e) => this._fail(e.message || marked('PDF-Worker abgestürzt'));
  }
  render(page, scale, hide) { return this._ask({ page, scale, hide }); }
  marks(page) { return this._ask({ marks: page }); }
  terms(page) { return this._ask({ terms: page }); }
  getData() { return this._ask({ bytes: true }); }
  _ask(msg) {
    if (!this.worker) return Promise.reject(new Error('PDF geschlossen'));
    return new Promise((resolve, reject) => {
      this.waiting.set(++this.n, { resolve, reject });
      this.worker.postMessage({ id: this.n, ...msg });
    });
  }
  _fail(msg) { for (const w of this.waiting.values()) w.reject(new Error(msg)); this.waiting.clear(); }
  destroy() { this.worker?.terminate(); this.worker = null; this._fail('PDF geschlossen'); }
}

/**
 * So lange darf der Worker brauchen, bis pdf.js darin läuft. Firefox bleibt selten für immer stehen, wenn der Worker seinen eigenen
 * startet, während ein anderer (ein Vorschaubild im Regal) gerade endet; ohne Frist stünde dann ewig „Lade …“ da.
 */
const START_MS = 5000;

function openRemote(bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pdfhost.worker.js', import.meta.url), { type: 'module' });
    const late = setTimeout(() => { worker.terminate(); reject(Object.assign(new Error('PDF-Worker startet nicht'), { late: true })); }, START_MS);
    worker.onerror = (e) => { clearTimeout(late); worker.terminate(); reject(new Error(e.message || 'PDF-Worker startet nicht')); };
    worker.onmessage = (e) => {
      clearTimeout(late);
      if (e.data.started) return;
      if (e.data.sizes) { resolve(new RemotePages(worker, e.data)); return; }
      worker.terminate();
      reject(new Error(e.data.error || 'PDF-Worker startet nicht'));
    };
    worker.postMessage({ open: bytes });
  });
}

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<{numPages:number, sizes:Array<{w:number,h:number}>,
 *   render(page:number, scale:number, hide?:number[]):Promise<ImageBitmap>, marks(page:number):Promise<Array>,
 *   terms(page:number):Promise<{terms:Array, scan:boolean}>, getData():Promise<Uint8Array>, destroy():void}>}
 */
export async function openPdf(bytes) {
  if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
    try { return await openRemote(bytes).catch((e) => { if (e.late) return openRemote(bytes); throw e; }); } catch (e) { console.warn('PDF wird im Hauptthread gezeichnet:', e.message); }
  }
  return PdfPages.open(bytes);
}
