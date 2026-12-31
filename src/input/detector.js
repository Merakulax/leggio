/**
 * @file detector.js – Polyphone Klavier-Onset- und Tonhöhenerkennung (AudioNoteDetector).
 *
 * Rein rechnend: keine Web-Audio-, DOM- oder Node-Abhängigkeiten. Läuft im Browser (Hauptthread,
 * Worker) und in Node (Tests). Bekommt Samples in beliebigen Blockgrößen und erzeugt NoteEvents
 * (`source: 'audio'`) gemäß docs/ARCHITECTURE.md.
 *
 * Verfahren (pro Hop von 512 Samples ≈ 10–12 ms):
 *  1. Kurzes Fenster (1024, Hann) → Halbtonbänder A0..Nyquist → Normierung je Band durch einen
 *     adaptiv nachgeführten Rauschboden (adaptive Weißung + automatische Pegelanpassung) →
 *     logarithmische Kompression → SuperFlux (positiver Zuwachs gegenüber dem Maximum der
 *     Nachbarbänder im Vorframe) → Summe = globale Onset-Funktion.
 *  2. Online-Peak-Picking mit adaptiver Schwelle (gleitender Mittelwert + δ), Mindestabstand.
 *  3. Pro Onset: langes Fenster (4096 @ 44,1/48 kHz) vor und nach dem Anschlag; die
 *     Differenzspektren (neu hinzugekommene Energie) werden spektral geweißt und per harmonischer
 *     Summation (Klapuri-Gewichte, Toleranz für Inharmonizität) iterativ ausgewertet: beste
 *     Tonhöhe wählen, ihre Teiltöne mit spektraler Glättung abziehen (Oktaven bleiben so
 *     erkennbar), wiederholen. Kandidaten auf Obertonpositionen bereits gefundener Töne
 *     (+12, +19, +24, +28 …) brauchen deutlich mehr Evidenz.
 *  4. `setExpected()` (informierte Transkription): erwartete Tonhöhen bekommen Salienz-Bonus und
 *     niedrigere Schwellen.
 *  5. Bass-Stufe: Enthält ein Anschlag Töne unter C3 (`bassSplit`), entscheidet ein doppelt
 *     langes Fenster (8192 ≈ 170–190 ms) über alle Töne dieses Anschlags (Teiltöne tiefer Töne
 *     liegen im 4096er-Fenster zu dicht). Reine Diskant-Anschläge werden nach ≈ 110 ms
 *     gemeldet, Anschläge mit Bass nach ≈ 200 ms. `time` ist immer der Anschlagszeitpunkt; daher
 *     können Events mit Bass nach Events eines späteren Diskant-Anschlags eintreffen.
 *  6. Geräuschfilter: spektrale Flachheit des Differenzspektrums (Klatschen, Klopfen, Husten).
 *  7. Leisefilter: Töne weit unter der zuletzt gespielten Lautstärke fallen weg. Im Ausklang und in
 *     Pausen findet die auf den Rauschboden normierte Onset-Funktion sonst Töne, die keiner spielt.
 *  8. Note-off, wenn die Teiltonenergie eines aktiven Tons um ~30 dB gefallen ist oder im
 *     Rauschen verschwindet.
 *
 * Rechenaufwand: zwei reelle FFTs (1024 + 4096) pro Hop plus zwei 8192er pro Bass-Anschlag,
 * ≈ 2–3 % eines Kerns (Node, gemessen).
 *
 * Zeitbasis: intern Samplezähler; `time` im Event = `clock(streamMs)` (Standard: streamMs +
 * timeOffsetMs). audio.js setzt `clock` so, dass `performance.now()`-Zeit herauskommt.
 */

const LOG10 = Math.log10;
const MAX_H = 36; // max. Teiltöne pro Kandidat

/** MIDI-Notennummer → Frequenz in Hz. */
export function midiToHz(p) {
  return 440 * Math.pow(2, (p - 69) / 12);
}

/**
 * Reelle FFT der Länge n (Zweierpotenz) über eine komplexe Radix-2-FFT der Länge n/2.
 * `magnitudes(x, out)` liefert |X[k]| für k = 0..n/2.
 */
