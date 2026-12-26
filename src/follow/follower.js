/**
 * Leggio – ScoreFollower (Partiturverfolgung in Echtzeit).
 *
 * Bayes-Filter: Über alle Stellen der aufgefalteten Spielreihenfolge (`score.performance`) liegt eine
 * Wahrscheinlichkeitsverteilung, die jeder gehörte Ton fortschreibt (Vorwärtsverfahren, Summe über alle Wege).
 * Je Stelle gibt es zwei Zustände: „spielt hier“ (`a`) und „spielt gerade Unfug, war zuletzt hier“ (`u`).
 * Übergänge: bleiben, weiter, Gruppen auslassen, stottern und ein Neuansatz. Wohin ein Neuansatz geht, sagt eine
 * Mischung: meist wenige Takte zurück und an einen Taktanfang, etwas seltener auf die sichtbare Seite, sehr selten
 * irgendwohin. Die gemeldete Stelle zieht erst um, wenn rund um das Ziel genug Wahrscheinlichkeit liegt und dort
 * bleibt; je weiter weg, desto mehr. Im Zweifel bleibt sie stehen.
 */

/**
 * Tones of grace notes and ornaments, per place in the performance: they may be heard there without anything moving on.
 * Grace notes belong to the place before their main note and to that note itself (played on the beat), a trill to every
 * place it sounds through; its neighbour below is there for the closing turn.
 * @returns {(Set<number>|null)[]}
 */
function smallTones(perf, events) {
  const out = new Array(perf.length).fill(null);
  const add = (i, tones) => { if (i >= 0) { out[i] ||= new Set(); for (const p of tones) out[i].add(p); } };
  perf.forEach((pe, i) => {
    const ev = events.get(pe.eventId);
    if (ev?.graces) for (const k of [i - 1, i]) add(k, ev.graces.flat());
    ev?.ornaments?.forEach((o, k) => {
      if (!o) return;
      const end = pe.perfBeat + (ev.lens?.[k] || 0) - 1e-6;
      for (let j = i; j < perf.length && (j === i || perf[j].perfBeat < end); j++) add(j, [ev.pitches[k], o.up, o.down]);
    });
  });
  return out;
}

/** Cost tables (natural-log likelihoods relative to an expected note). */
const PARAMS = {
  midi: {
    extra: -3.5,      // note that belongs nowhere, position unchanged
    wrong: -4.0,      // wrong note played instead of the next group (substitution)
    near: -3.0,       // substitution within two semitones (slipped finger)
    oct: -2.8,        // right pitch class, wrong octave
    miss: -1.2,       // per chord tone never heard when leaving a group
    skip: -2.5,       // whole group not heard
    skipTone: -0.4,   // … per additional tone of that group
    restrike: -3.5,   // pitch of the current group heard again
    small: -0.2,      // tone of a grace note, trill, turn … printed here
    back: -4.5,       // small step back (stutter), first group
    backStep: -0.7,   // … per additional group
    chordWin: 90,     // ms within which chord tones arrive without penalty
    twin: -7,         // same written event in another pass of a repeat (wrong volta/pass assumed)
    restart: -5,      // a restart happens before this note
    noiseIn: -6,      // nonsense begins
    noise: -2.8,      // each further nonsense note (this is what a chance match elsewhere has to beat)
    noiseOut: -1.5,   // back to playing at the old place
    harmonics: false,
  },
  audio: {
    extra: -2.8, wrong: -3.8, near: -3.2, oct: -0.7, miss: -0.35, skip: -1.6, skipTone: -0.2,
    restrike: -1.2, small: -0.2, back: -4.0, backStep: -0.7, chordWin: 200, twin: -7,
    restart: -5, noiseIn: -6, noise: -1.6, noiseOut: -1.5,
    harmonics: true,
  },
};

