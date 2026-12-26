/**
 * Leggio – ein eingefügtes Lied spielen: Reihenfolge, Längen, Tonart. Ohne DOM; die Seite dazu ist src/chords/page.js.
 *
 * Wie lange ein Akkord dauert, steht in keinem kopierten Text. Bis jemand es sagt (oder mitklopft), gilt BAR.
 */
import { chordName, guessKey, isGerman, keyName, readChord, readKey, shiftFor, transposeChord } from '../score/chords.js';

export const BAR = 4;
const LENGTHS = [1, 2, 3, 4, 6, 8, 12, 16];

/** Alle Akkorde in der Reihenfolge, in der gespielt wird; „x2“ hinter Zeile oder Überschrift ist ausgeschrieben. */
export function steps(song) {
  const out = [];
  song.sections.forEach((s) => {
    for (let a = 0; a < s.times; a++) for (const line of s.lines) for (let b = 0; b < line.times; b++) for (const chord of line.chords) out.push({ line, chord, beats: chord.beats || BAR });
  });
  return out;
}

/** Halbtöne verschieben und dabei zwischen fünf tiefer und sechs höher bleiben */
export const turnKey = (semitones, by) => ((semitones + by + 17) % 12) - 5;

/**
 * Das gelesene Lied, so wie es gespeichert wird.
 * @param {object} best   Ergebnis von bestOf (sheet.js)
 * @param {object} [old]  das Lied, dessen Text geändert wurde: Titel, Längen und Einstellungen bleiben
 */
export function newEntry({ text, song, lines, kinds, doubts }, old) {
  return {
    ...(old?.pattern && { pattern: old.pattern }), ...(old?.count !== undefined && { count: old.count }), id: old?.id || crypto.randomUUID(), title: old?.title || song.title || firstWords(song), raw: text, lines, kinds, doubts, given: {}, picks: {},
    song: old ? keepBeats(old.song, song) : song, semitones: old?.semitones || 0, german: old?.german ?? song.german, bpm: old?.bpm || song.bpm || 90, ...(old?.bpmSet && { bpmSet: true }),
  };
}

const same = (a, b) => a.text.trim() === b.text.trim() && a.chords.map((c) => c.name).join(' ') === b.chords.map((c) => c.name).join(' ');
/** Länge setzen, und zwar in jeder Zeile, die genauso lautet: Der Refrain muss nur einmal stimmen. */
export function setBeats(song, line, chord, beats) {
  const at = line.chords.indexOf(chord);
  for (const s of song.sections) for (const l of s.lines) if (l === line || same(l, line)) l.chords[at].beats = beats;
}
/** Die nächste übliche Länge, größer oder kleiner */
export function nextLength(beats, by) {
  const i = LENGTHS.findIndex((l) => l >= beats);
  return LENGTHS[Math.max(0, Math.min(LENGTHS.length - 1, (i < 0 ? LENGTHS.length : i) + by))];
}
/** Mitgeklopfte Dauer → übliche Länge in Schlägen */
export const tappedLength = (ms, bpm) => { const b = (ms / 60000) * bpm; return LENGTHS.reduce((a, x) => (Math.abs(Math.log(x / b)) < Math.abs(Math.log(a / b)) ? x : a)); };

/** Längen in das neu gebaute Lied mitnehmen, wenn sich nur geändert hat, welche Zeilen dazugehören. */
export function keepBeats(from, to) {
  const old = new Map(from.sections.flatMap((s) => s.lines).map((l) => [l.from, l]));
  for (const s of to.sections) for (const l of s.lines) l.chords.forEach((c, i) => { const o = old.get(l.from)?.chords[i]; if (o?.name === c.name && o.beats) c.beats = o.beats; });
  return to;
}

/** Tonart des Lieds, wie es dasteht: aus der Angabe, sonst aus den Akkorden geschätzt. */
export function songKey(song) {
  const chords = song.sections.flatMap((s) => s.lines.flatMap((l) => l.chords.map((c) => readChord(c.name, { german: song.german })))).filter(Boolean);
  const said = song.key && readKey(song.key, song.german || isGerman([song.key]));
  const guess = guessKey(chords);
  // Steht oben „G“ und die Griffe sind in E, meint die Angabe den Klang mit Kapodaster: dann zählen die Griffe
  if (said && song.capo && said.fifths !== guess.fifths && shiftFor(guess, song.capo) + guess.fifths === said.fifths) return guess;
  return said || guess;
}

/**
 * Lied in einer anderen Tonart ansehen.
 * @param {object} song
 * @param {{semitones?:number, german?:boolean}} view
 */
export function inKey(song, { semitones = 0, german = song.german } = {}) {
  const key = songKey(song), fifths = semitones ? shiftFor(key, semitones) : 0;
  const now = { fifths: key.fifths + fifths, minor: key.minor };
  const chord = (name) => { const c = readChord(name, { german: song.german, source: 'import' }); return c && transposeChord(c, fifths); };
  return { key: now, keyText: keyName(now, { german }), chord, name: (name) => { const c = chord(name); return c ? chordName(c, { german }) : name; } };
}

/** Titel für ein Lied ohne Titel: die erste gesungene Zeile */
export function firstWords(song) {
  const line = song.sections.flatMap((s) => s.lines).find((l) => /\p{L}{2}/u.test(l.text))?.text.trim() || '';
  return line.replace(/[\s,;.:–-]+$/, '').slice(0, 60);
}
