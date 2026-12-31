/**
 * Leggio – welche Akkorde stehen in den Noten? Rechnet ohne KI, sofort und offline; ohne DOM.
 *
 * Der Takt wird in halbe Zählzeiten geteilt. Eine dynamische Programmierung sucht je Takt die Zerlegung, bei der die
 * Töne am besten zu Akkordschablonen passen, abzüglich eines Preises je Wechsel. Vier Sätze von Gewichten stimmen ab:
 * Sind sich alle mindestens die halbe Dauer über den Grundton einig, gilt der Akkord als sicher. PLAIN ist von Hand
 * gesetzt, die drei anderen sind an Bach-Chorälen und erzeugten Stücken gesucht (Messwerte in docs/ARCHITECTURE.md).
 *
 * Eingabe ist immer das Ergebnis von extractNotes (src/omr/notes.js). Ein Fund ist
 * { from:{measureIndex, beat}, to:{measureIndex, beat}, chord, sure }, beat in Vierteln ab Taktanfang.
 */
import { chordNotes, isGerman, pitchClass, readChord } from './chords.js';

// Kürzel, Pflichttöne, Farbtöne, Grundpreis
const SHAPES = [
  ['', [0, 4, 7], [2], 0], ['m', [0, 3, 7], [2], 0], ['7', [0, 4, 10], [7, 2, 1, 9], 0.1], ['maj7', [0, 4, 11], [7, 2], 0.1], ['m7', [0, 3, 10], [7, 2, 5], 0.1],
  ['m7b5', [0, 3, 6, 10], [], 0.12], ['dim7', [0, 3, 6, 9], [], 0.14], ['dim', [0, 3, 6], [], 0.12], ['+', [0, 4, 8], [], 0.16],
  ['sus4', [0, 5, 7], [], 0.16], ['7sus4', [0, 5, 10], [7, 2], 0.16], ['m6', [0, 3, 7, 9], [2], 0.16], ['6', [0, 4, 7, 9], [2], 0.18], ['mmaj7', [0, 3, 7, 11], [2], 0.16],
].map(([name, must, may, price]) => ({ name, must, price, part: Array.from({ length: 12 }, (_, d) => (must.includes(d) ? 'must' : may.includes(d) ? 'may' : d === 7 ? 'fifth' : 'other')) }));

/**
 * change Preis je Wechsel, block Nachlass bei blockhaftem Satz, off Aufschlag neben der Zählzeit; missing je fehlendem
 * Pflichtton, other/may je fremdem/Farbton; bass Grundton im Bass, wrongBass fremder Bass, pedal Spielraum für tiefere
 * Bässe später; long Gewicht langer Töne, low tiefer Töne, tune Oberstimme; shape Preis seltener Schablonen;
 * scale leitereigener Grundton, fall Quintfall.
 */
const PLAIN = { change: 0.55, block: 0, off: 0.35, missing: 0.42, other: 1, may: 0.45, bass: 0.35, wrongBass: 0.6, pedal: 0, long: 0.55, low: 1, tune: 1, shape: 1, scale: 0, fall: 0 };
const WEIGHTS = [
  PLAIN,
  { change: 0.663, block: 0.821, off: 0.615, missing: 0.425, other: 1.333, may: 0.46, bass: 0.31, wrongBass: 0.602, pedal: 0.654, long: 0.317, low: 1.179, tune: 0.2, shape: 1.686, scale: 0.08, fall: 0.011 },
  { change: 0.555, block: 0.699, off: 0.99, missing: 0.35, other: 1, may: 0.454, bass: 0.275, wrongBass: 0.079, pedal: 0.203, long: 0.917, low: 1.975, tune: 0.2, shape: 1.762, scale: 0.147, fall: 0.151 },
  { change: 0.561, block: 0.794, off: 0.849, missing: 0.367, other: 1.304, may: 0.573, bass: 0.266, wrongBass: 0.29, pedal: 0.639, long: 0.836, low: 2.498, tune: 0.2, shape: 1.692, scale: 0.044, fall: 0.079 },
];

