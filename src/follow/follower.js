/**
 * PSheetHero – ScoreFollower (Partiturverfolgung in Echtzeit).
 *
 * Online-Alignment der eingehenden NoteEvents gegen die aufgefaltete Spielreihenfolge
 * (`score.performance`). Verfahren: Viterbi-Strahlsuche über Positionen; jede Hypothese merkt sich,
 * welche Töne ihrer Anschlagsgruppe schon gehört wurden und wann die Gruppe begann. Lokale Übergänge
 * (bleiben, weiter, Gruppen überspringen, kurz zurück) plus seltene, teure Sprünge an beliebige
 * Stellen, die über einen Tonhöhenindex nur dort geprüft werden, wo der Ton überhaupt vorkommt.
 * Gemeldet wird nur, was durch passende Töne belegt ist: im Zweifel bleibt die Position stehen.
 */

/** Cost tables (natural-log likelihoods, 0 = perfectly expected). */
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
    back: -4.5,       // small step back (stutter), first group
    backStep: -0.7,   // … per additional group
    chordWin: 90,     // ms within which chord tones arrive without penalty
    twin: -4,         // same written event in another pass of a repeat (wrong volta/pass assumed)
    jump: -11,        // relocation while tracking
    jumpLost: -7,     // relocation after tracking was lost (last position still counts)
    jumpSearch: -5,   // relocation while searching (after reset, nothing confirmed yet)
    harmonics: false,
  },
  audio: {
    extra: -1.8, wrong: -2.8, near: -2.5, oct: -0.7, miss: -0.35, skip: -1.6, skipTone: -0.2,
    restrike: -1.2, back: -4.0, backStep: -0.7, chordWin: 200, twin: -4, jump: -11, jumpLost: -7, jumpSearch: -5,
    harmonics: true,
  },
};

const DEFAULTS = {
  maxSkip: 4,            // groups that may be skipped in one step: maxSkip - 1
  maxBack: 3,
  beam: 18,              // hypotheses worse than best - beam are dropped
  maxActive: 1200,
  relocateMargin: 2.5,   // lead a distant hypothesis needs over the current neighbourhood
  relocateMarginSearch: 1.5,
  relocateRun: 3,        // consecutive matched notes a distant hypothesis needs (tracking)
  relocateRunSearch: 2,
  lostMatchRate: 0.15,   // recent match rate below which tracking counts as lost (≈ 7 unmatched notes in a row)
  lostSilenceMs: 10000,  // silence after which the follower reports `lost`
  minTempoFactor: 0.25,  // tempo estimate is clamped to score tempo × [min, max]
  maxTempoFactor: 4,
  measureStartBonus: 1.5,
  sectionStartBonus: 1.0,
  nearBackBonus: 1.5,    // prior for going back a little (practising): bonus × exp(-beats / nearBackBeats)
  nearBackBeats: 32,
  confirmSkip: 3,        // local moves of this many groups or more (and steps back) need a second matching note
};

