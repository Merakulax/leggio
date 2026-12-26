/**
 * Leggio – Wiederholungen, Klammern (Volten) und Sprünge lesen und schreiben, dazu das Tempo am Anfang.
 *
 * Nach dem Erkennen fragt Leggio, ob die Spielreihenfolge stimmt. Fehlt ein Zeichen oder steht es am falschen Takt,
 * wird es hier in die MusicXML geschrieben. Ein Eintrag je Takt beschreibt alles, was die Reihenfolge ändert:
 *   { start, end, times, ending: number[]|null, segno, coda, tocoda, fine, dacapo, dalsegno }
 * Noten, Notenwerte und Seitenumbrüche bleiben unberührt. Läuft ohne DOM.
 */

import { parseMusicXML, parseXML } from '../score/musicxml.js';
import { JUMP_WORDS } from '../score/playorder.js';
import { quarterBpm } from '../score/tempo.js';
import { serializeXML } from './edit.js';

export const JUMPS = ['segno', 'coda', 'tocoda', 'fine', 'dacapo', 'dalsegno'];
const WORDS = { tocoda: 'To Coda', fine: 'Fine', dacapo: 'D.C.', dalsegno: 'D.S.' };

const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const sameList = (a, b) => String(a || '') === String(b || '');

function partwise(xmlText) {
  const doc = parseXML(xmlText);
  const root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') throw new Error('Wiederholungen und Tempo lassen sich in dieser MusicXML nicht ändern (score-timewise).');
  return root;
}

/** Zeichen je Takt aus dem Score-Modell (parseMusicXML). */
export function signsOf(score) {
  return score.measures.map((m) => ({
    start: !!m.repeat.forward, end: !!m.repeat.backward, times: m.repeat.times || 2, ending: m.ending ? m.ending.slice() : null,
    ...Object.fromEntries(JUMPS.map((k) => [k, !!m.jump[k]])),
  }));
}

/** Klammern: Nachbartakte mit denselben Nummern gehören zusammen. Je Takt, ob dort eine beginnt oder aufhört. */
function brackets(signs) {
  return signs.map((s, i) => ({
    from: !!s.ending && !sameList(signs[i - 1]?.ending, s.ending),
    to: !!s.ending && !sameList(signs[i + 1]?.ending, s.ending),
  }));
}

/**
 * Zeichen in die MusicXML schreiben. Angefasst werden nur Takte, an denen sich etwas ändert; nur Klammern werden
 * gemeinsam neu gesetzt, weil Anfang und Ende in verschiedenen Takten stehen.
 * @param {string} xmlText
 * @param {ReturnType<typeof signsOf>} signs  gewünschter Stand, ein Eintrag je Takt
 */
export function writeSigns(xmlText, signs) {
  const now = signsOf(parseMusicXML(xmlText));
  const root = partwise(xmlText);
  const parts = kids(root, 'part').map((p) => kids(p, 'measure'));
  const last = now.length - 1;

  const bracketsChanged = signs.some((s, i) => !sameList(s.ending, now[i].ending));
  const spans = brackets(signs);
  signs.forEach((want, i) => {
    const have = now[i];
    parts.forEach((measures, pi) => {
      const m = measures[i];
      if (!m) return;
      if (want.start !== have.start) setRepeat(m, 'forward', want.start, i === last);
      if (want.end !== have.end || (want.end && want.times !== have.times)) setRepeat(m, 'backward', want.end, i === last, want.times);
      if (bracketsChanged) setEnding(m, want.ending, spans[i]);
      for (const k of JUMPS) {
        if (want[k] === have[k]) continue;
        if (!want[k]) {
          dropJump(m, k);
          if (k === 'tocoda' && !want.coda) dropJump(m, 'coda'); // das Coda-Zeichen steht auch dort, wo es zur Coda geht
        }
        else if (pi === 0) addJump(m, k);
      }
    });
  });
  return serializeXML(root);
}

