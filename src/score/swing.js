/**
 * Leggio – Swing beim Abspielen: aus zwei gleich notierten Achteln (oder Sechzehnteln) wird lang und kurz.
 *
 * parseMusicXML sammelt die Angaben am notierten Ort (`score.swingMarks`). `swingWarp(score, choice).at(perfBeat)` sagt,
 * auf welchem Schlag eine Stelle der Spielfolge klingt; die Schläge selbst bleiben, wo sie sind. Gerechnet wird je Paar:
 *   - Achtel und Sechzehntel im Paar werden mitgedehnt.
 *   - Geschriebene Triolen bleiben stehen; ein Achtel dagegen fällt höchstens auf ihren dritten Ton.
 *   - Sextolen, Quintolen, Zweiunddreißigstel: das Paar bleibt gerade.
 * Läuft ohne DOM.
 */

/** Anteil der ersten Note am Paar: 0,5 ist gerade, 2/3 triolisch, 0,75 punktiert. */
export const SWING_RATIO = { min: 0.52, usual: 2 / 3, max: 0.75 };
const LIGHT = 0.6, HARD = 0.75;
const PAIR = { eighth: 1, '16th': 0.5 }; // Länge des Paars in Vierteln
const EPS = 1e-4;

const near = (a, b) => Math.abs(a - b) < EPS;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

const word = (alternatives) => new RegExp(`(?<!\\p{L})(?:${alternatives})(?!\\p{L})`, 'u');
const STRAIGHT = word('straight|even (?:8|eighth)\\p{L}*|gerade (?:8tel|achtel|sechzehntel|16tel|gespielt|spielen)|binär\\p{L}*|(?:no|not|without|ohne|kein|nicht|senza) (?:swing|swung|shuffle)');
const SWING = word('swing|swung|swingend\\p{L}*|geswingt\\p{L}*|shuffled?|ternär\\p{L}*|triolisch(?: gespielt| spielen)?');
/** Was in einer solchen Angabe sonst noch steht. Mit jedem anderen Wort ist es ein Titel oder Liedtext („Swing Low“). */
const KNOWN = /^(?:swing|swung|swingend\p{L}*|geswingt\p{L}*|shuffle|shuffled|tern\p{L}*|bin\p{L}*|triolisch|straight|even|gerade|jazz|jazzy|blues|bluesy|rock|boogie|funk|latin|slow|slowly|medium|med|fast|up|easy|light|lightly|slight|slightly|hard|heavy|bright|moderate|moderato|allegro|allegretto|andante|with|a|an|in|the|and|no|not|without|non|senza|poco|feel|groove|style|tempo|time|notes?|eighths?|sixteenths?|semiquavers?|quavers?|8|16|8tel|16tel|8ths?|16ths?|8th|16th|achtel|sechzehntel|leicht\p{L}*|hart\p{L}*|langsam\p{L}*|schnell\p{L}*|mittel\p{L}*|mäßig\p{L}*|lockerer?|ohne|kein|nicht|mit|im|und|gespielt|spielen)$/u;
const SIXTEENTH = /16|sechzehntel|sixteenth|semiquaver/u;

/**
 * Was ein gedrucktes Wort über die Spielweise sagt: „Swing!“, „Medium Swing“, „Shuffle“, „Straight 8ths“.
 * @returns {null | {style:'straight'|'eighth'|'16th', ratio?:number}}
 */
