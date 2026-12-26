/**
 * Leggio – findet alle Texte, die jemand zu sehen bekommt, damit keiner ohne Übersetzung bleibt.
 *
 *   node tools/texte.mjs           was in src/i18n.en.js fehlt, nicht mehr gebraucht wird oder nicht passt,
 *                                  und deutsche Texte im Code, die nicht durch tr gehen
 *   node tools/texte.mjs --alle    alle Texte mit ihrer Stelle
 *
 * Das Gleiche prüft test/i18n.test.mjs bei jedem „npm test“.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tidy, WORDS } from '../src/i18n.js';
import { EN } from '../src/i18n.en.js';
import { ORTE } from '../src/ui/wo.js';

const ROOT = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

export const PAGES = ['index.html', 'einlesen.html', 'akkorde.html', 'bearbeiten.html'];
/** Server-Teile, deren Meldungen in der Oberfläche landen. */
const SERVER = ['tools/api.mjs', 'tools/audiveris.mjs', 'tools/homr.mjs', 'tools/library.mjs', 'tools/tablet.mjs', 'tools/netz.mjs', 'tools/prescan.mjs', 'tools/prompts.mjs'];
/** Hier wird nichts angezeigt: Wörterbuch, Kurzschrift für Noten, Fehler für Entwickler, deutsche Wörter zum Erkennen (Tempo, Spielweise, Lautstärke), Begriffe mit beiden Sprachen in der Datei selbst. */
const SILENT = ['src/i18n.js', 'src/i18n.en.js', 'src/ui/wo.js', 'src/input/detector.js', 'src/view/pdfhost.worker.js', 'src/score/tempomap.js', 'src/score/swing.js', 'src/score/dynamics.js', 'src/score/glossary.js', 'src/score/termsound.js', 'src/learn/notation.js'];
export const FILES = [...readdirSync(new URL('src/', ROOT), { recursive: true }).map((f) => `src/${String(f).replaceAll('\\', '/')}`).filter((f) => f.endsWith('.js') && !SILENT.includes(f)), ...SERVER];