export class RealFFT {
  constructor(n) {
    if (n < 4 || (n & (n - 1)) !== 0) throw new Error('FFT-Größe muss Zweierpotenz ≥ 4 sein');
    this.n = n;
    const m = n >> 1;
    this.m = m;
    this.re = new Float64Array(m);
    this.im = new Float64Array(m);
    this.rev = new Uint32Array(m);
    const bits = Math.log2(m) | 0;
    for (let i = 0; i < m; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cosM = new Float64Array(m >> 1 || 1);
    this.sinM = new Float64Array(m >> 1 || 1);
    for (let k = 0; k < (m >> 1); k++) {
      this.cosM[k] = Math.cos((2 * Math.PI * k) / m);
      this.sinM[k] = Math.sin((2 * Math.PI * k) / m);
    }
    this.cosN = new Float64Array(m + 1);
    this.sinN = new Float64Array(m + 1);
    for (let k = 0; k <= m; k++) {
      this.cosN[k] = Math.cos((2 * Math.PI * k) / n);
      this.sinN[k] = Math.sin((2 * Math.PI * k) / n);
    }
  }

  /** Komplexes Spektrum (Real-/Imaginärteil, je n/2+1 Werte). */
  transform(x, outRe, outIm) {
    const { m, re, im, rev, cosM, sinM, cosN, sinN } = this;
    for (let j = 0; j < m; j++) {
      const r = rev[j];
      re[r] = x[2 * j];
      im[r] = x[2 * j + 1];
    }
    for (let size = 2; size <= m; size <<= 1) {
      const half = size >> 1;
      const step = m / size;
      for (let i = 0; i < m; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = cosM[k];
          const wi = -sinM[k];
          const a = i + j;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    for (let k = 0; k <= m; k++) {
      const ka = k === m ? 0 : k;
      const kb = k === 0 ? 0 : m - k;
      const a = re[ka], b = im[ka], c = re[kb], d = im[kb];
      const er = (a + c) * 0.5, ei = (b - d) * 0.5;
      const or = (b + d) * 0.5, oi = -(a - c) * 0.5;
      const wr = cosN[k], wi = -sinN[k];
      outRe[k] = er + wr * or - wi * oi;
      outIm[k] = ei + wr * oi + wi * or;
    }
  }

  magnitudes(x, out) {
    const m = this.m;
    if (!this._or) { this._or = new Float64Array(m + 1); this._oi = new Float64Array(m + 1); }
    this.transform(x, this._or, this._oi);
    for (let k = 0; k <= m; k++) out[k] = Math.hypot(this._or[k], this._oi[k]);
    return out;
  }
}

function hann(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
  return w;
}

function nextPow2(x) {
  let p = 1;
  while (p < x) p <<= 1;
  return p;
}

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * @typedef {Object} DetectorOptions
 * @property {number} sampleRate
 * @property {(ev:Object)=>void} [onEvent]       NoteEvent-Callback
 * @property {(lvl:{rms:number,peak:number,rmsDb:number,noiseDb:number,gate:boolean})=>void} [onLevel]
 * @property {number} [minPitch=21]
 * @property {number} [maxPitch=108]
 * @property {number} [sensitivity=0.5]  0 = vorsichtig, 1 = empfindlich
 * @property {number} [maxPolyphony=8]   max. Töne pro Anschlag
 * @property {(streamMs:number)=>number} [clock]  Abbildung Stream-Zeit → Event-Zeit (ms)
 * @property {number} [timeOffsetMs=0]   nur ohne clock: addiert auf Stream-Zeit
 * @property {boolean} [emitNoteOff=true]
 * @property {number} [levelIntervalMs=50]
 * @property {(o:{time:number,strength:number,threshold:number,pitches:number[]})=>void} [onOnset]  Diagnose
 * @property {number} [bassSplit=48]    unterhalb dieser Tonhöhe entscheidet das lange Fenster
 * @property {boolean} [bassStage=true] Bass-Stufe (8192er Fenster) aktiv
 * @property {'split'|'augment'|'hold'} [longMode='split']
 */

export class AudioNoteDetector {
  /** @param {DetectorOptions} opts */
  constructor(opts = {}) {
    const sr = opts.sampleRate;
    if (!sr || sr < 8000) throw new Error('AudioNoteDetector: sampleRate fehlt/ungültig');
    this.sampleRate = sr;
    this.onEvent = opts.onEvent || null;
    this.onLevel = opts.onLevel || null;
    this.onOnset = opts.onOnset || null;
    this.minPitch = opts.minPitch ?? 21;
    this.maxPitch = opts.maxPitch ?? 108;
    this.maxPolyphony = opts.maxPolyphony ?? 8;
    this.emitNoteOff = opts.emitNoteOff ?? true;
    this.clock = opts.clock || null;
    this.timeOffsetMs = opts.timeOffsetMs ?? 0;
    this.bassSplit = opts.bassSplit ?? 48;
    this.bassStage = opts.bassStage ?? true;
    /** 'split': Diskant sofort, Bass aus langem Fenster; 'augment': zusätzlich vom langen Fenster
     * gefundene, noch nicht gemeldete Diskanttöne nachreichen; 'hold': alles aus langem Fenster */
    this.longMode = opts.longMode ?? 'split';

    // Fenster/Hop an Abtastrate anpassen (≈ 11 ms Hop, ≈ 23 ms kurz, ≈ 85–93 ms lang, Bass doppelt)
    this.hop = clamp(Math.pow(2, Math.round(Math.log2(sr * 0.0116))), 128, 1024);
    this.nS = this.hop * 2;
    this.nL = nextPow2(sr * 0.08);
    this.nXL = this.nL * 2;
    this.levelEveryHops = Math.max(1, Math.round(((opts.levelIntervalMs ?? 50) / 1000) * sr / this.hop));

    this.fftS = new RealFFT(this.nS);
    this.winS = hann(this.nS);
    this.frS = new Float64Array(this.nS);
    this.magS = new Float64Array(this.nS / 2 + 1);

    // Samplepuffer (absolute Sampleindizes & mask)
    this.ringSize = nextPow2(this.nXL * 3 + this.nL);
    this.ringMask = this.ringSize - 1;
    this.ring = new Float32Array(this.ringSize);
    this.total = 0;
    this.sinceHop = 0;
    this.frameIdx = 0;

    this._initShortBands();
    this.ctxL = this._makeCtx(this.nL);
    this.ctxXL = this._makeCtx(this.nXL);
    this.binsL = this.ctxL.bins;

    // Verlauf langer Spektren
    this.histLen = Math.ceil((this.nL * 2.5) / this.hop) + 4;
    this.histMag = [];
    this.histEnd = new Float64Array(this.histLen);
    for (let i = 0; i < this.histLen; i++) this.histMag.push(new Float32Array(this.binsL));
    this.histCount = 0;
    this.noiseL = this.ctxL.noise;
    this.noiseL.fill(1e-7);

    // Onset-Funktion
    this.odfLen = 64;
    this.odf = new Float64Array(this.odfLen);
    this.odfTime = new Float64Array(this.odfLen);
    this.lastOnsetFrame = -1e9;
    this.lastOnsetT = -1e12;
    this.recentPeak = 0; this.recentPeakFrame = 0;
    this.loudDb = -Infinity; this.loudT = 0; // zuletzt gespielte Lautstärke (Leisefilter)
    this.pending = [];
    this.bassPending = [];
    this.active = new Map();
    this.recent = new Map();

    this.expected = new Map();
    this.setSensitivity(opts.sensitivity ?? 0.5);

    this._lvSum = 0; this._lvPeak = 0; this._lvN = 0; this._lvHops = 0;
    this.noiseRms = 1e-4;
    this.warmupSamples = Math.round(sr * 0.25) + this.nL;

    /** Zähler für Diagnose */
    this.stats = { onsets: 0, notes: 0 };
  }

  // ---------------------------------------------------------------- Konfiguration

  /** Empfindlichkeit 0..1 (Standard 0,5). */
  setSensitivity(s) {
    s = clamp(Number(s) || 0, 0, 1);
    this.sensitivity = s;
    this.onsetDelta = lerp(3.5, 0.9, s);      // absolute Mindesthöhe der ODF-Spitze
    this.onsetMeanK = lerp(1.6, 1.15, s);     // Faktor auf gleitenden Mittelwert
    this.recentK = lerp(0.16, 0.06, s);       // Anteil der letzten starken Onset-Spitze
    this.relThresh = lerp(0.34, 0.12, s);     // Salienz relativ zum stärksten Ton
    this.snrMin = lerp(10, 2.5, s);           // Teiltonenergie / Rauschenergie
    this.noveltyMin = lerp(0.45, 0.2, s);     // neuer Anteil der Teiltonenergie
    this.noiseK = lerp(3.5, 2.0, s);          // Rauschabstand im Bandspektrum
    this.quietDrop = lerp(35, 55, s);         // dB unter der zuletzt gespielten Lautstärke: kein Ton mehr
    this.flatMax = lerp(0.2, 0.4, s);         // max. spektrale Flachheit eines Klavieranschlags
  }

  /**
   * Hinweis vom Follower: diese Tonhöhen werden demnächst erwartet.
   * @param {number[]|Array<{pitch:number,weight?:number}>} pitches
   */
  setExpected(pitches) {
    this.expected.clear();
    if (!pitches) return;
    for (const p of pitches) {
      if (typeof p === 'number') this.expected.set(p, 1);
      else if (p && typeof p.pitch === 'number') this.expected.set(p.pitch, clamp(p.weight ?? 1, 0, 1));
    }
  }

  /** Zustand zurücksetzen (z.B. nach Gerätewechsel). Rauschboden bleibt. */
  reset() {
    this.pending.length = 0;
    this.bassPending.length = 0;
    this.active.clear();
    this.recent.clear();
    this.loudDb = -Infinity;
    this.ctxL.lastPost = null;
    this.ctxXL.lastPost = null;
    this.odf.fill(0);
  }

  /** Offene Analysen abschließen und alle klingenden Töne beenden (sendet note-off). */
  flush() {
    for (const bp of this.bassPending) this._emitNotes(bp.P, bp.fallback);
    this.bassPending.length = 0;
    const t = this._timeOf(this.total);
    for (const [p] of this.active) this._emit('off', p, 0, t, 1);
    this.active.clear();
  }

  /** Geschätzte Verzögerung bis zur Meldung (ms): Diskant / Bass. */
  get latencyMs() {
    const sr = this.sampleRate;
    return {
      treble: Math.round(((this.nL + this.hop * 2) / sr) * 1000 + 4),
      bass: Math.round(((this.nXL + this.hop) / sr) * 1000 + 4),
    };
  }

  // ---------------------------------------------------------------- Initialisierung

  _initShortBands() {
    const df = this.sampleRate / this.nS;
    const nyq = this.sampleRate / 2;
    const bands = [];
    let last = '';
    for (let p = 21; ; p++) {
      const fl = midiToHz(p - 0.5), fh = midiToHz(p + 0.5);
      if (fl >= nyq * 0.95 || p > 135) break;
      let k0 = Math.ceil(fl / df), k1 = Math.floor(fh / df);
      if (k1 < k0) { k0 = k1 = Math.round(midiToHz(p) / df); }
      k0 = Math.max(1, k0); k1 = Math.min(this.nS / 2, k1);
      const key = k0 + ':' + k1;
      if (key === last) continue;
      last = key;
      bands.push([k0, k1]);
    }
    this.bandsS = bands;
    // Schwankung des Rauschens hängt von der Binzahl pro Band ab (χ²-Verteilung)
    this.bandK = Float64Array.from(bands, ([k0, k1]) => 1 + 1.6 / Math.sqrt(k1 - k0 + 1));
    const nb = bands.length;
    this.bandE = new Float64Array(nb);
    this.bandNoise = new Float64Array(nb).fill(1e-10);
    this.bandX = new Float64Array(nb);
    this.bandXprev = new Float64Array(nb);
  }

  /** Analysekontext für eine Fensterlänge n: FFT, Fenster, Harmonische Templates, Puffer. */
  _makeCtx(n) {
    const sr = this.sampleRate;
    const bins = n / 2 + 1;
    const df = sr / n;
    const fMax = Math.min(sr / 2 * 0.9, 8000);
    const templates = [];
    for (let p = this.minPitch; p <= this.maxPitch; p++) {
      const f0 = midiToHz(p);
      const B = 2.5e-4 * Math.pow(2, (p - 60) / 16); // geschätzte Inharmonizität
      const parts = [];
      const extra = []; // höhere Teiltöne: nur zum Abziehen, nicht für die Salienz
      for (let h = 1; h <= 120; h++) {
        const fc = h * f0 * Math.sqrt(1 + B * h * h);
        if (fc >= fMax) break;
        let tol = Math.min(0.03, 0.012 + 0.5 * B * h * h);
        // Fenster höchstens ~1/3 des Teiltonabstands breit (dichte Basskämme)
        const tooWide = fc * tol > 0.35 * f0 && h > 6;
        if (h > MAX_H || tooWide || parts.length < h - 1) {
          tol = Math.min(tol, (0.45 * f0) / fc);
          const k0 = Math.max(1, Math.round((fc * (1 - tol)) / df));
          const k1 = Math.min(bins - 1, Math.max(k0, Math.round((fc * (1 + tol)) / df)));
          extra.push({ h, k0, k1 });
          continue;
        }
        const kc = Math.round(fc / df);
        let k0 = Math.round((fc * (1 - tol)) / df);
        let k1 = Math.round((fc * (1 + tol)) / df);
        if (k1 - k0 < 2 && f0 > 3 * df) { k0 = Math.min(k0, kc - 1); k1 = Math.max(k1, kc + 1); }
        k0 = Math.max(1, Math.min(k0, kc));
        k1 = Math.min(bins - 1, Math.max(k1, kc));
        const g = (f0 + 27) / (h * f0 + 320); // Klapuri-Gewichtung
        parts.push({ h, k0, k1, g });
      }
      templates.push({ p, f0, parts, extra });
    }
    return {
      n, bins, df, templates,
      fft: new RealFFT(n),
      win: hann(n),
      frame: new Float64Array(n),
      noise: new Float32Array(bins),
      pre: new Float32Array(bins),
      post: new Float32Array(bins),
      delta: new Float32Array(bins),
      Y: new Float32Array(bins),
      cum: new Float64Array(bins + 1),
      lastPost: null,
    };
  }

  // ---------------------------------------------------------------- Verarbeitung

  /** Samples (Float32Array/Array, mono, −1..1) verarbeiten. Beliebige Blocklänge. */
  process(samples) {
    const ring = this.ring, mask = this.ringMask, hop = this.hop;
    for (let i = 0, len = samples.length; i < len; i++) {
      const x = samples[i];
      ring[this.total & mask] = x;
      this.total++;
      this._lvSum += x * x;
      const ax = x < 0 ? -x : x;
      if (ax > this._lvPeak) this._lvPeak = ax;
      this._lvN++;
      if (++this.sinceHop === hop) {
        this.sinceHop = 0;
        this._frame();
      }
    }
  }

  _timeOf(sampleIdx) {
    const ms = (sampleIdx / this.sampleRate) * 1000;
    return this.clock ? this.clock(ms) : ms + this.timeOffsetMs;
  }

  _emit(type, pitch, velocity, time, confidence) {
    if (type === 'off' && !this.emitNoteOff) return;
    if (type === 'on') this.stats.notes++;
    if (this.onEvent) this.onEvent({ type, pitch, velocity, time, source: 'audio', confidence });
  }

  /** Gefenstertes Betragsspektrum des Abschnitts [end-n, end) aus dem Ringpuffer. */
  _spectrumAt(ctx, end, out) {
    const { n, frame, win } = ctx;
    const ring = this.ring, mask = this.ringMask;
    const s0 = end - n;
    for (let i = 0; i < n; i++) {
      const idx = s0 + i;
      frame[i] = idx >= 0 ? ring[idx & mask] * win[i] : 0;
    }
    ctx.fft.magnitudes(frame, out);
    return out;
  }

  _frame() {
    const nS = this.nS;
    this.frameIdx++;

    // ---- Pegel
    if (++this._lvHops >= this.levelEveryHops) {
      const rms = Math.sqrt(this._lvSum / Math.max(1, this._lvN));
      const peak = this._lvPeak;
      if (rms < this.noiseRms) this.noiseRms = this.noiseRms * 0.7 + rms * 0.3;
      else this.noiseRms *= 1.01;
      this.noiseRms = Math.max(this.noiseRms, 1e-6);
      if (this.onLevel) {
        this.onLevel({
          rms, peak,
          rmsDb: 20 * LOG10(rms + 1e-9),
          noiseDb: 20 * LOG10(this.noiseRms + 1e-9),
          gate: rms > this.noiseRms * 2,
        });
      }
      this._lvSum = 0; this._lvPeak = 0; this._lvN = 0; this._lvHops = 0;
    }

    // ---- kurzes Fenster → Onset-Funktion (SuperFlux auf rauschnormierten Halbtonbändern)
    const ring = this.ring, mask = this.ringMask, frS = this.frS, winS = this.winS;
    const s0 = this.total - nS;
    for (let i = 0; i < nS; i++) frS[i] = s0 + i >= 0 ? ring[(s0 + i) & mask] * winS[i] : 0;
    this.fftS.magnitudes(frS, this.magS);
    const magS = this.magS, bands = this.bandsS, nb = bands.length;
    const E = this.bandE, Nn = this.bandNoise, X = this.bandX, Xp = this.bandXprev;
    const warm = this.total < this.warmupSamples;
    const upRate = 1 + 0.35 * this.hop / this.sampleRate; // ~ +1,5 dB/s
    for (let b = 0; b < nb; b++) {
      const [k0, k1] = bands[b];
      let e = 0;
      for (let k = k0; k <= k1; k++) e += magS[k] * magS[k];
      e /= (k1 - k0 + 1);
      E[b] = e;
      // Rauschpegel: nur Frames nahe am Rauschen fließen ein, sonst langsamer Anstieg
      const nz = Nn[b];
      if (warm) Nn[b] = this.frameIdx < 3 ? e : nz * 0.8 + e * 0.2;
      else if (e < nz * 4) Nn[b] = nz * 0.97 + e * 0.03;
      else Nn[b] = nz * upRate;
      if (Nn[b] < 1e-12) Nn[b] = 1e-12;
    }
    const kN = this.noiseK;
    for (let b = 0; b < nb; b++) {
      const v = E[b] - kN * Nn[b] * this.bandK[b];
      X[b] = v > 0 ? LOG10(1 + v / Nn[b]) : 0;
    }
    let flux = 0;
    for (let b = 0; b < nb; b++) {
      let ref = Xp[b];
      if (b > 0 && Xp[b - 1] > ref) ref = Xp[b - 1];
      if (b < nb - 1 && Xp[b + 1] > ref) ref = Xp[b + 1];
      const d = X[b] - ref;
      if (d > 0) flux += d;
    }
    Xp.set(X);
    const oi = this.frameIdx % this.odfLen;
    this.odf[oi] = warm ? 0 : flux;
    this.odfTime[oi] = this.total - nS / 2;

    // ---- langes Fenster → Verlauf + Rauschboden pro Bin
    const hi = this.frameIdx % this.histLen;
    const mag = this._spectrumAt(this.ctxL, this.total, this.histMag[hi]);
    this.histEnd[hi] = this.total;
    this.histCount++;
    const noiseL = this.noiseL;
    const upL = 1 + 0.2 * this.hop / this.sampleRate;
    for (let i = 0; i < this.binsL; i++) {
      const m = mag[i], nz = noiseL[i];
      if (warm) noiseL[i] = nz * 0.7 + m * 0.3;
      else noiseL[i] = m < nz ? nz * 0.85 + m * 0.15 : Math.min(nz * upL, nz + (m - nz) * 0.03);
      if (noiseL[i] < 1e-9) noiseL[i] = 1e-9;
    }

    this._pickPeak();
    this._servicePending();
    this._serviceBass();
    if (this.emitNoteOff && (this.frameIdx & 3) === 0) this._trackOffs(mag);
  }

  _odfAt(f) { return this.odf[((f % this.odfLen) + this.odfLen) % this.odfLen]; }

  _pickPeak() {
    const c = this.frameIdx - 1; // Kandidat mit 1 Frame Vorschau
    if (c < 12) return;
    const v = this._odfAt(c);
    if (v <= 0) return;
    for (let f = c - 3; f <= c + 1; f++) if (f !== c && this._odfAt(f) > v) return;
    if (this._odfAt(c - 1) === v) return;
    let mean = 0;
    for (let f = c - 16; f <= c + 1; f++) mean += this._odfAt(f);
    mean /= 18;
    // Abklingende starke Anschläge erzeugen Schwebungen: Schwelle auch relativ zur letzten Spitze
    const dtRecent = (c - this.recentPeakFrame) * this.hop / this.sampleRate;
    const decayed = this.recentPeak * Math.exp(-dtRecent / 0.35);
    const thr = Math.max(this.onsetDelta, mean * this.onsetMeanK + this.onsetDelta * 0.5, decayed * this.recentK);
    if (v > decayed) { this.recentPeak = v; this.recentPeakFrame = c; }
    if (v < thr) return;
    if (c - this.lastOnsetFrame < 3) return; // ≥ ~30 ms
    this.lastOnsetFrame = c;
    const T = this.odfTime[((c % this.odfLen) + this.odfLen) % this.odfLen] - this.hop * 0.5;
    this.lastOnsetT = T;
    this.stats.onsets++;
    this.pending.push({ T, strength: v, thr });
  }

  _histLatestEndingBefore(s) {
    let best = -1, bestEnd = -Infinity;
    const avail = Math.min(this.histCount, this.histLen);
    for (let j = 0; j < avail; j++) {
      const idx = ((this.frameIdx - j) % this.histLen + this.histLen) % this.histLen;
      const e = this.histEnd[idx];
      if (e <= s && e > bestEnd) { bestEnd = e; best = idx; }
    }
    return best;
  }

  _histEarliestStartingAfter(s) {
    let best = -1, bestEnd = Infinity;
    const avail = Math.min(this.histCount, this.histLen);
    for (let j = 0; j < avail; j++) {
      const idx = ((this.frameIdx - j) % this.histLen + this.histLen) % this.histLen;
      const e = this.histEnd[idx];
      if (e - this.nL >= s && e < bestEnd) { bestEnd = e; best = idx; }
    }
    return best;
  }

  /** Diskant-Stufe: Onsets mit dem ~90-ms-Fenster auswerten, sobald es vollständig ist. */
  _servicePending() {
    const nL = this.nL;
    while (this.pending.length) {
      const P = this.pending[0];
      const next = this.pending[1];
      const curStart = this.total - nL;
      let postIdx = -1;
      const postStart = P.T + this.sampleRate * 0.004; // Hammergeräusch weitgehend ausblenden
      if (curStart >= postStart) {
        postIdx = this._histEarliestStartingAfter(postStart);
        if (next && this.histEnd[postIdx] > next.T + nL / 16) {
          const alt = this._histLatestEndingBefore(next.T + nL / 16);
          if (alt >= 0 && this.histEnd[alt] >= P.T + nL / 3) postIdx = alt;
        }
      } else if (next) {
        // nächster Anschlag kommt vor vollständigem Fenster: bestmöglicher Frame davor
        postIdx = this._histLatestEndingBefore(next.T + nL / 16);
      }
      if (postIdx < 0) return;
      this.pending.shift();
      this._analyzeTreble(P, postIdx);
    }
  }

  _analyzeTreble(P, postIdx) {
    const ctx = this.ctxL, nL = this.nL;
    ctx.post.set(this.histMag[postIdx]);
    const preIdx = this._histLatestEndingBefore(P.T + nL / 16);
    if (preIdx >= 0) ctx.pre.set(this.histMag[preIdx]); else ctx.pre.fill(0);
    ctx.onsetRatio = P.strength / P.thr;
    const notes = this._prepare(ctx, P.T) ? this._multiPitch(ctx) : [];
    P.flatness = ctx.flatness;
    if (!this.bassStage) { this._emitNotes(P, notes); return; }
    // Enthält der Anschlag (vermutlich) Basstöne, entscheidet das lange Fenster über alle Töne,
    // denn Obertöne der Basstöne werden im kurzen Fenster leicht für eigene Töne gehalten.
    const hasBass = notes.some((n) => n.p < this.bassSplit);
    const hold = this.longMode === 'hold' || (hasBass && this.longMode === 'split');
    const treble = hold ? [] : notes.filter((n) => n.p >= this.bassSplit);
    const rest = hold ? notes : notes.filter((n) => n.p < this.bassSplit);
    if (treble.length) this._emitNotes(P, treble);
    this.bassPending.push({ P, fallback: rest, treble: new Set(treble.map((n) => n.p)) });
  }

  /** Bass-Stufe: doppelt langes Fenster (~170–190 ms) für tiefe Töne. */
  _serviceBass() {
    const nXL = this.nXL, sr = this.sampleRate;
    while (this.bassPending.length) {
      const bp = this.bassPending[0];
      const T = bp.P.T;
      const postStart = T + sr * 0.004;
      let end = -1;
      // späterer Anschlag innerhalb des Fensters? Dann Fenster davor enden lassen.
      const nextT = this.lastOnsetT > T + 1 ? this._nextOnsetAfter(T) : Infinity;
      const limit = nextT + nXL / 16;
      if (postStart + nXL <= limit) {
        if (this.total >= postStart + nXL) end = Math.round(postStart + nXL);
        else return; // noch warten
      } else if (limit - T >= nXL * 0.5) {
        if (this.total >= limit) end = Math.floor(limit);
        else return;
      } else {
        // zu dicht: Ergebnis der Diskant-Stufe verwenden
        this.bassPending.shift();
        this._emitNotes(bp.P, bp.fallback);
        continue;
      }
      this.bassPending.shift();
      const ctx = this.ctxXL;
      this._spectrumAt(ctx, end, ctx.post);
      this._spectrumAt(ctx, Math.floor(T + nXL / 16), ctx.pre);
      // Rauschboden aus dem kurzen Spektrum übertragen (Betrag skaliert mit √n)
      const nz = ctx.noise, nl = this.noiseL;
      for (let i = 0; i < ctx.bins; i++) nz[i] = nl[Math.min(nl.length - 1, i >> 1)] * Math.SQRT2;
      ctx.onsetRatio = bp.P.strength / bp.P.thr;
      ctx.flatHint = bp.P.flatness ?? 0;
      const notes = this._prepare(ctx, T) ? this._multiPitch(ctx) : [];
      let out;
      if (this.longMode === 'hold' || !bp.treble.size) out = notes;
      else if (this.longMode === 'augment') out = notes.filter((n) => n.p < this.bassSplit || !bp.treble.has(n.p));
      else out = notes.filter((n) => n.p < this.bassSplit);
      // nachgereichte Diskanttöne etwas vorsichtiger bewerten
      for (const n of out) if (n.p >= this.bassSplit && this.longMode === 'augment') n.conf *= 0.85;
      this._emitNotes(bp.P, out);
    }
  }

  _nextOnsetAfter(T) {
    let best = Infinity;
    for (const P of this.pending) if (P.T > T + 1 && P.T < best) best = P.T;
    for (const bp of this.bassPending) if (bp.P.T > T + 1 && bp.P.T < best) best = bp.P.T;
    if (this.lastOnsetT > T + 1 && this.lastOnsetT < best) best = this.lastOnsetT;
    return best;
  }

  /**
   * Differenzspektrum (neu hinzugekommene Energie) bilden, weißen, Spitzen behalten.
   * Erwartet ctx.post / ctx.pre. @returns {boolean} etwas Neues vorhanden
   */
  _prepare(ctx, T) {
    const { bins, post, pre, delta, noise, cum, Y, df, n } = ctx;
    // vorheriger Anschlag kurz davor: dessen post-Spektrum als Referenz mit einbeziehen
    if (ctx.lastPost && T - ctx.lastPost.T < n * 1.6) {
      const lp = ctx.lastPost.mag;
      for (let i = 0; i < bins; i++) if (lp[i] > pre[i]) pre[i] = lp[i];
    }
    if (!ctx.lastPost) ctx.lastPost = { mag: new Float32Array(bins), T: 0 };
    ctx.lastPost.mag.set(post);
    ctx.lastPost.T = T;
    let any = false;
    for (let i = 0; i < bins; i++) {
      const d = post[i] - pre[i] - 1.5 * noise[i];
      delta[i] = d > 0 ? d : 0;
      if (d > 0) any = true;
    }
    if (!any) return false;
    // spektrale Weißung (Klapuri-ähnlich): Y = Δ · (lokale RMS-Hülle über ±1/3 Oktave)^-0,5
    cum[0] = 0;
    for (let i = 0; i < bins; i++) cum[i + 1] = cum[i] + delta[i] * delta[i];
    const floor = Math.sqrt(cum[bins] / bins) * 0.05 + 1e-9;
    for (let i = 1; i < bins; i++) {
      const half = Math.max(2, Math.round(i * 0.26));
      const a = Math.max(0, i - half), b = Math.min(bins, i + half + 1);
      const env = Math.sqrt((cum[b] - cum[a]) / (b - a)) + floor;
      Y[i] = delta[i] / Math.sqrt(env);
    }
    Y[0] = 0;
    // Tonalität: spektrale Flachheit des Differenzspektrums (Rauschen ≈ 0,5, Klavier ≪ 0,3)
    {
      const k0 = Math.max(1, Math.round(80 / df)), k1 = Math.min(bins - 1, Math.round(5000 / df));
      let lg = 0, ar = 0, cnt = 0;
      for (let i = k0; i <= k1; i++) { const e = (delta[i] + noise[i]) ** 2 + 1e-20; lg += Math.log(e); ar += e; cnt++; }
      ctx.flatness = Math.exp(lg / cnt) / (ar / cnt);
    }
    // nur lokale Spitzen behalten (Leckage zwischen dichten Teiltönen entfernen)
    let prev = 0;
    for (let i = 1; i < bins - 1; i++) {
      const cur = Y[i];
      if (!(cur >= prev && cur >= Y[i + 1])) Y[i] = 0;
      prev = cur;
    }
    Y[bins - 1] = 0;
    return true;
  }

  /**
   * Leisefilter: Bezug ist der lauteste Ton der letzten Zeit. Er sinkt um 1 dB/s, damit nach einer
   * lauten Stelle auch lange leise Passagen durchkommen.
   */
  _dropQuiet(T, notes) {
    if (!notes.length) return notes;
    const dt = Math.max(0, T - this.loudT) / this.sampleRate;
    this.loudT = Math.max(this.loudT, T);
    this.loudDb = Math.max(this.loudDb - dt, ...notes.map((n) => n.db));
    return notes.filter((n) => n.db >= this.loudDb - this.quietDrop);
  }

  _emitNotes(P, notes) {
    notes = this._dropQuiet(P.T, notes);
    const T = P.T;
    const t = this._timeOf(T);
    if (this.onOnset) this.onOnset({ time: t, strength: P.strength, threshold: P.thr, pitches: notes.map((n) => n.p), flatness: P.flatness });
    const onsetFactor = clamp((P.strength / P.thr - 1) * 0.5 + 0.6, 0.5, 1);
    for (const n of notes) {
      const last = this.recent.get(n.p);
      if (last !== undefined && Math.abs(T - last) < this.sampleRate * 0.06) continue;
      this.recent.set(n.p, T);
      if (this.active.has(n.p)) this._emit('off', n.p, 0, t - 0.5, 1);
      const conf = clamp(n.conf * onsetFactor, 0.05, 0.99);
      this._emit('on', n.p, n.vel, t, Math.round(conf * 1000) / 1000);
      this.active.set(n.p, { peak: n.level * (this.nL / n.n), onT: T });
    }
  }

  /** Maximum von spec im Teiltonfenster. */
  static _winMax(spec, pt) {
    let mx = 0;
    for (let k = pt.k0; k <= pt.k1; k++) if (spec[k] > mx) mx = spec[k];
    return mx;
  }

  /**
   * Iterative Mehrfach-F0-Schätzung (Salienz per harmonischer Summation, Abzug mit
   * spektraler Glättung) auf ctx.Y.
   * @returns {{p:number, conf:number, vel:number, level:number, n:number}[]}
   */
  _multiPitch(ctx) {
    const Y = Float32Array.from(ctx.Y);
    const { delta, noise, post, templates: tmpl } = ctx;
    const winMax = AudioNoteDetector._winMax;
    const nT = tmpl.length;
    const sal = new Float64Array(nT);
    const accepted = [];
    let first = 0, rejectedFirst = 0;
    const used = new Uint8Array(nT);
    const amps = new Float64Array(MAX_H);
    const ampIdx = new Int32Array(MAX_H);

    for (let iter = 0; iter < this.maxPolyphony; iter++) {
      let best = -1, bestScore = 0;
      for (let t = 0; t < nT; t++) {
        if (used[t]) { sal[t] = 0; continue; }
        const parts = tmpl[t].parts;
        let s = 0, odd = 0, even = 0, top = 0;
        for (let j = 0; j < parts.length; j++) {
          const pt = parts[j];
          const mx = winMax(Y, pt);
          amps[j] = mx;
          s += pt.g * mx;
          if (pt.h & 1) odd += mx; else even += mx;
          if (mx > top) top = mx;
        }
        // Harmonizität: unter den ersten vier Teiltönen mindestens zwei klar vorhanden
        if (parts.length >= 2) {
          let cnt = 0;
          for (let j = 0; j < parts.length && j < 4; j++) if (amps[j] > 0.15 * top) cnt++;
          if (cnt < 2) s *= 0.3;
        }
        // Subharmonische: fast nur gerade Teiltöne → kein eigener Ton
        if (odd < 0.25 * even) s *= 0.4;
        sal[t] = s;
        const w = this.expected.get(tmpl[t].p);
        const score = w ? s * (1 + 0.35 * w) : s;
        if (score > bestScore) { bestScore = score; best = t; }
      }
      if (best < 0 || bestScore <= 0) break;
      // Oktav-/Duodezimfehler nach oben: Liefert der Unterton (f0/2, f0/3) eigene Teiltöne
      // (keine Vielfachen des Kandidaten) und einen klaren Grundton, ist er die bessere Erklärung.
      let switchedFrom = -1;
      for (const [dm, m] of [[12, 2], [19, 3]]) {
        const sub = best - dm;
        if (sub < 0 || used[sub] || sal[sub] < 0.5 * sal[best]) continue;
        const sp = tmpl[sub].parts;
        if (!sp.length) continue;
        let own = 0, top = 0;
        for (let j = 0; j < sp.length; j++) {
          const mx = winMax(Y, sp[j]);
          if (sp[j].h % m) own += sp[j].g * mx;
          if (j < 8 && mx > top) top = mx;
        }
        const kc = Math.round(tmpl[sub].f0 / ctx.df), dk = tmpl[sub].f0 > 8 * ctx.df ? 1 : 0;
        let f1 = 0;
        for (let k = kc - dk; k <= kc + dk; k++) if (Y[k] > f1) f1 = Y[k];
        if (own >= 0.25 * sal[sub] && f1 >= 0.35 * top) { switchedFrom = best; best = sub; break; }
      }
      const cand = tmpl[best];
      const s = sal[best];
      const expW = this.expected.get(cand.p) || 0;

      let harmPos = false;
      for (const a of accepted) {
        const d = cand.p - a.p;
        if (d === 12 || d === 19 || d === 24 || d === 28 || d === 31 || d === 34 || d === 36) { harmPos = true; break; }
      }
      let rel = this.relThresh * (1 - 0.45 * expW);
      if (harmPos && !expW) rel *= 1.4;

      // Rauschabstand und Neuheit der Teiltöne im ungeweißten Δ / post
      let sigE = 0, nzE = 0, lowAmp = 0, level = 0, postE = 0;
      const parts = cand.parts;
      for (let j = 0; j < parts.length; j++) {
        const pt = parts[j];
        let mx = 0, mxPost = 0, nz = 0;
        for (let k = pt.k0; k <= pt.k1; k++) {
          if (delta[k] > mx) mx = delta[k];
          if (post[k] > mxPost) mxPost = post[k];
          nz += noise[k];
        }
        nz /= (pt.k1 - pt.k0 + 1);
        sigE += mx * mx; nzE += nz * nz; postE += mxPost * mxPost;
        if (pt.h <= 3) { level += mxPost; if (mx > lowAmp) lowAmp = mx; }
      }
      const snr = sigE / (nzE + 1e-18);
      const novelty = sigE / (postE + 1e-18); // Anteil wirklich neuer Teiltonenergie

      used[best] = 1;
      const novOk = novelty >= this.noveltyMin * (1 - 0.4 * expW);
      // schwacher Onset (evtl. Schwebung/Nachhall): erster Ton braucht deutlich mehr Rauschabstand
      const weak = !accepted.length && (ctx.onsetRatio ?? 2) < 1.6 ? 3 : 1;
      const snrOk = snr >= this.snrMin * weak * (1 - 0.4 * expW);
      if (!accepted.length && !(novOk && snrOk)) {
        if (++rejectedFirst > 6) break;
        iter--;
        continue;
      }
      if (!accepted.length) first = s;
      const ok = s >= first * rel && snrOk && novOk;
      if (!ok) {
        if (s < first * rel && !expW) break; // alle weiteren sind noch schwächer
        continue;
      }

      // Teiltöne abziehen; Glättung über Nachbarteiltöne lässt Oktav-/Quintpartner übrig
      const np = parts.length;
      for (let j = 0; j < np; j++) {
        const pt = parts[j];
        let mx = 0, mi = pt.k0;
        for (let k = pt.k0; k <= pt.k1; k++) if (Y[k] > mx) { mx = Y[k]; mi = k; }
        amps[j] = mx; ampIdx[j] = mi;
      }
      for (let j = 0; j < np; j++) {
        const a = amps[j];
        if (a <= 0) continue;
        let sm;
        if (j === 0) sm = np > 1 ? Math.max(a * 0.5, Math.min(a, (a + amps[1]) / 2)) : a;
        else if (j === np - 1) sm = (amps[j - 1] + a) / 2;
        else sm = (amps[j - 1] + a + amps[j + 1]) / 3;
        const r = clamp(1 - sm / a, 0, 1);
        const pt = parts[j];
        const lo = Math.max(pt.k0, ampIdx[j] - 2), hi = Math.min(pt.k1, ampIdx[j] + 2);
        for (let k = lo; k <= hi; k++) Y[k] *= r;
      }
      for (const pt of cand.extra) {
        let mx = 0, mi = pt.k0;
        for (let k = pt.k0; k <= pt.k1; k++) if (Y[k] > mx) { mx = Y[k]; mi = k; }
        if (mx > 0) for (let k = Math.max(pt.k0, mi - 1); k <= Math.min(pt.k1, mi + 1); k++) Y[k] *= 0.3;
      }

      const ratio = s / Math.max(first * rel, 1e-12);
      let conf = 0.35 + 0.6 * Math.tanh((ratio - 1) * 0.8);
      conf *= clamp(Math.log10(snr) / 2, 0.5, 1) * clamp(0.5 + novelty, 0.6, 1);
      if (harmPos) conf *= 0.75;
      if (expW) conf = conf + (1 - conf) * 0.25 * expW;
      // Lautstärke aus Teiltonamplitude (Hann: Peak ≈ A·n/4)
      const amp = (4 * lowAmp) / ctx.n;
      const vel = clamp(Math.round((20 * LOG10(amp + 1e-9) + 60) * 2), 1, 127);
      const alt = switchedFrom >= 0 && !used[switchedFrom]
        ? { p: tmpl[switchedFrom].p, t: switchedFrom, expW: this.expected.get(tmpl[switchedFrom].p) || 0 } : null;
      accepted.push({ p: cand.p, conf, vel, db: 20 * LOG10(amp + 1e-9), level, s, expW, t: best, n: ctx.n, alt });
    }
    let res = this._pruneHarmonics(ctx, accepted);
    // geräuschhafter Anschlag (Klatschen, Klopfen, Husten): nur erwartete Töne behalten
    const fl = Math.max(ctx.flatness ?? 0, ctx.flatHint ?? 0);
    if (fl > this.flatMax) res = res.filter((n) => n.expW > 0).map((n) => ({ ...n, conf: n.conf * 0.5 }));
    else if (fl > 0.08) for (const n of res) n.conf *= clamp(1 - (fl - 0.08) * 2, 0.5, 1);
    return res;
  }

  /**
   * Nachprüfung: Ein Ton auf der Obertonposition (Faktor 2..12) eines tieferen gefundenen Tons
   * bleibt nur, wenn die gemeinsamen Teiltöne deutlich stärker sind, als die glatte
   * Teiltonhülle des tieferen Tons erwarten lässt („strongly supported“).
   */
  _pruneHarmonics(ctx, acc) {
    if (acc.length < 2) return acc;
    const keep = [];
    const queue = [...acc].sort((a, b) => a.p - b.p);
    const have = new Set(acc.map((a) => a.p));
    while (queue.length) {
      const nn = queue.shift();
      let drop = false;
      for (const m of keep) {
        const ratio = midiToHz(nn.p) / midiToHz(m.p);
        const H0 = Math.round(ratio);
        if (H0 < 2 || H0 > 12 || Math.abs(1200 * Math.log2(ratio / H0)) > 35) continue;
        const parts = ctx.templates[m.t].parts;
        const am = parts.map((pt) => AudioNoteDetector._winMax(ctx.delta, pt));
        let shared = 0, expect = 0;
        for (let i = H0 - 1; i < am.length; i += H0) {
          let nb = 0, cnt = 0;
          if (i - 1 >= 0) { nb += am[i - 1]; cnt++; }
          if (i + 1 < am.length) { nb += am[i + 1]; cnt++; }
          if (!cnt) continue;
          shared += am[i];
          expect += nb / cnt;
        }
        if (expect <= 0) continue;
        const excess = shared / expect;
        const need = (nn.expW ? 0.8 : 1) * (H0 === 2 || H0 === 4 ? 1.45 : H0 === 3 ? 1.9 : 2.3);
        if (excess < need) { drop = true; break; }
        nn.conf *= clamp((excess - need) / need + 0.6, 0.5, 1);
      }
      if (!drop) keep.push(nn);
      else if (nn.alt && !have.has(nn.alt.p)) {
        // Unterton war nur Oberton-Erklärung → ursprünglichen Kandidaten prüfen
        const a = { ...nn, ...nn.alt, conf: nn.conf * 0.85, alt: null };
        have.add(a.p);
        queue.push(a);
        queue.sort((x, y) => x.p - y.p);
      }
    }
    return keep;
  }

  _trackOffs(mag) {
    if (!this.active.size) return;
    const noise = this.noiseL;
    const now = this.total - this.nL / 2;
    for (const [p, st] of this.active) {
      const t = this.ctxL.templates[p - this.minPitch];
      if (!t) { this.active.delete(p); continue; }
      let level = 0, nz = 0;
      for (const pt of t.parts) {
        if (pt.h > 3) break;
        level += AudioNoteDetector._winMax(mag, pt);
        nz += noise[(pt.k0 + pt.k1) >> 1];
      }
      const age = (now - st.onT) / this.sampleRate;
      if (age < 0.1) continue;
      if (level < st.peak * 0.03 || level < nz * 2.5 || age > 12) {
        this._emit('off', p, 0, this._timeOf(now), 1);
        this.active.delete(p);
      }
    }
  }
}
