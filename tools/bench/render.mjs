/**
 * Leggio-Benchmark – PDF-Seiten in Node rendern und analysieren (wie „Noten einlesen“ im Browser).
 *
 * Im Browser rendert pdf.js aus vendor/pdfjs. In Node braucht es die „legacy“-Ausgabe von pdf.js
 * (npm-Paket pdfjs-dist, gleiche Version 6.5.438) und eine Canvas-Implementierung (@napi-rs/canvas).
 * Beide stehen in package.json unter optionalDependencies und kommen mit `npm install`.
 *
 * Alles in Pixeln des Analysebildes (1800 px breit, wie ANALYSIS_WIDTH in src/omr/studio.js), damit
 * Pixelprüfung, Overlay und Ausschnitte genau so aussehen wie in der App.
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toGray, analyzePage } from '../../src/omr/staffdetect.js';
import { drawOverlay } from '../../src/omr/overlay.js';

export const ANALYSIS_WIDTH = 1800;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let libs = null;
/** pdf.js (legacy) und Canvas laden; ohne die Pakete eine klare Meldung. */
export async function loadRenderLibs() {
  if (libs) return libs;
  const req = createRequire(join(ROOT, 'package.json'));
  let canvas, pdfjs;
  try { canvas = req('@napi-rs/canvas'); } catch (e) {
    throw new Error(`Paket @napi-rs/canvas fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen.`);
  }
  try {
    pdfjs = await import(pathToFileURL(req.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
  } catch (e) {
    throw new Error(`Paket pdfjs-dist fehlt (${e.code || e.message}). Einmal „npm install“ im Leggio-Ordner ausführen.`);
  }
  const pkg = dirname(req.resolve('pdfjs-dist/package.json'));
  // wasm: Bild-Dekoder für Fax- (CCITT/JBIG2) und JPEG-2000-Scans. Ohne sie bleibt so eine Seite
  // weiß, ohne Fehlermeldung – typisch für IMSLP-Scans.
  libs = { canvas, pdfjs, fonts: join(pkg, 'standard_fonts') + '/', wasm: join(pkg, 'wasm') + '/' };
  return libs;
}

/** Sind die Render-Pakete installiert? (für Tests: sonst überspringen) */
export async function renderAvailable() {
  try { await loadRenderLibs(); return true; } catch { return false; }
}

/**
 * PDF → Seiten mit Graubild und Analyse (Notenlinien, Systeme, Taktkästen).
 * @param {Uint8Array} bytes
 * @param {{width?:number, pages?:number[]|null}} [o] pages = 1-basierte Auswahl (Standard alle)
 * @returns {Promise<Array<{num:number,width:number,height:number,gray:{data:Uint8Array,width:number,height:number},analysis:object}>>}
 */
export async function renderPdf(bytes, { width = ANALYSIS_WIDTH, pages: only = null } = {}) {
  const { canvas: C, pdfjs, fonts, wasm } = await loadRenderLibs();
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, standardFontDataUrl: fonts, wasmUrl: wasm, verbosity: 0 });
  const doc = await task.promise;
  const out = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      if (only && !only.includes(p)) continue;
      const page = await doc.getPage(p);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: width / vp1.width });
      const cv = C.createCanvas(Math.round(vp.width), Math.round(vp.height));
      const ctx = cv.getContext('2d');
      await page.render({ canvas: cv, canvasContext: ctx, viewport: vp, background: 'rgb(255,255,255)' }).promise;
      const id = ctx.getImageData(0, 0, cv.width, cv.height);
      const gray = { data: toGray(id.data, cv.width, cv.height), width: cv.width, height: cv.height };
      out.push({ num: p, width: cv.width, height: cv.height, gray, analysis: analyzePage(gray) });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return out;
}