export function readSwingWord(text) {
  const s = String(text ?? '').toLowerCase().replace(/[()[\]_,;:!.–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.split(' ').some((w) => !KNOWN.test(w))) return null;
  if (STRAIGHT.test(s)) return { style: 'straight' };
  if (!SWING.test(s)) return null;
  const ratio = word('light|lightly|slight|slightly|leicht\\p{L}*|poco').test(s) ? LIGHT : word('hard|heavy|hart\\p{L}*').test(s) ? HARD : SWING_RATIO.usual;
  return { style: SIXTEENTH.test(s) ? '16th' : 'eighth', ratio };
}

/** <swing><first>2</first><second>1</second><swing-type>eighth</swing-type></swing> */
export function swingOf(first, second, type) {
  const ratio = first / (first + second);
  if (!(first > 0 && second > 0) || ratio <= 0.5 + EPS) return { style: 'straight' };
  return { style: type === '16th' ? '16th' : 'eighth', ratio: clamp(ratio, SWING_RATIO.min, SWING_RATIO.max) };
}

const inOrder = (score) => [...(score?.swingMarks || [])].sort((a, b) => a.measureIndex - b.measureIndex || a.beat - b.beat);

/** Spielweise aus den Noten; bei mehreren Angaben die erste, die nicht „gerade“ heißt. */
export function printedSwing(score) {
  const marks = inOrder(score);
  return marks.find((m) => m.style !== 'straight') || marks[0] || null;
}

/** Eigene Wahl zu einem Stück prüfen. Ohne `style` gilt, was in den Noten steht. */
export function normalizeSwing(s) {
  if (!s || typeof s !== 'object') return null;
  const out = {}, ratio = Number(s.ratio);
  if (s.style === 'straight' || PAIR[s.style]) out.style = s.style;
  if (ratio >= SWING_RATIO.min && ratio <= SWING_RATIO.max) out.ratio = ratio;
  return Object.keys(out).length ? out : null;
}

/** Was gerade gilt: eigene Wahl vor den Noten, sonst gerade. */
export function swingInUse(score, choice) {
  const own = normalizeSwing(choice), printed = printedSwing(score);
  return { style: own?.style || printed?.style || 'straight', ratio: own?.ratio || (!own?.style && printed?.ratio) || SWING_RATIO.usual };
}

/** Swingende Achtel gibt es nur, wo der Schlag in zwei Achtel zerfällt, nicht im 6/8-Takt. */
const fits = (style, m) => style === '16th' || (style === 'eighth' && m.timeSig[1] <= 4);
export const canSwingEighths = (score) => !!score?.measures?.some((m) => fits('eighth', m));

/** Lage im Paar (0…1) → Lage beim Spielen; hängt davon ab, was im Paar steht. */
function shapeOf(inside, ratio) {
  const odd = inside.filter((u) => !near(u * 4, Math.round(u * 4)));
  if (!odd.length) return [[0, 0], [0.5, ratio], [1, 1]];
  if (odd.every((u) => near(u, 1 / 3) || near(u, 2 / 3)) && !inside.some((u) => near(u, 0.25) || near(u, 0.75))) return [[0, 0], [1 / 3, 1 / 3], [0.5, Math.min(ratio, 2 / 3)], [2 / 3, 2 / 3], [1, 1]];
  return null;
}

/**
 * @param {object} score
 * @param {{style?:string, ratio?:number}|null} [choice]  eigene Wahl; ohne sie gelten die Angaben der Noten
 * @returns {null | {at:(perfBeat:number)=>number}}  null, wenn alles gerade klingt
 */
export function swingWarp(score, choice) {
  const own = normalizeSwing(choice), ms = score?.measures || [], steps = score?.performanceMeasures || [];
  const marks = own?.style ? [{ measureIndex: 0, beat: 0, style: own.style, ratio: own.ratio }] : inOrder(score);
  if (!steps.length || !marks.some((k) => k.style !== 'straight' && ms.some((m) => fits(k.style, m)))) return null;

  const onsets = ms.map(() => []);
  for (const e of score.events) onsets[e.measureIndex].push(e.beatInMeasure);
  const styleAt = (mi, beat) => marks.findLast((k) => k.measureIndex < mi || (k.measureIndex === mi && k.beat <= beat + EPS));
  const shapes = new Map();

  const shift = (mi, beat) => {
    const m = ms[mi], k = styleAt(mi, beat);
    if (!k || !fits(k.style, m)) return 0;
    const pair = PAIR[k.style], ratio = own?.ratio || k.ratio || SWING_RATIO.usual;
    // Ein Auftakt zählt vom Ende des vollen Takts her
    const lead = mi === 0 || m.implicit ? Math.max(0, (m.timeSig[0] * 4) / m.timeSig[1] - m.beats) : 0;
    const p = (beat + lead) / pair, n = Math.floor(p + EPS), u = Math.max(0, p - n);
    const key = `${mi}/${k.style}/${n}`;
    if (!shapes.has(key)) shapes.set(key, shapeOf(onsets[mi].map((b) => (b + lead) / pair - n).filter((x) => x > -EPS && x < 1 - EPS), ratio));
    const shape = shapes.get(key);
    if (!shape) return 0;
    const i = shape.findIndex(([x]) => u < x), [x1, y1] = shape[i], [x0, y0] = shape[i - 1];
    return (y0 + ((y1 - y0) * (u - x0)) / (x1 - x0) - u) * pair;
  };

  return {
    at(perfBeat) {
      let lo = 0, hi = steps.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (steps[mid].perfBeat <= perfBeat + EPS) lo = mid; else hi = mid - 1; }
      const { measureIndex, perfBeat: from } = steps[lo];
      return perfBeat + (perfBeat - from > ms[measureIndex].beats ? 0 : shift(measureIndex, Math.max(0, perfBeat - from)));
    },
  };
}
