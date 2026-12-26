/**
 * Leggio – Fingersätze vorschlagen, ohne KI-Dienst und ohne Netz.
 *
 * Gerechnet wird mit einer Kette über die Anschläge einer Hand: Jeder Anschlag (Note oder Akkord, dazu noch liegende
 * Töne) hat bis zu zehn mögliche Fingerlagen, und die Gewichte in fingering.weights.js sagen, wie gern Herausgeber sie
 * so setzen und so aufeinander folgen lassen. Gelernt sind sie aus gedruckten Fingersätzen freier Mutopia-Ausgaben
 * (docs/ARCHITECTURE.md, „Fingersätze vorschlagen“). Gesucht wird die beste Folge für die ganze Hand; was schon dasteht,
 * gedruckt oder selbst eingetragen, ist dabei fest, und der Rest richtet sich danach.
 *
 * Die linke Hand wird gespiegelt (Tonhöhe p → 124 − p, das Muster der schwarzen Tasten bleibt gleich): Beide teilen sich die Gewichte.
 * Läuft ohne DOM.
 *
 * @typedef {{id:string, mi:number, beat:number, t:number, dur:number, midi:number, grace:number, staff:number, finger?:number}} HandNote
 *   t = Schläge seit Anfang des Stücks, grace = 0 oder die wievielte Vorschlagsnote vor dem Schlag
 * @typedef {{t:number, notes:HandNote[], held:Array<{midi:number, id:string}>, end:number}} Stroke  ein Anschlag, Noten vom Daumen aus
 */
import { WEIGHTS } from './fingering.weights.js';

const C = 14, L = 2 * C + 1; // Tonabstände bis zur None, darüber ist es ein Sprung
const WIDE = [0, 0.5, 1, 1.5, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6], BLACK = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0]; // Lage in Weißtasten
const REST = [0, 1.6, 2.6, 3.6, 4.6]; // wo die Finger einer ruhenden Hand liegen, in Weißtasten
const TURNED = -8; // ein liegender Ton wechselt den Finger

/** Alle Fingerlagen für k Tasten: aufsteigende Finger 0 (Daumen) bis 4. */
const GRIPS = [[]];
for (let k = 1; k <= 5; k++) {
  const all = [], go = (from, grip) => { if (grip.length === k) { all.push(grip); return; } for (let f = from; f < 5; f++) go(f + 1, [...grip, f]); };
  go(0, []);
  GRIPS.push(all);
}

const load = ([scale, text]) => { const raw = atob(text), w = new Float64Array(raw.length); for (let i = 0; i < w.length; i++) w[i] = ((raw.charCodeAt(i) << 24) >> 24) * scale; return w; };
let model = null;
const weights = () => (model ||= Object.fromEntries(Object.entries(WEIGHTS).map(([k, v]) => [k, load(v)])));

const step = (d) => Math.min(C, Math.max(-C, d)) + C;
const near = (d) => Math.min(9, Math.max(-9, d)) + 9;
const sign = (d) => (d < 0 ? 0 : d === 0 ? 1 : 2);
/** Lage einer Taste, gezählt in weißen Tasten. */
const place = (p) => Math.floor(p / 12) * 7 + WIDE[p % 12];
const black = (p) => BLACK[p % 12];

/**
 * Noten den Händen zuteilen: obere Zeile rechts, untere links. Wechselt eine Stimme mitten im Takt die Zeile, bleibt sie
 * in der Hand, in der sie sonst liegt. Übergehaltene Noten sind ein Ton.
 * @param {ReturnType<typeof import('../omr/notes.js').extractNotes>} x
 * @returns {{right:HandNote[], left:HandNote[]}}
 */
