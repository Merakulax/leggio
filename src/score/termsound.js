/**
 * Leggio – Klangbeispiele zum Wörterbuch (glossary.js): dieselbe kleine Phrase, gespielt wie der Begriff es verlangt.
 *
 * `exampleOf(ids)` rechnet nur aus, welche Töne wann klingen; anschlagen tut sie synth.js. Es sind keine Aufnahmen, die
 * Phrase ist selbst geschrieben. Was nur im Vergleich auffällt (leise, kurz, langsamer), klingt erst ohne, dann mit dem
 * Begriff. Wie schnell „Allegro“ oder wie leise „dolce“ ist, steht nirgends: Die Zahlen sind Richtwerte. Läuft ohne DOM.
 */
import { entryOf } from './glossary.js';

/** Melodie und Begleitung in vier Vierteln: [Schlag, Länge, Töne] */
const TUNE = [[0, 0.5, 64], [0.5, 0.5, 65], [1, 0.5, 67], [1.5, 0.5, 72], [2, 0.5, 71], [2.5, 0.5, 69], [3, 1, 67]];
const BELOW = [[0, 2, [48, 55]], [2, 1, [53, 57]], [3, 1, [48, 55]]];
const BEATS = 4, PAUSE = 0.55; // Sekunden zwischen „ohne“ und „mit“
const MINOR = { 64: 63, 69: 68, 71: 70, 57: 56 };

/**
 * Spielweise einer Phrase.
 *   bpm · from, to  Tempo am Anfang und Ende, 1 = bpm · level, end  Anschlag am Anfang und Ende · low  Begleitung dagegen
 *   share  klingender Anteil der Länge · swell  zur Mitte lauter · hit  Zugabe für einzelne Melodietöne · beats  Zugabe auf jedem Schlag
 *   pedal, minor, sway (Rubato), swing · up  Halbtöne höher · as  Verzierung, siehe ornament()
 *   ref  Vergleich, der davor klingt: eine Spielweise; joined: ohne Pause dazwischen
 */
const PLAIN = { bpm: 96, from: 1, to: 1, level: 74, low: -12, share: 0.92 };

const speed = (bpm) => ({ bpm });
/** Erst im Tempo, dann ohne Pause das Neue */
const change = (x) => ({ ref: {}, joined: true, ...x });
const versus = (x, ref = {}) => ({ ref, ...x });
const loud = (level) => versus({ level });
const slower = change({ to: 0.5 }), faster = change({ to: 1.7 }), fading = change({ to: 0.55, end: 34 }), free = versus({ sway: 0.3 });
const growing = versus({ level: 46, end: 108 }, null), shrinking = versus({ level: 100, end: 40 }, null);
const gentle = { bpm: 80, level: 52, share: 1 }, singing = { share: 1, swell: 16, low: -24 }, light = { bpm: 116, level: 58, share: 0.42 }, lively = { bpm: 138, level: 88, share: 0.8, beats: 8 };
const firm = { bpm: 100, level: 98, share: 0.85, beats: 12 }, solemn = { bpm: 58, level: 90, share: 1 }, sad = { bpm: 58, level: 54, share: 1, minor: true, swell: 10 };
const restless = { bpm: 152, level: 80, swell: 20, minor: true }, angry = { bpm: 146, level: 114, share: 0.75, minor: true, beats: 10 }, floating = { bpm: 66, level: 44, share: 1, pedal: true };

