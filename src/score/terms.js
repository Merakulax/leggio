/**
 * Leggio – Spielanweisungen im Blatt erkennen: aus gedrucktem Text, Notenzeichen und eigenen Notizen werden Einträge
 * des Wörterbuchs (glossary.js). Läuft ohne DOM.
 *
 * Eine Wendung wie „poco a poco più animato“ steht in keinem Wörterbuch; sie wird aus ihren Teilen erklärt.
 */
import { GLOSSARY } from './glossary.js';
import { parseXML } from './musicxml.js';

/** So vergleicht das Wörterbuch: klein, ohne Akzente und Punkte, „D.C.“ wie „D. C.“. */
export const plain = (text) => String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’‘`´]/g, "'").replace(/ß/g, 'ss').replace(/º|°/g, 'o')
  .replace(/[.,;:!?()[\]{}"„“”«»…*_=–—|-]+/g, ' ').replace(/\s+/g, ' ').trim();

const NAMES = new Map(); // Schreibweise → Eintrag
for (const e of GLOSSARY) if (!e.sign) for (const n of e.names) NAMES.set(plain(n), e);
const LONGEST = Math.max(...[...NAMES.keys()].map((n) => n.split(' ').length));
/** Einzelne Buchstaben sind im Fließtext keine Anweisung; als Zeichen gedruckt kommen p und f über signTerm. */
const letter = (name) => name.length < 2;

/** Ohne Metronomangabe („♩ = 104“) und ohne die Notenbilder, die Finale mit seiner Textschrift schreibt („ŒÂ = Œ Ç‰“). */
const spoken = (text) => String(text).replace(/[\s(]*\S{1,3}\s*=\s*(?:ca?\.?\s*)?[\d.,\s–-]+\)?/gu, ' ').replace(/\S*[Œ‰„ˆ‹]\S*/gu, ' ');

const LOUD = /^(?:p{1,3}|m[pf]|f{1,3}|fp|s?f{1,2}z?|rfz?)$/;
/** „p“, „mf“, „sfz“ → Eintrag, sonst null */
const loudEntry = (text) => (LOUD.test(text) && NAMES.get(text)) || null;

/** Zerlegt einen Text in Wörterbuch-Einträge; immer der längste passende Name zuerst. */
function split(words) {
  const parts = [];
  for (let i = 0; i < words.length;) {
    let n = Math.min(LONGEST, words.length - i), hit = null;
    for (; n > 0 && !hit; n--) hit = NAMES.get(words.slice(i, i + n).join(' ')) || null;
    if (hit) { parts.push({ entry: hit, from: i, to: i + n + 1 }); i += n + 1; } else i++;
  }
  return parts;
}

const wordsIn = (text) => plain(spoken(text)).split(' ').filter((w) => w && !/^\d+$/.test(w) || /^[12]$/.test(w)).slice(0, 24);

/**
 * Was ein Text an Anweisungen enthält.
 * @param {string} text  so, wie er dasteht
 * @param {{own?:boolean}} [opt]  own: selbst geschriebene Notiz, da zählt jedes bekannte Wort
 * @returns {{entries:object[], whole:boolean}|null}  whole = der ganze Text ist erklärt; null: keine Anweisung
 */
export function readTerm(text, { own = false } = {}) {
  // Wer das Instrument spielt, steht ausgeschrieben am Rand der ersten Zeile; die Lautstärke heißt im Druck „p“
  if (!own && /^\s*piano\s*$/i.test(text)) return null;
  const words = wordsIn(text);
  let parts = split(words);
  const alone = (p) => letter(words.slice(p.from, p.to).join(' ')) && p.entry.group !== 'little';
  if (!own && parts.every((p) => alone(p) || p.entry.group === 'little') && !(words.length > 1 && parts.some((p) => p.entry.id === 'subito'))) parts = []; // „p“ allein kann vieles heißen, „subito p“ nicht
  const main = parts.filter((p) => p.entry.group !== 'little');
  if (!main.length) return null;
  const known = parts.reduce((n, p) => n + p.to - p.from, 0), open = words.filter((w) => /\p{L}/u.test(w)).length;
  const whole = known >= open;
  if (!whole && !own) {
    // In Titeln, Liedtexten und Hinweisen kommen „fine“ oder „solo“ auch vor: Nur eindeutige Wörter zählen dort, und nur mit Gewicht
    const strong = main.filter((p) => !p.entry.weak);
    if (!strong.length || known < 0.5 * open) return null;
  }
  // Beiwörter gehören dazu, wenn die ganze Wendung erklärt ist
  const entries = (whole || own ? parts : main).map((p) => p.entry).filter((e) => e.text.de[0]);
  return { entries: [...new Set(entries)], whole };
}

// ---- Aus dem Bild gelesen: Die Texterkennung verliest sich, das Wörterbuch weiß, was gemeint war ----

const VOCABULARY = [...new Set([...NAMES].filter(([, e]) => e.lang !== 'en' && e.group !== 'band').flatMap(([n]) => n.split(' ')).filter((w) => w.length > 2))];
/** Rechenschritte von a nach b, höchstens max + 1. */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** In alten Drucken sehen c und e gleich aus: „crese“, „erese“ */
const fold = (w) => w.replace(/e/g, 'c');
const KNOWN = new Set([...NAMES.keys()].flatMap((n) => n.split(' ')));
function mend(word) {
  if (KNOWN.has(word) || word.length < 4) return { rt: 'rit', nt: 'rit', lut: 'rit', kit: 'rit', fed: 'ped', sva: '8va' }[word] || word;
  const max = word.length > 7 ? 2 : 1;
  const near = VOCABULARY.filter((v) => v.length > 3).map((v) => [distance(fold(word), fold(v), max), v]).filter(([d]) => d <= max).sort((a, b) => a[0] - b[0] || b[1].length - a[1].length);
  if (near.length && (near.length === 1 || near[0][0] < near[1][0] || NAMES.get(near[0][1]) === NAMES.get(near[1][1]))) return near[0][1];
  // Von Hand über den Rand oder die Taktgrenze hinaus abgebrochen: „acceleran“
  return word.length > 5 && VOCABULARY.find((v) => v.length > word.length && distance(word, v.slice(0, word.length), 1) <= 1) || word;
}
/**
 * Wie readTerm für einen Text aus der Texterkennung; `text` darin ist der berichtigte Wortlaut.
 * @param {{hand?:boolean}} [opt]  hand: von Hand geschrieben. Gedruckte p und f sind Notenzeichen, die liest niemand sicher als Buchstaben
 * @returns {{entries:object[], whole:boolean, text:string}|null}
 */
export function readScanned(text, { hand = false } = {}) {
  let words = plain(String(text).replace(/[\\/|#~<>]/g, ' ')).split(' ').filter(Boolean);
  // Das große A von „A tempo“ geht in alten Drucken oft verloren
  words = words.flatMap((w) => (/^[a-z]?'?.?empo$/.test(w) && w !== 'tempo' ? ['tempo'] : w === 'erit' ? ['e', 'rit'] : [mend(w)]));
  if (words.length === 1 && words[0] === 'tempo') words = ['a', 'tempo'];
  if (words.length === 2 && words[1] === 'tempo' && /^[il1]o?$/.test(words[0])) words = ['tempo', 'primo'];
  if (words[0] === 'and' && words.length > 1) words.shift(); // „And^no“ mit hochgestellter Endung: Andante oder Andantino, das bleibt offen
  while (words.length > 1 && words[0].length < 2 && !['a', 'e', 'p', 'f', '1', 'i'].includes(words[0])) words.shift();
  const fixed = words.join(' '), loud = loudEntry(fixed);
  if (loud && !hand) return null;
  const hit = loud ? { entries: [loud], whole: true } : fixed.length > 2 ? readTerm(fixed) : null;
  // Ohne die Sicherheit des Drucks zählt nur, was ganz aufgeht
  return hit?.whole || hit?.entries.some((e) => !e.weak && e.group !== 'little' && Math.max(...e.names.map((n) => n.length)) > 5) ? { ...hit, text: printedAs(fixed, hit.whole) } : null;
}
const SHORT = new Set(['cresc', 'decresc', 'dim', 'rit', 'riten', 'rall', 'accel', 'string', 'ped', 'stacc', 'marc', 'espr', 'espress', 'ten', 'sost']);
/** Wie es im Druck stünde: Abkürzungen mit Punkt, ohne die Wörter, die niemand kennt */
function printedAs(text, whole) {
  const words = wordsIn(text), known = whole ? words : split(words).flatMap((p) => words.slice(p.from, p.to));
  return known.map((w) => (SHORT.has(w) ? `${w}.` : w)).join(' ');
}

const DRAWN = { trill: 'trill', 'scripts.trill': 'trill', 'scripts.turn': 'turn', tenuto: 'tenuto', 'scripts.tenuto': 'tenuto', caesura: 'caesura', '-': 'tenuto' };
const PEDAL = { 'pedal.Ped': 'pedale', pedal: 'pedale' };
/** Notenzeichen (pdfglyphs.js) → { id, text }: Eintrag und wie es heißt, null für alles andere. */
export function signTerm(mark) {
  if (mark.type === 'dynamic') { const e = loudEntry(mark.text); return e && { id: e.id, text: mark.text }; }
  if (['fermata', 'staccato', 'accent', 'strong-accent', 'arpeggio', 'segno', 'coda'].includes(mark.type)) return { id: `#${mark.type}`, text: '' };
  if (mark.type !== 'sign') return null;
  if (PEDAL[mark.name]) return { id: PEDAL[mark.name], text: 'Ped.' };
  return DRAWN[mark.name] ? { id: `#${DRAWN[mark.name]}`, text: '' } : null;
}