const DEFAULTS = {
  certainty: 0,          // added to the log odds a new place needs (−1.5 jumps lightly … +3 hardly ever)
  ask: false,            // places out of sight and more than `nearBars` away are suggested, not taken

  maxSkip: 3,            // groups that may be skipped in one step: maxSkip - 1
  maxBack: 3,
  prune: -14,            // places less likely than this (log, relative to the best) are dropped
  maxActive: 1200,
  // where a restart goes: mixture weights (log) and ranges
  backBars: 3,           // restarts fall off with exp(-bars / backBars) behind the current place
  fwdBars: 1.5,          // … and faster ahead of it
  fwdWeight: -1.5,
  viewWeight: -3,        // somewhere on the visible page
  handWeight: 1,         // … right after the player has turned the page by hand
  handNotes: 25,         // how many notes that hint lasts
  farWeight: -3.5,       // anywhere
  searchWeight: 0,       // … before the first place has been confirmed
  startWeight: -3.5,     // the beginning of the piece
  offBar: -1.5,          // restart in the middle of a measure
  lostBoost: 2,          // restarts are likelier once tracking is lost …
  searchBoost: 5,        // … and after a reset
  pauseBoost: 1,         // … and after a pause
  rangeBoost: 2,         // … and while one passage is practised
  // when the reported place moves: log odds of the new neighbourhood against the rest, for `hold` notes in a row
  oddsNear: 1, oddsView: 2, oddsFar: 3, oddsSearch: 0.5, runSearch: 3,
  holdNear: 1, holdView: 1, holdFar: 2,
  runNear: 2, runFar: 3, // consecutive matched notes there
  rivals: 1, rivalsSearch: 0.1, // how much further places that sound alike hold it back …
  rivalsDecay: 0.8,      // … per note once the old place is impossible and the new one has
  rivalsRun: 6,          // matched this many notes in a row
  nearBars: 4,
  cluster: 2,            // neighbourhood: ± measures that count as the same place
  lostMatchRate: 0.15,   // recent match rate below which tracking counts as lost (≈ 7 unmatched notes in a row)
  minTempoFactor: 0.25,  // tempo estimate is clamped to score tempo × [min, max]
  maxTempoFactor: 4,
  confPow: 6, confFull: 0.75, // page turns want certainty: (probability of the neighbourhood)^confPow × match rate
  smallShare: 0.75,      // share of the time to the next group during which a tone of an ornament does not lead there
  confirmSkip: 3,        // local moves of this many groups or more (and steps back) need a second matching note
};

/**
 * Wie leicht die gemeldete Stelle umzieht (Auswahl in der App, `setMode`).
 * hier: nur auf sichtbare Takte oder wenige Takte weiter; alles andere wird vorgeschlagen (`suggestion`).
 */
export const FOLLOW_MODES = {
  hier: { ask: true, certainty: 0 },
  ueben: { ask: false, certainty: 0 },
  frei: { ask: false, certainty: -1.5 },
};

