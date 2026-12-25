/**
 * Leggio – findet Texte im Quelltext, damit keiner ohne Übersetzung bleibt (test/i18n.test.mjs).
 *
 *   node tools/texte.mjs           was in src/i18n.en.js fehlt oder dort nicht mehr gebraucht wird
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** Seiten und Dateien, deren Texte jemand zu sehen bekommt. */
export const PAGES = ['index.html', 'einlesen.html'];
export const UI = [
  'src/app.js', 'src/library.js', 'src/ui/pult.js', 'src/ui/wo.js', 'src/view/followpanel.js', 'src/annot/annotations.js',
  'src/remote/host.js', 'src/remote/tablet.js', 'src/remote/link.js', 'src/remote/awake.js',
  'src/omr/studio.js', 'src/omr/editor.js',
];

/**
 * Alle Zeichenketten eines JavaScript-Texts, auch die in `${…}` verschachtelten.
 * @returns {{start:number, end:number, line:number, tag:string, key:string, template:boolean, before:string}[]}
 *   key: der Text, Platzhalter als {0}, {1} …; tag: Name vor einem Template (z. B. t); before: Quelltext davor
 */
export function literals(src) {
  const out = [];
  const lineAt = (i) => src.slice(0, i).split('\n').length;
  const unescape = (s) => s.replace(/\\(u\{([0-9a-f]+)\}|u([0-9a-f]{4})|x([0-9a-f]{2})|\n|.)/gi, (_, c, a, b, d) => {
    const hex = a || b || d;
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return { n: '\n', t: '\t', r: '\r', '\n': '' }[c] ?? c;
  });

  /** Code ab i bis zum Ende oder zur schließenden Klammer eines Platzhalters. */
  function code(i, inside) {
    let depth = 0, last = ''; // last: letztes Zeichen, das zählt; daran erkennt man, ob / eine Teilung ist
    while (i < src.length) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) return src.length; continue; }
      if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 2; continue; }
      if (c === '/' && (!/[\w$)\]]/.test(last) || /\b(return|typeof|case|in|of)\s*$/.test(src.slice(Math.max(0, i - 8), i)))) { i = regex(i); last = ')'; continue; }
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (src[j] !== c) j += src[j] === '\\' ? 2 : 1;
        out.push({ start: i, end: j + 1, line: lineAt(i), tag: '', key: unescape(src.slice(i + 1, j)), template: false, before: src.slice(Math.max(0, i - 60), i) });
        i = j + 1; last = ')'; continue;
      }
      if (c === '`') { i = template(i); last = ')'; continue; }
      if (c === '{') depth++;
      if (c === '}') { if (inside && !depth) return i; depth--; }
      if (/\S/.test(c)) last = c;
      i++;
    }
    return i;
  }
  function regex(i) {
    let set = false;
    for (i++; src[i] !== '/' || set; i++) {
      if (src[i] === '\\') i++;
      else if (src[i] === '[') set = true;
      else if (src[i] === ']') set = false;
    }
    return i + 1;
  }
  function template(i) {
    const start = i, tag = /([\w$]+)$/.exec(src.slice(Math.max(0, i - 20), i))?.[1] || '';
    const entry = { start, end: 0, line: lineAt(i), tag, key: '', template: true, before: src.slice(Math.max(0, i - 60), i) };
    out.push(entry);
    let n = 0;
    for (i++; src[i] !== '`';) {
      if (src[i] === '\\') { entry.key += unescape(src.slice(i, i + 2)); i += 2; } else if (src[i] === '$' && src[i + 1] === '{') { entry.key += `{${n++}}`; i = code(i + 2, true) + 1; } else entry.key += src[i++];
    }
    entry.end = i + 1;
    return i + 1;
  }
  code(0, false);
  return out;
}