const EPS = 1e-6;
const mod12 = (n) => ((n % 12) + 12) % 12;
const MAJOR = new Set([0, 2, 4, 5, 7, 9, 11]);
/** Zählzeit in Vierteln; 6/8, 9/8, 12/8 zählen in punktierten Vierteln. */
const pulse = ([beats, unit]) => (unit === 8 && beats % 3 === 0 && beats > 3 ? 1.5 : Math.min(1, 4 / unit));
const sounding = (n) => !n.rest && !n.grace && n.dur > 0;

/** Töne und Raster in einer durchgehenden Zeit. */
function prepare(measures) {
  const notes = [], cells = [];
  let start = 0;
  for (const m of measures) {
    for (const n of m.notes) if (sounding(n)) notes.push({ a: start + n.onset, b: start + n.onset + n.dur, pc: mod12(n.midi), midi: n.midi, staff: n.staff, step: n.step, alter: n.alter });
    const p = pulse(m.timeSig), step = p === 1.5 ? 0.5 : p / 2;
    for (let b = 0; b < m.lenBeats - EPS; b += step) {
      const on = Math.abs(b / p - Math.round(b / p)) < EPS;
      cells.push({ mi: m.index, beat: b, a: start + b, b: Math.min(start + b + step, start + m.lenBeats), stress: b === 0 ? 2 : on ? 1 : 0, fifths: m.keyFifths });
    }
    start += m.lenBeats;
  }
  notes.sort((p, q) => p.a - q.a);
  const tick = (n) => Math.round(n.a * 48);
  const at = new Map(), top = new Map();
  for (const n of notes) {
    if (!at.has(tick(n))) at.set(tick(n), new Set());
    at.get(tick(n)).add(n.pc);
    top.set(tick(n), Math.max(top.get(tick(n)) ?? 0, n.midi));
  }
  for (const n of notes) n.top = n.staff === 0 && n.midi === top.get(tick(n));
  // Wie blockhaft ist der Satz: Anteil der Anschläge mit mindestens drei verschiedenen Tönen
  const block = [...at.values()].filter((s) => s.size >= 3).length / (at.size || 1);
  return { notes, cells, block };
}

/** Ein Durchgang mit einem Satz Gewichte: je Rasterzelle { root, shape, bass } (Tonklassen), oder null bei Stille. */
function decode({ notes, cells, block }, W) {
  const change = Math.max(0.02, W.change - W.block * block);
  const sums = cells.map(() => new Float64Array(12)), lows = cells.map(() => null);
  let first = 0;
  for (const n of notes) {
    while (first < cells.length && cells[first].b <= n.a + EPS) first++;
    let w = Math.min(1, 1 - W.long + (n.b - n.a) * W.long);
    if (n.top) w *= W.tune;
    if (n.midi < 48) w *= W.low;
    for (let i = first; i < cells.length && cells[i].a < n.b - EPS; i++) {
      const over = Math.min(n.b, cells[i].b) - Math.max(n.a, cells[i].a);
      if (over <= EPS) continue;
      sums[i][n.pc] += over * w;
      if (!lows[i] || n.midi < lows[i].midi) lows[i] = n;
    }
  }
  const best = [{ value: 0 }], sum = new Float64Array(12), share = new Float64Array(12);
  for (let j = 1; j <= cells.length; j++) {
    let win = null, low = null;
    sum.fill(0);
    // Nicht über den Taktstrich: Gleiches wird hinterher zusammengezogen
    for (let i = j - 1; i >= 0 && cells[i].mi === cells[j - 1].mi; i--) {
      for (let p = 0; p < 12; p++) sum[p] += sums[i][p];
      if (lows[i] && (!low || lows[i].midi <= low.midi + W.pedal * 12 || i === 0)) low = lows[i];
      let total = 0;
      for (let p = 0; p < 12; p++) total += (share[p] = Math.sqrt(sum[p]));
      const hit = total ? match(share, total, low, cells[i].fifths, W) : null;
      const { stress } = cells[i], before = best[i].hit;
      const price = change * (stress === 2 ? 0 : stress === 1 ? 1 : 1 + W.off);
      const falls = hit && before && mod12(before.root - hit.root) === 7 ? W.fall : 0;
      const value = best[i].value + (hit ? hit.score * (cells[j - 1].b - cells[i].a) : 0) - price + falls;
      if (!win || value > win.value) win = { value, i, hit };
    }
    best[j] = win;
  }
  const out = Array(cells.length).fill(null);
  for (let j = cells.length; j > 0; j = best[j].i) out.fill(best[j].hit, best[j].i, j);
  return out;
}