/** Spielweise → Einträge, durch „|“ getrennt */
const RECIPES = [
  [speed(38), 'grave|larghissimo'], [speed(44), 'largo'], [speed(50), 'lento|lent|lentement|langsam|slow'], [speed(56), 'larghetto|adagio'], [speed(64), 'adagietto'], [speed(76), 'andante'], [speed(84), 'andantino'],
  [speed(100), 'moderato|modéré|mäßig|moderately|tempo giusto|tempo ordinario'], [speed(108), 'bewegt|steady|tempo di menuetto'], [speed(116), 'allegretto|tempo di marcia'], [speed(120), 'animé'], [speed(138), 'allegro|rasch|schnell|fast|vite|alla breve|tempo di valse'],
  [speed(152), 'vivo|vif|lebhaft'], [speed(160), 'vivace'], [speed(172), 'vivacissimo'], [speed(184), 'presto'], [speed(208), 'prestissimo'],

  [slower, 'ritardando|rallentando|slentando|ralentir|langsamer werden'], [change({ from: 0.65, to: 0.65 }), 'ritenuto'], [change({ from: 0.8, to: 0.8 }), 'slower'], [change({ to: 0.5, end: 104 }), 'allargando'],
  [fading, 'calando|morendo|smorzando'], [change({ end: 28 }), 'perdendosi'], [faster, 'accelerando|affrettando|accélérez|schneller werden'], [change({ to: 1.7, end: 100 }), 'stringendo|stretto'], [change({ to: 1.35, end: 86 }), 'animando|en animant'], [change({ from: 1.25, to: 1.25 }), 'faster'],
  [{ ref: { to: 0.5 }, joined: true }, 'a tempo|au mouvement|im tempo'], [{ ref: { from: 0.65, to: 0.65 }, joined: true }, 'tempo primo'], [change({ from: 2, to: 2 }), 'doppio movimento'],
  [free, 'tempo rubato|ad libitum|a piacere|senza misura|liberamente|colla parte|freely'], [change({ from: 1.15, to: 1.15 }), 'mosso'], [{ as: 'gap' }, '#caesura'], [{ as: 'breath' }, '#breath'],

  [loud(26), 'pianississimo'], [loud(38), 'pianissimo'], [loud(50), 'piano|leise|doux'], [loud(62), 'mezzopiano'], [versus({ level: 78 }, { level: 50 }), 'mezzoforte'], [loud(96), 'forte|laut'], [loud(110), 'fortissimo|tutta forza'], [loud(124), 'fortississimo'],
  [versus({ level: 46, hit: { 0: 56 } }), 'fortepiano'], [versus({ hit: { 3: 40 } }), 'sforzato'], [growing, 'crescendo|augmentez|build up|#crescendo'], [shrinking, 'decrescendo|diminuendo|diminuez|#diminuendo'],
  [versus({ level: 42, share: 1 }), 'sotto voce'], [versus({ level: 56, share: 1 }), 'mezza voce'], [versus({ level: 92, low: -40 }, { low: 0 }), 'en dehors|hervortretend'],

  [gentle, 'amabile|amoroso|delicato|dolce|dolcissimo|lusingando|piacevole|teneramente|innig|zart|gently|semplice|pastorale|comodo'], [singing, 'affettuoso|cantabile|espressivo|lirico|sentimento|expressif|ausdrucksvoll|with feeling|parlando|sospirando'],
  [light, 'buffo|giocoso|grazioso|leggiero|scherzando|elegante|léger|mit humor|capriccioso|burlesco'], [lively, 'animato|brillante|brio|spirito|gioioso|munter|moto'], [firm, 'deciso|energico|eroico|forza|marziale|risoluto|ritmico|rustico|vigoroso|kräftig'],
  [solemn, 'maestoso|nobile|pesante|religioso|serioso|solenne|feierlich|grave et soutenu'], [sad, 'dolente|lagrimoso|lamentoso|lugubre|malinconico|mesto|patetico|tristamente|douloureux|tristement'],
  [restless, 'agitato|appassionato|disperato'], [angry, 'feroce|furioso|fuoco'], [floating, 'calmo|misterioso|quieto|sognando|tranquillo|calme|rêveur|lointain|ruhig'],

  [versus({ share: 1.04 }, { share: 0.55 }), 'legato|lié|gebunden|soutenu|sostenuto'], [versus({ share: 1.5 }, { share: 0.55 }), 'legatissimo'], [versus({ share: 0.7 }, { share: 1.02 }), 'non legato|détaché'], [versus({ share: 0.4 }, { share: 1.02 }), 'staccato|#staccato|secco|sec|pizzicato'], [versus({ share: 0.22 }, { share: 1.02 }), 'staccatissimo'],
  [versus({ share: 0.78, level: 66 }, { share: 1.02 }), 'mezzo staccato'], [versus({ share: 1, level: 80 }, { share: 0.55 }), 'tenuto|#tenuto'], [versus({ level: 92, share: 0.85 }), 'marcato'], [versus({ level: 106, share: 0.8 }), 'marcatissimo'], [versus({ level: 114, share: 0.35 }), 'martellato'],
  [versus({ beats: 24 }), 'accentato'], [versus({ hit: { 3: 26 } }), '#accent'], [versus({ hit: { 3: 42 } }), '#strong-accent'], [versus({ as: 'roll' }, { as: 'chord' }), 'arpeggio|#arpeggio'], [{ as: 'slide' }, 'glissando'], [versus({ as: 'shake' }, { as: 'chord' }), 'tremolo'],
  [versus({ as: 'trill' }), 'trillo|#trill'], [versus({ as: 'turn' }), '#turn'], [versus({ as: 'hold' }), '#fermata'],

  [versus({ pedal: true }), 'con pedale|pedale|sempre pedale|senza sordini|laissez vibrer'], [versus({}, { pedal: true }), 'senza pedale'], [versus({ level: 48 }), 'una corda|due corde|con sordina'], [versus({}, { level: 48 }), 'tre corde'], [versus({ level: 48, pedal: true }), 'les deux pédales'],
  [versus({ up: 12 }), 'ottava'], [versus({ up: -12 }), 'ottava bassa'], [versus({ up: 24 }), 'quindicesima'], [{ as: 'gap' }, 'g p'], [shrinking, 'fade out'],
  [versus({ swing: 0.667 }), 'swing'], [versus({ swing: 0.7, beats: 14 }), 'shuffle'], [versus({}, { swing: 0.667 }), 'straight'], [{ ...singing, bpm: 66 }, 'ballad'],
];
const RECIPE = new Map(RECIPES.flatMap(([r, ids]) => ids.split('|').map((id) => [id, r])));