const NEG = -Infinity;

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
    this.bonus = new Float32Array(N);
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
      // relocation prior: people restart at measure and section beginnings
      if (i === 0 || perf[i].measureIndex !== perf[i - 1].measureIndex) {
        this.bonus[i] = this.opts.measureStartBonus;
        if (i === 0 || perf[i].measureIndex !== perf[i - 1].measureIndex + 1) this.bonus[i] += this.opts.sectionStartBonus;
      }
    }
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
    const mk = () => ({
      sc: new Float64Array(N).fill(NEG), mask: new Int32Array(N), onset: new Float64Array(N),
      run: new Uint16Array(N), lm: new Uint8Array(N),
    });
    this.cur = mk();
    this.nxt = mk();
    this.active = [];
    this.touched = [];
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

  _clear(perfIndex) {
    const N = this.N;
    const r = N ? Math.max(0, Math.min(N - 1, perfIndex | 0)) : 0;
    for (const i of this.active) this.cur.sc[i] = NEG;
    this.active = [];
    if (N) {
      this.cur.sc[r] = 0;
      this.cur.mask[r] = 0;
      this.cur.onset[r] = NaN;
      this.cur.run[r] = 0;
      this.cur.lm[r] = 0;
      this.active.push(r);
    }
    this.r = r;
    this.rOnset = NaN;       // time the reported group was first heard
    this.anchors = [];       // (beat, time) pairs for tempo estimation
    this.noteCount = 0;
    this.lastNoteTime = NaN;
    this.lastTime = Number.isFinite(this.lastTime) ? this.lastTime : 0;
    this.mismatchLost = false;
    this.silenceLost = false;
  }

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

  _relax(j, s, mask, onset, run, lm) {
    const n = this.nxt;
    if (s > n.sc[j]) {
      if (n.sc[j] === NEG) this.touched.push(j);
      n.sc[j] = s; n.mask[j] = mask; n.onset[j] = onset; n.run[j] = run; n.lm[j] = lm;
    }
  }

  /** Feed a NoteEvent; only type 'on' is used. */
  onNote(ev) {
    if (!ev || ev.type !== 'on' || !this.N) return;
    const p = ev.pitch | 0;
    const t = Number.isFinite(ev.time) ? ev.time : this.lastTime;
    const audio = ev.source === 'audio';
    const P = audio ? this.pa : this.pm;
    const c = Math.max(0.05, Math.min(1, ev.confidence === undefined ? 1 : ev.confidence));
    const w = audio ? 0.5 + 0.5 * c : 0.3 + 0.7 * c; // weight of this observation
    const { maxSkip, maxBack } = this.opts;
    const N = this.N;
    const cur = this.cur;
    const beat = this.beat;
    const beatPerMs = this.tempo / 60000;
    this.touched.length = 0;

    for (const i of this.active) {
      const s = cur.sc[i];
      const mask = cur.mask[i];
      const on = cur.onset[i];
      const fresh = on !== on;
      const el = fresh ? 0 : Math.max(0, t - on);
      const run = cur.run[i]; // exact matches since the last discontinuity

      // stay: another tone of the same group, or a note that belongs nowhere
      {
        const e = this._emit(p, i, mask, P);
        const kind = this._emKind;
        if (kind > 0) {
          let late = 0;
          if (!fresh && el > P.chordWin) late = -Math.min(1.5, 0.5 + (el - P.chordWin) / 400);
          this._relax(i, s + w * (e + late), mask | this._emBit, fresh ? t : on,
            kind === 2 ? Math.min(65535, run + 1) : run, kind === 2 || P.harmonics ? 1 : cur.lm[i]);
        } else if (kind < 0) {
          this._relax(i, s + w * e, mask, on, run, cur.lm[i]);
        } else {
          this._relax(i, s + w * P.extra, mask, on, run, 0);
        }
      }

      // forward: next group, optionally skipping groups that were not heard
      const n = this.pitches[i].length;
      let cum = fresh ? P.skip + P.skipTone * (n - 1) : P.miss * (n - popcount(mask));
      const elBeats = el * beatPerMs;
      for (let j = i + 1; j <= i + maxSkip && j < N; j++) {
        const e = this._emit(p, j, 0, P);
        const kind = this._emKind;
        let tm = 0;
        if (!fresh) {
          const x = Math.log((beat[j] - beat[i] + 0.02) / (elBeats + 0.02));
          tm = x > 0 ? -0.5 * Math.min(x * x, 2.5) : -0.5 * Math.min(x * x, 0.5);
        }
        this._relax(j, s + w * (cum + e + tm), this._emBit, t,
          j === i + 1 ? (kind === 2 ? Math.min(65535, run + 1) : kind === 1 ? run : 0) : (kind === 2 ? 1 : 0),
          kind === 2 || (kind === 1 && P.harmonics) ? 1 : 0); // octave slips confirm a place only for audio
        cum += P.skip + P.skipTone * (this.pitches[j].length - 1);
      }

      // backward: stutter, only onto a matching group
      for (let j = i - 1, k = 0; j >= i - maxBack && j >= 0; j--, k++) {
        const e = this._emit(p, j, 0, P);
        if (this._emKind <= 0) continue;
        this._relax(j, s + w * (P.back + P.backStep * k + e), this._emBit, t, this._emKind === 2 ? 1 : 0, 1);
      }
    }

    // repeats: the same written place in another pass is a cheap alternative (wrong pass assumed)
    {
      const nx = this.nxt;
      const n0 = this.touched.length;
      for (let x = 0; x < n0; x++) {
        const j = this.touched[x];
        const tw = this.twins[j];
        if (!tw) continue;
        const s = nx.sc[j] + P.twin;
        for (let y = 0; y < tw.length; y++) this._relax(tw[y], s, nx.mask[j], nx.onset[j], nx.run[j], nx.lm[j]);
      }
    }

    // relocation: sparse global search through the pitch index (best score is 0 after normalisation)
    {
      const base = this.anchored ? P.jump : this.everAnchored ? P.jumpLost : P.jumpSearch;
      const r = this.r;
      const br = beat[r];
      const lo = r - maxBack;
      const hi = r + maxSkip;
      const o = this.opts;
      const tryPitch = (q, cost, kind) => {
        const list = this.byPitch.get(q);
        if (!list) return;
        for (let x = 0; x < list.length; x++) {
          const j = list[x];
          if (j >= lo && j <= hi) continue;
          let s = base + cost + this.bonus[j];
          if (j < r) s += o.nearBackBonus * Math.exp(-(br - beat[j]) / o.nearBackBeats);
          this._relax(j, s, 1 << this.pitches[j].indexOf(q), t, kind === 2 ? 1 : 0, 1);
        }
      };
      tryPitch(p, 0, 2);
      if (audio) { tryPitch(p - 12, P.oct, 1); tryPitch(p + 12, P.oct, 1); }
    }

    // normalise, prune, swap buffers
    const nxt = this.nxt;
    let best = -1;
    let bestS = NEG;
    for (const j of this.touched) if (nxt.sc[j] > bestS) { bestS = nxt.sc[j]; best = j; }
    for (const i of this.active) cur.sc[i] = NEG;
    let cut = bestS - this.opts.beam;
    let ties = Infinity; // how many hypotheses exactly at the cut may stay
    if (this.touched.length > this.opts.maxActive) {
      const arr = this.touched.map((j) => nxt.sc[j]).sort((a, b) => b - a);
      const c = arr[this.opts.maxActive - 1];
      if (c > cut) {
        cut = c;
        let above = 0;
        while (arr[above] > c) above++;
        ties = this.opts.maxActive - above;
      }
    }
    const act = [];
    const keepLo = this.r - maxBack;
    const keepHi = this.r + maxSkip;
    for (const j of this.touched) {
      const v = nxt.sc[j];
      if (v > cut || (j >= keepLo && j <= keepHi && v >= bestS - this.opts.beam) || (v === cut && ties-- > 0)) {
        nxt.sc[j] = v - bestS;
        act.push(j);
      } else nxt.sc[j] = NEG;
    }
    this.active = act;
    this.cur = nxt;
    this.nxt = cur;

    this.noteCount++;
    this.lastNoteTime = t;
    this.silenceLost = false;
    this._decide(best, t, audio);
    this._publish(t);
  }

  /** Choose the reported position from the hypotheses (conservative), update confidence and tempo. */
  _decide(best, t, audio) {
    const h = this.cur;
    const o = this.opts;
    const N = this.N;
    const r = this.r;
    const lo = Math.max(0, r - o.maxBack - 1);
    const hi = Math.min(N - 1, r + o.maxSkip + 2);
    let local = -1;
    let localS = NEG;
    for (let j = lo; j <= hi; j++) if (h.sc[j] > localS) { localS = h.sc[j]; local = j; }

    let target = -1;
    let relocated = false;
    if (best >= lo && best <= hi) {
      target = best;
    } else {
      // among (nearly) equally good distant candidates take the one closest to the current place
      let cand = best;
      let dist = Math.abs(this.beat[best] - this.beat[r]);
      for (const j of this.active) {
        if (h.sc[j] < -0.5 || (j >= lo && j <= hi)) continue;
        const d = Math.abs(this.beat[j] - this.beat[r]);
        if (d < dist) { dist = d; cand = j; }
      }
      const searching = !this.everAnchored; // after a reset nothing speaks for the current place
      const margin = searching ? o.relocateMarginSearch : o.relocateMargin;
      const need = searching ? o.relocateRunSearch : o.relocateRun;
      if (h.sc[cand] - localS >= margin && h.run[cand] >= need) { target = cand; relocated = true; }
      else target = local;
    }

    this.ema += 0.25 * ((best >= 0 && h.lm[best] ? 1 : 0) - this.ema);

    if (target >= 0 && !relocated && (target < r || target - r >= o.confirmSkip) && h.run[target] < 2) target = -1;
    if (target >= 0 && h.lm[target] && (relocated || h.sc[target] > NEG)) {
      const on = h.onset[target];
      if (target !== r || this.rOnset !== this.rOnset) {
        if (relocated || target < r) this.anchors = [];
        this._tempoAnchor(this.beat[target], on);
        this.r = target;
        this.rOnset = on;
      }
    }

    // confidence: posterior-like mass around the reported position × recent match rate
    let total = 0;
    let near = 0;
    const r2 = this.r;
    const nlo = r2 - o.maxBack;
    const nhi = r2 + o.maxSkip;
    for (const j of this.active) {
      const m = Math.exp(h.sc[j]);
      total += m;
      if (j >= nlo && j <= nhi) near += m;
    }
    const mass = total > 0 ? near / total : 0;
    this.conf = Math.max(0, Math.min(1, mass * Math.min(1, this.ema / 0.75)));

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
   * lets confidence fade during unexpected silence and reports `lost` after a long one.
   */
  tick(timeMs) {
    if (!Number.isFinite(timeMs)) return;
    if (this.noteCount > 0 && timeMs - this.lastNoteTime > this.opts.lostSilenceMs) this.silenceLost = true;
    this._publish(timeMs);
  }

  _publish(timeMs) {
    this.lastTime = timeMs;
    const N = this.N;
    const perf = this.score.performance || [];
    const r = this.r;
    let perfBeat = N ? this.beat[r] : 0;
    let conf = this.conf;
    const lost = this.mismatchLost || this.silenceLost;
    if (N && this.rOnset === this.rOnset) {
      const next = r + 1 < N ? this.beat[r + 1] : Math.max(this.totalBeats, this.beat[r]);
      const el = Math.max(0, timeMs - this.rOnset);
      if (!lost) perfBeat = Math.min(next, perfBeat + el * this.tempo / 60000);
      // silence clearly beyond the next expected onset: the player has stopped
      const expectedMs = (next - this.beat[r]) * 60000 / this.tempo;
      const excess = timeMs - this.lastNoteTime - Math.max(expectedMs * 1.5, expectedMs + 1500);
      if (excess > 0) conf *= Math.exp(-excess / 6000);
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
      timeMs,
    };
    this._state = st;
    if (prev && prev.perfIndex === st.perfIndex && prev.lost === st.lost
      && Math.abs(prev.perfBeat - st.perfBeat) < 1e-6 && Math.abs(prev.confidence - st.confidence) < 1e-4
      && Math.abs(prev.tempoBpm - st.tempoBpm) < 1e-6) return;
    for (const fn of this._listeners) {
      try { fn(st); } catch (err) { if (typeof console !== 'undefined') console.error(err); }
    }
  }

  /** @returns {{perfIndex:number,eventId:number,measureIndex:number,perfBeat:number,confidence:number,tempoBpm:number,lost:boolean,timeMs:number}} */
  get state() { return this._state; }
}
