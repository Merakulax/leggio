// PDF im Hintergrund öffnen und zeichnen (siehe pdfhost.js). pdf.js erwartet eine Browser-Seite; im
// Worker bekommt es Ersatz für das, was es davon wirklich braucht.

import { PdfPages } from './pdfpages.js';
import { loadPdfjs } from './pdfjs.js';

const workerDocument = {
  fonts: self.fonts, // eingebettete Schriften
  createElement(name) {
    if (name === 'canvas') return new OffscreenCanvas(1, 1);
    throw new Error(`<${name}> gibt es im Worker nicht`);
  },
};

// Filter (Graustufen-Masken u. Ä.) macht pdf.js mit SVG-Elementen, die es ohne Seite nicht gibt. Bei
// 'none' rechnet es dasselbe Pixel für Pixel.
class NoFilters {
  addFilter() { return 'none'; }
  addHCMFilter() { return 'none'; }
  addAlphaFilter() { return 'none'; }
  addLuminosityFilter() { return 'none'; }
  addKnockoutFilter() { return 'none'; }
  addHighlightHCMFilter() { return 'none'; }
  addSelectionHCMFilter() { return 'none'; }
  addSelectionFilter() { return 'none'; }
  createSelectionStyle() { return null; }
  destroy() {}
}

// Schriften und wasm-Decoder nachladen (die Vorgabe von pdf.js rechnet Adressen gegen document.baseURI)
class Fetcher {
  constructor(urls) { this.urls = urls; }
  async fetch({ kind, filename }) {
    const r = await fetch(`${this.urls[kind]}${filename}`);
    if (!r.ok) throw new Error(`${filename}: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }
}

let pages = null;
self.onmessage = async (e) => {
  const { open, id, page, scale, hide, marks, terms, bytes } = e.data;
  try {
    if (open) {
      if (!self.fonts) throw new Error('keine Schriften im Worker');
      await loadPdfjs();
      self.postMessage({ started: true }); // ab hier darf es dauern, siehe START_MS in pdfhost.js
      pages = await PdfPages.open(open, { ownerDocument: workerDocument, FilterFactory: NoFilters, BinaryDataFactory: Fetcher });
      self.postMessage({ sizes: pages.sizes });
      return;
    }
    if (marks) { self.postMessage({ id, result: await pages.marks(marks) }); return; }
    if (terms) { self.postMessage({ id, result: await pages.terms(terms) }); return; }
    const result = bytes ? await pages.getData() : await pages.render(page, scale, hide);
    self.postMessage({ id, result }, [bytes ? result.buffer : result]);
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
