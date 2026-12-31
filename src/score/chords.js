/**
 * Leggio – Akkordnamen: lesen, transponieren, Tonart schätzen, anzeigen, klingen lassen.
 *
 * Ohne DOM, damit auch Tests und Worker die Datei nutzen können. Ein Akkord ist
 * { root:{step,alter}, kind, degrees?, bass?:{step,alter}, text, source? }, kind wie in MusicXML, source: print | import |
 * hand | auto. N.C. („kein Akkord“) hat kind 'none' und keinen Grundton. Intern gilt immer die internationale Schreibweise (B = h); ob jemand
 * H und B oder B und B♭ sieht, entscheidet erst chordName. Transponiert wird auf der Quintenkette
 * (… B♭ = -2, F = -1, C = 0, G = 1 …), so bleiben Cis und Des verschieden.
 */
import { parseChordSymbol } from './writer.js';

const CHAIN = 'FCGDAEB';
const LETTER = Object.fromEntries([...CHAIN].map((s, i) => [s, i - 1]));
const mod = (n, m) => ((n % m) + m) % m;
const toChain = ({ step, alter }) => LETTER[step] + 7 * alter;
const fromChain = (q) => ({ step: CHAIN[mod(q + 1, 7)], alter: Math.floor((q + 1) / 7) });
export const pitchClass = (note) => mod(toChain(note) * 7, 12);

const WORD = '(?:[Mm]aj|min|dim|aug|sus|add|omit|alt|no|mi|ma|m|M|\\+|-|°|ø|Δ|j)';
const PART = `(?:${WORD}?[#b♯♭+-]?(?:13|11|10|2|3|4|5|6|7|9)|${WORD})`;
const NAME = new RegExp(`^([A-H])([#b♯♭]?)((?:${PART}|\\((?:${PART}[,/]?)+\\)|/9){0,5})(?:/([A-H])([#b♯♭]?))?$`);
const NONE = /^(?:N\.?\s?C\.?|no chord)$/i;
const ALTER = { '#': 1, '♯': 1, '+': 1, b: -1, '♭': -1, '-': -1 };

/** Töne je Art als Stufen der Durtonleiter; b und # davor verschieben sie. */
const TONES = {
  major: '1 3 5', minor: '1 b3 5', augmented: '1 3 #5', diminished: '1 b3 b5', power: '1 5',
  'suspended-second': '1 2 5', 'suspended-fourth': '1 4 5', 'major-sixth': '1 3 5 6', 'minor-sixth': '1 b3 5 6',
  dominant: '1 3 5 b7', 'major-seventh': '1 3 5 7', 'minor-seventh': '1 b3 5 b7', 'major-minor': '1 b3 5 7',
  'diminished-seventh': '1 b3 b5 bb7', 'half-diminished': '1 b3 b5 b7',
  'dominant-ninth': '1 3 5 b7 9', 'major-ninth': '1 3 5 7 9', 'minor-ninth': '1 b3 5 b7 9',
  'dominant-11th': '1 5 b7 9 11', 'minor-11th': '1 b3 5 b7 9 11', 'dominant-13th': '1 3 5 b7 9 13', 'minor-13th': '1 b3 5 b7 9 13',
};
/** Stufe der Durtonleiter als Abstand auf der Quintenkette */
const STEPS = { 1: 0, 2: 2, 3: 4, 4: -1, 5: 1, 6: 3, 7: 5, 9: 2, 10: 4, 11: -1, 13: 3 };
const ROLES = { 1: 'root', 3: 'third', 5: 'fifth', 7: 'seventh' };
const MINOR = /^(minor|diminished|half-diminished|major-minor)/;