function match(share, total, low, fifths, W) {
  const tonic = mod12(fifths * 7);
  let best = null;
  for (let root = 0; root < 12; root++) {
    const own = MAJOR.has(mod12(root - tonic)) ? W.scale : 0;
    for (const s of SHAPES) {
      let score = own - s.price * W.shape;
      for (let p = 0; p < 12; p++) {
        if (!share[p]) continue;
        const u = share[p] / total, part = s.part[mod12(p - root)];
        score += part === 'must' ? u : part === 'may' ? u * W.may : part === 'fifth' ? u * 0.8 : -u * W.other;
      }
      for (const d of s.must) if (share[(root + d) % 12] / total < 0.04) score -= W.missing;
      const d = mod12(low.pc - root);
      if (d === 0) score += W.bass;
      else if (s.must.includes(d) || d === 7) score += W.bass * 0.25;
      else if (d !== 10 && d !== 11) score -= W.bass * W.wrongBass;
      if (!best || score > best.score) best = { score, root, shape: s.name, bass: low.pc };
    }
  }
  return best;
}

/** Mehrheit der Durchgänge für eine Zelle: erst der Grundton, dann die häufigste Art dazu. */
function vote(hits) {
  const real = hits.filter(Boolean);
  if (!real.length) return null;
  const count = (f) => real.filter(f).length;
  const root = [...new Set(real.map((h) => h.root))].sort((a, b) => a - b).reduce((a, b) => (count((h) => h.root === b) > count((h) => h.root === a) ? b : a));
  const mine = real.filter((h) => h.root === root);
  const win = mine.reduce((a, b) => (count((h) => h.root === root && h.shape === b.shape) > count((h) => h.root === root && h.shape === a.shape) ? b : a));
  return { root, shape: win.shape, bass: win.bass, sure: mine.length === hits.length };
}

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'], FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/** Akkorde aus den Noten rechnen. */
export function findChords({ measures }) {
  const piece = prepare(measures), { cells, notes } = piece;
  const runs = WEIGHTS.map((w) => decode(piece, w));
  const out = [];
  cells.forEach((c, i) => {
    const hit = vote(runs.map((r) => r[i]));
    const last = out.at(-1);
    if (last?.hit && hit && last.hit.root === hit.root && last.hit.shape === hit.shape && last.hit.bass === hit.bass) { last.b = c.b; last.agreed += hit.sure ? c.b - c.a : 0; return; }
    out.push({ hit, a: c.a, b: c.b, cell: c, agreed: hit?.sure ? c.b - c.a : 0 });
  });
  // So schreiben, wie die Noten geschrieben sind; steht der Ton dort nicht, nach der Vorzeichnung
  const spell = (pc, s) => {
    const seen = new Map();
    for (const n of notes) if (n.pc === pc && n.a < s.b && n.b > s.a && Math.abs(n.alter || 0) < 2) { const t = n.step + (n.alter > 0 ? '#' : n.alter < 0 ? 'b' : ''); seen.set(t, (seen.get(t) || 0) + 1); }
    return [...seen].sort((p, q) => q[1] - p[1])[0]?.[0] || (s.cell.fifths < 0 ? FLATS : SHARPS)[pc];
  };
  return spans(out.filter((s) => s.hit).map((s) => {
    const { root, shape, bass } = s.hit;
    return { measureIndex: s.cell.mi, beat: s.cell.beat, name: spell(root, s) + shape + (bass === root ? '' : `/${spell(bass, s)}`), sure: s.agreed >= (s.b - s.a) / 2, end: placeOf(measures, s.b) };
  }), measures, 'auto');
}

