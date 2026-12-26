/**
 * Leggio – Tempowechsel beim Abspielen: neue Metronomzahlen, rit./accel./a tempo und Fermaten.
 *
 * parseMusicXML sammelt die Zeichen am notierten Ort (`score.tempoMarks`), hier wird daraus eine Zeitachse:
 * `tempoWarp(score).at(perfBeat)` zählt gespielte Schläge im Stücktempo. Ein Ritardando macht den Abstand größer,
 * eine Fermate schiebt alles Folgende nach hinten. Alles ist ein Verhältnis zum Stücktempo; wer das Stück halb so
 * schnell stellt, bekommt auch die Wechsel halb so schnell.
 * Das Tempo hängt am notierten Takt, nicht am Weg dorthin: Nach Wiederholung und D.C. gilt wieder das von dort.
 *
 * Wie stark ein „rit.“ bremst, steht in keinen Noten. Die Richtwerte stehen in RAMP und HOLD. Läuft ohne DOM.
 */

/** Zieltempo im Verhältnis zum Tempo davor: [poco, ohne Zusatz, molto] */
const RAMP = {
  slower: [0.88, 0.8, 0.65],
  final: [0.8, 0.65, 0.5], // läuft ins Ende des Stücks
  faster: [1.1, 1.2, 1.35],
};
const STEP = { slower: [0.93, 0.87, 0.75], faster: [1.08, 1.15, 1.3] };
/** Fermate: halbe Notenlänge zusätzlich, mindestens und höchstens so viele Viertel */
const HOLD = { share: 0.5, min: 1, max: 2 };
/** Takte, die ein rit. ohne „a tempo“ dauert; bis zu einem Einschnitt (Fermate, Doppelstrich …) höchstens `reach` */
const BARS = { usual: 2, reach: 4, long: 8 };
const RANGE = [0.25, 4]; // was darüber hinausgeht, ist ein Lesefehler
const REACH = [0.45, 1.6]; // mehrere rit. oder accel. hintereinander, gemessen am Tempo, zu dem „a tempo“ zurückkehrt
const EPS = 1e-6;

const clamp = (x, [a, b]) => Math.min(b, Math.max(a, x));

// ---------------------------------------------------------------------------------------------
// Wörter

// \b kennt in JavaScript kein ß und kein ü
const word = (alternatives) => new RegExp(`(?<!\\p{L})(?:${alternatives})(?!\\p{L})`, 'u');
const FIRST = word('tempo (?:i|1[ºo°]?|primo)|1\\. tempo|1er mouvement|erstes (?:tempo|zeitma(?:ß|ss))');
const RESET = word('a tempo|au mouv(?:ement|t)\\.?|im (?:tempo|zeitma(?:ß|ss))|largo|larghetto|lento|adagio|andante|andantino|moderato|allegretto|allegro|vivace|presto|prestissimo');
const HELD = word('riten\\.?|ritenuto|retenu|en retenant|zurückhaltend');
const SLOWER = word('rit\\.?|ritard\\.?|ritardando|rall?\\.?|rallentando|rallent\\.?|allarg\\.?|allargando|slentando|lentando|calando|cal\\.|langsamer werden|verlangsamen|zögernd|breiter werden|breiter werdend|ralentir|ralentissez|en ralentissant|c[ée]dez');
const FADING = word('morendo|smorz\\.?|smorzando'); // vor allem leiser, dabei etwas langsamer
const FASTER = word('accel\\.?|accelerando|string\\.|stringendo|affrettando|schneller werden|schneller werdend|beschleunigen|drängend|animando|en animant|animez|acc[ée]l[ée]rez|en accélérant|(?:en )?serrant|serrez|(?:en )?pressant|pressez');
const MORE = word('pi[uùú] mosso|pi[uùú] animato|plus (?:vite|animé)|schneller|bewegter|faster');
const LESS = word('meno mosso|pi[uùú] lento|plus lent|moins vite|langsamer|ruhiger|slower');
const LITTLE = word('poco|un peu|etwas|ein wenig|a little');
const MUCH = word('molto|beaucoup|très|viel|sehr|much');
const GRADUAL = word('poco [aà] poco|peu [aà] peu|sempre|nach und nach');
const NEGATED = /(?<!\p{L})(?:nicht|ohne|kein|non|senza|without|not|no)\s(?:\p{L}+\s)?$/u;

