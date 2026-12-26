/**
 * Leggio – Vorschaubild einer Notendatei ohne PDF (MusicXML, MXL, capella, MIDI): der Anfang, gesetzt wie auf einer gedruckten Seite.
 */

import { hashBytes } from '../annot/storage.js';
import { readScoreText } from '../score/musicxml.js';
import { dropHiddenRows } from '../score/rows.js';
import { firstMeasures } from '../score/excerpt.js';
import { loadOsmd, nameChords } from './xmlview.js';

const PAGE = 1190;   // Seitenbreite bei Zoom 1: So stehen die Noten so dicht wie auf einem A4-Blatt
const RATIO = 1.42;  // Höhe zu Breite, mehr ist im Regal nie zu sehen
const MEASURES = 32; // füllen eine Seite; das ganze Stück zu setzen, hielte das Regal sekundenlang an

/**
 * @param {Uint8Array} bytes
 * @param {{midi?:boolean, capx?:boolean, title:string, width:number, edited?:(hash:string) => Promise<string|undefined>}} o
 *   width: Breite in Bildpunkten, edited: die in Leggio bearbeitete Fassung zu einer Datei
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function drawScoreCover(bytes, { midi, capx, title, width, edited }) {
  let xml;
  if (midi) xml = (await import('../score/writer.js')).midiToMusicXML(bytes, { title });
  else xml = (await edited?.(await hashBytes(bytes))) || await (capx ? (await import('../score/capella.js')).capxToMusicXML(bytes) : readScoreText(bytes));
  xml = firstMeasures(xml, MEASURES);
  try { xml = dropHiddenRows(xml); } catch { /* dann mit den leeren Zeilen */ }

  const lib = await loadOsmd(), host = document.createElement('div'), dpr = window.devicePixelRatio || 1; // OSMD zeichnet selbst in Gerätepixeln
  host.style.cssText = `position: fixed; left: 0; top: 0; width: ${width / dpr}px; visibility: hidden; pointer-events: none;`;
  document.body.append(host);
  try {
    const osmd = new lib.OpenSheetMusicDisplay(host, {
      autoResize: false, backend: 'canvas', drawCredits: false, drawTitle: true, drawSubtitle: true, drawComposer: true, drawPartNames: false,
      drawPartAbbreviations: false, drawMeasureNumbers: false, pageFormat: 'Endless', disableCursor: true, stretchLastSystemLine: false,
      autoGenerateMultipleRestMeasuresFromRestMeasures: false,
    });
    nameChords(osmd.EngravingRules);
    await osmd.load(xml, title);
    osmd.Zoom = width / dpr / PAGE;
    osmd.render();
    const drawn = host.querySelector('canvas'), out = document.createElement('canvas');
    out.width = Math.round(width);
    out.height = Math.round(width * RATIO);
    const g = out.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(drawn, 0, 0);
    return out;
  } finally { host.remove(); }
}