// ---------------------------------------------------------------------------------------------
// Taktstriche

const BARLINE_ORDER = ['bar-style', 'footnote', 'level', 'wavy-line', 'segno', 'coda', 'fermata', 'ending', 'repeat'];
function put(barline, node) {
  barline.children = barline.children.filter((c) => c.name !== node.name);
  const rank = BARLINE_ORDER.indexOf(node.name);
  const at = barline.children.findIndex((c) => BARLINE_ORDER.indexOf(c.name) > rank);
  barline.children.splice(at < 0 ? barline.children.length : at, 0, node);
}

/** Taktstrich links oder rechts; fehlt er, wird er angelegt. */
function barlineAt(m, location) {
  const found = kids(m, 'barline').find((b) => (b.attrs.location || 'right') === location);
  if (found) return found;
  const b = el('barline', { location });
  if (location === 'left') m.children.splice(m.children.findIndex((c) => c.name === 'print') + 1, 0, b);
  else m.children.push(b);
  return b;
}

/** Taktstriche ohne Inhalt entfernen. */
const tidy = (m) => { m.children = m.children.filter((c) => c.name !== 'barline' || c.children.length || Object.keys(c.attrs).some((k) => k !== 'location')); };

function setRepeat(m, direction, on, isLast, times = 2) {
  const style = direction === 'forward' ? 'heavy-light' : 'light-heavy';
  for (const b of kids(m, 'barline')) {
    if (!b.children.some((c) => c.name === 'repeat' && c.attrs.direction === direction)) continue;
    b.children = b.children.filter((c) => c.name !== 'repeat');
    // Der dicke Strich gehört zum Wiederholungszeichen; am Schluss des Stücks bleibt er als Schlussstrich
    if (!(isLast && direction === 'backward')) b.children = b.children.filter((c) => !(c.name === 'bar-style' && c.text.trim() === style));
  }
  if (on) {
    const b = barlineAt(m, direction === 'forward' ? 'left' : 'right');
    put(b, el('bar-style', {}, [], style));
    put(b, el('repeat', { direction, ...(direction === 'backward' && times > 2 ? { times: String(times) } : {}) }));
  }
  tidy(m);
}

function setEnding(m, numbers, span) {
  for (const b of kids(m, 'barline')) b.children = b.children.filter((c) => c.name !== 'ending');
  const number = (numbers || []).join(', ');
  if (span.from) put(barlineAt(m, 'left'), el('ending', { number, type: 'start' }, [], `${(numbers || []).join('., ')}.`));
  if (span.to) put(barlineAt(m, 'right'), el('ending', { number, type: 'stop' }));
  tidy(m);
}

// ---------------------------------------------------------------------------------------------
// Sprünge: Segno, Coda, Fine, D.C., D.S.

const typesOf = (d) => kids(d, 'direction-type');
const isSign = (k, t) => !!JUMP_WORDS[k] && kids(t, 'words').some((w) => JUMP_WORDS[k].test(w.text)) || (!WORDS[k] && kids(t, k).length > 0);

function dropJump(m, k) {
  if (!WORDS[k]) for (const b of kids(m, 'barline')) b.children = b.children.filter((c) => c.name !== k);
  const bare = (s) => { delete s.attrs[k]; return !Object.keys(s.attrs).length && !s.children.length; };
  m.children = m.children.filter((c) => {
    if (c.name === 'sound') return !(k in c.attrs && bare(c));
    if (c.name !== 'direction') return true;
    const sounds = kids(c, 'sound').filter((s) => k in s.attrs), printed = typesOf(c).some((t) => isSign(k, t));
    if (!sounds.length && !printed) return true;
    const empty = sounds.filter(bare);
    c.children = c.children.filter((x) => !empty.includes(x) && !(x.name === 'direction-type' && isSign(k, x)));
    return typesOf(c).length > 0;
  });
}