/** Textstücke, die in einer Zeile dicht nebeneinander stehen, zu Wendungen verbinden. x0, x1, y, size in derselben Einheit. */
export function joinTexts(texts) {
  const out = [];
  for (const t of texts.filter((q) => q.text.trim()).sort((a, b) => a.x0 - b.x0)) {
    const h = Math.max(t.size || 0, 1e-6);
    const p = out.filter((q) => Math.abs(q.y - t.y) < 0.6 * h && t.x0 - q.x1 < 0.8 * h && t.x0 - q.x1 > -0.6 * h && Math.max(q.size, h) < 1.5 * Math.min(q.size, h)).sort((a, b) => b.x1 - a.x1)[0];
    if (p) { p.text += (t.x0 - p.x1 > 0.12 * h && !/\s$/.test(p.text) ? ' ' : '') + t.text; p.x1 = Math.max(p.x1, t.x1); } else out.push({ text: t.text, x0: t.x0, x1: t.x1, y: t.y, size: h });
  }
  return out.map((p) => ({ ...p, text: p.text.replace(/\s+/g, ' ').trim() }));
}

/** „m“ und „f“ einzeln gesetzt: zu einem Zeichen verbinden. */
function joinDynamics(marks) {
  const out = [];
  for (const g of marks.filter((m) => m.type === 'dynamic').sort((a, b) => a.x - b.x)) {
    const p = out.find((q) => Math.abs(q.y - g.y) < 0.15 * g.size && g.x - q.x - q.w < 0.25 * g.size && g.x > q.x);
    if (p) { p.text += g.text; p.w = g.x + g.w - p.x; } else out.push({ ...g });
  }
  return out;
}