/** Ausgeschriebene deutsche Vorzeichen: Fis, Es, As7 … (aber nicht Asus4) */
const SPELLED = /(^|\/)([CDFGA])is(?!us)|(^|\/)([DG])es|(^|\/)([EA])s(?!us)/g;
/** Kommt H oder Fis vor, ist es deutsche Schreibweise, und ein B ohne Vorzeichen meint B♭. */
export const isGerman = (names) => names.some((s) => /^\(?H|\/H/.test(s) || s.search(SPELLED) >= 0);

/**
 * „F#m7b5/C“ → Akkord, oder null, wenn das kein Akkordname ist.
 * @param {string} name
 * @param {{german?:boolean, source?:string}} [opt]  german: H = h, B = b
 */
export function readChord(name, { german = false, source } = {}) {
  const from = source ? { source } : {};
  const s = String(name ?? '').trim();
  if (NONE.test(s)) return { root: null, kind: 'none', text: 'N.C.', ...from };
  const m = NAME.exec(s.replace(SPELLED, (_, a, sharp, b, flat, c, short) => (sharp ? `${a}${sharp}#` : flat ? `${b}${flat}b` : `${c}${short}b`)));
  if (!m) return null;
  const note = (step, sign) => ({ step: step === 'H' ? 'B' : step, alter: german && step === 'B' && !sign ? -1 : ALTER[sign] || 0 });
  const text = m[3];
  // Klammern und Schreibweisen, die der Leser der MusicXML-Ausgabe nicht kennt, vorher angleichen
  const plain = text.replace(/[()]/g, '').replace(/♯/g, '#').replace(/♭/g, 'b').replace(/^(?:m|min|mi|-)(?:[Mm]aj|ma|M|Δ|j)7?/, 'mM7').replace(/^Maj/, 'maj').replace(/^(?:\+|aug)7/, '7#5');
  let { kind } = parseChordSymbol(`C${plain}`);
  const degrees = [];
  const add = (value, alter = 0, type = 'add') => { if (!degrees.some((d) => d.value === value && d.type === type)) degrees.push({ value, alter, type }); };
  if (/^dominant/.test(kind) && /sus/.test(plain)) kind = 'suspended-fourth';
  if (/sus2/.test(plain)) kind = 'suspended-second';
  if (kind === 'suspended-fourth' || kind === 'suspended-second') {
    if (/^(7|9|13)/.test(plain)) add(7);
    if (/^(9|13)/.test(plain) || /sus24|sus2sus4/.test(plain)) add(9);
    if (/^13/.test(plain)) add(13);
  }
  if (/^6\/?9/.test(plain)) add(9);
  if (/^2/.test(plain)) add(9);
  if (/^4/.test(plain)) kind = 'suspended-fourth';
  if (/^maj13|^M13/.test(plain)) { kind = 'major-ninth'; add(13); }
  if (/^alt|^7alt/.test(plain)) { kind = 'dominant'; add(9, -1); add(5, 1, 'alter'); }
  for (const [, n] of plain.matchAll(/add#?b?(\d+)/g)) add(+n);
  for (const [, n] of plain.matchAll(/(?:no|omit)(\d+)/g)) add(+n, 0, 'subtract');
  if (kind !== 'half-diminished') for (const [, sign, n] of plain.matchAll(/([#b+]|-(?=5|9))(5|9|11|13)/g)) add(+n, ALTER[sign], +n === 5 ? 'alter' : 'add');
  return { root: note(m[1], m[2]), kind, ...(degrees.length && { degrees }), ...(m[4] && { bass: note(m[4], m[5]) }), text, ...from };
}

/** Um so viele Quinten verschieben. Doppelte Vorzeichen werden dabei enharmonisch vereinfacht. */
export function transposeChord(chord, fifths) {
  if (!chord.root || !fifths) return chord;
  const move = (n) => {
    let q = toChain(n) + fifths;
    while (q > 12) q -= 12; // ab his
    while (q < -8) q += 12; // unter fes
    return fromChain(q);
  };
  return { ...chord, root: move(chord.root), ...(chord.bass && { bass: move(chord.bass) }) };
}

/** Halbtöne → Quinten, und zwar so, dass die neue Tonart möglichst wenige Vorzeichen hat (bei Gleichstand Kreuze). */
export function shiftFor(key, semitones) {
  const up = mod(semitones * 7, 12);
  return [up - 12, up, up + 12].reduce((a, b) => (Math.abs(key.fifths + b) <= Math.abs(key.fifths + a) ? b : a));
}

const SIGN = { 1: '♯', '-1': '♭', 2: '𝄪', '-2': '𝄫' };
/** Ein Ton, wie er auf dem Blatt heißt: B♭, oder B und H mit german. */
export function noteName({ step, alter }, german = false) {
  if (german && step === 'B' && alter === 0) return 'H';
  if (german && step === 'B' && alter === -1) return 'B';
  return step + (SIGN[alter] || '');
}
/** So steht der Akkord auf dem Blatt; german: H und B statt B und B♭. */
export function chordName(chord, { german = false } = {}) {
  if (!chord.root) return chord.text;
  return noteName(chord.root, german) + chord.text.replace(/#/g, '♯').replace(/b(?=\d)/g, '♭') + (chord.bass ? `/${noteName(chord.bass, german)}` : '');
}

/**
 * Die Töne eines Akkords mit ihrer Rolle, Grundton zuerst, richtig geschrieben (C7 hat ein b, kein ais).
 * Ein eigener Basston steht mit der Rolle 'bass' am Ende. Quarte, Sexte, None … sind 'added'.
 * @returns {{step:string, alter:number, pc:number, role:'root'|'third'|'fifth'|'seventh'|'added'|'bass'}[]}
 */
export function chordNotes(chord) {
  if (!chord.root) return [];
  let tones = (TONES[chord.kind] || TONES.major).split(' ').map((t) => ({ n: +t.replace(/\D/g, ''), alter: (t.match(/#/g) || []).length - (t.match(/b/g) || []).length }));
  for (const { value, alter, type } of chord.degrees || []) {
    if (type !== 'add') tones = tones.filter((t) => t.n !== value);
    if (type !== 'subtract') tones.push({ n: value, alter: value === 7 ? alter - 1 : alter }); // eine hinzugefügte Sieben ist die kleine
  }
  const out = [];
  const put = (note, role) => { const pc = pitchClass(note); if (!out.some((o) => o.pc === pc)) out.push({ ...note, pc, role }); };
  for (const { n, alter } of tones) put(fromChain(toChain(chord.root) + STEPS[n] + 7 * alter), ROLES[n] || 'added');
  if (chord.bass) out.push({ ...chord.bass, pc: pitchClass(chord.bass), role: 'bass' });
  return out;
}
/** Tonklassen, Grundton zuerst; ein eigener Basston ist nicht dabei. */
export const chordTones = (chord) => chordNotes(chord).filter((n) => n.role !== 'bass').map((n) => n.pc);

/** Ein schlichter Griff als MIDI-Töne: Bass links, der Akkord rechts zwischen g und fis'. */
export function voicing(chord) {
  const tones = chordTones(chord);
  if (!tones.length) return [];
  return [36 + pitchClass(chord.bass || chord.root), ...tones.map((p) => (p < 7 ? 60 : 48) + p).sort((a, b) => a - b)];
}

/**
 * Enger Griff um das eingestrichene c. Ganz unten liegt der Ton, der die Umkehrung ausmacht: Grundton, Terz, Quinte …
 * @param {number} [turn]  0 = Grundstellung, 1 = erste Umkehrung …
 * @param {boolean} [bass]  Die linke Hand spielt den Bass dazu. Dann klingt der Akkord nach dessen Ton, umgekehrt ist nur
 *   die rechte Hand. Ein Bass, der nicht zum Akkord gehört (C/D), ist immer dabei, sonst fehlte er.
 * @returns {{midi:number, role:string}[]}  aufsteigend
 */
export function gripOf(chord, turn = 0, bass = false) {
  const notes = chordNotes(chord), tones = notes.filter((n) => n.role !== 'bass');
  if (!tones.length) return [];
  const low = tones[turn % tones.length], out = [];
  if (bass || strangeBass(chord)) {
    const b = notes.find((n) => n.pc === pitchClass(chord.bass || chord.root));
    out.push({ midi: b.pc + (b.pc < 4 ? 48 : 36), role: b.role });
  }
  const from = (low.pc > 6 ? 48 : 60) + low.pc;
  const right = tones.map((t) => ({ midi: from + mod(t.pc - low.pc, 12), role: t.role }));
  return [...out, ...right.sort((p, q) => p.midi - q.midi)];
}
/** Der Bass gehört nicht zum Akkord, etwa D in C/D. */
export const strangeBass = (chord) => !!chord.bass && !chordTones(chord).includes(pitchClass(chord.bass));
/** So viele Umkehrungen hat der Akkord (mit der Grundstellung). */
export const turnsOf = (chord) => new Set(chordTones(chord)).size;

/**
 * Tonart aus den Akkorden: leitereigene zählen, der erste und der letzte besonders.
 * @returns {{fifths:number, minor:boolean}}
 */
export function guessKey(chords) {
  const list = chords.filter((c) => c.root);
  let best = { score: -1, fifths: 0, minor: false };
  for (const fifths of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
    for (const minor of [false, true]) {
      let score = 0;
      list.forEach((c, i) => {
        const d = toChain(c.root) - fifths, small = MINOR.test(c.kind);
        if (d >= -1 && d <= 5) score += (d >= 2) === small ? 1 : 0.3;
        if (d === (minor ? 3 : 0) && small === minor) score += i === 0 || i === list.length - 1 ? 2 : 0.4;
      });
      if (score > best.score + 1e-9) best = { score, fifths, minor };
    }
  }
  return { fifths: best.fifths, minor: best.minor };
}

/** „Key: Bbm“ → Tonart, oder null */
export function readKey(text, german = false) {
  const m = /^([A-H])\s?([#b♯♭]?)\s*(m(?!a)|min|moll|-)?/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const c = readChord(m[1].toUpperCase() + m[2], { german });
  return { fifths: toChain(c.root) - (m[3] ? 3 : 0), minor: !!m[3] };
}

/** Grundton der Tonart, nach dem Verschieben. */
export const keyName = (key, { german = false } = {}) => noteName(fromChain(key.fifths + (key.minor ? 3 : 0)), german);