/** Durchgehende Zeit → { measureIndex, beat }, am Taktende noch im alten Takt. */
function placeOf(measures, t) {
  let start = 0;
  for (const m of measures) { if (t <= start + m.lenBeats + EPS) return { measureIndex: m.index, beat: Math.max(0, t - start) }; start += m.lenBeats; }
  const last = measures.at(-1);
  return { measureIndex: last.index, beat: last.lenBeats };
}

/** Einzelne Namen → Funde mit Anfang und Ende; gleiche Nachbarn werden einer. */
function spans(list, measures, source, german = false) {
  const last = measures.at(-1), out = [];
  list.forEach((it, i) => {
    const next = list[i + 1];
    const chord = readChord(it.name, { german, source });
    if (!chord?.root) return;
    const to = it.end || (next ? { measureIndex: next.measureIndex, beat: next.beat } : { measureIndex: last.index, beat: last.lenBeats });
    const prev = out.at(-1), from = { measureIndex: it.measureIndex, beat: it.beat };
    if (prev && sameChord(prev.chord, chord) && prev.touches === i - 1) { prev.to = to; prev.sure &&= it.sure; prev.touches = i; return; }
    out.push({ from, to, chord, sure: it.sure, touches: i });
  });
  return out.map(({ touches, ...f }) => f);
}

export const sameChord = (a, b) => pitchClass(a.root) === pitchClass(b.root) && a.text === b.text && pitchClass(a.bass || a.root) === pitchClass(b.bass || b.root);
const before = (a, b) => a.measureIndex < b.measureIndex || (a.measureIndex === b.measureIndex && a.beat < b.beat - EPS);
/** Der Fund, der an dieser Stelle gilt. */
export const chordAt = (list, place) => list.findLast((f) => !before(place, f.from) && before(place, f.to)) || null;

/** Akkordnamen, die schon in den Noten stehen, oder null, wenn es keine oder nur einzelne Verleser sind. */
export function printedChords({ measures }) {
  const list = measures.flatMap((m) => (m.harmonies || []).map((h) => ({ measureIndex: m.index, beat: Math.max(0, h.onset), name: h.text, sure: true })));
  const german = isGerman(list.map((h) => h.name));
  const good = list.filter((h) => readChord(h.name, { german }));
  return good.length >= Math.max(2, measures.length / 8) ? spans(good, measures, 'print', german) : null;
}

/** MIDI-Töne, die während des Fundes klingen (höchstens die ersten `beats` Viertel), aufsteigend. */
export function notesIn({ measures }, { from, to }, beats = 4) {
  const out = new Set();
  const m = measures[from.measureIndex], end = to.measureIndex === from.measureIndex ? to.beat : m.lenBeats;
  for (const n of m.notes) if (sounding(n) && n.onset + n.dur > from.beat + EPS && n.onset < Math.min(end, from.beat + beats) - EPS) out.add(n.midi);
  return [...out].sort((a, b) => a - b);
}

// ---- Claude: Noten als Text hin, Akkordnamen zurück ----

const SIGN = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' };
const num = (n) => +n.toFixed(3);

/** Ein Takt als Text: „R 0:G4=1,B4=1 1:… | L …“. Mehr als zwei Zeilen (Chor, Partitur) werden auf zwei Hände verteilt. */
function barText(m, half) {
  return ['R', 'L'].map((hand, k) => {
    const at = new Map();
    for (const n of m.notes) {
      if (!sounding(n) || (n.staff < half ? 0 : 1) !== k) continue;
      const on = num(n.onset);
      if (!at.has(on)) at.set(on, []);
      at.get(on).push(n);
    }
    return `${hand} ${[...at].sort((a, b) => a[0] - b[0]).map(([on, ns]) => `${on}:${ns.sort((a, b) => a.midi - b.midi).map((n) => `${n.step}${SIGN[n.alter || 0] ?? ''}${n.octave}=${num(n.dur)}`).join(',')}`).join(' ')}`.trimEnd();
  }).join(' | ');
}
const halfOf = (x) => Math.max(1, Math.ceil((x.staffCount || 2) / 2));