export function hands(x) {
  const out = { right: [], left: [] };
  const part = x.parts.findLast((p) => p.staves >= 2) || (x.staffCount === 2 ? { firstStaff: 0, staves: 2 } : x.parts.at(-1));
  if (!part) return out;
  const low = part.firstStaff + part.staves - 1, mine = (n) => !n.rest && n.midi !== undefined && n.staff >= part.firstStaff && n.staff <= low;
  const voiceOf = (n) => `${n.id.split(':')[1]}:${n.voice}`, count = new Map(), starts = [];
  let t = 0;
  for (const m of x.measures) {
    starts.push(t); t += m.lenBeats;
    for (const n of m.notes) if (mine(n)) { const c = count.get(voiceOf(n)) || count.set(voiceOf(n), [0, 0]).get(voiceOf(n)); c[n.staff === low ? 1 : 0]++; }
  }
  const single = part.staves === 1 && x.measures[0]?.clefs[part.firstStaff]?.sign === 'F';
  const tied = new Map(); // Kennung der gehaltenen Note → der Ton, der sie anschlug
  x.measures.forEach((m, mi) => {
    const split = new Map(); // Stimmen, die in diesem Takt die Zeile wechseln, statt in beiden zugleich zu klingen
    for (const n of m.notes) if (mine(n)) { const v = split.get(voiceOf(n)) || split.set(voiceOf(n), [new Set(), new Set()]).get(voiceOf(n)); v[n.staff === low ? 1 : 0].add(n.onset); }
    let grace = 0;
    for (const n of m.notes) {
      if (!mine(n)) continue;
      grace = n.grace ? (n.chord ? grace : grace + 1) : 0;
      const from = n.tieStop && tied.get(n.id);
      if (from) { from.dur = starts[mi] + n.onset + n.dur - from.t; if (n.tieTo) tied.set(n.tieTo, from); continue; }
      const [up, down] = split.get(voiceOf(n)), [a, b] = count.get(voiceOf(n)), moves = up.size && down.size && ![...up].some((o) => down.has(o));
      const left = part.staves === 1 ? single : moves && Math.max(a, b) >= 0.6 * (a + b) ? b > a : n.staff === low;
      const note = { id: n.id, mi, beat: n.onset, t: starts[mi] + n.onset, dur: n.dur, midi: n.midi, grace, staff: n.staff, ...(n.finger ? { finger: n.finger } : {}) };
      if (n.tieTo) tied.set(n.tieTo, note);
      out[left ? 'left' : 'right'].push(note);
    }
  });
  return out;
}

/** Noten einer Hand zu Anschlägen ordnen. @returns {Stroke[]} */
export function strokes(notes, left) {
  const key = (n) => (left ? 124 - n.midi : n.midi), last = new Map(), at = (n) => `${Math.round(n.t * 960)}`;
  for (const n of notes) last.set(at(n), Math.max(last.get(at(n)) || 0, n.grace));
  const order = (n) => (n.grace ? n.grace - last.get(at(n)) - 1 : 0); // Vorschläge vor dem Schlag: … −2, −1, dann 0
  const sorted = notes.slice().sort((a, b) => Math.round((a.t - b.t) * 960) || order(a) - order(b) || key(a) - key(b));
  const out = [];
  let act = [];
  for (let i = 0; i < sorted.length;) {
    const n0 = sorted[i], group = [];
    for (; i < sorted.length && at(sorted[i]) === at(n0) && order(sorted[i]) === order(n0); i++) {
      const same = group.at(-1);
      if (same && key(same) === key(sorted[i])) { same.twins = [...(same.twins || []), sorted[i]]; same.dur = Math.max(same.dur, sorted[i].dur); } else group.push({ ...sorted[i] });
    }
    const five = group.slice(0, 5), keys = five.map(key), t = n0.t; // mehr als fünf Tasten greift keine Hand
    act = act.filter((a) => a.end > t + 1e-3 && !keys.includes(a.key));
    const held = five.length < 5 && !n0.grace ? act.filter((a) => Math.max(...keys.map((k) => Math.abs(a.key - k))) <= 14).slice(-(5 - five.length)) : [];
    out.push({ t: t + order(n0) * 0.25, notes: five, held: held.map((a) => ({ key: a.key, id: a.id })), end: Math.max(...five.map((n) => n.t + Math.max(n.dur, 0.05))) });
    if (!n0.grace) act.push(...five.map((n) => ({ key: key(n), end: t + n.dur, id: n.id })));
  }
  return out;
}

