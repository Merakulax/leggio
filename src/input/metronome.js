/**
 * @file metronome.js – freies Metronom: Taktgeber, Klick und der Filter, der den Klick vor der Tonerkennung verbirgt.
 *
 * Läuft Leggio gleichzeitig am Mikrofon mit, hört es den eigenen Klick. Ein gewöhnlicher Klick (Holz, Rauschen, 1 kHz) kommt
 * dort als Töne an, die keiner gespielt hat. Dieser liegt deshalb ganz über dem höchsten Klavierton (C8, 4186 Hz), mit weichem
 * Rand, damit er auch im ersten Augenblick nichts darunter hat. Solange ein Metronom läuft, nimmt `ClickFilter` alles über
 * 5 kHz aus dem Mikrofonsignal; der Erkennung fehlt dabei nichts. Messwerte: docs/MITHOEREN.md, „Metronom“.
 */

export const MIN_BPM = 20, MAX_BPM = 400, MAX_BEATS = 12;

/** Der Klick, die Eins im Takt höher und lauter */
export function clickSamples(rate, strong) {
  const n = Math.round(rate * 0.025), out = new Float32Array(n), hz = strong ? 8000 : 6600;
  for (let i = 0; i < n; i++) out[i] = (strong ? 1 : 0.75) * blackman((i + 0.5) / n) * Math.sin(2 * Math.PI * hz * i / rate);
  return out;
}
const blackman = (u) => 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);

/** Tiefpass bei 5 kHz für das Mikrofonsignal, blockweise. Ein- und Ausschalten blendet über einen Block. */
export class ClickFilter {
  constructor(rate) {
    const mid = this.mid = Math.round(rate * 0.0058), f = Math.min(0.5, 5000 / rate);
    this.half = Float64Array.from({ length: mid + 1 }, (_, k) => blackman((mid + k) / (2 * mid)) * (k ? Math.sin(2 * Math.PI * f * k) / (Math.PI * k) : 2 * f));
    const sum = this.half.reduce((a, v, k) => a + (k ? 2 : 1) * v, 0);
    this.half.forEach((v, k, a) => { a[k] = v / sum; });
    this.past = new Float32Array(2 * mid);
    this.on = this.was = false;
    this.delayMs = mid / rate * 1000;
  }

  process(x) {
    const { mid, half, past, on, was } = this, all = new Float32Array(past.length + x.length);
    all.set(past); all.set(x, past.length);
    this.past = all.slice(x.length);
    this.was = on;
    if (!on && !was) return x;
    const out = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const c = i + mid; // Mitte des Filters: um `mid` verspätet
      let sum = half[0] * all[c];
      for (let k = 1; k <= mid; k++) sum += half[k] * (all[c - k] + all[c + k]);
      const share = on === was ? 1 : on ? i / x.length : 1 - i / x.length;
      out[i] = share * sum + (1 - share) * x[i];
    }
    return out;
  }
}

/** So weit im Voraus wird geplant, denn ein verdecktes Fenster kommt nur einmal je Sekunde an die Reihe. */
const AHEAD = 2.2;

/** Taktgeber. Tempo und Takt lassen sich im Lauf ändern: Was schon geplant ist, wird zurückgenommen und neu gelegt. */
export class Metronome {
  /**
   * @param {{ now:() => number, click:(strong:boolean, at:number) => (() => void), onBeat?:(beat:number) => void }} o
   *   now: Uhr des Klangs in Sekunden; click plant einen Klick und gibt zurück, wie man ihn zurücknimmt
   */
  constructor(o) { this.o = o; this.timer = 0; this.planned = []; this.bpm = 80; this.beats = 4; }

  get running() { return !!this.timer; }

  start() {
    if (this.timer) return;
    this.next = this.o.now() + 0.08;
    this.beat = 0;
    this.last = null;
    this.timer = setInterval(() => this.pump(), 25);
    this.pump();
  }

  stop() {
    clearInterval(this.timer); this.timer = 0;
    for (const p of this.planned.splice(0)) p.cancel();
  }

  /** beats: Schläge je Takt, 1 = keiner betont */
  set({ bpm = this.bpm, beats = this.beats }) {
    if (bpm === this.bpm && beats === this.beats) return;
    this.settle();
    const first = this.planned[0];
    for (const p of this.planned.splice(0)) p.cancel();
    if (first) this.beat = first.beat;
    this.bpm = bpm;
    this.beats = beats;
    if (this.beat >= beats) this.beat = 0;
    if (!this.timer) return;
    // Der nächste Schlag kommt im neuen Abstand zum letzten, der zu hören war
    if (this.last !== null) this.next = Math.max(this.o.now() + 0.03, this.last + 60 / bpm);
    else if (first) this.next = first.at;
    this.pump();
  }

  /** Was inzwischen geklungen hat, ist nicht mehr geplant. */
  settle() {
    const now = this.o.now();
    while (this.planned.length && this.planned[0].at <= now) {
      const p = this.planned.shift();
      this.last = p.at;
      this.o.onBeat?.(p.beat);
    }
  }

  pump() {
    this.settle();
    const now = this.o.now(), gap = 60 / this.bpm;
    while (this.next < now - 0.05) { this.next += gap; this.beat = (this.beat + 1) % this.beats; } // die Seite stand still: im Takt weiter, nichts nachholen
    while (this.next < now + AHEAD) {
      const beat = this.beat, at = this.next;
      this.planned.push({ at, beat, cancel: this.o.click(this.beats > 1 && beat === 0, at) });
      this.next += gap;
      this.beat = (beat + 1) % this.beats;
    }
  }
}

/** Tempo aus angetippten Schlägen: Mittel der letzten Abstände. Nach einer Pause geht es von vorn los. */
export class TapTempo {
  constructor() { this.times = []; }
  /** @returns {number|null}  Schläge pro Minute, sobald zwei Schläge da sind */
  tap(ms) {
    if (ms - this.times.at(-1) > 60000 / MIN_BPM) this.times = [];
    this.times = [...this.times, ms].slice(-5);
    const n = this.times.length;
    return n < 2 ? null : limitBpm(Math.round(60000 * (n - 1) / (ms - this.times[0])));
  }
}
export const limitBpm = (v) => Math.max(MIN_BPM, Math.min(MAX_BPM, v));

/**
 * Tempo und Schläge je Takt eines Stücks an einer Stelle.
 * @param {{quarterBpm:number, unitQuarters:number, measure:{beats:number}, pulse:number}} p
 *   unitQuarters: Bezugsnote des Tempos in Vierteln; pulse: übliche Zählzeit der Taktart in Vierteln
 */
export function pieceBeat({ quarterBpm, unitQuarters, measure, pulse }) {
  const whole = (q) => { const n = measure.beats / q; return Math.abs(n - Math.round(n)) < 0.01 && n > 0.99 && n <= MAX_BEATS ? Math.round(n) : 0; };
  // Geht die Bezugsnote nicht im Takt auf oder zählt man ihn anders (♩ im 6/8), gilt die Zählzeit der Taktart
  const odd = pulse === 1.5 && unitQuarters === 1;
  const unit = !odd && whole(unitQuarters) ? unitQuarters : pulse;
  return { bpm: limitBpm(Math.round(quarterBpm / unit)), beats: whole(unit) || 1 };
}
