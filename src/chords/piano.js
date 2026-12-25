/**
 * Leggio – aus einem eingefügten Lied Klaviernoten machen (MusicXML), damit es im Notenpult ein Stück wie jedes andere ist.
 * Ohne DOM.
 *
 * Bekannt sind nur die Akkorde, ihre Längen und der Text dazwischen. Eine Melodie steht in keinem kopierten Text, also
 * wird keine erfunden: links der Basston, rechts der Griff, darunter der Text ab dem Akkord, bei dem er steht.
 */
import { chordName, chordNotes, voicing } from '../score/chords.js';
import { neutralToMusicXML } from '../score/writer.js';
import { inKey, steps } from './song.js';

/** Wie die rechte Hand den Griff spielt: liegen lassen, in Vierteln, in Achteln gebrochen */
export const PATTERNS = ['held', 'beats', 'broken'];
const ORDER = [0, 1, 2, 1];
const BAR_BEATS = 4;

/**
 * Der eine Griff zu einem Akkord, auf dem Liedblatt wie in den Noten: links der Bass (e bis dis'), rechts der Akkord
 * zwischen c' und h', so bleibt die Hand an einem Ort.
 * @returns {{midi:number, step:string, alter:number, role:string, hand:'L'|'R'}[]}  Bass zuerst, dann aufsteigend
 */
export function handsOf(chord) {
  const names = chordNotes(chord);
  if (!names.length) return [];
  const [low, ...rest] = voicing(chord), named = (midi, hand) => {
    const pc = midi % 12, n = names.find((x) => x.pc === pc);
    return { midi, step: n.step, alter: n.alter, role: n.role, hand };
  };
  return [named(low % 12 < 4 ? low + 12 : low, 'L'), ...rest.map((m) => 60 + (m % 12)).sort((a, b) => a - b).map((m) => named(m, 'R'))];
}

/** Anschläge der rechten Hand ab Akkordbeginn: { at, beats, notes } */
function strikes(right, start, beats, pattern) {
  if (pattern === 'held') return [{ at: 0, beats, notes: right }];
  const long = pattern === 'broken' ? 0.5 : 1;
  return Array.from({ length: beats / long }, (_, i) => ({ at: i * long, beats: long, notes: pattern === 'broken' ? [right[ORDER[(start / long + i) % 4] % right.length]] : right }));
}

/**
 * Text zu den Akkorden in Spielreihenfolge: { text, next }. next ist der Auftakt, der noch unter diesem Akkord gesungen
 * wird: was in der folgenden Zeile vor dem ersten Akkord steht, und Zeilen ohne Akkord.
 */
function words(song) {
  const out = [], join = (a, b) => `${a} ${b}`.trim();
  let early = '';
  /** Wechselt der Akkord mitten im Wort, zeigt ein Strich, dass es weitergeht */
  const part = (text, from, to = text.length) => { const t = text.slice(from, to); return t.trim() + (/\p{L}$/u.test(t) && /^\p{L}/u.test(text.slice(to)) ? '-' : ''); };
  song.sections.forEach((s) => {
    for (let a = 0; a < s.times; a++) for (const line of s.lines) for (let b = 0; b < line.times; b++) {
      const cuts = line.chords.map((c) => c.at), lead = part(line.text, 0, cuts[0]);
      if (out.length) out.at(-1).next = join(out.at(-1).next, lead); else early = join(early, lead);
      cuts.forEach((at, i) => out.push({ text: part(line.text, at, cuts[i + 1]), next: '' }));
    }
  });
  if (out.length) out[0].text = join(early, out[0].text);
  return out;
}

/** Wo ein Abschnitt beginnt, als Nummer des Akkords */
function sections(song) {
  const out = [];
  let n = 0;
  for (const s of song.sections) {
    const count = s.lines.reduce((sum, l) => sum + l.chords.length * l.times, 0);
    if (s.name && count) for (let a = 0; a < s.times; a++) out.push({ step: n + a * count, name: s.name });
    n += count * s.times;
  }
  return out;
}

/**
 * @param {{title:string, song:object, semitones?:number, german?:boolean, bpm?:number, pattern?:string}} entry  gespeichertes Lied (store.js)
 * @returns {string} MusicXML
 */
export function songToMusicXML(entry) {
  const { song, bpm } = entry, view = inKey(song, entry), pattern = PATTERNS.includes(entry.pattern) ? entry.pattern : 'beats';
  const text = words(song), right = [], left = [], harmonies = [], lyrics = [], starts = [], spelled = new Map();
  let beat = 0;
  steps(song).forEach(({ chord: { name }, beats }, i) => {
    const chord = view.chord(name), notes = chord ? handsOf(chord) : [];
    for (const n of notes) spelled.set(`${beat}|${n.midi}`, n);
    if (notes.length) {
      left.push({ onset: beat, dur: beats, midi: notes[0].midi });
      for (const s of strikes(notes.slice(1), beat, beats, pattern)) for (const n of s.notes) right.push({ onset: beat + s.at, dur: s.beats, midi: n.midi });
    }
    harmonies.push({ beat, symbol: chord ? chordName(chord).replace(/♯/g, '#').replace(/♭/g, 'b') : name, ...(chord?.root && { kind: chord.kind, degrees: chord.degrees }) });
    const { text: now, next } = text[i], apart = next && notes.length && pattern !== 'held' && beats >= BAR_BEATS;
    const under = apart ? now : `${now} ${next}`.trim();
    if (under) lyrics.push({ beat, text: under });
    if (apart) lyrics.push({ beat: beat + beats - 2, text: next }); // Auftakt: auf die letzten zwei Schläge
    starts.push(beat);
    beat += beats;
  });
  const startOf = (at) => starts[starts.findLastIndex((s) => s <= at)];
  return neutralToMusicXML({
    title: entry.title, composer: song.artist || '', timeSigs: [{ beat: 0, num: BAR_BEATS, den: 4 }], keyFifths: view.key.fifths, tempoBpm: bpm,
    staves: [{ clef: 'G', notes: right }, { clef: 'F', notes: left }], harmonies, lyrics, totalBeats: beat, beams: true,
    marks: sections(song).map((s) => ({ beat: starts[s.step], text: s.name })),
    spell: (midi, at) => { const n = spelled.get(`${startOf(at)}|${midi}`); return n && { step: n.step, alter: n.alter }; },
    software: 'Leggio piano.js',
  });
}