/** Finger je Leiterton wie in jeder Klavierschule, vom Grundton aus; je Halbton über C: [Dur, harmonisch Moll], rechts dann links. */
const SCALES = [[0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 11]];
const WHITE_R = '1231234', WHITE_L = '1432132';
const SCALE_FINGERS = [
  [[WHITE_R, WHITE_R], ['2312341', '3412312'], [WHITE_R, WHITE_R], ['3123412', '3123412'], [WHITE_R, WHITE_R], ['1234123', '1234123'], ['2341231', '3412312'], [WHITE_R, WHITE_R], ['3412312', '3412312'], [WHITE_R, WHITE_R], ['4123123', '4123123'], [WHITE_R, WHITE_R]],
  [[WHITE_L, WHITE_L], ['3214321', '3214321'], [WHITE_L, WHITE_L], ['3214321', '2143213'], [WHITE_L, WHITE_L], [WHITE_L, WHITE_L], ['4321321', '4321321'], [WHITE_L, WHITE_L], ['3214321', '3214321'], [WHITE_L, WHITE_L], ['3214321', '2132143'], ['1321432', '1321432']],
].map((side) => side.flatMap((pair, root) => pair.map((f, k) => new Map(SCALES[k].map((d, i) => [(root + d) % 12, +f[i] - 1])))));

/** In einem Lauf ab sieben Tönen, der zu einer Tonleiter passt: je Anschlag, welcher Anteil der passenden Leitern welchen Finger nimmt. */
function scaleHints(S, left) {
  const out = S.map(() => null), pitch = (x) => (left ? 124 - x.top : x.top);
  for (let i = 0; i < S.length - 1;) {
    let j = i;
    const dir = Math.sign(S[i + 1].top - S[i].top);
    while (j + 1 < S.length && S[j].count === 1 && S[j + 1].count === 1 && (S[j + 1].top - S[j].top) * dir >= 1 && (S[j + 1].top - S[j].top) * dir <= 3) j++;
    if (j - i >= 6) {
      const run = S.slice(i, j + 1).map((x) => pitch(x) % 12), fit = SCALE_FINGERS[left ? 1 : 0].filter((m) => run.every((p) => m.has(p)));
      run.forEach((p, k) => { const h = out[i + k] ||= new Float64Array(5); for (const m of fit) h[m.get(p)] += 1 / fit.length; });
    }
    i = Math.max(j, i + 1);
  }
  return out;
}

/** Tabellen für die Rechnung: je Anschlag die Tasten (klingend, von der Daumenseite aus), welche neu sind und woher die liegenden kommen. */
function lattice(list, left) {
  let before = new Map();
  return list.map((s, i) => {
    const all = [...s.notes.map((n) => ({ key: left ? 124 - n.midi : n.midi, id: n.id, on: true })), ...s.held.map((h) => ({ ...h, on: false }))].sort((a, b) => a.key - b.key);
    const gap = i ? s.t - list[i - 1].end : 0, fresh = all.filter((a) => a.on);
    const r = { keys: all.map((a) => a.key), on: all.map((a) => a.on), ids: all.map((a) => a.id), from: all.map((a) => (a.on ? -1 : before.get(a.id) ?? -1)), count: fresh.length, top: fresh.at(-1).key, low: fresh[0].key, gap: gap < 0.1 ? 0 : gap < 1 ? 1 : 2 };
    before = new Map(r.ids.map((id, k) => [id, k]));
    return r;
  });
}

