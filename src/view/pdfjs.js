// pdf.js laden und Dokumente öffnen – eine Stelle für Spielansicht und „Noten einlesen“.
//
//  • wasmUrl: Decoder für JBIG2 und JPEG 2000. Ohne sie bleiben viele gescannte Noten (z. B. von IMSLP)
//    weiß, weil genau diese Bildformate darin stecken.
//  • standardFontDataUrl: Ersatz für nicht eingebettete Standardschriften.
//
// Läuft im Hauptthread und in einem Worker (pdfhost.worker.js).

const vendor = (p) => new URL(`../../vendor/pdfjs/${p}`, import.meta.url).href;
const IN_WORKER = typeof document === 'undefined';

let libPromise = null;
export function loadPdfjs() {
  if (!libPromise) {
    libPromise = import(vendor('pdf.min.mjs')).then((lib) => {
      // Im Worker kann pdf.js seinen eigenen Worker nicht selbst starten (es sucht `window`)
      if (IN_WORKER) lib.GlobalWorkerOptions.workerPort = new Worker(vendor('pdf.worker.min.mjs'), { type: 'module' });
      else lib.GlobalWorkerOptions.workerSrc = vendor('pdf.worker.min.mjs');
      return lib;
    });
    libPromise.catch(() => { libPromise = null; }); // nächster Versuch lädt neu
  }
  return libPromise;
}

/**
 * @param {Uint8Array|ArrayBuffer} bytes  wird kopiert (pdf.js übernimmt den Puffer)
 * @param {object} [extra]  weitere Optionen für getDocument
 */
export async function openPdfDocument(bytes, extra = {}) {
  const lib = await loadPdfjs();
  const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
  return lib.getDocument({
    data, isEvalSupported: false,
    standardFontDataUrl: vendor('standard_fonts/'),
    wasmUrl: vendor('wasm/'),
    ...extra,
  }).promise;
}
