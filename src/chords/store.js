/**
 * Leggio – eingefügte Lieder, nur in diesem Browser gespeichert (localStorage, Schlüssel leggio.songs).
 * Sie verlassen ihn nicht: kein Noten-Ordner, kein Export. Nur ein gekoppeltes Tablet zeigt die Klaviernoten, solange sie offen sind,
 * und die Titel, wenn es Stücke öffnen darf. Auch die Zwischenablage wandert so vom Regal
 * auf die Seite „Akkorde“ (takePaste).
 */
import { marked } from '../i18n.js';

const KEY = 'leggio.songs', HANDOVER = 'leggio.song.paste';

/** @returns {{id:string, at:number, title:string}[]} zuletzt benutzte zuerst */
export function loadSongs() {
  try { const all = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(all) ? all.filter((s) => s?.id && s.song?.sections) : []; } catch { return []; }
}
function write(all) {
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { throw new Error(marked('Der Speicher des Browsers ist voll. Lösche ein Lied, dann geht es wieder.')); }
}
export const saveSong = (entry) => write([{ ...entry, at: Date.now() }, ...loadSongs().filter((s) => s.id !== entry.id)]);
export const findSong = (id) => loadSongs().find((s) => s.id === id) || null;
export const deleteSong = (id) => write(loadSongs().filter((s) => s.id !== id));

/** @param {string[]} texts  Fassungen aus der Zwischenablage */
export const handPaste = (texts) => sessionStorage.setItem(HANDOVER, JSON.stringify(texts));
export function takePaste() {
  const t = sessionStorage.getItem(HANDOVER);
  sessionStorage.removeItem(HANDOVER);
  try { return JSON.parse(t); } catch { return null; }
}

/** Zwischenablage lesen: der reine Text und, wenn dabei, die kopierte Seite als Text. */
export function clipTexts(data) {
  const plain = data?.getData('text/plain') || '', html = data?.getData('text/html') || '';
  return [plain, html && htmlText(html)].filter((t) => t.trim());
}
const BLOCK = /^(?:address|article|aside|blockquote|dd|div|dl|dt|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tr|ul)$/;
function htmlText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'); // führt nichts aus und lädt nichts
  let out = '';
  const line = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const visit = (node, pre) => {
    if (node.nodeType === 3) { out += pre ? node.data : node.data.replace(/[ \t\r\n]+/g, ' '); return; }
    if (node.nodeType !== 1 || /^(?:script|style|svg|button|select|noscript|template)$/.test(node.localName)) return;
    if (node.localName === 'br') { out += '\n'; return; }
    const block = BLOCK.test(node.localName), space = /white-space:\s*(pre|break-spaces|normal|nowrap)/.exec(node.getAttribute('style') || '')?.[1];
    const keep = space ? /^(?:pre|break)/.test(space) : pre || node.localName === 'pre';
    if (block) line();
    node.childNodes.forEach((c) => visit(c, keep));
    if (block) line();
  };
  visit(doc.body, false);
  return out;
}