/** Wie gut eine Fingerlage für sich allein passt, je nach dem, was ringsum gespielt wird. */
function gripScores(w, S, s, hand, scale) {
  const x = S[s], k = x.keys.length, n = S.length, out = new Float64Array(GRIPS[k].length);
  // Was für jeden Finger zählt, nur einmal rechnen
  const alone = x.count === 1 && k === 1 ? new Float64Array(5) : null;
  if (alone) {
    const p = x.keys[0];
    for (let f = 0; f < 5; f++) {
      if (scale) alone[f] += w.sc[0] * scale[f];
      [[s - 4, s], [s, s + 5], [s - 2, s + 2]].forEach(([a, b], q) => {
        let lo = p, hi = p;
        for (let t = Math.max(0, a); t <= Math.min(n - 1, b); t++) { lo = Math.min(lo, S[t].low); hi = Math.max(hi, S[t].top); }
        alone[f] += w.ex[(q * 10 + f) * L + step(hi - p)] + w.ex[(q * 10 + 5 + f) * L + step(lo - p)];
      });
      // Wie weit läuft die Linie noch in eine Richtung, wie lange läuft sie schon?
      [1, -1].forEach((dir, q) => {
        let r = 0, d0 = 0;
        for (let t = s + dir; t >= 0 && t < n && r < 5; t += dir, r++) {
          const d = S[t].top - S[t - dir].top;
          if (!d || (d0 && d > 0 !== d0 > 0)) break;
          d0 = d;
        }
        if (r) alone[f] += w.rl[((q * 2 + (d0 > 0 ? 1 : 0)) * 5 + f) * 6 + r];
      });
      if (s && s < n - 1) {
        const a = S[s - 1].top, b = S[s + 1].top;
        alone[f] += w.bk[(((f * 2 + black(a)) * 2 + black(p)) * 2 + black(b)) * 9 + sign(a - p) * 3 + sign(b - p)] + w.tr[(f * 19 + near(a - p)) * 19 + near(b - p)];
      }
    }
  }
  GRIPS[k].forEach((grip, a) => {
    let v = 0;
    for (let i = 0; i < k; i++) {
      const f = grip[i], p = x.keys[i];
      if (x.on[i]) v += w.n0[f * 2 + black(p)] + w.lh[hand * 10 + f * 2 + black(p)];
      if (i + 1 < k) v += w.nc[(((f * 5 + grip[i + 1]) * (C + 2) + Math.min(C + 1, x.keys[i + 1] - p)) * 2 + black(p)) * 2 + black(x.keys[i + 1])];
      if (alone) v += alone[f];
      else if (x.on[i]) {
        for (let q = 0; q < 6; q++) {
          const o = S[s + [-1, 1, 2][q % 3]];
          if (o) v += 0.5 * w.na[(q * 5 + f) * L + step((q < 3 ? o.top : o.low) - p)];
        }
      }
    }
    if (k > 2) v += w.no[(grip[0] * 5 + grip[k - 1]) * 20 + Math.min(19, x.keys[k - 1] - x.keys[0])];
    out[a] = v;
  });
  return out;
}

/** Wie gut zwei Fingerlagen aufeinander folgen: [vorher][jetzt]. */
function moveScores(w, x0, x) {
  const n0 = GRIPS[x0.keys.length].length, n = GRIPS[x.keys.length].length, out = new Float64Array(n0 * n), z = 1 / Math.max(x0.count, x.count);
  // je Tastenpaar eine Tafel Finger × Finger, dann nur noch zusammenzählen
  const pairs = [];
  x.keys.forEach((p, j) => {
    if (!x.on[j]) return;
    x0.keys.forEach((p0, i) => {
      if (!x0.on[i]) return;
      const t = new Float64Array(25), d = p - p0, sd = sign(d), way = place(p) - place(p0);
      for (let f = 0; f < 5; f++) for (let g = 0; g < 5; g++) {
        const fg = f * 5 + g;
        t[fg] = z * (w.t1[fg * L + step(d)] + w.t1c[((fg * 2 + black(p0)) * 2 + black(p)) * 3 + sd] + w.t1g[(fg * 3 + x.gap) * 3 + sd]
          + w.g[x.gap * 21 + Math.min(10, Math.max(-10, round((way - REST[g] + REST[f]) * 1.5))) + 10]);
      }
      pairs.push([i, j, t]);
    });
  });
  for (let a0 = 0; a0 < n0; a0++) for (let a = 0; a < n; a++) {
    const g0 = GRIPS[x0.keys.length][a0], g = GRIPS[x.keys.length][a];
    let v = 0;
    for (const [i, j, t] of pairs) v += t[g0[i] * 5 + g[j]];
    for (let j = 0; j < g.length; j++) if (!x.on[j] && x.from[j] >= 0 && g0[x.from[j]] !== g[j]) v += TURNED;
    out[a0 * n + a] = v;
  }
  return out;
}
/** Halbe zur geraden Zahl, wie beim Lernen der Gewichte. */
const round = (v) => { const r = Math.round(v); return Math.abs(v % 1) === 0.5 && r % 2 ? r - 1 : r; };

