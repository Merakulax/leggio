/**
 * Leggio – Begleitmuster für eingefügte Lieder, als Daten. Ohne DOM.
 *
 * Bekannt sind nur Akkorde und Längen. Ein Muster nennt deshalb nie Tonhöhen, nur Rollen im Akkord: So klingt zu jedem
 * Lied nur, was zum Akkord gehört. Keine Melodie, keine Durchgangstöne.
 */
import { chordNotes } from '../score/chords.js';

export const STANDARD = 'held';

/**
 * Je Muster ein oder zwei 4/4-Takte, die sich abwechseln. Ein Anschlag: [Schlag, Länge, Stärke, Rolle].
 * bass, fifth (Quinte in der Nähe des Basses): links. grip, upper (ohne den tiefsten Ton), top, 0 bis 3 (einzelner Ton von unten): rechts.
 */
const GROOVES = {
  beats: [
    [[0, 2, 72, 'bass'], [2, 2, 64, 'bass'], [0, 1, 58, 'grip'], [1, 1, 44, 'upper'], [2, 1, 52, 'grip'], [3, 1, 44, 'upper']],
    [[0, 2, 72, 'bass'], [2, 1.5, 64, 'bass'], [3.5, 0.5, 54, 'bass'], [0, 1, 58, 'grip'], [1, 1, 44, 'upper'], [2, 1, 52, 'grip'], [3, 1, 44, 'top']],
  ],
  broken: [[[0, 4, 72, 'bass'], ...[0, 1, 2, 1, 0, 1, 2, 1].map((n, i) => [i / 2, 0.5, i ? 50 : 56, n])]],
  alternate: [
    [[0, 1, 80, 'bass'], [2, 1, 74, 'fifth'], [1, 0.5, 52, 'grip'], [3, 0.5, 52, 'grip']],
    [[0, 1, 80, 'bass'], [2, 1, 74, 'fifth'], [1, 0.5, 52, 'grip'], [3, 0.5, 52, 'grip'], [3.5, 0.5, 42, 'upper']],
  ],
  bossa: [
    [[0, 1.5, 76, 'bass'], [1.5, 0.5, 54, 'fifth'], [2, 1.5, 70, 'bass'], [3.5, 0.5, 54, 'fifth'], [0, 1, 50, 'grip'], [1.5, 1, 52, 'grip'], [3, 0.5, 48, 'grip']],
    [[0, 1.5, 76, 'bass'], [1.5, 0.5, 54, 'fifth'], [2, 1.5, 70, 'bass'], [3.5, 0.5, 54, 'fifth'], [1, 1, 50, 'grip'], [2.5, 1, 52, 'grip'], [3.5, 0.5, 40, 'upper']],
  ],
};
/** Einmal je Akkord, dann in Vierteln, gebrochen, Wechselbass, Bossa */
export const PATTERNS = [STANDARD, ...Object.keys(GROOVES)];
export const patternOf = (entry) => (PATTERNS.includes(entry.pattern) ? entry.pattern : STANDARD);

const LEFT = new Set(['bass', 'fifth']), BAR = 4, EPS = 1e-6;

/** Die Quinte des Akkords, wie er sie hat (auch vermindert), möglichst nah am Bass. Mit eigenem Basston bleibt der liegen. */
function fifthOf(chord, bass) {
  const n = !chord.bass && chordNotes(chord).find((x) => x.role === 'fifth');
  if (!n) return bass;
  const midi = [36, 48].map((o) => o + n.pc).reduce((a, b) => (Math.abs(b - bass.midi) < Math.abs(a - bass.midi) ? b : a));
  return { ...bass, midi, step: n.step, alter: n.alter, role: n.role };
}

/**
 * Die Anschläge zu einem Akkord.
 * @param {object} chord
 * @param {object[]} hands  handsOf(chord): Bass zuerst, dann der Griff aufsteigend
 * @param {number} start  Schlag ab Anfang des Lieds
 * @param {number} beats
 * @returns {{hand:'L'|'R', onset:number, dur:number, vel:number, notes:object[]}[]}
 */
export function strikesOf(chord, hands, start, beats, pattern) {
  if (!hands.length) return [];
  const [bass, ...grip] = hands, end = start + beats, bars = GROOVES[pattern];
  if (!bars) return [{ hand: 'L', onset: start, dur: beats, vel: 66, notes: [bass] }, { hand: 'R', onset: start, dur: beats, vel: 66, notes: grip }];
  const fifth = fifthOf(chord, bass);
  const notesFor = (role) => (role === 'bass' ? [bass] : role === 'fifth' ? [fifth] : role === 'grip' ? grip : role === 'upper' ? grip.slice(grip.length > 1 ? 1 : 0) : role === 'top' ? grip.slice(-1) : [grip[role % grip.length]]);
  const out = [];
  for (let bar = Math.floor(start / BAR); bar * BAR < end - EPS; bar++) {
    for (const [at, dur, vel, role] of bars[bar % bars.length]) {
      const onset = bar * BAR + at;
      if (onset < start - EPS || onset > end - EPS) continue;
      const first = onset < start + EPS;
      out.push({ hand: LEFT.has(role) ? 'L' : 'R', onset, dur: Math.min(dur, end - onset), vel, notes: notesFor(first && role === 'fifth' ? 'bass' : role) });
    }
  }
  // Kommt der Akkord mitten im Takt, wo das Muster schweigt, muss er trotzdem zu hören sein
  const add = (hand, notes, vel) => {
    const mine = out.filter((s) => s.hand === hand);
    if (mine.some((s) => s.onset < start + EPS)) return;
    out.push({ hand, onset: start, dur: Math.min(1, beats, ...mine.map((s) => s.onset - start)), vel, notes });
  };
  add('L', [bass], 68);
  if (start % BAR || beats < BAR) add('R', grip, 50);
  return out.sort((a, b) => a.onset - b.onset);
}

/** Zählzeit beim Vorspielen: ohne eigene Wahl nur, wenn jeder Akkord einmal klingt */
export const countsIn = (entry) => entry.count ?? patternOf(entry) === STANDARD;