const isMusic = (c) => ['note', 'backup', 'forward', 'direction', 'harmony'].includes(c.name);

function addJump(m, k) {
  const sound = el('sound', { [k]: ['fine', 'dacapo'].includes(k) ? 'yes' : k === 'dalsegno' ? 'segno' : k === 'tocoda' ? 'coda' : k });
  // Steht das Zeichen schon da und zählt nur nicht als Sprung? Dann bekommt es seine Wirkung.
  const there = kids(m, 'direction').find((d) => typesOf(d).some((t) => isSign(k, t)));
  if (there) {
    const s = kids(there, 'sound')[0];
    if (s) Object.assign(s.attrs, sound.attrs); else there.children.push(sound);
    return;
  }
  const d = el('direction', { placement: 'above' }, [el('direction-type', {}, [WORDS[k] ? el('words', {}, [], WORDS[k]) : el(k)]), sound]);
  if (k === 'segno' || k === 'coda') { // gilt ab Taktanfang
    const at = m.children.findIndex(isMusic);
    m.children.splice(at < 0 ? m.children.length : at, 0, d);
    return;
  }
  const at = m.children.findLastIndex(isMusic); // gilt am Taktende, vor dem rechten Taktstrich
  m.children.splice(at + 1, 0, d);
}

// ---------------------------------------------------------------------------------------------
// Was beim Ändern übrig bleibt

/**
 * Unfertiges, das die Reihenfolge anders ausfallen lässt, als man es meint.
 * @returns {Array<{kind:'noEnd'|'noEndingRepeat'|'noSegno'|'noCoda'|'noReturn', measureIndex:number}>}
 */