/** Graubild (ganz oder Ausschnitt) auf eine neue Canvas zeichnen, optional skaliert. */
function grayToCanvas(gray, { x0 = 0, y0 = 0, w = gray.width, h = gray.height, scale = 1 } = {}) {
  const { canvas: C } = libs;
  const src = C.createCanvas(w, h);
  const sctx = src.getContext('2d');
  const id = sctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const gy = y0 + y;
    for (let x = 0; x < w; x++) {
      const gx = x0 + x;
      const v = gx >= 0 && gy >= 0 && gx < gray.width && gy < gray.height ? gray.data[gy * gray.width + gx] : 255;
      const o = (y * w + x) * 4;
      id.data[o] = id.data[o + 1] = id.data[o + 2] = v; id.data[o + 3] = 255;
    }
  }
  sctx.putImageData(id, 0, 0);
  if (scale === 1) return src;
  const dst = C.createCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
  const dctx = dst.getContext('2d');
  dctx.fillStyle = '#fff'; dctx.fillRect(0, 0, dst.width, dst.height);
  dctx.drawImage(src, 0, 0, dst.width, dst.height);
  return dst;
}

const encode = (cv, type) => (type === 'jpeg' ? cv.toBuffer('image/jpeg', 85) : cv.toBuffer('image/png'));
const asBlock = (buf, type) => ({ type: 'image', mediaType: type === 'jpeg' ? 'image/jpeg' : 'image/png', data: buf.toString('base64') });

/** Ganze Seite als PNG-Datei-Inhalt (für homr). */
export async function pagePng(pg, { scale = 1 } = {}) {
  await loadRenderLibs();
  return encode(grayToCanvas(pg.gray, { scale }), 'png');
}

/**
 * Ausschnitt eines Systems wie cropSystem() in studio.js (max. 1500 px breit), optional mit Overlay.
 * @returns {{image:{type:'image',mediaType,data}, x0:number, y0:number, w:number, h:number}}
 */
export async function cropSystem(pg, sys, { overlay = false, placed = [], maxWidth = 1500, type = 'png' } = {}) {
  await loadRenderLibs();
  const s = sys.spacing;
  const x0 = Math.max(0, Math.round(sys.x0 - 2 * s)), x1 = Math.min(pg.width, Math.round(sys.x1 + 1.5 * s));
  const y0 = Math.max(0, Math.round(sys.top - 4.5 * s)), y1 = Math.min(pg.height, Math.round(sys.bottom + 4 * s));
  const w = x1 - x0, h = y1 - y0;
  const scale = Math.min(1, maxWidth / w);
  const cv = grayToCanvas(pg.gray, { x0, y0, w, h, scale });
  if (overlay) {
    const ctx = cv.getContext('2d');
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-x0, -y0);
    drawOverlay(ctx, placed, { opacity: 0.8, labels: false, boxes: true });
    ctx.restore();
  }
  return { image: asBlock(encode(cv, type), type), x0, y0, w, h };
}

/**
 * Takt-Ausschnitt: Systemkopf (Schlüssel, Tonart) + genau ein Takt, hochaufgelöst (bis zu 3× der
 * Analyseauflösung, höchstens `maxWidth`). So hat ein Takt nicht ~300 px wie im System-Ausschnitt,
 * sondern ein Vielfaches – wie die Streifen im Vorabscan.
 * @param {object} pg   Seite aus renderPdf
 * @param {object} sys  System (analysis.systems[k])
 * @param {{x0:number,x1:number}} box  Taktkasten in Pixeln
 * headerX1: rechtes Ende des Systemkopfs (vor der ersten Note des Systems); sonst Schätzung 7 Linienabstände
 */