/**
 * Alle Zeichenketten eines JavaScript-Texts, auch die in `${…}` verschachtelten.
 * @returns {{start:number, end:number, line:number, tag:string, key:string, template:boolean, before:string}[]}
 *   key: der Text, Platzhalter als {0}, {1} …; tag: Name vor einem Template (z. B. tr); before: Quelltext davor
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

const LETTER = /[a-zäöüß]/i; // was ausdrücklich durch tr geht, zählt auch mit einem: „T. {0}“
const hasWords = (key) => WORDS.test(key.replace(/\{\d+\}/g, ''));

/** Texte einer JavaScript-Datei: tr`…`, tr('…'), say('…'), alles in marked(…) und jede Fehlermeldung. */
function* fromCode(src) {
  const all = literals(src);
  const spans = [];
  for (const m of src.matchAll(/\bmarked\(/g)) {
    let depth = 0, i = m.index + m[0].length - 1;
    for (const inner = all.filter((l) => l.start > i); i < src.length; i++) {
      const l = inner.find((x) => x.start === i);
      if (l) { i = l.end - 1; continue; }
      if (src[i] === '(') depth++;
      if (src[i] === ')' && !--depth) break;
    }
    spans.push([m.index, i]);
  }
  for (const l of all) {
    const called = l.tag === 'tr' || /(^|[^.\w$])(tr|say)\($/.test(l.before);
    const property = /[{,]\s*$/.test(l.before) && /^\s*:/.test(src.slice(l.end)); // { '16th': 'Sechzehntel' }
    const error = /\b(Error|httpError)\([^;]*$/.test(l.before) && !/(\.test\(|=== )$/.test(l.before);
    const marked = !property && spans.some(([a, b]) => l.start > a && l.end <= b);
    if ((called || marked || (error && !l.tag)) && (hasWords(l.key) || (called && LETTER.test(l.key)))) yield { key: l.key, line: l.line };
  }
}

/** Texte einer HTML-Seite, aufgeteilt wie in translatePage (src/i18n.js). */
function* fromPage(html) {
  const decode = (s) => s.replace(/&(quot|lt|gt|amp|nbsp);/g, (_, n) => ({ quot: '"', lt: '<', gt: '>', amp: '&', nbsp: '\u00a0' }[n]));
  const lineAt = (i) => html.slice(0, i).split('\n').length;
  const tags = /<!--[^]*?-->|<!doctype[^>]*>|<(script|style|svg)\b[^>]*>[^]*?<\/\1>|<(\/?)([a-z][\w-]*)((?:"[^"]*"|[^>"])*)>/gi;
  const attrs = (text, at) => [...text.matchAll(/\b(title|aria-label|placeholder)="([^"]*)"/g)].map((a) => ({ key: tidy(decode(a[2])), line: lineAt(at) }));
  let last = 0;
  for (let m; (m = tags.exec(html));) {
    yield { key: tidy(decode(html.slice(last, m.index))), line: lineAt(last) };
    last = tags.lastIndex;
    if (!m[3] || m[2]) continue;
    yield* attrs(m[4], m.index);
    if (m[3] !== 'p') continue;
    const end = html.indexOf('</p>', last), body = html.slice(last, end);
    const inside = [...body.matchAll(/<([a-z][\w-]*)/g)].map((x) => x[1]);
    if (!inside.length || !inside.every((n) => /^(b|a|code|small)$/.test(n))) continue;
    yield { key: tidy(body), line: lineAt(last) };
    last = tags.lastIndex = end;
  }
}

/** Jeder Text, für den es eine Übersetzung geben muss → Stellen, an denen er vorkommt. @returns {Map<string, string[]>} */
export function texts() {
  const out = new Map();
  const add = (key, where) => { if (LETTER.test(key)) out.set(key, [...(out.get(key) || []), where]); };
  for (const f of PAGES) for (const { key, line } of fromPage(read(f))) if (hasWords(key)) add(key, `${f}:${line}`);
  for (const f of FILES) for (const { key, line } of fromCode(read(f))) add(key, `${f}:${line}`);
  for (const f of ['src/ui/wo.js']) for (const { key, line } of fromCode(read(f))) add(key, `${f}:${line}`);
  for (const [group, rows] of ORTE) {
    add(group, 'src/ui/wo.js (ORTE)');
    for (const [name, place, key, , , more] of rows) for (const s of [name, place, key, more]) if (hasWords(s || '')) add(s, 'src/ui/wo.js (ORTE)');
  }
  return out;
}

const holes = (s) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort().join(' ');
/** @returns {{missing:[string, string[]][], unused:string[], uneven:string[]}} uneven: andere Platzhalter als das Original */
export function check() {
  const all = texts();
  return {
    missing: [...all].filter(([key]) => !Object.hasOwn(EN, key)),
    unused: Object.keys(EN).filter((key) => !all.has(key)),
    uneven: Object.entries(EN).filter(([key, en]) => holes(key) !== holes(en)).map(([key]) => key),
  };
}

const GERMAN = /[äöüß„]|\b(und|oder|der|die|das|den|nicht|ist|sind|ein|eine|kein|keine|mit|von|für|wird|hat|im|zu|noch|Takt|Seite|Note|Noten|Datei|Zeile|Stimme)\b/;
/** Deutsch, das niemand in der Oberfläche liest: Prompt-Texte, Prüfstand, interne Schlüssel. */
const INTERNAL = [/^\{0\}\|groß$/, /^zusätzlicher Takt$/, /^Takt fehlt$/, /^loadScoreFile: /, /^Measure text: /, /^Zeile \{0\}: leer$/, /^Zeile \{0\}, Stimme \{1\}: \{2\}$/, /^Bild [12] – /];
/** Zeichenketten im Code, die deutsch aussehen und keine Übersetzung haben. @returns {[string, string][]} [Text, Stelle] */
export function unwrapped() {
  const all = texts(), out = [];
  for (const f of FILES) {
    for (const l of literals(read(f))) {
      if (!all.has(l.key) && GERMAN.test(l.key.replace(/<[^>]*>/g, ' ')) && !/console\.\w+\($/.test(l.before) && !INTERNAL.some((re) => re.test(l.key))) out.push([l.key, `${f}:${l.line}`]);
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  if (process.argv.includes('--alle')) for (const [key, where] of texts()) console.log(`${where[0]}\t${JSON.stringify(key)}`);
  else {
    const { missing, unused, uneven } = check(), plain = unwrapped();
    for (const [key, where] of missing) console.log(`fehlt      ${where[0]}  ${JSON.stringify(key)}`);
    for (const key of unused) console.log(`unbenutzt  ${JSON.stringify(key)}`);
    for (const key of uneven) console.log(`Platzhalter  ${JSON.stringify(key)}`);
    for (const [key, where] of plain) console.log(`ohne tr    ${where}  ${JSON.stringify(key)}`);
    console.log(`${missing.length} fehlen, ${unused.length} unbenutzt, ${uneven.length} mit anderen Platzhaltern, ${plain.length} ohne tr`);
    process.exitCode = missing.length || unused.length || uneven.length || plain.length ? 1 : 0;
  }
}