export function looseSigns(signs) {
  const out = [];
  const returns = signs.some((s) => s.dacapo || s.dalsegno);
  signs.forEach((s, i) => {
    if (s.start) {
      const next = signs.findIndex((x, k) => k > i && x.start);
      if (!signs.slice(i, next < 0 ? undefined : next).some((x) => x.end)) out.push({ kind: 'noEnd', measureIndex: i });
    }
    // Eine Klammer, nach der noch eine andere kommt, endet mit einem Wiederholungszeichen
    const after = signs[i + 1]?.ending;
    if (s.ending && after && !sameList(s.ending, after) && !s.end) out.push({ kind: 'noEndingRepeat', measureIndex: i });
    if (s.dalsegno && !signs.some((x) => x.segno)) out.push({ kind: 'noSegno', measureIndex: i });
    if (s.tocoda && !signs.some((x) => x.coda)) out.push({ kind: 'noCoda', measureIndex: i });
    else if (s.tocoda && !returns) { // Ohne D.C. und D.S. springt es beim letzten Mal in der Wiederholung
      const end = signs.findIndex((x, k) => k >= i && x.end);
      if (end < 0 || signs.slice(i + 1, end + 1).some((x) => x.start)) out.push({ kind: 'noReturn', measureIndex: i });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Sprünge und Klammern aus der PDF: Wörter („To Coda“, „(to Outro)“, „D.S. al Coda“), die Zeichen für Segno und Coda, Volten

const PRINTED = [
  ['tocoda', /^(?:(?:go )?to(?: the)?|zu[rm]) (?:coda|outro|ending|schluss)$/i], ['coda', /^(?:coda|outro|ending|schluss)$/i],
  ['dacapo', /^(?:d\. ?c\.|da capo\b)/i], ['dalsegno', /^(?:d\. ?s\.|dal segno\b)/i], ['fine', /^fine\.?$/i],
];

/** Der Takt, zu dem etwas auf der Seite gehört: erst das nächste System, darin der Takt. */
function measureAt(placed, page, x, y) {
  const off = (a, b, v) => Math.max(a - v, 0, v - b);
  return placed.filter((m) => m.page === page && m.box)
    .map((m) => ({ m, dy: off(m.box.top, m.box.bottom, y), dx: off(m.box.x0, m.box.x1, x) }))
    .filter(({ m, dy }) => dy < Math.max(0.6 * (m.box.bottom - m.box.top), 7 * (m.staves?.[0]?.spacing || 0)))
    .sort((a, b) => a.dy - b.dy)
    .filter(({ m }, _, [first]) => m.system === first.m.system)
    .sort((a, b) => a.dx - b.dx)[0]?.m;
}

/**
 * Segno- und Coda-Zeichen. Das Coda-Zeichen steht zweimal: wo der Sprung beginnt (gilt am Ende eines Takts) und wo er
 * landet (gilt am Anfang). In „D.S. al 𝄌“ gehört es zum Wort.
 */
function signJumps(pages, placed, words) {
  const all = pages.flatMap((p) => (p.glyphs || []).filter((g) => g.type === 'segno' || g.type === 'coda').map((g) => {
    const x = g.x + g.w / 2, m = measureAt(placed, p.num, x, g.y);
    return m && { type: g.type, measureIndex: m.measureIndex, at: (x - m.box.x0) / (m.box.x1 - m.box.x0), last: !placed.some((o) => o.page === m.page && o.system === m.system && o.measureIndex === m.measureIndex + 1) };
  })).filter(Boolean).sort((a, b) => a.measureIndex - b.measureIndex || a.at - b.at);
  const from = (g) => g.measureIndex + (g.at > 0.75 && !g.last ? 1 : 0), to = (g) => Math.max(0, g.measureIndex - (g.at < 0.35 ? 1 : 0));
  const out = [], segno = all.find((g) => g.type === 'segno'), told = words.find((w) => w.kind === 'tocoda');
  if (segno) out.push({ kind: 'segno', measureIndex: from(segno), text: 'Segno' });
  const codas = all.filter((g) => g.type === 'coda' && !words.some((w) => ['dacapo', 'dalsegno'].includes(w.kind) && w.measureIndex === g.measureIndex) && !(told && Math.abs(told.measureIndex - to(g)) < 2 && g.measureIndex <= told.measureIndex + 1))
    .filter((g, i, list) => !i || g.measureIndex !== list[i - 1].measureIndex);
  if (codas.length === 2 && !told) out.push({ kind: 'tocoda', measureIndex: to(codas[0]), text: 'Coda' });
  if (codas.length === (told ? 1 : 2)) out.push({ kind: 'coda', measureIndex: from(codas.at(-1)), text: 'Coda' });
  return out;
}

/**
 * Sprünge aus Text und Zeichen der PDF. Es zählen nur Wörter, die für sich stehen und nah an einem System liegen, also kein Titel.
 * @param {Array<{num:number, texts?:Array<{text:string, x:number, y:number}>, glyphs?:Array}>} pages  Textstücke (Mitte) und Zeichen in Pixeln der Seitenanalyse
 * @param {Array<{measureIndex:number, page:number, system:number, box?:{x0:number,x1:number,top:number,bottom:number}}>} placed
 * @returns {Array<{kind:string, measureIndex:number, text:string}>}
 */
export function printedJumps(pages, placed) {
  const out = [];
  for (const p of pages) for (const t of p.texts || []) {
    const word = t.text.replace(/[()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
    const kind = PRINTED.find(([, re]) => re.test(word))?.[0];
    if (!kind) continue;
    const m = measureAt(placed, p.num, t.x, t.y);
    if (m && !out.some((o) => o.kind === kind && o.measureIndex === m.measureIndex)) out.push({ kind, measureIndex: m.measureIndex, text: word });
  }
  for (const g of signJumps(pages, placed, out)) if (!out.some((o) => o.kind === g.kind)) out.push(g);
  return out.sort((a, b) => a.measureIndex - b.measureIndex);
}

/**
 * Klammern (Volten) aus der PDF: eine Zahl unter einer waagrechten Linie über dem System. Läuft die Linie am Zeilenende
 * weiter, beginnt die nächste Zeile mit einer Linie ohne Zahl. Manche Ausgaben lassen lange Klammern in der Mitte weg und
 * zeichnen erst ihr Ende wieder: eine Linie ohne Zahl, mit Haken am Schluss. Es zählen nur Klammern, die lückenlos aufeinander folgen.
 * @returns {Array<{numbers:number[], from:number, to:number}>}  Takte von…bis
 */
export function printedEndings(pages, placed) {
  const found = [], tails = [];
  for (const p of pages) {
    const mine = placed.filter((m) => m.page === p.num && m.box && m.staves?.length);
    for (const system of [...new Set(mine.map((m) => m.system))].sort((a, b) => a - b)) {
      const row = mine.filter((m) => m.system === system).sort((a, b) => a.box.x0 - b.box.x0), { top, spacing: s } = row[0].staves[0];
      const above = Math.max(top - 10 * s, ...mine.map((m) => m.staves.at(-1).bottom + s).filter((y) => y < top)); // nicht bis in die Zeile darüber
      const lines = (p.glyphs || []).filter((g) => g.type === 'line' && !g.dashed && Math.abs(g.y1 - g.y) < 0.1 * s && g.x1 - g.x > 3 * s && g.y < top - s && g.y > above).sort((a, b) => a.x - b.x);
      const closed = (l) => (p.glyphs || []).some((g) => g.type === 'line' && Math.abs(g.x1 - g.x) < 0.25 * s && Math.abs(g.x - l.x1) < 0.3 * s && Math.abs(Math.min(g.y, g.y1) - l.y) < 0.3 * s && Math.abs(g.y1 - g.y) > 0.8 * s);
      let first = true;
      for (const l of lines) {
        const label = (p.texts || []).find((t) => /^\s*\d\s*(?:[.,–-]\s*\d?\s*)*$/.test(t.text) && t.x0 > l.x - 0.5 * s && t.x0 < l.x + 2.5 * s && t.y > l.y - 0.5 * s && t.y < l.y + 2.5 * s);
        const over = row.filter((m) => Math.min(l.x1, m.box.x1) - Math.max(l.x, m.box.x0) > 0.5 * (m.box.x1 - m.box.x0) || (l.x + 0.5 * s >= m.box.x0 && l.x + 0.5 * s < m.box.x1 && l.x < m.box.x0 + 0.5 * (m.box.x1 - m.box.x0)));
        if (!over.length) continue;
        const from = over[0].measureIndex, to = over.at(-1).measureIndex, before = found.at(-1);
        if (label) found.push({ numbers: label.text.match(/\d/g).map(Number), from, to, open: l.x1 > row.at(-1).box.x1 - 1.5 * s });
        else if (first && before?.open && from === before.to + 1 && over[0] === row[0]) Object.assign(before, { to, open: l.x1 > row.at(-1).box.x1 - 1.5 * s });
        else { if (closed(l)) tails.push({ from, to }); continue; }
        first = false;
      }
    }
  }
  for (const t of tails) {
    const i = found.findIndex((e) => e.from === t.to + 1), before = found[i - 1];
    if (before && before.to < t.from && Math.min(...found[i].numbers) === Math.max(...before.numbers) + 1) before.to = t.to;
  }
  const follows = (a, b) => a && b && b.from === a.to + 1 && Math.min(...b.numbers) === Math.max(...a.numbers) + 1;
  return found.filter((e, i) => follows(found[i - 1], e) || (e.numbers.includes(1) && follows(e, found[i + 1]))).map(({ numbers, from, to }) => ({ numbers, from, to }));
}

/**
 * Gedruckte Klammern und Sprünge in die Zeichen übernehmen. Die Klammern gelten, wie sie gedruckt sind, und am Ende jeder außer der
 * letzten steht die Wiederholung. Sprünge kommen nur zusammen dazu, wenn jeder sein Ziel hat und keiner bloß aus einem Wort wie „Outro“ geschlossen ist.
 * @param {ReturnType<typeof signsOf>} signs  wird geändert
 * @returns {boolean} hat sich etwas geändert?
 */
export function takePrinted(signs, jumps, endings) {
  const before = JSON.stringify(signs);
  endings.forEach((e, i) => {
    for (let k = e.from; k <= e.to; k++) signs[k].ending = e.numbers.slice();
    const next = endings[i + 1];
    if (next?.from === e.to + 1) signs[e.to].end = true;
  });
  const trial = signs.map((s) => ({ ...s }));
  for (const j of jumps) trial[j.measureIndex][j.kind] = true;
  const back = trial.some((s) => s.dacapo || s.dalsegno), lands = (k) => trial.some((s) => s[k]);
  const whole = back && lands('tocoda') === lands('coda') && (lands('segno') || !trial.some((s) => s.dalsegno));
  if (whole && !jumps.some((j) => /outro|ending|schluss/i.test(j.text))) trial.forEach((s, i) => Object.assign(signs[i], s));
  return JSON.stringify(signs) !== before;
}

// ---------------------------------------------------------------------------------------------
// Tempo am Anfang

/** Metronomangabe in Takt 1 setzen („♩ = 92“), eine vorhandene wird ersetzt. */
export function writeTempo(xmlText, { bpm, beatUnit, dots = 0 }) {
  const root = partwise(xmlText);
  const firsts = kids(root, 'part').map((p) => kids(p, 'measure')[0]).filter(Boolean);
  const metronome = el('metronome', { parentheses: 'no' }, [el('beat-unit', {}, [], beatUnit), ...(dots ? [el('beat-unit-dot')] : []), el('per-minute', {}, [], bpm)]);
  const tempo = String(Math.round(quarterBpm({ bpm, beatUnit, dots }) * 100) / 100);

  // Die erste Angabe behält ihren Platz (und ein Wort wie „Moderato“ daneben), nur die Zahl ist neu
  const directions = firsts.flatMap((m) => kids(m, 'direction'));
  const old = directions.find((d) => typesOf(d).some((t) => kids(t, 'metronome').length));
  for (const m of firsts) for (const c of m.children) {
    if (c.name === 'sound') delete c.attrs.tempo;
    if (c.name === 'direction') for (const s of kids(c, 'sound')) delete s.attrs.tempo;
  }
  const home = old || directions.find((d) => typesOf(d).some((t) => kids(t, 'words').length) && firsts[0].children.indexOf(d) >= 0 && firsts[0].children.indexOf(d) < firsts[0].children.findIndex((c) => c.name === 'note'));
  if (old) {
    const t = typesOf(old).find((x) => kids(x, 'metronome').length);
    t.children = t.children.map((c) => (c.name === 'metronome' ? metronome : c));
  } else if (home) {
    home.children.splice(home.children.findLastIndex((c) => c.name === 'direction-type') + 1, 0, el('direction-type', {}, [metronome]));
  }
  if (home) {
    const s = kids(home, 'sound')[0];
    if (s) s.attrs.tempo = tempo; else home.children.push(el('sound', { tempo }));
  } else {
    const at = firsts[0].children.findIndex(isMusic);
    firsts[0].children.splice(at < 0 ? firsts[0].children.length : at, 0, el('direction', { placement: 'above' }, [el('direction-type', {}, [metronome]), el('sound', { tempo })]));
  }
  // Übrig gebliebene leere <sound/> entfernen
  for (const m of firsts) {
    const empty = (s) => s.name === 'sound' && !Object.keys(s.attrs).length && !s.children.length;
    for (const d of kids(m, 'direction')) d.children = d.children.filter((c) => !empty(c));
    m.children = m.children.filter((c) => !empty(c));
  }
  return serializeXML(root);
}
