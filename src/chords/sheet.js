/**
 * Leggio – ein kopierter Songtext mit Akkorden wird zu Abschnitten, Zeilen und Akkorden an ihrer Silbe.
 *
 *   tidy(text)            Kopierreste entfernen → Zeilen
 *   labelLines(lines)     je Zeile, was sie ist (KINDS), nur nach Regeln; dazu die Zweifel
 *   buildSong(lines, …)   aus Zeilen und Etiketten das Lied; die Etiketten dürfen auch von Claude stammen
 *   readSong(text)        alles nacheinander
 *
 * Verworfene Zeilen gehen nicht verloren: Sie stehen mit in `skipped`, damit man nachsehen kann.
 */
import { isGerman, readChord, readKey } from '../score/chords.js';

/** chords: Akkorde über der nächsten Textzeile; mixed: Akkorde ohne Klammern mitten im Text; inline: [G]-Schreibweise */
export const KINDS = ['chords', 'lyrics', 'inline', 'mixed', 'section', 'tab', 'info', 'drop', 'blank'];

const NAMES = 'intro|verse|chorus|bridge|outro|solo|interlude|instrumental|hook|break|breakdown|refrain|strophe|vers|zwischenspiel|vorspiel|nachspiel|schluss|ending|coda|tag|riff|melody|turnaround|vamp|teil|part';
const NUMBER = '(?:\\s*(?:\\d{1,2}|[ivx]{1,4}|[a-d]))?';
const TIMES = '(?:\\s*[([]?\\s*(?:x\\s*(\\d{1,2})|(\\d{1,2})\\s*x)\\s*[)\\]]?)?';
const SECTION = new RegExp(`^\\s*\\(?((?:pre|post|guitar|piano|final|last|main|gitarren)?[- ]?(?:${NAMES})${NUMBER}(?:\\s*\\([^)]{1,24}\\))?)\\)?${TIMES}\\s*:?${TIMES}\\s*$`, 'i');
const BRACKET = new RegExp(`^\\s*\\[([^\\][]{1,40})\\]\\s*:?${TIMES}\\s*:?\\s*$`);
const INFO = /^\s*(?:(?:standard\s+)?tuning|stimmung|key|tonart|author|artist|interpret|künstler|title|titel|album|difficulty|schwierigkeit|capo|kapo|kapodaster|transpose|tempo|bpm|time signature|taktart|rhythm|written by|words (?:and|&) music|text und musik|tabbed by|transcribed by)\b\s*(?:[:=-]|(?=\d|no\b|on\b|fret))/i;
/** Beschriftungen, die beim Kopieren der ganzen Seite mitkommen; immer nur als ganze Zeile. */
const JUNK = [
  /^(?:x|×|✕|✖|\+|-|–|\.{3}|…|•|\|)$/i, /^[+-]?\d[\d.,\s]*[km]?$/i, /^(?:https?:\/\/|www\.)\S+$/i,
  /^(?:embed|print|drucken|share|teilen|download(?: pdf)?|herunterladen|copy|kopieren|edit|bearbeiten|save|speichern|close|schließen|menu|menü|search|suche|suchen|home|startseite|log ?in|sign ?(?:up|in|out)|anmelden|registrieren|tabs?|chords|akkorde|lyrics|ukulele|piano|guitar|gitarre|font size|schriftgröße|auto ?scroll|simplify|favou?rites?|favoriten|play|pause|play along|transpose|transponieren|reply|antworten|report(?: bad tab)?|next|previous|weiter|zurück|show (?:more|all|chords)|mehr anzeigen|about(?: us)?|contact|impressum|datenschutz|privacy(?: policy)?|terms(?: of (?:use|service))?|help|hilfe|advertisement|anzeige|werbung|ad|sponsored)$/i,
  /^(?:add to|zu .* hinzufügen|last (?:update|edit)|zuletzt (?:geändert|aktualisiert)|copyright|©|all rights reserved|alle rechte|rate this|there (?:is|are) no strumming|comments?\b|kommentare?\b|more (?:versions|from)|related|cookies?\b|remove ads)/i,
  /^[\d.,]+[km]?\s+(?:views|aufrufe|favou?rites|ratings|votes|comments|kommentare)\b/i,
  /^[↓↑⬇⬆⇓⇑\s\d&xX.–-]*[↓↑⬇⬆⇓⇑][↓↑⬇⬆⇓⇑\s\d&xX.–-]*$/, /^(?:1\s*(?:&|\+|und|and)\s*2)[\s\d&+a-z]*$/i, /^[-=_*~#•·.\s]{3,}$/,
];
/** Ab hier kommt nichts mehr vom Lied. */
const END = /^(?:last (?:update|edit)|zuletzt (?:geändert|aktualisiert)|\d* ?comments?\b|\d* ?kommentare?\b|more (?:versions|from)|related (?:tabs|songs))/i;
const STRUM_HEAD = /(?:strumming|strum pattern|schlagmuster|zupfmuster)/i;
const LEGEND_HEAD = /^\s*(?:chords?(?: used| diagrams?)?|akkorde|griffe|fingerings?)\s*:\s*$/i;
const FRETS = /^[:=(]*[xX\dO](?:[-xX\dO]{3,}|(?:\s+[xX\dO]){3,5})\)?$/;
const FILL = /^(?:\|+:?|:?\|+|%|[-–—/.,:]+|\*+|\(?(?:[x×]\d{1,2}|\d{1,2}[x×])\)?|\.{2,}|…)$/i;
const TAB = /^\s*(?:[eEBbHhGgDdAa][#b]?\s*)?[|:‖]+[-–—\d|hpbrsx~/\\().\s^*]*[-–—]{2,}[-–—\d|hpbrsx~/\\().\s^*]*$/;

const BIG_GAP = 6;
/** ein Wort einer Akkordzeile ohne das, was daran klebt: „(G*)“, „C,“, „|Am|“ → Name und Versatz */
function chordAt(word) {
  const bare = word.replace(/^[|([{]+(?=[A-HN])/, '');
  let name = bare.replace(/[|*,;.…:'"’\]}]+$/, '');
  if (!readChord(name) && name.endsWith(')')) name = name.slice(0, -1);
  const chord = readChord(name);
  return chord && { name: chord.root ? name : chord.text, skip: word.length - bare.length };
}
/** Wörter einer Zeile mit Spalte; „G-C-D“ und „|G|C|“ sind mehrere. Klammern ohne Akkord sind Randnotizen. */
function words(line) {
  const text = line.replace(/\([^)]*\)/g, (m) => (chordAt(m) || /^\(\s*(?:x\s*\d+|\d+\s*x)\s*\)$/i.test(m) || m.slice(1, -1).trim().split(/\s+/).every(chordAt) ? m : ' '.repeat(m.length)));
  const out = [];
  for (const m of text.matchAll(/N\.?\s?C\.?(?![A-Za-z])|\S+/g)) {
    const parts = chordAt(m[0]) ? null : [...m[0].matchAll(/[^-–—|>→]+/g)];
    if (parts?.length > 1 && parts.every((p) => chordAt(p[0]))) for (const p of parts) out.push({ word: p[0], at: m.index + p.index });
    else out.push({ word: m[0], at: m.index });
  }
  return out.map((w) => { const c = chordAt(w.word); return c ? { ...w, name: c.name, at: w.at + c.skip } : w; });
}
/** Sieht aus wie ein Akkord, ist aber keiner: „Gmjaor7“, „C##“ */
const almost = (w) => !w.name && !FILL.test(w.word) && /^[A-H][#b♯♭]?[^\s]{0,9}$/.test(w.word) && /[\d#♯]/.test(w.word);

function chordShare(line) {
  const ws = words(line).filter((w) => !FILL.test(w.word));
  return { chords: ws.filter((w) => w.name).length, other: ws.filter((w) => !w.name).length, odd: ws.filter(almost).length };
}
function isChordLine(line) {
  const { chords, other, odd } = chordShare(line);
  return chords > 0 && (other === 0 || chords >= 3 * other || (odd === other && chords >= other));
}
/** Kann in einem Text auch ein gewöhnliches Wort sein. */
const WORDLIKE = /^(?:A|As|Es|Am|E)$/;
/** „G Turn the C page and Em let it ring“: Akkorde ohne Klammern im Text */
function isMixed(line) {
  const ws = words(line);
  return ws.filter((w) => w.name && !WORDLIKE.test(w.name)).length >= 2 && ws.some((w) => !w.name);
}
const timesOf = (m, i) => Math.min(16, +(m[i] || m[i + 1] || m[i + 2] || m[i + 3] || 1)) || 1;
function sectionOf(line) {
  let m = BRACKET.exec(line);
  if (m) {
    const inside = SECTION.exec(m[1]);
    if (inside) return { name: inside[1].trim(), times: Math.max(timesOf(inside, 2), timesOf(m, 2)) };
    if (chordAt(m[1]) || /^\d+$/.test(m[1])) return null;
    return { name: m[1].trim(), times: timesOf(m, 2) };
  }
  m = SECTION.exec(line);
  return m && { name: m[1].trim(), times: timesOf(m, 2) };
}
const isInline = (line) => [...line.matchAll(/\[([^\][]{1,14})\]/g)].some((m) => chordAt(m[1]));

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" };
const DIRECTIVE = { t: 'Title', title: 'Title', artist: 'Artist', st: 'Artist', subtitle: 'Artist', key: 'Key', capo: 'Capo', tempo: 'Tempo' };

/**
 * Kopierreste entfernen, ohne die Spalten zu verschieben: An ihnen hängt, über welcher Silbe ein Akkord steht.
 * @returns {string[]}
 */
export function tidy(text) {
  let s = String(text ?? '').normalize('NFC').replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n')
    .replace(/[\u200b-\u200f\u2060\u00ad\ufeff\u202a-\u202e]/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|#39|#x27);/g, (_, e) => ENTITIES[e])
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
  s = s.replace(/!?\[([^\]\n]*)\]\((?:https?:|mailto:|\/)[^)\s]*\)/g, '$1') // Markdown-Links, wie sie Programme beim Einfügen bauen
    .replace(/^[ \t]*(?:```|~~~).*$/gm, '').replace(/\\([[\]()_*#|~\\-])/g, '$1').replace(/\*\*(\S(?:[^*\n]*\S)?)\*\*/g, '$1')
    .replace(/<\/?(?:pre|span|div|b|i|u|p|code|tab|ch)(?:\s[^>\n]*)?>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/\[\/?(?:ch|tab)\]/gi, '');
  const out = [];
  for (let line of s.split('\n')) {
    for (let i; (i = line.indexOf('\t')) >= 0;) line = line.slice(0, i) + ' '.repeat(8 - (i % 8)) + line.slice(i + 1);
    line = line.trimEnd();
    // ChordPro-Anweisungen
    const d = /^\s*\{\s*([a-z_]+)\s*(?::\s*(.*?))?\s*\}\s*$/i.exec(line);
    if (d) {
      const [, what, value = ''] = d, w = what.toLowerCase(), start = /^(?:start_of_|so)(\w+)$/.exec(w);
      if (DIRECTIVE[w]) out.push(`${DIRECTIVE[w]}: ${value}`);
      else if (start) out.push('', `[${value || { c: 'Chorus', v: 'Verse', b: 'Bridge', chorus: 'Chorus', verse: 'Verse', bridge: 'Bridge' }[start[1]] || start[1]}]`);
      else if (/^(?:c|comment|ci|chorus)$/.test(w)) out.push(`[${value || 'Chorus'}]`);
      else out.push('');
      continue;
    }
    // „Tuning: E A D G B EKey: GCapo: No capo“: Angaben, zwischen denen beim Kopieren der Umbruch verschwunden ist
    if (/^\s*(?:Tuning|Key|Capo|Difficulty|Author|Artist|Tonart|Stimmung|Kapodaster)\s*:/.test(line)) {
      out.push(...line.split(/(?=(?:Tuning|Key|Capo|Difficulty|Author|Artist|Tempo|Strumming|Tonart|Stimmung|Kapodaster|Schwierigkeit)\s*:)/).map((x) => x.trim()).filter(Boolean));
      continue;
    }
    // „Intro: G C D“ und „[Verse] G C D“: Überschrift und Akkorde trennen, Spalten erhalten
    const head = /^(\s*(?:\[[^\]]{1,40}\]|[^:[\]]{1,30}:)):?\s+(?=\S)/.exec(line);
    if (head && sectionOf(head[1]) && isChordLine(line.slice(head[0].length))) { out.push(head[1], ' '.repeat(head[0].length) + line.slice(head[0].length)); continue; }
    out.push(line);
  }
  return out;
}

/** Steht zwischen allen Zeilen eine leere? Dann gehören Akkorde und Text über die Lücke hinweg zusammen. */
function isDoubleSpaced(lines, kinds) {
  let n = 0, gap = 0;
  kinds.forEach((k, i) => { if ((k === 'chords' || k === 'lyrics') && i + 1 < lines.length) { n++; if (!lines[i + 1].trim()) gap++; } });
  return n >= 4 && gap / n > 0.7;
}

/**
 * Jeder Zeile ein Etikett geben, nur nach Regeln.
 * @param {string[]} lines  aus tidy
 * @returns {{kinds:string[], doubts:{line:number, why:'mixed'|'odd'|'gap'}[]}}  line zählt ab 0
 */
export function labelLines(lines) {
  const doubts = [];
  const kinds = lines.map((l) => {
    const t = l.trim();
    if (!t) return 'blank';
    if (TAB.test(l)) return 'tab';
    if (INFO.test(l) || titleOf(t)) return 'info';
    if (sectionOf(l)) return 'section';
    if (JUNK.some((re) => re.test(t))) return 'drop';
    const ws = t.split(/\s+/);
    if (FRETS.test(t) || (chordAt(ws[0]) && ws.length > 1 && (FRETS.test(t.slice(ws[0].length).trim()) || ws.every((w) => chordAt(w) || FRETS.test(w) || /^[=:]$/.test(w)) && ws.some((w) => FRETS.test(w))))) return 'drop';
    if (isInline(l)) return 'inline';
    if (isChordLine(l)) return 'chords';
    return isMixed(l) ? 'mixed' : 'lyrics';
  });
  const end = lines.findIndex((l, i) => END.test(l.trim()) && kinds.slice(0, i).filter((k) => k === 'chords' || k === 'inline').length >= 2);
  const played = (list) => list.filter((k) => k === 'chords' || k === 'inline').length;
  if (end >= 0 && played(kinds.slice(end)) <= played(kinds.slice(0, end))) for (let i = end; i < lines.length; i++) if (kinds[i] !== 'blank' && kinds[i] !== 'info') kinds[i] = 'drop';
  const text = (i) => i >= 0 && i < lines.length && kinds[i] !== 'blank';

  // Schlagmuster „D D U U D“ sieht aus wie Akkorde
  lines.forEach((l, i) => {
    if (!STRUM_HEAD.test(l) || kinds[i] === 'section') return;
    kinds[i] = 'drop';
    for (let j = i + 1, seen = 0; j < lines.length && seen < 2; j++) {
      if (!text(j)) continue;
      if (!/^[\sDUXdux↓↑|.\-–&\d]+$/.test(lines[j])) break;
      kinds[j] = 'drop'; seen++;
    }
  });
  // Griffübersicht vor dem Lied: einzelne, lauter verschiedene Akkorde untereinander
  const start = kinds.findIndex((k, i) => k === 'section' || k === 'inline' || (k === 'chords' && chordShare(lines[i]).chords > 1));
  for (let i = 0; i < (start < 0 ? lines.length : start); i++) {
    const run = [];
    let j = i;
    for (; j < lines.length && (/^(?:blank|drop)$/.test(kinds[j]) || (kinds[j] === 'chords' && chordShare(lines[j]).chords === 1)); j++) if (kinds[j] === 'chords') run.push(j);
    const names = run.map((k) => lines[k].trim());
    if (run.length >= 3 && new Set(names).size === names.length) run.forEach((k) => { kinds[k] = 'drop'; });
    i = Math.max(i, j - 1);
  }
  lines.forEach((l, i) => {
    if (!LEGEND_HEAD.test(l)) return;
    kinds[i] = 'drop';
    for (let j = i + 1; kinds[j] === 'chords' && kinds[j + 1] !== 'lyrics'; j++) kinds[j] = 'drop';
  });

  // Das Lied ist, was zwischen Akkorden und Überschriften liegt; davor und danach stehen Menüs und Kommentare
  const hit = (k) => /^(?:chords|inline|mixed|section|tab)$/.test(k);
  const blocks = [];
  let block = null, quiet = 0;
  kinds.forEach((k, i) => {
    if (hit(k)) {
      if (!block || quiet > BIG_GAP) blocks.push(block = { from: i, to: i, n: 0 });
      block.to = i; quiet = 0;
      if (k !== 'section' && k !== 'tab') block.n++;
    } else if (k === 'lyrics') quiet++;
  });
  const most = Math.max(0, ...blocks.map((b) => b.n));
  const kept = blocks.filter((b) => b.n && (b.n >= 2 || b.n === most));
  const double = isDoubleSpaced(lines, kinds);
  if (kept.length) {
    // Nach dem letzten Akkord läuft die Strophe noch bis zur nächsten Lücke weiter
    const last = kept.at(-1);
    let end = last.to;
    for (let i = last.to + 1, blanks = 0; i < lines.length; i++) {
      if (kinds[i] === 'blank') { if (++blanks > (double ? 1 : 0)) break; continue; }
      if (kinds[i] !== 'lyrics') break;
      end = i; blanks = 0;
    }
    kinds.forEach((k, i) => { if (k === 'lyrics' && (i < kept[0].from || i > end)) kinds[i] = 'drop'; });
    for (const b of blocks) if (!kept.includes(b)) for (let i = b.from; i <= b.to; i++) if (text(i) && kinds[i] !== 'info') kinds[i] = 'drop';
    // eine lange Strecke ohne Akkorde mitten im Lied: Strophe ohne Akkorde oder Werbung? Das wissen die Regeln nicht
    for (let b = 1; b < kept.length; b++) {
      let i = kept[b - 1].to + 1;
      for (let blanks = 0; i < kept[b].from && blanks <= (double ? 1 : 0); i++) blanks = kinds[i] === 'blank' ? blanks + 1 : 0; // was direkt anschließt, gehört noch zur Strophe
      if (i >= kept[b].from) i = kept[b - 1].to + 2;
      for (; i < kept[b].from; i++) if (kinds[i] === 'lyrics') doubts.push({ line: i, why: 'gap' });
    }
  }
  kinds.forEach((k, i) => {
    const { odd } = k === 'chords' || k === 'lyrics' ? chordShare(lines[i]) : {};
    if (k === 'chords' && odd) doubts.push({ line: i, why: 'odd' });
    if (k === 'mixed' || (k === 'lyrics' && odd)) doubts.push({ line: i, why: 'mixed' });
  });
  return { kinds, doubts: doubts.sort((a, b) => a.line - b.line) };
}

/** „Paper Boats chords by Nobody“ → Titel und Interpret */
function titleOf(t) {
  const m = /^(.{2,70}?)\s+(?:(?:ukulele|guitar|piano|bass)\s+)?(?:chords|tabs?|akkorde)(?:\s*\(?(?:ver(?:sion)?\.?\s*\d+)\)?)?\s+(?:by|von)\s+(.{1,60})$/i.exec(t);
  return m && { title: m[1].trim(), artist: m[2].trim() };
}
/** Titel, Tonart, Kapodaster … aus den Zeilen, die keine Liedzeilen sind. */
function readInfo(lines, kinds) {
  const info = {};
  const put = (k, v) => { if (v !== undefined && v !== '' && info[k] === undefined) info[k] = v; };
  lines.forEach((l, i) => {
    if (kinds[i] !== 'info' && kinds[i] !== 'drop') return;
    const t = l.trim(), found = titleOf(t);
    if (found) { put('title', found.title); put('artist', found.artist); }
    const value = /^[^:=]{2,30}[:=]\s*(.+)$/.exec(t)?.[1] || '';
    if (/^(?:title|titel)\s*[:=]/i.test(t)) put('title', value);
    if (/^(?:artist|interpret|künstler)\s*[:=]/i.test(t)) put('artist', value);
    if (/^(?:key|tonart)\s*[:=]/i.test(t) && readKey(value)) put('key', value);
    if (/^(?:standard\s+)?(?:tuning|stimmung)\s*[:=]/i.test(t)) put('tuning', value);
    if (/^(?:capo|kapo|kapodaster)\b/i.test(t)) put('capo', /\b(?:no|none|kein\w*|ohne)\b/i.test(t) ? 0 : Math.min(11, +/\d+/.exec(t)?.[0] || 0));
    const bpm = /^(?:tempo|bpm)\s*[:=]?\s*(\d{2,3})\b/i.exec(t) || /\b(\d{2,3})\s*bpm\b/i.exec(t);
    if (bpm && bpm[1] >= 30 && bpm[1] <= 300) put('bpm', +bpm[1]);
  });
  return info;
}

/** Ein Akkord eine Spalte neben dem Wortanfang gehört zum Wort. */
function snap(at, text) {
  if (text[at] === ' ' && /\S/.test(text[at + 1] || '')) return at + 1;
  if (at > 0 && /\S/.test(text[at] || '') && /\S/.test(text[at - 1]) && (at === 1 || /\s/.test(text[at - 2]))) return at - 1;
  return at;
}

/**
 * @param {string[]} lines  aus tidy
 * @param {string[]} kinds  Etikett je Zeile
 * @param {object} [given]  Angaben, die schon bekannt sind (title, artist, key, capo, bpm); sie gehen vor
 * @param {Record<number, string[]>} [picks]  je Zeile der Art 'mixed' ihre Akkorde, wenn sie jemand kennt
 *   from, words: Zeile der Akkorde (oder des Texts) und, wenn getrennt, die des Texts darunter
 * @returns {{title:string, artist:string, key:string, capo:number, tuning:string, bpm:number, german:boolean,
 *   guessed:boolean, sections:{name:string, times:number, tab:number, lines:{from:number, words?:number, text:string, times:number, guessed?:boolean,
 *   chords:{at:number, name:string, beats?:number}[]}[]}[], skipped:{line:number, text:string}[]}}
 */
export function buildSong(lines, kinds, given = {}, picks = {}) {
  const info = { ...readInfo(lines, kinds), ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined && v !== null && v !== '')) };
  const double = isDoubleSpaced(lines, kinds);
  const sections = [], skipped = [], pairs = [];
  let section = null, previous = '';
  const open = (name, times = 1) => sections.push(section = { name, times, tab: 0, lines: [] });
  const add = (from, text, chords, times = 1) => { if (!section) open(''); const line = { from, text, times, chords }; section.lines.push(line); return line; };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], k = kinds[i];
    if (k === 'blank') continue;
    if (k === 'drop' || k === 'info') { skipped.push({ line: i, text: l.trim() }); continue; }
    if (k === 'section') { const s = sectionOf(l); open(s?.name || l.trim().replace(/^\[|\]:?$|:$/g, ''), s?.times); continue; }
    if (k === 'tab') { if (!section) open(''); section.tab++; continue; }
    if (k === 'inline') {
      let text = '';
      const chords = [];
      l.split(/\[([^\][]{1,14})\]/).forEach((part, j) => {
        const c = j % 2 ? chordAt(part) : null;
        if (c) chords.push({ at: text.length, name: c.name }); else text += j % 2 ? `[${part}]` : part;
      });
      add(i, text, chords); continue;
    }
    if (k === 'mixed') {
      let text = '';
      const chords = [];
      const list = picks[i] && [...picks[i]]; // Claude nennt die Akkorde der Zeile; nach Regeln zählt ein A als Wort
      for (const [part] of l.trim().matchAll(/\S+\s*/g)) {
        const c = chordAt(part.trim());
        if (c && (list ? list[0] === part.trim() : !/^(?:A|As|Es)$/.test(c.name))) { chords.push({ at: text.length, name: c.name }); list?.shift(); } else text += part;
      }
      add(i, text.trimEnd(), chords); continue;
    }
    if (k === 'chords') {
      const ws = words(l), chords = [];
      const bars = (l.match(/\|/g) || []).length > 1;
      let bar = [];
      const close = () => { if (bars) for (const c of bar) c.beats = Math.max(1, 4 / bar.length); bar = []; };
      let seen = 0;
      for (const w of ws) {
        for (; seen < w.at; seen++) if (l[seen] === '|') close();
        const name = w.name || (w.word === '%' && previous);
        if (!name) continue;
        const c = { at: w.at, name };
        chords.push(c); bar.push(c); previous = name;
      }
      close();
      const rep = /(?:^|[\s(])(?:[x×]\s*(\d{1,2})|(\d{1,2})\s*[x×])\)?\s*$/i.exec(l);
      const times = rep ? Math.min(16, Math.max(1, +(rep[1] || rep[2]))) : 1;
      // Text dazu: die nächste Zeile, bei doppeltem Zeilenabstand über eine leere hinweg
      const n = kinds[i + 1] === 'blank' && double ? i + 2 : i + 1;
      const text = kinds[n] === 'lyrics' ? lines[n] : '';
      const line = add(i, text, chords.map((c) => ({ ...c, at: snap(c.at, text) })), times);
      if (text) { i = n; line.words = n; }
      if (text) pairs.push({ line, raw: l });
      continue;
    }
    add(i, l, []);
  }

  // Sind beim Kopieren mehrfache Leerzeichen verschwunden, stehen alle Akkorde am Zeilenanfang: gleichmäßig verteilen
  const many = pairs.filter((p) => p.line.chords.length > 1);
  const squeezed = many.filter((p) => !/\S\s{2,}\S/.test(p.raw) && !/^\s/.test(p.raw) && p.raw.length < 0.6 * p.line.text.length);
  const guessed = many.length > 0 && squeezed.length / many.length > 0.7;
  if (guessed) for (const { line } of squeezed) {
    const starts = [...line.text.matchAll(/\S+/g)].map((m) => m.index), n = line.chords.length;
    line.chords.forEach((c, j) => { c.at = starts[Math.min(starts.length - 1, Math.floor((j * starts.length) / n))]; });
    line.guessed = true;
  }
  // gemeinsamen Einzug entfernen
  const all = sections.flatMap((s) => s.lines);
  const indent = Math.min(...all.map((l) => Math.min(l.text.trim() ? l.text.search(/\S/) : Infinity, ...l.chords.map((c) => c.at))));
  if (indent > 0 && Number.isFinite(indent)) for (const l of all) { l.text = l.text.slice(indent); for (const c of l.chords) c.at -= indent; }

  const german = isGerman(all.flatMap((l) => l.chords.map((c) => c.name)));
  return { title: '', artist: '', key: '', capo: 0, tuning: '', bpm: 0, ...info, german, guessed, sections: sections.filter((s) => s.lines.length || s.tab || s.name), skipped };
}

/**
 * Claudes Antwort (POST /api/song) in Etiketten übersetzen. Was sie auslässt, bleibt, wie die Regeln es sahen; ein
 * Etikett, das zur Zeile nicht passen kann, gilt nicht.
 * @returns {{kinds:string[], given:object, picks:Record<number, string[]>}}
 */
export function applyLabels(lines, kinds, { title, artist, key, capo, tempo, parts = [], mixed = [] }) {
  const next = [...kinds], picks = {};
  const fits = { chords: (l) => chordShare(l).chords > 0, mixed: (l) => chordShare(l).chords > 0, inline: isInline };
  for (const { from, to, is } of parts) {
    if (!KINDS.includes(is)) continue;
    for (let i = Math.max(1, from) - 1; i < Math.min(lines.length, to); i++) if (next[i] !== 'blank' && (fits[is]?.(lines[i]) ?? true)) next[i] = is;
  }
  for (const { line, chords } of mixed) if (next[line - 1] === 'mixed' && chords.length) picks[line - 1] = chords;
  const given = { title, artist, key: readKey(key) ? key : '', capo: capo > 0 && capo < 12 ? capo : undefined, bpm: tempo >= 30 && tempo <= 300 ? tempo : undefined };
  return { kinds: next, given, picks };
}

/** Kopierter Text → Lied, nur nach Regeln. `lines` und `doubts` braucht, wer Claude dazu fragen will. */
export function readSong(text) {
  const lines = tidy(text), { kinds, doubts } = labelLines(lines);
  return { song: buildSong(lines, kinds), lines, kinds, doubts };
}
export const countChords = (song) => song.sections.reduce((n, s) => n + s.lines.reduce((m, l) => m + l.chords.length, 0), 0);

/**
 * Die Zwischenablage hält oft zwei Fassungen: reinen Text und die Seite selbst. Genommen wird die, aus der mehr Akkorde
 * mit weniger Zweifeln kommen; bei Gleichstand die erste.
 */
export function bestOf(texts) {
  const rate = (r) => countChords(r.song) * (r.song.guessed ? 0.5 : 1) - 2 * r.doubts.length;
  return texts.filter((t) => t?.trim()).map((text) => ({ text, ...readSong(text) })).reduce((a, b) => (a && rate(a) >= rate(b) ? a : b), null);
}
