/**
 * Leggio – die Begleitung zu einem Leadsheet: Über der Melodie stehen nur Akkordnamen, hier werden daraus Töne zum Vorspielen.
 *
 * Links der Basston, rechts ein enger Griff um das kleine a, der von Akkord zu Akkord möglichst liegen bleibt. Wie ein
 * Akkord gegriffen und angeschlagen wird, steht in keinem Leadsheet; das hier ist eine schlichte Auslegung. Rhythmusstriche
 * über den Noten liest Leggio nicht.
 *
 * Wo die Begleitung schon ausgeschrieben ist, kommt nichts dazu. Läuft ohne DOM.
 */
import { chordNotes, pitchClass } from './chords.js';

/** liegen lassen, auf jede Zählzeit, in Achteln gebrochen */
export const BACKING = ['held', 'beats', 'broken'];
const EPS = 1e-6;
const WRITTEN_OUT = 0.25; // ab diesem Anteil der Takte gilt die Begleitung als ausgeschrieben
const FULL = 3;           // so viele Töne zugleich sind ein ausgeschriebener Akkord
const CENTER = 57, LOWEST = 48;

const topLine = (score) => score.events.flatMap((e) => e.lines || []).reduce((a, b) => {
  const at = (l) => { const [part, staff] = l.split('/').map(Number); return part * 100 + staff; };
  return a === null || at(b) < at(a) ? b : a;
}, null);

/** Takte, in denen eine zweite Notenzeile mitspielt, und Akkorde, die schon in den Noten stehen: { from, to } in notierten Schlägen */
function writtenOut(score) {
  const top = topLine(score), lines = new Set(), full = new Set(), chords = [];
  for (const e of score.events) {
    if (e.lines?.some((l) => l !== top)) lines.add(e.measureIndex);
    if (e.pitches.length < FULL) continue;
    full.add(e.measureIndex);
    chords.push({ from: e.writtenBeat, to: e.writtenBeat + Math.max(0, ...(e.lens || [])) });
  }
  return { lines, chords, played: new Set(score.events.map((e) => e.measureIndex)).size, busy: new Set([...lines, ...full]).size };
}

/** Die Töne der rechten Hand: höchstens vier. Bei mehr fehlen zuerst Quinte und Grundton, den hat der Bass. */
function upperTones(chord) {
  let tones = chordNotes(chord).filter((n) => n.role !== 'bass');
  for (const role of ['fifth', 'root']) if (tones.length > 4) tones = tones.filter((n) => n.role !== role);
  return tones.slice(-4).map((n) => n.pc);
}

/** Die Lage mit dem kürzesten Weg vom vorigen Griff, ohne nach oben oder unten wegzuwandern. */
function gripAfter(chord, last) {
  const pcs = upperTones(chord);
  let best = null;
  for (let low = LOWEST; low < LOWEST + 12; low++) {
    if (!pcs.includes(low % 12)) continue;
    const grip = pcs.map((pc) => low + ((pc - low) % 12 + 12) % 12).sort((a, b) => a - b);
    const near = (from, to) => from.reduce((s, p) => s + Math.min(...to.map((q) => Math.abs(p - q))), 0) / from.length;
    const cost = 0.5 * Math.abs(grip.reduce((a, b) => a + b, 0) / grip.length - CENTER) + (last ? near(grip, last) + near(last, grip) : 0);
    if (!best || cost < best.cost) best = { cost, grip };
  }
  return best.grip;
}

const bassOf = (chord) => { const pc = pitchClass(chord.bass || chord.root); return pc + (pc < 4 ? 48 : 36); };

/** Zählzeit in Vierteln; 6/8, 9/8 und 12/8 zählen in punktierten Vierteln */
export const pulseOf = ([beats, unit]) => (unit === 8 && beats % 3 === 0 && beats > 3 ? 1.5 : Math.min(1, 4 / unit));

/** Anschläge für ein Stück Takt von a bis b: { at, to, pitches }, Schläge ab Taktanfang */
function strikesIn(a, b, { bass, grip }, pulse, pattern) {
  if (pattern === 'held') return [{ at: a, to: b, pitches: [bass, ...grip] }];
  const out = [{ at: a, to: b, pitches: [bass] }];
  const three = pulse === 1.5, step = pattern === 'beats' ? pulse : three ? 0.5 : pulse / 2;
  for (let k = Math.floor(a / step + EPS), first = true; k * step < b - EPS; k++, first = false) {
    const at = first ? a : k * step, to = Math.min(b, (k + 1) * step);
    if (pattern === 'beats') { out.push({ at, to, pitches: grip }); continue; }
    const i = three ? k % 3 + (grip.length > 3 ? Math.floor(k / 3) % 2 : 0) : (grip.length > 3 ? [0, 1, 2, 3] : [0, 1, 2, 1])[k % 4];
    out.push({ at, to, pitches: [grip[i % grip.length]] });
  }
  return out;
}

/**
 * @param {object} score    parseMusicXML
 * @param {Array<{from:{measureIndex:number, beat:number}, to:{measureIndex:number, beat:number}, chord:object}>|null} chords  printedChords
 * @param {string} [pattern]  einer aus BACKING
 * @returns {null | Array<{beat:number, end:number, written:number, pitches:number[]}>}  beat und end in Schlägen der Spielfolge, written im
 *   Notentext; null, wenn es keine Akkordnamen gibt oder die Begleitung schon in den Noten steht
 */
export function backingOf(score, chords, pattern = 'held') {
  if (!chords?.length || !score?.performanceMeasures) return null;
  const own = writtenOut(score);
  if (own.busy > WRITTEN_OUT * own.played) return null;

  const bars = score.measures.map(() => []); // je Takt: { a, b, hands }
  let last = null;
  for (const { from, to, chord } of chords) {
    if (!chord.root) continue;
    const hands = { bass: bassOf(chord), grip: (last = gripAfter(chord, last)) };
    for (let mi = from.measureIndex; mi <= to.measureIndex && mi < bars.length; mi++) {
      const a = mi === from.measureIndex ? from.beat : 0, b = Math.min(score.measures[mi].beats, mi === to.measureIndex ? to.beat : Infinity);
      if (b > a + EPS) bars[mi].push({ a, b, hands });
    }
  }

  const strikes = score.measures.map((m, mi) => {
    const zero = m.startBeat;
    if (own.lines.has(mi)) return [];
    return bars[mi].flatMap(({ a, b, hands }) => strikesIn(a, b, hands, pulseOf(m.timeSig), pattern)).flatMap((s) => {
      const at = zero + s.at;
      if (own.chords.some((c) => at > c.from - EPS && at < c.to - EPS)) return [];
      const next = Math.min(zero + s.to, ...own.chords.filter((c) => c.from > at).map((c) => c.from));
      return [{ at: s.at, to: next - zero, written: at, pitches: s.pitches }];
    });
  });
  return score.performanceMeasures.flatMap(({ measureIndex, perfBeat }) => strikes[measureIndex].map((s) => ({ beat: perfBeat + s.at, end: perfBeat + s.to, written: s.written, pitches: s.pitches })));
}