export async function cropMeasure(pg, sys, box, { maxWidth = 1400, maxScale = 3, type = 'png', placed = null, headerX1 = null } = {}) {
  await loadRenderLibs();
  const { canvas: C } = libs;
  const s = sys.spacing;
  const y0 = Math.max(0, Math.round(sys.top - 4.5 * s)), y1 = Math.min(pg.height, Math.round(sys.bottom + 4 * s));
  const h = y1 - y0;
  const mx0 = Math.max(0, Math.round(box.x0 - 1.2 * s)), mx1 = Math.min(pg.width, Math.round(box.x1 + 1.2 * s));
  const firstInSystem = Math.abs(box.x0 - sys.x0) < 2 * s;
  // Kopf nur dazunehmen, wenn der Takt nicht ohnehin am Systemanfang steht
  const hx0 = Math.max(0, Math.round(sys.x0 - 2 * s));
  const hx1 = Math.min(pg.width, Math.round(Math.max(sys.x0 + 3 * s, Math.min(sys.x0 + 9 * s, headerX1 ?? sys.x0 + 7 * s))));
  const parts = firstInSystem ? [[Math.min(hx0, mx0), mx1]] : [[hx0, hx1], [mx0, mx1]];
  const gap = firstInSystem ? 0 : Math.round(1.5 * s);
  const wTotal = parts.reduce((a, [a0, a1]) => a + (a1 - a0), 0) + gap;
  const scale = Math.min(maxScale, maxWidth / wTotal);
  const cv = C.createCanvas(Math.round(wTotal * scale), Math.round(h * scale));
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  let dx = 0;
  for (const [k, [a0, a1]] of parts.entries()) {
    const piece = grayToCanvas(pg.gray, { x0: a0, y0, w: a1 - a0, h, scale });
    ctx.drawImage(piece, Math.round(dx * scale), 0);
    if (k === 0 && parts.length > 1) {
      // Trennstrich zwischen Kopf und Takt, damit das Modell keinen Taktstrich hineinliest
      ctx.fillStyle = 'rgba(40,90,220,0.35)';
      ctx.fillRect(Math.round((dx + (a1 - a0) + gap / 2) * scale) - 2, 0, 4, cv.height);
    }
    dx += (a1 - a0) + gap;
  }
  if (placed) {
    // Overlay nur über dem Taktteil
    const off = firstInSystem ? 0 : (parts[0][1] - parts[0][0]) + gap;
    const a0 = firstInSystem ? parts[0][0] : parts[1][0];
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(off - a0, -y0);
    drawOverlay(ctx, placed, { opacity: 0.8, labels: false, boxes: false });
    ctx.restore();
  }
  return { image: asBlock(encode(cv, type), type), scale, w: cv.width, h: cv.height };
}

/**
 * Streifen für den Vorabscan (PR 7): Seiten wählen, in Streifen ohne zerschnittene Systeme teilen,
 * höchstens 12 Streifen als JPEG. Nutzt src/omr/prescan.js, wenn vorhanden; sonst gleichwertiger Ersatz.
 */
export async function prescanBands(pages, { maxPages = 4, maxBands = 12, maxH = 1100 } = {}) {
  await loadRenderLibs();
  let helpers = null;
  try { helpers = await import('../../src/omr/prescan.js'); } catch { /* PR 7 noch nicht gemergt */ }
  const pickPages = helpers?.pickPages || fallbackPickPages;
  const planBands = helpers?.planBands || ((height) => {
    const n = Math.max(1, Math.ceil(height / maxH));
    return Array.from({ length: n }, (_, i) => ({ y0: Math.round((i * height) / n), y1: Math.round(((i + 1) * height) / n) }));
  });
  const limitBands = helpers?.limitBands || ((perPage, max) => perPage.flatMap(({ page, bands }) => bands.map((b) => ({ page, ...b }))).slice(0, max));
  // Seiten ohne Systeme (Titelblatt) nicht verschwenden
  const withMusic = pages.filter((p) => p.analysis.systems.length);
  const pool = withMusic.length ? withMusic : pages;
  const chosen = pickPages(pool.length, maxPages).map((i) => pool[i - 1]);
  const perPage = chosen.map((pg) => ({ page: pg.num, bands: planBands(pg.height, pg.analysis.systems, maxH) }));
  const bands = limitBands(perPage, maxBands);
  return bands.map((b) => {
    const pg = pages.find((p) => p.num === b.page);
    const cv = grayToCanvas(pg.gray, { x0: 0, y0: b.y0, w: pg.width, h: b.y1 - b.y0 });
    return { page: b.page, y0: b.y0, y1: b.y1, image: asBlock(encode(cv, 'jpeg'), 'jpeg') };
  });
}

function fallbackPickPages(numPages, max) {
  if (numPages <= max) return Array.from({ length: numPages }, (_, i) => i + 1);
  const out = new Set([1]);
  for (let k = 1; k < max; k++) out.add(1 + Math.round((k * (numPages - 1)) / (max - 1)));
  return [...out].sort((a, b) => a - b);
}