/** Zusätze über drei Anschläge, wenn alle einzelne Töne sind: [davor][jetzt] und [davor][vorher][jetzt]. */
function lineScores(w, a, b, c) {
  if (a.keys.length !== 1 || c.keys.length !== 1) return null;
  const pa = a.keys[0], pc = c.keys[0], one = b.keys.length === 1, pb = one ? b.keys[0] : 0, out = [];
  for (let f = 0; f < 5; f++) for (let g = 0; g < 5; g++) {
    const fg = f * 5 + g, v = w.t2[fg * L + step(pc - pa)] + w.t2s[(fg * 3 + sign(b.top - pa)) * 3 + sign(pc - b.top)];
    out.push(one ? [0, 1, 2, 3, 4].map((m) => v + w.t3[(((f * 5 + m) * 5 + g) * 3 + sign(pb - pa)) * 3 + sign(pc - pb)]) : v);
  }
  return (f, m, g) => (one ? out[f * 5 + g][m] : out[f * 5 + g]);
}

/** Wo die Hand liegt, wenn diese Finger auf diesen Tasten sind (weiße Tasten, Daumen in Ruhe). */
const offset = (keys, grip) => keys.reduce((a, p, i) => a + place(p) - REST[grip[i]], 0) / keys.length;
/** Wie unbequem ein Griff für sich ist: gespreizt oder gedrängt, Daumen auf Schwarz, weg von der Lage davor (stay). */
function reach(keys, grip, stay) {
  const at = offset(keys, grip);
  return keys.reduce((a, p, i) => a + Math.abs(place(p) - REST[grip[i]] - at) + (grip[i] === 0 && black(p) ? 0.7 : 0), 0) + (stay === null ? 0 : Math.min(4, Math.abs(at - stay)));
}

const lse = (v, n) => { let m = -Infinity, r = 0; for (let i = 0; i < n; i++) if (v[i] > m) m = v[i]; if (m === -Infinity) return m; for (let i = 0; i < n; i++) r += Math.exp(v[i] - m); return m + Math.log(r); };

/**
 * Beste Fingersätze für eine Hand.
 * @param {Stroke[]} list
 * @param {boolean} left
 * @param {Map<number, number[]>} [fixed]  Anschlag → Finger (1 bis 5), die dort schon stehen
 * @returns {Array<{fingers:number[], sure:number[], obvious:number[], surprise:number, loss:number}>}  je Anschlag die Finger seiner
 *   Noten und wie sicher (0 bis 1) sie sind. obvious = was die Hand griffe, die nur bis hierher liest; surprise = wie viel bequemer
 *   das zunächst wäre; loss = wie viel schlechter es nach obvious weiterginge
 */