const LESS = new Set(['meno', 'moins']), MORE = new Set(['più', 'plus']), NOT = new Set(['non', 'senza', 'sans']);
/** Wie weit ein Beiwort das folgende Wort zieht */
const DEGREE = { poco: 0.5, peu: 0.5, etwas: 0.5, 'a little': 0.5, 'non troppo': 0.7, 'nicht zu': 0.7, 'not too': 0.7, molto: 1.3, assai: 1.2, 'très': 1.3, sehr: 1.3, very: 1.3 };

/** Ein Wort samt seinen Beiwörtern: „poco rit.“ bremst weniger, „meno mosso“ wird langsamer. null: kein Beispiel */
function recipeOf(entry, before) {
  const r = RECIPE.get(entry.id), has = (set) => before.some((b) => set.has(b));
  if (!r || has(NOT)) return null;
  const degree = before.reduce((n, b) => n * (DEGREE[b] ?? 1), 1), less = has(LESS), pull = (v, base) => base * (v / base) ** degree;
  if (entry.id === 'mosso') { const f = less ? 1 / pull(1.2, 1) : pull(1.2, 1); return change({ from: f, to: f }); }
  if (entry.group === 'tempo') {
    // „più lento“ ist ein Schritt vom bisherigen Tempo aus, „molto allegro“ ein eigenes Tempo
    if (less || has(MORE)) { const f = pull(r.bpm > PLAIN.bpm === less ? 1 / 1.25 : 1.25, 1); return change({ from: f, to: f }); }
    return { ...r, bpm: Math.round(pull(r.bpm, PLAIN.bpm)) };
  }
  if (entry.group === 'change') return { ...r, ...(r.from && { from: pull(r.from, 1) }), ...(r.to && { to: Math.max(0.35, pull(r.to, 1)) }) };
  if (entry.group === 'loud' && r.end) { const middle = (r.level + r.end) / 2; return { ...r, level: middle + (r.level - middle) * degree, end: middle + (r.end - middle) * degree }; }
  if (entry.group === 'loud' && r.level && (less || has(MORE))) return { ...r, level: Math.min(124, Math.max(26, r.level + (less === (r.level > PLAIN.level) ? -10 : 10))) };
  return r;
}

/** Zeit in Sekunden an einem Schlag; das Tempo ändert sich gleichmäßig von from nach to. */
function clock(p) {
  const steps = 64, at = [0];
  for (let i = 0; i < steps; i++) {
    const x = (i + 0.5) / steps, sway = p.sway ? 1 - p.sway * Math.sin(2 * Math.PI * (x + 0.05)) : 1;
    at.push(at[i] + ((BEATS / steps) * 60) / (p.bpm * (p.from + (p.to - p.from) * x) * sway));
  }
  return (beat) => { const x = Math.min(steps, (beat / BEATS) * steps), i = Math.min(steps - 1, Math.floor(x)); return at[i] + (at[i + 1] - at[i]) * (x - i); };
}

/** Beispiele, die nicht die Phrase verändern, sondern einen Akkord oder einzelne Töne brauchen: [Sekunde, Länge, Ton, Zugabe] */
const CHORD = [48, 60, 64, 67, 72];
const FIGURE = {
  chord: () => CHORD.map((m) => [0, 1.6, m, 0]),
  roll: () => CHORD.map((m, i) => [i * 0.075, 1.9 - i * 0.075, m, 0]),
  shake: () => [[0, 1.7, 48, 0], ...Array.from({ length: 20 }, (_, i) => (i % 2 ? [72] : [60, 67]).map((m) => [i * 0.085, 0.085, m, -8])).flat()],
  slide: () => { const white = Array.from({ length: 37 }, (_, i) => 48 + i).filter((m) => [0, 2, 4, 5, 7, 9, 11].includes(m % 12)); return white.map((m, i) => [i * 0.045, i === white.length - 1 ? 1 : 0.07, m, -6]); },
};

