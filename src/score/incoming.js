/**
 * Leggio – MusicXML, die von außen kommt, etwa aus einem KI-Chat: aus eingefügtem Text herauslösen und nachrechnen,
 * ob die Takte aufgehen. Läuft ohne DOM (Node und Browser).
 */
import { decodeEntities } from './musicxml.js';
import { checkRhythm, lengthMark } from './rhythmcheck.js';

/**
 * MusicXML in eingefügtem Text finden. Davor und danach darf anderes stehen, zum Beispiel der Satz des Chats.
 * @param {string[]} texts  Fassungen aus der Zwischenablage
 * @returns {{xml:string, title:string}|{cut:true}|null}  cut: der Anfang ist da, das Ende fehlt; null: keine MusicXML
 */
export function pastedScore(texts) {
  let cut = false;
  for (const text of texts) {
    const start = /<score-(?:partwise|timewise)(?=[\s>])/.exec(text);
    if (!start) continue;
    const close = `</${start[0].slice(1)}>`, end = text.indexOf(close, start.index);
    if (end < 0) { cut = true; continue; }
    const xml = text.slice(start.index, end + close.length);
    const name = ['work-title', 'movement-title'].map((tag) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1]).map((t) => decodeEntities(t || '').trim()).find((t) => /[\p{L}\p{N}]/u.test(t));
    return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n${xml}\n`, title: name || '' };
  }
  return cut ? { cut: true } : null;
}

/**
 * Takte, deren Länge nicht zur Taktart passt. Auftakt, Schlusstakt und geteilte Takte zählen nicht.
 * @returns {{mi:number, number:string, mark:string, reason:string}[]}  mark: „+1/8“, „−1/4“ oder „leer“
 */
export function offBars(xml) {
  return checkRhythm(xml).measures.map((m) => ({ mi: m.index, number: m.number, mark: lengthMark(m), reason: m.reason })).filter((m) => m.mark);
}