function popcount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export class ScoreFollower {
  /**
   * @param {object} score Score model from parseMusicXML
   * @param {object} [opts] see DEFAULTS; `opts.midi` / `opts.audio` override cost tables
   */
  constructor(score, opts = {}) {
    this.score = score;
    this.opts = { ...DEFAULTS, ...opts };
    this.pm = { ...PARAMS.midi, ...(opts.midi || {}) };
    this.pa = { ...PARAMS.audio, ...(opts.audio || {}) };
    this._listeners = new Set();

    const perf = score.performance || [];
    const N = this.N = perf.length;
    const evById = new Map();
    for (const e of score.events || []) evById.set(e.id, e);
    this.beat = new Float64Array(N);
    this.pitches = new Array(N);
    this.bar = new Int32Array(N);        // performed measure
    this.barStart = new Uint8Array(N);
    this.meas = new Int32Array(N);       // written measure
    const byPitch = new Map();
    for (let i = 0; i < N; i++) {
      const ev = evById.get(perf[i].eventId);
      const ps = ev ? ev.pitches.slice(0, 30) : [];
      this.beat[i] = perf[i].perfBeat;
      this.pitches[i] = ps;
      for (const p of ps) {
        let a = byPitch.get(p);
        if (!a) byPitch.set(p, a = []);
        a.push(i);
      }
      this.meas[i] = perf[i].measureIndex;
      this.barStart[i] = i === 0 || perf[i].measureIndex !== perf[i - 1].measureIndex ? 1 : 0;
      this.bar[i] = i ? this.bar[i - 1] + this.barStart[i] : 0;
    }
    this.small = smallTones(perf, evById);
    this.bars = N ? this.bar[N - 1] + 1 : 1;
    this.view = null;        // visible written measures [from, to]
    this.handLeft = 0;
    this.range = null;       // written measures being practised [from, to]
    this.byPitch = byPitch;
    // twins: other performance indices of the same written event (other passes of a repeat)
    this.twins = new Array(N).fill(null);
    {
      const occ = new Map();
      for (let i = 0; i < N; i++) {
        let a = occ.get(perf[i].eventId);
        if (!a) occ.set(perf[i].eventId, a = []);
        a.push(i);
      }
      for (const a of occ.values()) {
        if (a.length < 2) continue;
        for (const i of a) this.twins[i] = a.filter((x) => x !== i);
      }
    }
    this.totalBeats = score.totalPerfBeats
      || (N ? this.beat[N - 1] + 1 : 0);

    // hypothesis storage, double buffered
    // a, u: probability; the other fields belong to the most likely way into `a` (top)
    const mk = () => ({
      a: new Float64Array(N), u: new Float64Array(N), top: new Float64Array(N),
      mask: new Int32Array(N), onset: new Float64Array(N), run: new Uint16Array(N), lm: new Uint8Array(N),
    });
    this.cur = mk();
    this.nxt = mk();
    this.active = [];
    this.touched = [];
    this.seen = new Uint8Array(N);
    this._emBit = 0;
    this._emKind = 0;
    this.reset(0);
  }

  /** Start over at a performance index (default: beginning). Position is unconfirmed until notes match. */
  reset(perfIndex = 0) {
    this._clear(perfIndex);
    this.anchored = false;
    this.everAnchored = false;
    this.ema = 0;
    this.conf = 0;
    this.tempo = this.score.tempoBpm > 0 ? this.score.tempoBpm : 100;
    this._publish(this.lastTime);
  }

  /** Manual correction by the user: trusted position, tempo estimate is kept. */
  jumpTo(perfIndex) {
    this._clear(perfIndex);
    this.anchored = true;
    this.everAnchored = true;
    this.ema = 0.75;
    this.conf = 0.8;
    this._publish(this.lastTime);
  }

  /** Leggio plays by itself: this group sounds now, there is nothing to guess. */
  playAt(perfIndex, timeMs) {
    if (!this.known || perfIndex !== this.r) {
      const { anchors } = this;
      this.jumpTo(perfIndex);
      this.anchors = anchors;
      this.known = true;
      this.conf = 1;
      this.rOnset = timeMs;
      this._tempoAnchor(this.beat[this.r], timeMs);
    }
    this.lastNoteTime = timeMs;
    this._publish(timeMs);
  }

  _clear(perfIndex) {
    const N = this.N;
    const r = N ? Math.max(0, Math.min(N - 1, perfIndex | 0)) : 0;
    for (const i of this.active) { this.cur.a[i] = 0; this.cur.u[i] = 0; this.cur.top[i] = 0; }
    this.active = [];
    if (N) {
      this.cur.a[r] = 1;
      this.cur.mask[r] = 0;
      this.cur.onset[r] = NaN;
      this.cur.run[r] = 0;
      this.cur.lm[r] = 0;
      this.active.push(r);
    }
    this.r = r;
    this.known = false;      // told by playAt, not heard
    this.rOnset = NaN;       // time the reported group was first heard
    this.anchors = [];       // (beat, time) pairs for tempo estimation
    this.noteCount = 0;
    this.logEv = 0;
    this.lastNoteTime = NaN;
    this.lastTime = Number.isFinite(this.lastTime) ? this.lastTime : 0;
    this.mismatchLost = false;
    this.cand = -1;          // place the report is about to move to
    this.candHold = 0;
    this.gone = 0;           // notes since the reported place became impossible
    this._ask = -1;          // place held back because of `ask`
    this._refused = -1;      // … and the one the player has said no to
  }

  /** @param {'hier'|'ueben'|'frei'} mode see FOLLOW_MODES */
  setMode(mode) { Object.assign(this.opts, FOLLOW_MODES[mode] || FOLLOW_MODES.ueben); this._ask = -1; }

  /**
   * Practise only these written measures (inclusive): nothing outside is ever reported. null = whole piece.
   * If the current place lies outside, it moves to the first note of the range.
   */
  setRange(from, to) {
    const ok = Number.isFinite(from) && Number.isFinite(to) && from <= to;
    this.range = ok && this.meas.some((m) => m >= from && m <= to) ? [from, to] : null;
    if (this.range && !this._inRange(this.r)) this.jumpTo(this.meas.findIndex((m) => m >= from && m <= to));
    else if (this.range) { // drop what lies outside
      for (const i of this.active) if (!this._inRange(i)) { this.cur.a[i] = 0; this.cur.u[i] = 0; }
      this.active = this.active.filter((i) => this._inRange(i));
      let total = 0;
      for (const i of this.active) total += this.cur.a[i] + this.cur.u[i];
      if (total > 0) for (const i of this.active) { this.cur.a[i] /= total; this.cur.u[i] /= total; }
      else this._clear(this.r);
    }
    this._ask = this._refused = this.cand = -1;
    this.candHold = 0;
  }

  _inRange(j) { const g = this.range; return !g || (this.meas[j] >= g[0] && this.meas[j] <= g[1]); }

  /** Where the player probably is, if that is too far away to go there unasked: performance index or -1. */
  get suggestion() { return this._ask; }

  /** The player says no to the current suggestion; the same place is not suggested again soon. */
  refuseSuggestion(perfIndex = this._ask) { this._refused = perfIndex; this._ask = -1; }

  /** Probability per written measure (for display); sums to about 1. */
  distribution() {
    const out = new Float64Array(this.score.measures?.length || 0);
    for (const i of this.active) out[this.meas[i]] += this.cur.a[i] + this.cur.u[i];
    return out;
  }

  /** Visible written measures (inclusive); byHand = the player has just turned the page. Only a hint. */
  setView(from, to, byHand = false) {
    this.view = Number.isFinite(from) && Number.isFinite(to) ? [from, to] : null;
    this.handLeft = byHand && this.view ? this.opts.handNotes : 0;
  }

  _inView(j) { const v = this.view; return !!v && this.meas[j] >= v[0] && this.meas[j] <= v[1]; }

  /** Subscribe to state changes. Returns an unsubscribe function. */
  onPosition(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  /** Pitches of the current and next `lookahead` groups (hint for AudioNoteDetector.setExpected). */
  expectedPitches(lookahead = 2) {
    const out = new Set();
    for (let i = this.r; i <= this.r + lookahead && i < this.N; i++) for (const p of this.pitches[i]) out.add(p);
    return [...out];
  }

  // --- observation model ---------------------------------------------------------------------

  /** Cost of hearing pitch p for group j given already matched tones; sets _emBit/_emKind. */
  _emit(p, j, mask, P) {
    const ps = this.pitches[j];
    let octBit = 0;
    let near = false;
    for (let k = 0; k < ps.length; k++) {
      const d = p - ps[k];
      if (d === 0) {
        if (mask & (1 << k)) { this._emBit = 0; this._emKind = -1; return P.restrike; }
        this._emBit = 1 << k; this._emKind = 2; return 0;
      }
      if (!(mask & (1 << k))) {
        if (d % 12 === 0 || (P.harmonics && (d === 19 || d === 28))) { if (!octBit) octBit = 1 << k; }
        else if (d >= -2 && d <= 2) near = true;
      }
    }
    if (octBit) { this._emBit = octBit; this._emKind = 1; return P.oct; }
    this._emBit = 0; this._emKind = 0;
    return near ? P.near : P.wrong;
  }

  _touch(j) { if (!this.seen[j]) { this.seen[j] = 1; this.touched.push(j); } }

  /** Add probability m to "plays at j"; the likeliest contribution decides what is remembered there. */
  _add(j, m, mask, onset, run, lm) {
    if (!(m > 1e-30) || (this.range && !this._inRange(j))) return;
    const n = this.nxt;
    this._touch(j);
    n.a[j] += m;
    if (m > n.top[j]) { n.top[j] = m; n.mask[j] = mask; n.onset[j] = onset; n.run[j] = run; n.lm[j] = lm; }
  }

  /** Probability that a restart from the current place goes to j. */
  _restartPrior(j) {
    const o = this.opts;
    if (this.range) { // practising a passage: over and over from its beginning, or from any bar in it
      const q = (this.meas[j] === this.range[0] ? 0.5 : 0) + 0.5 / (this.range[1] - this.range[0] + 1);
      return this.barStart[j] ? q : q * Math.exp(o.offBar);
    }
    const d = this.bar[this.r] - this.bar[j];
    let q = d >= 0 ? Math.exp(-d / o.backBars) / o.backBars : Math.exp(o.fwdWeight + d / o.fwdBars) / o.fwdBars;
    const view = this._inView(j);
    if (view) q += Math.exp(this.handLeft > 0 ? o.handWeight : o.viewWeight) / (this.view[1] - this.view[0] + 1);
    if (this.bar[j] === 0) q += Math.exp(o.startWeight);
    q += Math.exp(this.everAnchored ? o.farWeight : o.searchWeight) / this.bars; // after a reset any place will do
    return this.barStart[j] ? q : q * Math.exp(o.offBar);
  }

  /** Log probability that a whole group is not heard. */
  _skipCost(i, P) { return P.skip + P.skipTone * (this.pitches[i].length - 1); }

  /** Feed a NoteEvent; only type 'on' is used. */
  onNote(ev) {
    if (!ev || ev.type !== 'on' || !this.N) return;
    this.known = false;
    const p = ev.pitch | 0;
    const t = Number.isFinite(ev.time) ? ev.time : this.lastTime;
    const audio = ev.source === 'audio';
    const P = audio ? this.pa : this.pm;
    const c = Math.max(0.05, Math.min(1, ev.confidence === undefined ? 1 : ev.confidence));
    const w = audio ? 0.5 + 0.5 * c : 0.3 + 0.7 * c; // weight of this observation
    const o = this.opts;
    const { maxSkip, maxBack } = o;
    const N = this.N;
    const cur = this.cur;
    const nxt = this.nxt;
    const beat = this.beat;
    const beatPerMs = this.tempo / 60000;
    const exp = Math.exp;
    this.touched.length = 0;
    const noiseIn = exp(P.noiseIn + w * P.noise);
    const noiseStay = exp(w * P.noise);
    const noiseOut = exp(P.noiseOut);

    for (const i of this.active) {
      const s = cur.a[i];
      const u = cur.u[i];
      const mask = cur.mask[i];
      const on = cur.onset[i];
      const fresh = on !== on;
      const el = fresh ? 0 : Math.max(0, t - on);
      const run = cur.run[i]; // exact matches since the last discontinuity

      // nonsense: the place is kept
      {
        const m = s * noiseIn + u * noiseStay;
        if (m > 1e-30) {
          this._touch(i);
          nxt.u[i] += m; // what is remembered at i (mask, onset, …) belongs to `a` alone
        }
        // … and playing goes on nearby
        if (u > 1e-12) {
          for (let j = Math.max(0, i - 2); j <= i + 2 && j < N; j++) {
            const e = this._emit(p, j, 0, P);
            if (this._emKind > 0) this._add(j, u * noiseOut * exp(w * e - 0.5 * Math.abs(j - i)), this._emBit, t, this._emKind === 2 ? 1 : 0, this._emKind === 2 || P.harmonics ? 1 : 0);
          }
        }
      }
      if (s < 1e-12) continue;

      // stay: another tone of the same group, or a note that belongs nowhere
      {
        const e = this._emit(p, i, mask, P);
        const kind = this._emKind;
        if (kind !== 2 && this.small[i]?.has(p)) this._add(i, s * exp(w * P.small), mask, on, run, 1);
        else if (kind > 0) {
          let late = 0;
          if (!fresh && el > P.chordWin) late = -Math.min(1.5, 0.5 + (el - P.chordWin) / 400);
          this._add(i, s * exp(w * (e + late)), mask | this._emBit, fresh ? t : on,
            kind === 2 ? Math.min(65535, run + 1) : run, kind === 2 || P.harmonics ? 1 : cur.lm[i]);
        } else if (kind < 0) this._add(i, s * exp(w * e), mask, on, run, cur.lm[i]);
        else this._add(i, s * exp(w * P.extra), mask, on, run, 0);
      }

      // forward: next group, optionally skipping groups that were not heard
      let cum = fresh ? this._skipCost(i, P) : P.miss * (this.pitches[i].length - popcount(mask));
      const elBeats = el * beatPerMs;
      for (let j = i + 1; j <= i + maxSkip && j < N; j++) {
        const e = this._emit(p, j, 0, P);
        const kind = this._emKind;
        const bit = this._emBit;
        let tm = 0;
        if (!fresh) {
          const x = Math.log((beat[j] - beat[i] + 0.02) / (elBeats + 0.02));
          tm = x > 0 ? -0.5 * Math.min(x * x, 2.5) : -0.5 * Math.min(x * x, 0.5);
        }
        this._add(j, s * exp(w * (cum + e + tm)), bit, t,
          j === i + 1 ? (kind === 2 ? Math.min(65535, run + 1) : kind === 1 ? run : 0) : (kind === 2 ? 1 : 0),
          kind === 2 || (kind === 1 && P.harmonics) ? 1 : 0); // octave slips confirm a place only for audio
        cum += this._skipCost(j, P);
      }

      // backward: stutter, only onto a matching group
      for (let j = i - 1, k = 0; j >= i - maxBack && j >= 0; j--, k++) {
        const e = this._emit(p, j, 0, P);
        if (this._emKind <= 0) continue;
        this._add(j, s * exp(w * (P.back + P.backStep * k + e)), this._emBit, t, this._emKind === 2 ? 1 : 0, 1);
      }
    }

    // repeats: the same written place in another pass is a cheap alternative (wrong pass assumed)
    {
      const n0 = this.touched.length;
      const f = exp(P.twin);
      const add = [];
      for (let x = 0; x < n0; x++) {
        const j = this.touched[x];
        const tw = this.twins[j];
        if (tw && nxt.a[j] > 1e-12) add.push(j, nxt.a[j] * f);
      }
      for (let x = 0; x < add.length; x += 2) {
        const j = add[x];
        const tw = this.twins[j];
        for (let y = 0; y < tw.length; y++) this._add(tw[y], add[x + 1], nxt.mask[j], nxt.onset[j], nxt.run[j], nxt.lm[j]);
      }
    }

    // restart: somewhere the note occurs, mostly a little before the current place (mass is 1 after normalisation)
    {
      let h = P.restart;
      if (!this.everAnchored) h += o.searchBoost; else if (!this.anchored) h += o.lostBoost;
      if (t - this.lastNoteTime > 1000 + 60000 / this.tempo) h += o.pauseBoost;
      if (this.range) h += o.rangeBoost;
      const base = exp(Math.min(-0.5, h));
      const lo = this.r - maxBack;
      const hi = this.r + maxSkip;
      const tryPitch = (q, f, kind) => {
        const list = this.byPitch.get(q);
        if (!list) return;
        for (let x = 0; x < list.length; x++) {
          const j = list[x];
          if (j >= lo && j <= hi) continue;
          this._add(j, base * f * this._restartPrior(j), 1 << this.pitches[j].indexOf(q), t, kind === 2 ? 1 : 0, 1);
        }
      };
      tryPitch(p, 1, 2);
      if (audio) { const f = exp(P.oct); tryPitch(p - 12, f, 1); tryPitch(p + 12, f, 1); }
      if (this.handLeft > 0) this.handLeft--;
    }

    // prune, normalise what is kept, swap buffers
    let best = -1;
    let bestM = 0;
    for (const j of this.touched) {
      const m = nxt.a[j] + nxt.u[j];
      if (m > bestM) { bestM = m; best = j; }
    }
    for (const i of this.active) { cur.a[i] = 0; cur.u[i] = 0; cur.top[i] = 0; }
    let cut = bestM * exp(o.prune);
    let ties = Infinity; // how many places exactly at the cut may stay
    if (this.touched.length > o.maxActive) {
      const arr = this.touched.map((j) => nxt.a[j] + nxt.u[j]).sort((x, y) => y - x);
      const last = arr[o.maxActive - 1];
      if (last > cut) { cut = last; ties = o.maxActive - arr.indexOf(last); }
    }
    const act = [];
    let total = 0;
    for (const j of this.touched) {
      this.seen[j] = 0;
      nxt.top[j] = 0;
      const m = nxt.a[j] + nxt.u[j];
      if (m > cut || (m === cut && ties-- > 0)) { total += m; act.push(j); }
      else { nxt.a[j] = 0; nxt.u[j] = 0; }
    }
    for (const j of act) { nxt.a[j] /= total; nxt.u[j] /= total; }
    this.logEv = Math.log(total); // how well this note fits what was expected, see hands.js
    this.active = act;
    this.cur = nxt;
    this.nxt = cur;

    this.noteCount++;
    this.lastNoteTime = t;
    this._decide(best, t, p);
    this._publish(t);
  }

  /** Probability that the player is within ±`cluster` measures of j (any pass of a repeat). */
  _mass(j) {
    const k = this.opts.cluster;
    const b = this.bar[j];
    const m = this.meas[j];
    const h = this.cur;
    let s = 0;
    for (const i of this.active) {
      if (Math.abs(this.bar[i] - b) <= k || Math.abs(this.meas[i] - m) <= k) s += h.a[i] + h.u[i];
    }
    return s;
  }

  /** [mass around far, mass around r] when both are the same written place in different passes: each pass on its own. */
  _passMasses(far, r) {
    const k = this.opts.cluster;
    const h = this.cur;
    let m = 0;
    let stay = 0;
    for (const i of this.active) {
      const df = Math.abs(this.bar[i] - this.bar[far]);
      const dr = Math.abs(this.bar[i] - this.bar[r]);
      if (dr <= k && dr <= df) stay += h.a[i] + h.u[i];
      else if (df <= k) m += h.a[i] + h.u[i];
    }
    return [m, stay];
  }

  /** Choose the reported position from the distribution (conservative), update confidence and tempo. */
  _decide(best, t, pitch) {
    const h = this.cur;
    const o = this.opts;
    const N = this.N;
    const r = this.r;
    const lo = Math.max(0, r - o.maxBack - 1);
    const hi = Math.min(N - 1, r + o.maxSkip + 2);
    let local = -1;
    let localM = 0;
    for (let j = lo; j <= hi; j++) if (h.a[j] > localM) { localM = h.a[j]; local = j; }

    // likeliest place outside the current neighbourhood
    let far = -1;
    let farM = 0;
    for (const j of this.active) if ((j < lo || j > hi) && h.a[j] > farM) { farM = h.a[j]; far = j; }
    let target = local;
    let relocated = false;
    let ask = -1;
    if (far >= 0 && farM > localM) {
      // equally likely passages: the one closest to the current place
      let dist = Math.abs(this.beat[far] - this.beat[r]);
      for (const j of this.active) {
        if (h.a[j] < farM * 0.6 || (j >= lo && j <= hi)) continue;
        const d = Math.abs(this.beat[j] - this.beat[r]);
        if (d < dist) { dist = d; far = j; }
      }
      const otherPass = Math.abs(this.meas[far] - this.meas[r]) <= o.cluster && Math.abs(this.bar[far] - this.bar[r]) > o.cluster;
      const [m, atR] = otherPass ? this._passMasses(far, r) : [this._mass(far), this._mass(r)];
      // what speaks against it: still being at the old place, and (less) further places that sound alike
      const stay = Math.min(1 - m, atR);
      this.gone = stay < 0.05 && h.run[far] >= o.rivalsRun ? this.gone + 1 : 0;
      const rivals = this.everAnchored ? o.rivals * o.rivalsDecay ** this.gone : o.rivalsSearch;
      const odds = Math.log((m + 1e-9) / (stay + rivals * Math.max(0, 1 - m - stay) + 1e-9));
      const bars = Math.abs(this.bar[far] - this.bar[r]);
      const near = !!this.range || bars <= o.nearBars && (!this.view || this._inView(far) || !this._inView(r));
      const view = near || this._inView(far);
      const search = !this.everAnchored; // after a reset nothing speaks for the current place
      const need = (search ? o.oddsSearch : near ? o.oddsNear : view ? o.oddsView : o.oddsFar) + o.certainty;
      const hold = search ? 1 : near ? o.holdNear : view ? o.holdView : o.holdFar;
      if (odds >= need && h.run[far] >= (search ? o.runSearch : near ? o.runNear : o.runFar)) {
        this.candHold = this.cand >= 0 && Math.abs(this.bar[this.cand] - this.bar[far]) <= 2 ? this.candHold + 1 : 1;
        this.cand = far;
        if (this.candHold >= hold) {
          if (o.ask && this.view && !this.range && !view && bars > o.nearBars) ask = far;
          else { target = far; relocated = true; }
        }
      } else { this.cand = -1; this.candHold = 0; }
    } else { this.cand = -1; this.candHold = 0; this.gone = 0; }
    if (this._refused >= 0 && (ask < 0 ? localM > farM : Math.abs(this.bar[ask] - this.bar[this._refused]) > 2 * o.nearBars)) this._refused = -1;
    this._ask = this._refused >= 0 ? -1 : ask;

    this.ema += 0.25 * ((best >= 0 && h.a[best] >= h.u[best] && h.lm[best] ? 1 : 0) - this.ema);

    if (target >= 0 && !relocated && (target < r || target - r >= o.confirmSkip) && h.run[target] < 2) target = -1;
    // a tone of the ornament printed here that also comes next: too early for that, so it is still the ornament
    if (target > r && !relocated && this.small[r]?.has(pitch)
      && t - this.rOnset < o.smallShare * (this.beat[target] - this.beat[r]) * 60000 / this.tempo) target = -1;
    // the place stays while nonsense or somewhere else is likelier
    if (target >= 0 && h.a[target] >= h.u[target] && h.lm[target]) {
      const on = h.onset[target];
      if (target !== r || this.rOnset !== this.rOnset) {
        if (relocated || target < r) this.anchors = [];
        this._tempoAnchor(this.beat[target], on);
        if (relocated) { this.cand = -1; this.candHold = 0; }
        this.r = target;
        this.rOnset = on;
      }
    }

    // confidence: probability of the reported neighbourhood × recent match rate
    let near = 0;
    const r2 = this.r;
    const blo = this.bar[Math.max(0, r2 - o.maxBack)];
    const bhi = this.bar[Math.min(N - 1, r2 + o.maxSkip)];
    for (const j of this.active) {
      let inside = this.bar[j] >= blo && this.bar[j] <= bhi;
      const tw = this.twins[j]; // the same written place in another pass is no doubt about the page
      if (!inside && tw) for (const x of tw) if (this.bar[x] >= blo && this.bar[x] <= bhi) inside = true;
      if (inside) near += h.a[j] + h.u[j];
    }
    this.conf = Math.max(0, Math.min(1, near ** o.confPow * Math.min(1, this.ema / o.confFull)));

    if (this.ema >= 0.55) { this.anchored = true; this.everAnchored = true; this.mismatchLost = false; }
    else if (this.ema < o.lostMatchRate && this.anchored && this.noteCount >= 8) { this.mismatchLost = true; this.anchored = false; }
  }

  /** Robust tempo: median slope (Theil–Sen) over the last matched group onsets. */
  _tempoAnchor(b, t) {
    if (t !== t) return;
    const a = this.anchors;
    const last = a[a.length - 1];
    if (last) {
      if (b <= last.b || t <= last.t) { if (b < last.b) this.anchors = [{ b, t }]; return; }
      const expected = (b - last.b) * 60000 / this.tempo;
      if (t - last.t > 3.5 * expected && t - last.t > 1500) { this.anchors = [{ b, t }]; return; } // pause
    }
    a.push({ b, t });
    if (a.length > 10) a.shift();
    if (a.length < 2) return;
    const slopes = [];
    for (let i = 0; i < a.length; i++) {
      for (let j = i + 1; j < a.length; j++) {
        const db = a[j].b - a[i].b;
        if (db >= 0.4) slopes.push((a[j].t - a[i].t) / db);
      }
    }
    if (!slopes.length) return;
    slopes.sort((x, y) => x - y);
    const med = slopes[slopes.length >> 1];
    if (!(med > 0)) return;
    const base = this.score.tempoBpm > 0 ? this.score.tempoBpm : 100;
    const bpm = Math.max(base * this.opts.minTempoFactor, Math.min(base * this.opts.maxTempoFactor, 60000 / med));
    const alpha = slopes.length >= 6 ? 0.5 : slopes.length >= 3 ? 0.35 : 0.2;
    this.tempo += alpha * (bpm - this.tempo);
  }

  /**
   * Advance the clock: predicts perfBeat between notes (never past the next expected group),
   * lets confidence fade during unexpected silence and reports `waiting`. However long the silence, the place is kept.
   */
  tick(timeMs) {
    if (!Number.isFinite(timeMs)) return;
    this._publish(timeMs);
  }

  _publish(timeMs) {
    this.lastTime = timeMs;
    const N = this.N;
    const perf = this.score.performance || [];
    const r = this.r;
    let perfBeat = N ? this.beat[r] : 0;
    let conf = this.conf;
    const lost = this.mismatchLost;
    let waiting = false;
    if (N && this.rOnset === this.rOnset) {
      const next = r + 1 < N ? this.beat[r + 1] : Math.max(this.totalBeats, this.beat[r]);
      const el = Math.max(0, timeMs - this.rOnset);
      if (!lost) perfBeat = Math.min(next, perfBeat + el * this.tempo / 60000);
      // silence clearly beyond the next expected onset: the player has stopped
      const expectedMs = (next - this.beat[r]) * 60000 / this.tempo;
      const excess = timeMs - this.lastNoteTime - Math.max(expectedMs * 1.5, expectedMs + 1500);
      if (excess > 0 && !this.known) { waiting = !lost; conf *= Math.exp(-excess / 6000); }
    }
    const prev = this._state;
    const st = {
      perfIndex: r,
      eventId: N ? perf[r].eventId : -1,
      measureIndex: N ? perf[r].measureIndex : 0,
      perfBeat,
      confidence: conf,
      tempoBpm: this.tempo,
      lost,
      waiting,
      suggestion: this._ask,
      timeMs,
    };
    this._state = st;
    if (prev && prev.perfIndex === st.perfIndex && prev.lost === st.lost && prev.waiting === st.waiting && prev.suggestion === st.suggestion
      && Math.abs(prev.perfBeat - st.perfBeat) < 1e-6 && Math.abs(prev.confidence - st.confidence) < 1e-4
      && Math.abs(prev.tempoBpm - st.tempoBpm) < 1e-6) return;
    for (const fn of this._listeners) {
      try { fn(st); } catch (err) { if (typeof console !== 'undefined') console.error(err); }
    }
  }

  /** @returns {{perfIndex:number,eventId:number,measureIndex:number,perfBeat:number,confidence:number,tempoBpm:number,lost:boolean,waiting:boolean,suggestion:number,timeMs:number}} */
  get state() { return this._state; }
}