/** Eine Phrase spielen → Töne in Sekunden ab `start` */
function perform(recipe, start) {
  const p = { ...PLAIN, ...recipe }, at = clock(p), out = [];
  const add = (t, len, pitch, velocity) => out.push({ at: start + t, len: Math.max(0.05, len), pitch, velocity: Math.min(127, Math.max(12, Math.round(velocity))) });
  if (FIGURE[p.as]) for (const [t, len, m, more] of FIGURE[p.as]()) add(t, len, m, p.level + more);
  else {
    // Fermate, Zäsur und Atemzeichen stehen nach dem vierten Ton
    const wait = { hold: 1.6, gap: 1.1, breath: 0.16 }[p.as] || 0, cut = p.as === 'breath' ? 0.12 : 0;
    const time = (b) => at(b) + (b >= 2 ? wait * (p.as === 'breath' ? 0.6 : 1) : 0);
    const level = (b) => p.level + ((p.end ?? p.level) - p.level) * (b / (BEATS - 1)) + (p.swell || 0) * (1 - Math.abs(b - 1.5) / 1.5);
    const tone = (m) => (p.minor && MINOR[m]) || m, off = (b) => (p.swing && b % 1 === 0.5 ? Math.floor(b) + p.swing : b);
    const until = (b, len, share) => {
      const end = off(b + len), here = time(off(b)), full = (b < 2 && b + len >= 2 ? at(end) + (p.as === 'hold' ? wait : 0) - cut : time(end)) - here;
      return p.pedal ? time(b < 2 ? 2 : BEATS) + 0.15 - here : full * share;
    };
    TUNE.forEach(([b, len, m], i) => {
      const t = time(off(b)), long = until(b, len, i === TUNE.length - 1 && p.share > 0.5 ? 1 : p.share), v = level(b) + (p.hit?.[i] || 0) + (b % 1 ? 0 : p.beats || 0), pitch = tone(m) + (p.up || 0);
      const alternate = (pitches, step) => pitches.forEach((q, k) => add(t + k * step, k === pitches.length - 1 ? Math.max(step, long - k * step) : step, q, v - (k ? 8 : 0)));
      if (p.as === 'trill' && i === 6) { const n = 2 * Math.floor(long / 0.17) + 1; alternate(Array.from({ length: n }, (_, k) => (k % 2 ? 69 : 67)), long / n); } else if (p.as === 'turn' && i === 6) alternate([69, 67, 65, 67], 0.1);
      else add(t, long, pitch, v);
    });
    for (const [b, len, chord] of BELOW) for (const m of chord) add(time(b), until(b, len, Math.min(1, p.share)), tone(m), level(b) + p.low + (p.beats ? p.beats / 2 : 0));
  }
  return { notes: out, end: FIGURE[p.as] ? Math.max(...out.map((n) => n.at + n.len)) : start + at(BEATS) + ({ hold: 1.6, gap: 1.1, breath: 0.1 }[p.as] || 0) };
}

/**
 * Wie ein Begriff oder eine ganze Wendung klingt.
 * @param {string[]} ids  Einträge in der Reihenfolge, wie sie dastehen
 * @returns {null | {notes:Array<{at:number, len:number, pitch:number, velocity:number}>, length:number, compared:boolean, taste:boolean}}
 *   Sekunden ab Beginn; compared: davor klingt es ohne den Begriff; taste: eine Stimmung, die man auch anders spielen kann;
 *   null: Das lässt sich nicht vorspielen, etwa „Da capo“ oder „rechte Hand“
 */
export function exampleOf(ids) {
  let before = [], all = null, taste = false;
  const parts = ids.map(entryOf).filter(Boolean), end = parts.findLastIndex((e) => e.group !== 'little');
  // „diminuendo molto“: Was hinter dem letzten Wort steht, gehört auch dazu
  for (const e of [...parts.slice(0, Math.max(0, end)), ...parts.slice(end + 1), ...parts.slice(end, end + 1)]) {
    if (e.group === 'little') { before.push(e.id); continue; }
    const r = recipeOf(e, before);
    before = [];
    if (!r) { if (e.group !== 'hands' && e.group !== 'form') return null; continue; }
    all = { ...all, ...r };
    taste ||= e.group === 'mood';
  }
  if (!all) return null;
  const { ref, joined, ...how } = all;
  // „a tempo“: Nach dem Bremsen geht es ohne Atemholen weiter
  // Schnelles ist sonst vorbei, bevor man es gehört hat
  const again = !ref && how.bpm > 130;
  const first = ref ? perform({ ...(how.bpm && joined ? { bpm: how.bpm } : {}), ...ref }, 0) : again ? perform(how, 0) : null;
  const last = perform(how, first ? first.end + (joined || again ? 0 : PAUSE) : 0);
  const notes = [...(first?.notes || []), ...last.notes].sort((a, b) => a.at - b.at || a.pitch - b.pitch);
  return { notes, length: Math.max(...notes.map((n) => n.at + n.len)), compared: !!ref && !joined, taste };
}