/**
 * Was ein gedrucktes Wort mit dem Tempo macht.
 * @returns {null | {kind:'reset'|'first'} | {kind:'ramp', way:'slower'|'faster', degree:0|1|2, now?:true, long?:true} | {kind:'step', to:number}}
 *   reset: a tempo · first: Tempo I · ramp: rit., accel. (now: ritenuto, sofort) · step: più/meno mosso
 */
export function readTempoWord(text) {
  const s = String(text ?? '').toLowerCase().replace(/[()[\]_,;:–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (FIRST.test(s)) return { kind: 'first' };
  if (/^tempo\.?$/.test(s) || /(?<!\p{L})a tempo(?!\p{L})/u.test(s)) return { kind: 'reset' };
  const says = (re) => { const m = re.exec(s); return !!m && !NEGATED.test(s.slice(0, m.index)); };
  const long = GRADUAL.test(s);
  const degree = MUCH.test(s) ? 2 : LITTLE.test(s.replace(/poco [aà] poco|peu [aà] peu/g, '')) ? 0 : 1;
  const ramp = (way, extra) => ({ kind: 'ramp', way, degree, ...extra, ...(long && { long }) });
  if (says(HELD)) return ramp('slower', { now: true });
  if (says(SLOWER)) return ramp('slower');
  if (says(FASTER)) return ramp('faster');
  if (says(FADING)) return { ...ramp('slower'), degree: 0 };
  if (says(MORE)) return { kind: 'step', to: STEP.faster[degree] };
  if (says(LESS)) return { kind: 'step', to: STEP.slower[degree] };
  return RESET.test(s) ? { kind: 'reset' } : null;
}

// ---------------------------------------------------------------------------------------------
// Tempo über den notierten Takten

/** Fermaten, die zusammen klingen (beide Zeilen, mehrere Stimmen), sind eine: am Ende der zuletzt begonnenen Note. */
function mergeHolds(list) {
  const out = [];
  let c = null;
  for (const h of list) {
    const end = h.w + h.len;
    if (c && (h.w < c.until - EPS || (!h.len && h.w < c.until + EPS))) {
      if (h.len && (h.w > c.from + EPS || end < c.w)) Object.assign(c, { from: h.w, w: end, len: h.len });
      c.until = Math.max(c.until, end);
      continue;
    }
    out.push(c = { from: h.w, w: end, until: end, len: h.len, measureIndex: h.measureIndex });
  }
  return out.map(({ w, len, measureIndex }) => ({ w, measureIndex, add: clamp(len * HOLD.share, [HOLD.min, HOLD.max]) }));
}

/** Zahlen als Verhältnis zum Stücktempo, je Stelle eine. */
function numbersOf(marks) {
  const base = marks.find((x) => x.kind === 'bpm')?.bpm;
  const out = [];
  for (const x of marks) {
    const f = x.kind === 'bpm' ? x.bpm / base : 0;
    if (f >= RANGE[0] && f <= RANGE[1] && !(out.length && x.w - out.at(-1).w < EPS)) out.push({ ...x, f });
  }
  return out;
}

/** Dasselbe Wort steht oft über mehreren Zeilen, leicht versetzt. */
function wordsOf(marks) {
  const out = [];
  for (const x of marks) {
    if (!['reset', 'first', 'ramp', 'step'].includes(x.kind)) continue;
    const p = out.at(-1);
    if (p && p.kind === x.kind && p.way === x.way && p.degree === x.degree && p.to === x.to && x.w - p.w < x.bar - EPS) p.until ??= x.until;
    else out.push({ ...x });
  }
  return out;
}

/**
 * Tempoverlauf über der Partitur, wie sie dasteht.
 * @returns {null | {segs:Array<{w:number, end:number, f0:number, f1:number}>, holds:Array<{w:number, measureIndex:number, add:number}>}}
 *   w/end: Viertel ab Stückanfang; f: Verhältnis zum Stücktempo; null, wenn das Tempo überall gleich bleibt
 */
export function tempoCurve(score) {
  const ms = score.measures || [];
  if (!score.tempoMarks?.length || !ms.length) return null;
  const place = (p) => ms[p.measureIndex].startBeat + Math.min(p.beat, ms[p.measureIndex].beats);
  const barEnd = (m) => m.startBeat + m.beats;
  const marks = score.tempoMarks
    .map((x) => {
      const w = place(x), m = ms[x.measureIndex];
      return { ...x, w, bar: m.beats, ...(x.until && { until: place(x.until) }), ...(x.kind === 'hold' && { len: Math.min(x.len, barEnd(m) - w) }) };
    })
    .sort((a, b) => a.w - b.w);
  const total = barEnd(ms.at(-1));
  const nums = numbersOf(marks), words = wordsOf(marks), holds = mergeHolds(marks.filter((x) => x.kind === 'hold'));
  const breaks = [
    ...holds.map((h) => h.w), ...marks.filter((x) => x.kind === 'section').map((x) => x.w), total,
    ...ms.filter((m) => m.repeat?.backward || m.endingEnd || m.jump?.dacapo || m.jump?.dalsegno || m.jump?.fine || m.jump?.tocoda).map(barEnd),
  ].sort((a, b) => a - b);

  /** Wo ein rit. ohne „a tempo“ aufhört. */
  const closeOf = (x) => {
    if (x.until > x.w + EPS) return x.until;
    const cut = breaks.find((b) => b > x.w + EPS);
    if (cut <= x.w + (x.long ? BARS.long : BARS.reach) * x.bar + EPS) return cut;
    const least = x.w + (x.long ? BARS.long : BARS.usual) * x.bar;
    return ms.find((m) => m.startBeat >= least - EPS)?.startBeat ?? total;
  };

  // Notenprogramme schreiben zu „rit.“ oft versteckte Tempostufen. Dann gelten die, nicht zusätzlich der Richtwert.
  words.forEach((x, i) => {
    if (x.kind !== 'ramp' && x.kind !== 'step') return;
    const slower = x.kind === 'ramp' ? x.way === 'slower' : x.to < 1;
    const stop = Math.min(closeOf(x), words.slice(i + 1).find((y) => y.kind !== 'ramp')?.w ?? Infinity);
    let f = nums.findLast((n) => n.w < x.w - 1 - EPS)?.f ?? 1;
    let near = x.w; // die Stufen stehen dicht beim Wort und dicht beieinander; eine einzelne Zahl später ist ein neues Tempo
    for (const n of nums) {
      if (n.w < x.w - 1 - EPS || n.w >= stop - EPS || n.owner) continue;
      if (n.w >= near + x.bar - EPS) break;
      if (slower ? n.f >= f - EPS : n.f <= f + EPS) { if (x.numbered) break; continue; }
      f = n.f; near = Math.max(near, n.w);
      n.owner = x; x.numbered = true;
    }
  });
  const line = [
    ...nums,
    // „a tempo“ mit einer Zahl daneben: die Zahl gilt
    ...words.filter((x) => !((x.kind === 'reset' || x.kind === 'first') && nums.some((n) => n.owner?.kind !== 'ramp' && Math.abs(n.w - x.w) < 1 + EPS))),
  ].sort((a, b) => a.w - b.w);

  const segs = [{ w: 0, f0: 1, f1: 1 }];
  let ref = 1;     // Tempo, zu dem „a tempo“ zurückkehrt
  let back = null; // hier hört das laufende rit./accel. auf
  const flat = (w, f) => segs.push({ w, f0: f, f1: f });
  const finish = (w) => { if (back !== null && back < w - EPS) { flat(back, ref); back = null; } };
  line.forEach((x, i) => {
    finish(x.w);
    if (x.kind === 'bpm') {
      if (x.owner?.kind !== 'ramp') { ref = x.f; back = null; }
      flat(x.w, x.f);
      return;
    }
    if (x.kind === 'ramp') {
      const next = line.slice(i + 1).find((y) => y.w > x.w + EPS && y.owner !== x)?.w ?? Infinity;
      back = Math.min(closeOf(x), next);
      if (x.numbered) return;
      const last = ms.at(-1);
      const final = x.way === 'slower' && back > last.startBeat + EPS && next > total - EPS && !last.repeat?.backward && !last.jump?.dacapo && !last.jump?.dalsegno;
      const f0 = segs.at(-1).f1, f1 = clamp(f0 * RAMP[final ? 'final' : x.way][x.degree], [ref * REACH[0], ref * REACH[1]]);
      segs.push({ w: x.w, f0: x.now ? f1 : f0, f1 });
      return;
    }
    back = null;
    if (x.kind === 'first') ref = 1;
    if (x.kind === 'step' && !x.numbered) ref = clamp(ref * x.to, RANGE);
    if (x.kind !== 'step' || !x.numbered) flat(x.w, ref);
  });
  finish(Infinity);
  segs.forEach((s, i) => { s.end = segs[i + 1]?.w ?? Math.max(total, s.w); });
  const used = segs.filter((s) => s.end > s.w);
  return holds.length || used.some((s) => s.f0 !== 1 || s.f1 !== 1) ? { segs: used, holds } : null;
}

// ---------------------------------------------------------------------------------------------
// Zeitachse über dem Ablauf

/** Tempo an der Stelle x eines Abschnitts: gleichmäßig gebremst wie beim Auslaufen, v² fällt linear. */
const speed = (s, x) => (s.f0 === s.f1 ? s.f0 : Math.sqrt(s.f0 ** 2 + ((s.f1 ** 2 - s.f0 ** 2) * x) / (s.end - s.w)));
/** Dauer von Stelle a bis b eines Abschnitts: Bei gleichmäßiger Bremsung zählt der Mittelwert der Tempi. */
const span = (s, a, b) => (2 * (b - a)) / (speed(s, a) + speed(s, b));

/**
 * @param {object} score  Score-Modell mit `tempoMarks`
 * @returns {null | {at:(perfBeat:number)=>number, factorAt:(perfBeat:number)=>number, barEnd:(perfBeat:number)=>number}}
 *   at: gespielte Viertel im Stücktempo bis zu dieser Stelle, eine Fermate direkt davor eingerechnet;
 *   factorAt: Tempo dort im Verhältnis zum Stücktempo; barEnd: wie `at`, am Ende des Takts;
 *   null, wenn das Tempo überall gleich bleibt
 */
export function tempoWarp(score) {
  const curve = tempoCurve(score);
  const pm = score.performanceMeasures;
  if (!curve || !pm?.length) return null;
  const { segs, holds } = curve, ms = score.measures;
  const jumps = ms.some((m) => m.jump?.dacapo || m.jump?.dalsegno);
  const inside = (step, x) => {
    const m = ms[step.measureIndex], a = m.startBeat, b = a + x;
    let sum = 0;
    for (const s of segs) if (s.end > a && s.w < b) sum += span(s, Math.max(a, s.w) - s.w, Math.min(b, s.end) - s.w);
    // Die Fermate über „Fine“ gilt erst, wenn dort Schluss ist
    if (!(jumps && m.jump?.fine && !step.after)) {
      for (const h of holds) if (h.measureIndex === step.measureIndex && h.w <= b + EPS) {
        const s = segs.findLast((q) => q.w < h.w - EPS) || segs[0];
        sum += h.add / speed(s, Math.min(h.w, s.end) - s.w);
      }
    }
    return sum;
  };
  const start = [0];
  pm.forEach((p, k) => start.push(start[k] + inside(p, ms[p.measureIndex].beats)));
  const find = (b) => {
    let lo = 0, hi = pm.length - 1;
    while (lo < hi) { const c = (lo + hi + 1) >> 1; if (pm[c].perfBeat <= b + EPS) lo = c; else hi = c - 1; }
    return lo;
  };
  return {
    at(b) { const k = find(b), x = b - pm[k].perfBeat; return start[k] + (x > EPS ? inside(pm[k], x) : 0); },
    factorAt(b) {
      const k = find(b), w = ms[pm[k].measureIndex].startBeat + b - pm[k].perfBeat;
      const s = segs.findLast((q) => q.w <= w + EPS) || segs[0];
      return speed(s, Math.min(Math.max(0, w - s.w), s.end - s.w));
    },
    barEnd: (b) => start[find(b) + 1],
  };
}
