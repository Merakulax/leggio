/**
 * Leggio – Ton aus dem Tablet: Der Laptop schickt Töne mit Zeitpunkt etwas im Voraus, das Tablet rechnet den Klang selbst.
 * So hört man Schwankungen im WLAN nicht. Übertragen wird { t:'notes', run, at, tone, volume, ev }:
 *   run  Kennung des Durchlaufs; eine neue heißt: alles Alte verwerfen (Stopp, Sprung, anderes Tempo)
 *   at   Uhr des Laptops beim Absenden
 *   ev   [Uhr des Laptops, Tonnummer, Anschlag (0 = loslassen)] oder [Uhr, 'click', betont]
 */
import { Lowest } from '../core/lowest.js';
import { randomId } from './link.js';

/** So weit im Voraus gehen Töne hinaus. Ein verdecktes Fenster kommt nur einmal je Sekunde an die Reihe. */
export const AHEAD_MS = 2200;
const FEED_MS = 250;
/** Der Ton wartet so lange wie die Stelle im Mittel braucht, bis sie auf dem Tablet zu sehen ist. */
export const SHOW_MS = 60;
/** So weit im Voraus gehen Töne an die Tonausgabe; länger darf die Seite nicht am Stück beschäftigt sein. */
const COMMIT_MS = 400;
/** Was noch später käme, fällt weg, statt nachzuklappern. */
const LATE_MS = 200;
const CLOCK_MS = 30e3;

/** Laptop: reicht die geplanten Töne eines Simulators weiter. */
export class SoundFeed {
  /**
   * @param {{ahead:(until:number)=>object[], skipAhead:()=>void}} sim
   * @param {{send:(m:object)=>void, velocity:(ev:object)=>number, voice:()=>{tone:string, volume:number}, now?:()=>number}} o
   *   velocity: 0 = nicht zu hören
   */
  constructor(sim, o) {
    this.sim = sim; this.o = o;
    this.now = o.now || (() => performance.now());
    this.timer = 0;
  }

  /** Neuer Plan des Simulators: Was schon unterwegs ist, gilt nicht mehr. */
  begin() {
    clearInterval(this.timer);
    this.run = randomId(); this.voiced = '';
    this.timer = setInterval(() => this.feed(), FEED_MS);
    this.feed();
  }

  /** Mitten im Spiel einsteigen */
  join() { this.sim.skipAhead(); this.begin(); }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer); this.timer = 0;
    this.run = randomId();
    this._send([]);
  }

  feed() {
    const ev = [];
    for (const e of this.sim.ahead(this.now() + AHEAD_MS)) {
      const time = Math.round(e.time * 10) / 10;
      if (e.mute) continue;
      if (e.type === 'off') ev.push([time, e.pitch, 0]);
      else {
        const velocity = this.o.velocity(e);
        if (velocity > 0) ev.push(e.type === 'click' ? [time, 'click', e.strong ? 1 : 0] : [time, e.pitch, Math.round(velocity)]);
      }
    }
    if (ev.length || JSON.stringify(this.o.voice()) !== this.voiced) this._send(ev);
  }

  _send(ev) {
    const voice = this.o.voice();
    this.voiced = JSON.stringify(voice);
    this.o.send({ t: 'notes', run: this.run, at: this.now(), ...voice, ev });
  }
}

/** Tablet: spielt die Töne zu ihrer Zeit. */
export class SoundPlayer {
  /** @param {object} synth src/input/synth.js */
  constructor(synth, now = () => performance.now()) {
    this.synth = synth; this.now = now;
    this.clock = new Lowest(CLOCK_MS); // Uhr hier minus Uhr des Laptops, samt der kürzesten Laufzeit
    this.queue = []; this.run = null; this.timer = 0;
  }

  /** Neue Verbindung: Es kann ein anderes Leggio-Fenster mit einer anderen Uhr sein. */
  resetClock() { this.clock.reset(); }

  /** Zeitstempel einer eben eingetroffenen Nachricht */
  heard(at) { if (Number.isFinite(at)) this.clock.add(this.now() - at, this.now()); }

  take(m) {
    this.heard(m.at);
    if (m.run !== this.run) { this.silence(); this.run = m.run; }
    this.synth.setSound(m.tone);
    this.synth.setVolume(m.volume);
    this.queue.push(...m.ev);
    this.pump();
    if (this.queue.length) this.timer ||= setInterval(() => this.pump(), 50);
  }

  pump() {
    const now = this.now(), shift = this.clock.value + SHOW_MS;
    while (this.queue.length && this.queue[0][0] + shift < now + COMMIT_MS) {
      const [time, pitch, velocity] = this.queue.shift(), at = time + shift;
      if (pitch !== 'click' && !velocity) this.synth.noteOff(pitch, this.synth.timeOf(Math.max(at, now)));
      else if (at < now - LATE_MS || !this.synth.canSound()) continue;
      else if (pitch === 'click') this.synth.click(!!velocity, this.synth.timeOf(at));
      else this.synth.noteOn(pitch, velocity, this.synth.timeOf(at));
    }
    if (!this.queue.length) { clearInterval(this.timer); this.timer = 0; }
  }

  silence() {
    this.queue = [];
    clearInterval(this.timer); this.timer = 0;
    this.synth.allOff();
  }
}
