// Takt-Layout in der Spielansicht berechnen: jede PDF-Seite einmal in Analyseauflösung rendern,
// Notenlinien/Taktstriche finden (staffdetect) und die Takte der MusicXML zuordnen (assignMeasures).
// Dieselben Bausteine wie beim Einlesen, nur ohne Bearbeitung von Hand. Gerechnet wird in einem Worker,
// damit man währenddessen schon wischen und schreiben kann.

import { marked } from '../i18n.js';
import { createAnalysis } from './analysis.js';

const ANALYSIS_WIDTH = 1800; // wie beim Einlesen: dafür sind die Schwellen der Erkennung ausgelegt

/** { call(op, args, transfer), close() } – im Worker, oder im Hauptthread, falls es keinen Worker gibt. */
export function openAnalysis() {
  let worker = null;
  try { worker = new Worker(new URL('./analysis.worker.js', import.meta.url), { type: 'module' }); } catch { /* ohne Worker */ }
  if (!worker) {
    const run = createAnalysis();
    return { call: async (op, args) => run[op](...args), close() {} };
  }
  let n = 0;
  const waiting = new Map();
  const failAll = (msg) => { for (const w of waiting.values()) w.reject(new Error(msg)); waiting.clear(); };
  worker.onmessage = (e) => {
    const w = waiting.get(e.data.id);
    waiting.delete(e.data.id);
    if (e.data.ok) w?.resolve(e.data.value); else w?.reject(new Error(e.data.error));
  };
  worker.onerror = (e) => failAll(e.message || marked('Takt-Suche im Hintergrund abgebrochen'));
  return {
    call: (op, args, transfer = []) => new Promise((resolve, reject) => {
      waiting.set(++n, { resolve, reject });
      worker.postMessage({ id: n, op, args }, transfer);
    }),
    close() { worker.terminate(); failAll('abgebrochen'); },
  };
}

/**
 * @param {object} pdf  geöffnete PDF (pdfhost.js, bleibt offen)
 * @param {string} xmlText MusicXML (partwise)
 * @param {{scoreKey?:string, onProgress?:(done:number,total:number)=>void, isCancelled?:()=>boolean, beforePage?:()=>Promise<void>}} [opts]
 *   beforePage: vor jeder Seite abwarten (die sichtbaren Seiten sollen Vorrang beim Zeichnen haben)
 * @returns {Promise<import('../score/layout.js').MeasureLayout|null>}
 */
export async function analyzePdfLayout(pdf, xmlText, opts = {}) {
  const analysis = openAnalysis();
  const n = pdf.numPages;
  try {
    for (let p = 1; p <= n; p++) {
      await opts.beforePage?.();
      if (opts.isCancelled?.()) return null;
      const bitmap = await pdf.render(p, ANALYSIS_WIDTH / pdf.sizes[p - 1].w);
      await analysis.call('page', [bitmap], [bitmap]);
      opts.onProgress?.(p, n);
    }
    if (opts.isCancelled?.()) return null;
    return await analysis.call('layout', [xmlText, opts.scoreKey || '']);
  } finally {
    analysis.close();
  }
}
