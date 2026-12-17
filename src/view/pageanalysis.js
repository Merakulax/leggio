// Takt-Layout in der Spielansicht berechnen: jede PDF-Seite einmal in Analyseauflösung rendern,
// Notenlinien/Taktstriche finden (staffdetect) und die Takte der MusicXML zuordnen (assignMeasures).
// Dieselben Bausteine wie beim Einlesen, nur ohne Bearbeitung von Hand.

import { analyzePage, toGray } from '../omr/staffdetect.js';
import { assignMeasures } from '../omr/geometry.js';
import { extractNotes } from '../omr/notes.js';
import { buildMeasureLayout } from '../score/layout.js';

const ANALYSIS_WIDTH = 1800; // wie beim Einlesen: dafür sind die Schwellen der Erkennung ausgelegt

/**
 * @param {object} pdfDoc  pdf.js-Dokument (bleibt offen)
 * @param {string} xmlText MusicXML (partwise)
 * @param {{scoreKey?:string, onProgress?:(done:number,total:number)=>void, isCancelled?:()=>boolean}} [opts]
 * @returns {Promise<import('../score/layout.js').MeasureLayout|null>}
 */
export async function analyzePdfLayout(pdfDoc, xmlText, opts = {}) {
  const extracted = extractNotes(xmlText);
  const pages = [];
  const n = pdfDoc.numPages;
  for (let p = 1; p <= n; p++) {
    if (opts.isCancelled?.()) return null;
    const page = await pdfDoc.getPage(p);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: ANALYSIS_WIDTH / vp1.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    await page.render({ canvas, canvasContext: ctx, viewport: vp, background: 'rgb(255,255,255)' }).promise;
    const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const gray = { data: toGray(id.data, canvas.width, canvas.height), width: canvas.width, height: canvas.height };
    pages.push(analyzePage(gray));
    canvas.width = canvas.height = 0;
    opts.onProgress?.(p, n);
    // der Oberfläche zwischen zwei Seiten Luft lassen
    await new Promise((r) => setTimeout(r, 0));
  }
  const assignment = assignMeasures(pages, extracted);
  return buildMeasureLayout(pages, assignment, extracted, { source: 'berechnet', scoreKey: opts.scoreKey || '' });
}
