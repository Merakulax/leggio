/**
 * Leggio – Wiederholungen, Klammern (Volten) und Sprünge lesen und schreiben, dazu das Tempo am Anfang.
 *
 * Nach dem Erkennen fragt Leggio, ob die Spielreihenfolge stimmt. Fehlt ein Zeichen oder steht es am falschen Takt,
 * wird es hier in die MusicXML geschrieben. Ein Eintrag je Takt beschreibt alles, was die Reihenfolge ändert:
 *   { start, end, times, ending: number[]|null, segno, coda, tocoda, fine, dacapo, dalsegno }
 * Noten, Notenwerte und Seitenumbrüche bleiben unberührt. Läuft ohne DOM.
 */

import { parseMusicXML, parseXML } from '../score/musicxml.js';
import { quarterBpm } from '../score/tempo.js';
import { serializeXML } from './edit.js';

export const JUMPS = ['segno', 'coda', 'tocoda', 'fine', 'dacapo', 'dalsegno'];
const WORDS = { tocoda: 'To Coda', fine: 'Fine', dacapo: 'D.C.', dalsegno: 'D.S.' };
/** Woran ein gedrucktes Wort zu erkennen ist („D.C. al Fine“ gehört zum Da capo). */
const IS_WORD = { tocoda: /\bto\s+coda\b|zur\s+coda/i, fine: /^\s*fine\s*$/i, dacapo: /\bd\.?\s*c\b|da\s+capo/i, dalsegno: /\bd\.?\s*s\b|dal\s+segno/i };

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
        if (!want[k]) dropJump(m, k);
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
const isSign = (k, t) => (WORDS[k] ? kids(t, 'words').some((w) => IS_WORD[k].test(w.text)) : kids(t, k).length > 0);

function dropJump(m, k) {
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
// Sprünge, die im Druck als Wort stehen („To Coda“, „(to Outro)“, „D.S. al Coda“)

const PRINTED = [
  ['tocoda', /^(?:(?:go )?to(?: the)?|zu[rm]) (?:coda|outro|ending|schluss)$/i], ['coda', /^(?:coda|outro|ending|schluss)$/i],
  ['dacapo', /^(?:d\. ?c\.|da capo\b)/i], ['dalsegno', /^(?:d\. ?s\.|dal segno\b)/i], ['fine', /^fine$/i],
];

/**
 * Sprünge aus dem Text der PDF. Es zählen nur Wörter, die für sich stehen und nah an einem System liegen, also kein Titel.
 * @param {Array<{num:number, texts?:Array<{text:string, x:number, y:number}>}>} pages  Textstücke, Mitte in Pixeln der Seitenanalyse
 * @param {Array<{measureIndex:number, page:number, system:number, box?:{x0:number,x1:number,top:number,bottom:number}}>} placed
 * @returns {Array<{kind:string, measureIndex:number, text:string}>}
 */
export function printedJumps(pages, placed) {
  const out = [];
  for (const p of pages) for (const t of p.texts || []) {
    const word = t.text.replace(/[()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
    const kind = PRINTED.find(([, re]) => re.test(word))?.[0];
    if (!kind) continue;
    const off = (a, b, v) => Math.max(a - v, 0, v - b);
    const near = placed.filter((m) => m.page === p.num && m.box)
      .map((m) => ({ m, dy: off(m.box.top, m.box.bottom, t.y), dx: off(m.box.x0, m.box.x1, t.x) }))
      .filter(({ m, dy }) => dy < 0.6 * (m.box.bottom - m.box.top))
      .sort((a, b) => a.dy - b.dy)
      .filter(({ m }, _, [first]) => m.system === first.m.system) // erst das nächste System, darin der Takt
      .sort((a, b) => a.dx - b.dx)[0];
    if (near && !out.some((o) => o.kind === kind && o.measureIndex === near.m.measureIndex)) out.push({ kind, measureIndex: near.m.measureIndex, text: word });
  }
  return out.sort((a, b) => a.measureIndex - b.measureIndex);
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
