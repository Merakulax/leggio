/**
 * Leggio – Spielanweisungen auf den Seiten einer PDF finden. Was als Schrift in der Datei steht, liest pdf.js; auf Scans
 * und für Handschrift liest Tesseract (vendor/tesseract), auf diesem Gerät: Es geht nichts ins Netz.
 *
 * Tesseract bekommt nie die ganze Seite, nur die Stellen, die nach Wörtern aussehen (src/omr/scanwords.js), und sein
 * Ergebnis zählt nur, wenn das Wörterbuch es kennt (readScanned).
 *
 * @typedef {{ids:string[], text:string, whole:boolean, box:[number, number, number, number], hand?:boolean}} PageTerm
 *   box: links, oben, rechts, unten als Anteil der Seite; hand: von Hand geschrieben
 */
import { inkPath } from '../annot/ink.js';
import { readScanned } from '../score/terms.js';
import { openAnalysis } from './pageanalysis.js';

/** Erhöhen, wenn sich die Suche ändert: Dann werden gespeicherte Seiten neu gelesen. */
export const WORDS_VERSION = 1;
const WIDTH = 2400;                      // Pixel je Seite; mit 1800 gehen kleine Kursivwörter verloren
const SPACE = 0.0075;                    // Linienabstand als Anteil der Seitenbreite, wo ihn niemand gemessen hat
const PARTS = {
  worker: new URL('../../vendor/tesseract/worker.min.js', import.meta.url),
  core: new URL('../../vendor/tesseract/tesseract-core-simd-lstm.wasm.js', import.meta.url),
  words: new URL('../../vendor/tesseract/ita.traineddata.gz', import.meta.url),
};

/** Tesseract starten; Italienisch, denn so heißen die meisten Anweisungen. */
async function startReader() {
  const { default: tesseract } = await import('../../vendor/tesseract/tesseract.esm.min.js');
  const worker = await tesseract.createWorker('ita', 1, {
    workerPath: PARTS.worker.href, corePath: PARTS.core.href, langPath: PARTS.words.href.replace(/\/[^/]*$/, ''), workerBlobURL: false, cacheMethod: 'none',
  }, { user_words_suffix: '' }); // sonst sucht es eine Wortliste, die es nicht gibt, und meldet das als Fehler
  await worker.setParameters({ tessedit_pageseg_mode: '6', user_defined_dpi: '300' }); // 6: ein Block mit gleich großen Zeilen
  return worker;
}

/** Graue Bildpunkte → Leinwand, so nimmt Tesseract sie an */
function canvasOf({ data, width, height }) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d'), img = ctx.createImageData(width, height);
  for (let i = 0; i < data.length; i++) { img.data[4 * i] = img.data[4 * i + 1] = img.data[4 * i + 2] = data[i]; img.data[4 * i + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

const r4 = (v) => Math.round(v * 1e4) / 1e4;
const overlap = (a, b) => Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1]);

export function createTermReader(pdf) {
  let analysis = null, reader = null;
  const ask = (op, args, transfer) => (analysis ||= openAnalysis()).call(op, args, transfer);

  /** Weiße Blätter mit Wörtern lesen; w, h: Größe der Seite, von der sie stammen. */
  async function read(sheets, w, h) {
    const out = [];
    for (const sheet of sheets) {
      const { data } = await (await (reader ||= startReader())).recognize(canvasOf(sheet), {}, { blocks: true, text: false });
      for (const line of (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines))) {
        const hit = readScanned(line.text, { hand: sheet.hand }), y = (line.bbox.y0 + line.bbox.y1) / 2;
        const row = hit && sheet.rows.find((r) => y > r.y0 - sheet.pad / 2 && y < r.y1 + sheet.pad / 2);
        if (!row) continue;
        const x0 = row.x + line.bbox.x0 - sheet.pad, x1 = row.x + line.bbox.x1 - sheet.pad;
        out.push({ ids: hit.entries.map((e) => e.id), text: hit.text, whole: hit.whole, box: [x0 / w, row.y / h, x1 / w, (row.y + row.y1 - row.y0) / h].map(r4), ...(sheet.hand ? { hand: true } : {}) });
      }
    }
    return out;
  }

  return {
    /** @returns {Promise<{terms:PageTerm[], scan:boolean}>}  was als Schrift in der Datei steht */
    printed: (page) => pdf.terms(page),

    /** Wörter aus dem Bild einer Seite, Druck und farbige Handschrift. @returns {Promise<PageTerm[]>} */
    async scanned(page, printed = []) {
      const bitmap = await pdf.render(page, WIDTH / pdf.sizes[page - 1].w), { width, height } = bitmap;
      const found = await read(await ask('words', [bitmap], [bitmap]), width, height);
      return found.filter((t) => !printed.some((p) => overlap(p.box, t.box)));
    },

    /**
     * Was mit dem Stift in Leggio geschrieben wurde.
     * @param {object[]} strokes  Eintragungen der Seite (kind 'ink')  @param {number} [spacing]  Linienabstand als Anteil der Seitenbreite
     * @returns {Promise<PageTerm[]>}
     */
    async own(page, strokes, spacing = SPACE) {
      const size = pdf.sizes[page - 1], width = WIDTH, height = Math.round((WIDTH * size.h) / size.w);
      const canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); ctx.fillStyle = '#000';
      for (const s of strokes) {
        ctx.setTransform(width / 1000, 0, 0, width / 1000, s.anchor.x * width, s.anchor.y * height);
        ctx.fill(new Path2D(inkPath(s)));
      }
      const bitmap = await createImageBitmap(canvas);
      return read(await ask('ownWords', [bitmap, spacing * width], [bitmap]), width, height);
    },

    close() {
      analysis?.close(); analysis = null;
      reader?.then((w) => w.terminate(), () => {}); reader = null;
    },
  };
}