/** Die Noten als Zeilen für Claude, eine je Takt. */
export function notesText(x) {
  let was = '';
  return x.measures.map((m) => {
    const head = `(${m.timeSig.join('/')}, Vorzeichen ${m.keyFifths})`, say = head === was ? '' : `${head} | `;
    was = head;
    return `T${m.index + 1} ${say}${barText(m, halfOf(x))}`;
  });
}

/** Kennung je Takt: Ändert sich eine Note, gilt Claudes Antwort für diesen Takt nicht mehr. */
export function barKeys(x) {
  return x.measures.map((m) => {
    let h = 2166136261;
    for (const ch of `${m.timeSig} ${m.keyFifths} ${barText(m, halfOf(x))}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return (h >>> 0).toString(36);
  });
}

/**
 * Claudes Antwort („T1 0:Ebmaj7 2:Cm7/G“) → was beim Stück gespeichert wird: je Takt [Kennung, [Schlag, Name], …].
 * Unlesbares fällt weg, ein Takt ohne brauchbaren Namen bleibt null und wird weiter gerechnet.
 */
export function readAnswer(lines, x) {
  const keys = barKeys(x), bars = x.measures.map(() => null);
  for (const line of lines) {
    const m = /^\s*T(\d+)\s+(.*)$/.exec(String(line)), mi = m ? +m[1] - 1 : -1;
    if (!x.measures[mi]) continue;
    const names = [];
    for (const part of m[2].split(/\s+/)) {
      const [, beat, name] = /^([\d.]+):(\S+)$/.exec(part) || [];
      if (!name || !(+beat < x.measures[mi].lenBeats - EPS) || !readChord(name)) continue;
      if (!names.length || +beat > names.at(-1)[0]) names.push([+beat, name]);
    }
    if (names.length) bars[mi] = [keys[mi], ...names];
  }
  return bars;
}

/**
 * Gespeicherte Antwort mit der Rechnung verbinden: Claudes Akkorde, wo der Takt noch derselbe ist, sonst die
 * gerechneten. Sicher heißt: beide nennen denselben Grundton.
 * @returns {{list:object[], stale:number}}  stale = so viele Takte sind gerechnet, weil sich die Noten geändert haben
 */
export function mergeAnswer(bars, x, auto) {
  const keys = barKeys(x), names = [];
  let stale = 0;
  x.measures.forEach((m, mi) => {
    const saved = Array.isArray(bars[mi]) && bars[mi][0] === keys[mi] ? bars[mi].slice(1) : null;
    if (saved) {
      if (saved[0][0] > EPS) saved.unshift([0, names.at(-1)?.name || saved[0][1]]);
      for (const [beat, name] of saved) {
        const here = { measureIndex: mi, beat }, sum = chordAt(auto, here), chord = readChord(name);
        names.push({ ...here, name, sure: !chord?.root || !sum || pitchClass(sum.chord.root) === pitchClass(chord.root) });
      }
      return;
    }
    if (m.notes.some(sounding)) stale++;
    for (const f of auto) {
      const inside = f.from.measureIndex === mi, over = f.from.measureIndex < mi && (f.to.measureIndex > mi || (f.to.measureIndex === mi && f.to.beat > EPS));
      if (inside || over) names.push({ measureIndex: mi, beat: inside ? f.from.beat : 0, name: plainName(f.chord), sure: f.sure });
    }
  });
  return { list: spans(names, x.measures, 'auto'), stale };
}
const plain = ({ step, alter }) => step + (SIGN[alter] ?? '');
const plainName = (c) => plain(c.root) + c.text + (c.bass ? `/${plain(c.bass)}` : '');

/** Töne, die der Akkord nicht hat, mit der Rolle null; die anderen mit ihrer. */
export function rolesOf(chord, midis) {
  const role = new Map(chordNotes(chord).map((n) => [n.pc, n.role]));
  return midis.map((midi) => ({ midi, role: role.get(mod12(midi)) || null }));
}