export function suggest(list, left, fixed = new Map()) {
  const n = list.length;
  if (!n) return [];
  const w = weights(), S = lattice(list, left), scale = scaleHints(S, left), size = S.map((x) => GRIPS[x.keys.length].length);
  const own = S.map((x, s) => {
    const v = gripScores(w, S, s, left ? 1 : 0, scale[s]), must = [...new Set(fixed.get(s) || [])].map((f) => f - 1);
    if (!must.length) return v;
    // Was dasteht, gilt: Die Lage enthält diese Finger. Stehen mehr Ziffern da als Noten (Fingerwechsel), nimmt sie nur solche.
    const at = GRIPS[x.keys.length].map((g) => { const on = g.filter((_, i) => x.on[i]); return must.length <= x.count ? must.every((f) => on.includes(f)) : on.every((f) => must.includes(f)); });
    return at.some(Boolean) ? v.map((q, a) => (at[a] ? q : -Infinity)) : v;
  });
  const move = S.map((x, s) => (s ? moveScores(w, S[s - 1], x) : null)), line = S.map((x, s) => (s > 1 ? lineScores(w, S[s - 2], S[s - 1], x) : null));
  // Zustand = (Lage vorher, Lage jetzt); best sucht die beste Folge, sum zählt alle Folgen zusammen
  const best = [own[0].slice()], back = [null], sum = [own[0].slice()], buf = new Float64Array(10);
  for (let s = 1; s < n; s++) {
    const p = s > 1 ? size[s - 2] : 1, b = size[s - 1], c = size[s], B = new Float64Array(b * c), K = new Uint8Array(b * c), A = new Float64Array(b * c);
    for (let i = 0; i < b; i++) for (let j = 0; j < c; j++) {
      const v = own[s][j] + move[s][i * c + j];
      let top = -Infinity, k = 0;
      for (let q = 0; q < p; q++) {
        const e = line[s] ? line[s](q, i, j) : 0, u = best[s - 1][q * b + i] + e;
        if (u > top) { top = u; k = q; }
        buf[q] = sum[s - 1][q * b + i] + e;
      }
      B[i * c + j] = top + v; K[i * c + j] = k; A[i * c + j] = lse(buf, p) + v;
    }
    best.push(B); back.push(K); sum.push(A);
  }
  const total = lse(sum[n - 1], sum[n - 1].length), rest = Array(n);
  rest[n - 1] = new Float64Array(sum[n - 1].length);
  for (let s = n - 1; s > 0; s--) {
    const p = s > 1 ? size[s - 2] : 1, b = size[s - 1], c = size[s], R = rest[s - 1] = new Float64Array(p * b);
    for (let q = 0; q < p; q++) for (let i = 0; i < b; i++) {
      for (let j = 0; j < c; j++) buf[j] = rest[s][i * c + j] + own[s][j] + move[s][i * c + j] + (line[s] ? line[s](q, i, j) : 0);
      R[q * b + i] = lse(buf, c);
    }
  }
  // ahead: wie gut es nach (vorher, jetzt) bestenfalls weitergeht
  const ahead = Array(n);
  ahead[n - 1] = new Float64Array(sum[n - 1].length);
  for (let s = n - 1; s > 0; s--) {
    const p = s > 1 ? size[s - 2] : 1, b = size[s - 1], c = size[s], R = ahead[s - 1] = new Float64Array(p * b).fill(-Infinity);
    for (let q = 0; q < p; q++) for (let i = 0; i < b; i++) for (let j = 0; j < c; j++) {
      const v = ahead[s][i * c + j] + own[s][j] + move[s][i * c + j] + (line[s] ? line[s](q, i, j) : 0);
      if (v > R[q * b + i]) R[q * b + i] = v;
    }
  }
  const path = new Array(n);
  let at = best[n - 1].reduce((k, v, i) => (v > best[n - 1][k] ? i : k), 0);
  for (let s = n - 1; s >= 0; s--) {
    const c = size[s];
    path[s] = at % c;
    if (s) at = back[s][at] * size[s - 1] + ((at / c) | 0);
  }
  return S.map((x, s) => {
    const c = size[s], grips = GRIPS[x.keys.length], p = new Float64Array(c), fingers = [], sure = [];
    for (let i = 0; i < sum[s].length; i++) p[i % c] += Math.exp(sum[s][i] + rest[s][i] - total);
    x.on.forEach((on, i) => {
      if (!on) return;
      const f = grips[path[s]][i];
      fingers.push(f + 1);
      sure.push(grips.reduce((a, g, k) => a + (g[i] === f ? p[k] : 0), 0));
    });
    // Was die Hand griffe, die bis hierher so gespielt hat und nicht weiter liest
    const before = s ? path[s - 1] : 0, stay = s && x.gap < 2 ? offset(S[s - 1].keys, GRIPS[S[s - 1].keys.length][before]) : null;
    const effort = grips.map((g) => reach(x.keys, g, stay)), least = Math.min(...effort);
    const easy = effort[path[s]] < least + 0.2 ? path[s] : effort.indexOf(least);
    const whole = (j) => own[s][j] + (s ? move[s][before * c + j] : 0) + (line[s] ? line[s](path[s - 2], before, j) : 0) + ahead[s][before * c + j];
    return { fingers, sure, obvious: grips[easy].filter((_, i) => x.on[i]).map((f) => f + 1), surprise: effort[path[s]] - effort[easy], loss: whole(path[s]) - whole(easy) };
  });
}

/** Wo die Hand über den Tasten liegt (in weißen Tasten, von der Daumenseite aus), wenn sie diesen Anschlag so greift. */
export const handPlace = (stroke, fingers, left) => offset(stroke.notes.map((n) => (left ? 124 - n.midi : n.midi)), fingers.map((f) => f - 1));