/** Stehen auf dieser Höhe mehrere Wörter, die keine Anweisung sind? Dann ist es Liedtext, und „fine“ oder „solo“ gehören dazu. */
const inLyrics = (line, all) => all.filter((t) => t !== line && Math.abs(t.y - line.y) < 0.4 * line.size && /\p{L}/u.test(t.text) && !readTerm(t.text)).length >= 3;

/**
 * Alles auf einer Seite, wozu das Wörterbuch etwas sagen kann.
 * @param {{texts:Array<{text:string, x0:number, x1:number, y:number, size:number}>, marks:object[]}} page  y = Mitte des Textes; marks wie readPageGlyphs
 * @returns {Array<{ids:string[], text:string, x0:number, x1:number, y0:number, y1:number, whole:boolean}>}  von oben nach unten
 */
export function termsOnPage({ texts, marks }) {
  const out = [], lines = joinTexts(texts);
  for (const t of lines) {
    const loud = loudEntry(t.text), hit = readTerm(t.text) || (loud && { entries: [loud], whole: true });
    if (!hit || (hit.entries.every((e) => e.weak || e.group === 'little') && inLyrics(t, lines))) continue;
    out.push({ ids: hit.entries.map((e) => e.id), text: t.text, whole: hit.whole, x0: t.x0, x1: t.x1, y0: t.y - 0.6 * t.size, y1: t.y + 0.6 * t.size });
  }
  const ends = [];
  for (const m of [...joinDynamics(marks), ...marks.filter((q) => q.type !== 'dynamic')]) {
    const s = signTerm(m);
    if (!s) continue;
    const h = m.size || 10, box = m.type === 'arpeggio' ? { x0: m.x - 0.15 * h, x1: m.x + 0.35 * h, y0: Math.min(m.y, m.y1 ?? m.y), y1: Math.max(m.y, m.y1 ?? m.y) }
      : m.type === 'dynamic' ? { x0: m.x, x1: m.x + m.w, y0: m.y - 0.45 * h, y1: m.y + 0.2 * h } : { x0: m.x, x1: m.x + m.w, y0: m.y - 0.35 * h, y1: m.y + 0.35 * h };
    // Eine Arpeggio-Welle besteht aus vielen kleinen Stücken übereinander
    if (m.type === 'arpeggio') {
      const whole = ends.find((e) => Math.abs(e.x0 - box.x0) < 0.3 * h && box.y0 < e.y1 + 0.5 * h && box.y1 > e.y0 - 0.5 * h);
      if (whole) { whole.y0 = Math.min(whole.y0, box.y0); whole.y1 = Math.max(whole.y1, box.y1); continue; }
    }
    const term = { ids: [s.id], text: s.text, whole: true, ...box };
    if (m.type === 'arpeggio') ends.push(term);
    out.push(term);
  }
  return out.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

const ELEMENTS = { fermata: 'fermata', staccato: 'staccato', tenuto: 'tenuto', accent: 'accent', 'strong-accent': 'strong-accent', 'breath-mark': 'breath', caesura: 'caesura', 'trill-mark': 'trill', turn: 'turn', arpeggiate: 'arpeggio', segno: 'segno', coda: 'coda' };
/**
 * Dasselbe aus einer MusicXML; statt des Kastens steht der notierte Takt (Zählung wie parseMusicXML).
 * @returns {Array<{ids:string[], text:string, whole:boolean, bar:number}>}
 */
export function termsInScore(xmlText) {
  const root = parseXML(xmlText), out = [], seen = new Set();
  const add = (bar, ids, text, whole = true) => { const key = `${bar}|${text || ids}`; if (!seen.has(key)) { seen.add(key); out.push({ ids, text, whole, bar }); } };
  const words = (bar, text) => { const loud = loudEntry(text), hit = readTerm(text) || (loud && { entries: [loud], whole: true }); if (hit) add(bar, hit.entries.map((e) => e.id), text, hit.whole); };
  const walk = (node, bar) => {
    for (const c of node.children) {
      if (c.name === 'direction') words(bar, wordsOf(c).join(' ').replace(/\s+/g, ' ').trim());
      if (c.name === 'dynamics') for (const d of c.children) words(bar, d.name === 'other-dynamics' ? d.text.trim() : d.name);
      else if (c.name === 'wedge') { if (/^(crescendo|diminuendo)$/.test(c.attrs.type)) add(bar, [`#${c.attrs.type}`], ''); }
      else if (c.name === 'pedal') { if (c.attrs.type === 'start') add(bar, ['pedale'], 'Ped.'); }
      else if (c.name === 'octave-shift') { if (/^(up|down)$/.test(c.attrs.type)) add(bar, [c.attrs.type === 'down' ? 'ottava' : 'ottava bassa'], c.attrs.type === 'down' ? '8va' : '8vb'); }
      else if (ELEMENTS[c.name]) add(bar, [`#${ELEMENTS[c.name]}`], '');
      else walk(c, bar);
    }
  };
  for (const part of root.children) if (part.name === 'part') part.children.filter((m) => m.name === 'measure').forEach(walk);
  return out.sort((a, b) => a.bar - b.bar);
}
/** Texte einer Anweisung; „poco“ und „rit.“ stehen oft in zwei Elementen. */
const wordsOf = (node) => node.children.flatMap((c) => (c.name === 'words' ? [c.text] : c.name === 'direction-type' ? wordsOf(c) : []));

/** Einträge, die zu einer Suche passen, die besten zuerst: Name, dann Anfang eines Namens, dann Bedeutung. */
export function findEntries(query, language) {
  const q = plain(query);
  if (!q) return [];
  const rank = (e) => {
    const names = e.names.map(plain);
    if (names.includes(q)) return 0;
    if (names.some((n) => n.startsWith(q))) return 1;
    const [what, how] = e.text[language] || e.text.de;
    if (plain(what).split(' ').some((w) => w.startsWith(q))) return 2;
    if (q.length > 2 && names.some((n) => n.includes(q))) return 3;
    return q.length > 3 && plain(`${what} ${how}`).includes(q) ? 4 : 9;
  };
  const hits = GLOSSARY.filter((e) => e.text[language]?.[0]).map((e, i) => [rank(e), i, e]).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // Dass „langsam“ irgendwo in einer Erklärung steht, zählt nur, wenn sonst nichts passt
  return hits.filter(([r]) => r < 4 || hits[0][0] === 4).map(([, , e]) => e);
}
