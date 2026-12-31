/**
 * Leggio – Wer spielt? Mitverfolgen, auch wenn nur ein Teil der Noten erklingt: eine Hand allein, eine Stimme, nur die
 * Begleitung.
 *
 * Für jede Möglichkeit hört ein eigener `ScoreFollower` mit, der nur diese Notenzeilen kennt (`events[].lines`). Gemeldet
 * wird, wer die letzten Töne am besten erklärt; ein anderer übernimmt erst mit deutlichem Vorsprung. Nach außen ist das ein
 * Follower wie `ScoreFollower`: Alle Stellen sind Stellen im ganzen Stück.
 */
import { ScoreFollower } from './follower.js';

const DEFAULTS = {
  keep: 0.93,     // so viel zählt der vorige Ton noch: ein Gedächtnis von rund 14 Tönen
  margin: 5,      // so viel besser (log) muss ein anderer sein, um zu übernehmen
  worst: -12,     // schlechter als das wiegt ein einzelner Ton nicht
  most: 8,        // mehr Möglichkeiten hören nicht mit, sonst wird es in Orchesterpartituren langsam
  behind: 10,     // wer so viel schlechter liegt und woanders steht, wartet an der gemeldeten Stelle
  nearBars: 4,    // „Spielen“: weiter weg und nicht zu sehen übernimmt niemand ungefragt, siehe FOLLOW_MODES
};

const partOf = (line) => line.split('/')[0];

/**
 * Was sich allein spielen lässt: jede Stimme, jede Notenzeile, alles ohne die erste Stimme. Stimmen mit mehreren Zeilen
 * (Klavier) zuerst, falls es zu viele sind.
 * @returns {string[][]} je Möglichkeit ihre Notenzeilen („Stimme/Zeile“)
 */
export function choices(score, most = DEFAULTS.most) {
  const all = [...new Set((score.events || []).flatMap((e) => e.lines || []))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const parts = [...new Set(all.map(partOf))].map((p) => all.filter((l) => partOf(l) === p));
  const pianos = parts.filter((p) => p.length > 1);
  const list = [...pianos, ...pianos.flat().map((l) => [l]), parts.slice(1).flat(), ...parts];
  const seen = new Set([String(all), '']);
  return list.filter((lines) => !seen.has(String(lines)) && seen.add(String(lines))).slice(0, most - 1);
}

/** Dasselbe Stück nur mit den Tönen dieser Zeilen; `map`: Stelle im Ablauf dort → Stelle im ganzen. */
function onlyLines(score, lines) {
  const events = [], ids = new Map(), performance = [], map = [];
  for (const e of score.events) {
    const mine = (list) => list?.filter((_, k) => lines.includes(e.lines[k])), pitches = mine(e.pitches);
    if (!pitches.length) continue;
    ids.set(e.id, events.length);
    events.push({ id: events.length, pitches, lens: mine(e.lens), ornaments: mine(e.ornaments), graces: e.graces?.filter((_, k) => lines.includes(e.graceLines[k])) });
  }
  score.performance.forEach((p, i) => {
    if (ids.has(p.eventId)) { performance.push({ ...p, eventId: ids.get(p.eventId) }); map.push(i); }
  });
  return { score: { ...score, events, performance }, map };
}

export class HandFollower {
  /**
   * @param {object} score  Score-Modell aus parseMusicXML
   * @param {object} [opts]  wie bei `ScoreFollower`, dazu `hands` (siehe DEFAULTS)
   */
  constructor(score, opts = {}) {
    const { hands, ...rest } = opts;
    this.o = { ...DEFAULTS, ...hands };
    this.score = score;
    this.perf = score.performance || [];
    const N = this.perf.length;
    this.whole = { lines: null, f: new ScoreFollower(score, rest), ev: 0, off: false };
    this.all = [this.whole];
    for (const lines of choices(score, this.o.most)) {
      const part = onlyLines(score, lines), at = new Int32Array(N); // at: Stelle im ganzen → die nächste, an der diese Zeilen spielen
      for (let i = N - 1, k = part.map.length - 1; i >= 0; i--) { while (k > 0 && part.map[k - 1] >= i) k--; at[i] = k; }
      this.all.push({ lines, f: new ScoreFollower(part.score, rest), ev: 0, off: false, map: part.map, at });
    }
    this._listeners = new Set();
    this.view = null; this.range = null; this.asking = !!rest.ask;
    this._place(0);
  }

  // ---- Stelle setzen ----

  reset(perfIndex = 0) { for (const x of this.all) { x.f.reset(this._to(x, perfIndex)); x.ev = 0; } this._place(perfIndex); }

  /** Von Hand gesetzt. Wer spielt, bleibt gemerkt. */
  jumpTo(perfIndex) { for (const x of this.all) x.f.jumpTo(this._to(x, perfIndex)); this._place(perfIndex); }

  /** Leggio spielt selbst vor: Dieser Anschlag klingt jetzt, zu raten gibt es nichts. */
  playAt(perfIndex, timeMs) {
    this.best = this.whole;
    this.set = this.far = -1;
    for (const x of this.all) if (x !== this.whole && !x.off) x.f.jumpTo(this._to(x, perfIndex)); // falls danach jemand spielt
    this.whole.f.playAt(perfIndex, timeMs);
    this._publish();
  }

  _to(x, i) { return x.at ? x.at[Math.max(0, Math.min(this.perf.length - 1, i | 0))] : i; }

  /** Genau hier, bis der erste Ton kommt, auch wenn diese Hand erst später einsetzt. */
  _place(i) {
    this.set = Math.max(0, Math.min(this.perf.length - 1, i | 0));
    this.best = this.best && !this.best.off ? this.best : this.whole;
    this.far = -1;
    this._publish();
  }

  setRange(from, to) {
    for (const x of this.all) {
      x.f.setRange(from, to);
      x.off = !!this.whole.f.range && !x.f.range; // diese Hand hat dort nichts zu spielen
    }
    this.range = this.whole.f.range;
    this.far = -1;
    const here = this._state.perfIndex;
    if (this.range && !this._inRange(here)) { this._place(this.perf.findIndex((_, i) => this._inRange(i))); return; }
    if (this.best.off) this.best = this.whole;
    this._publish();
  }
  _inRange(i) { const m = this.perf[i].measureIndex; return m >= this.range[0] && m <= this.range[1]; }

  // ---- Zuhören ----

  onNote(ev) {
    if (!ev || ev.type !== 'on' || !this.perf.length) return;
    let top = this.best;
    for (const x of this.all) {
      if (x.off) continue;
      x.f.onNote(ev);
      x.ev = this.o.keep * x.ev + Math.max(this.o.worst, x.f.logEv);
      if (x.ev > top.ev) top = x;
    }
    this.far = -1;
    if (top !== this.best && top.ev > this.best.ev + this.o.margin) {
      // Beim Vorspielen fragt Leggio, bevor es weit springt, auch wenn dabei jemand anderes übernimmt
      const there = this._full(top, top.f.r);
      if (this._mayGo(there)) { this.best = top; this.set = -1; }
      else if (there !== this.refused) this.far = there;
    }
    if (this.best.f.rOnset === this.best.f.rOnset) this.set = -1; // gespielt, die Stelle steht nicht mehr nur von Hand da
    this._publish();
    // So stimmt die Stelle samt Durchgang, sobald die andere Hand übernimmt
    const { whole } = this, here = this._state.perfIndex;
    for (const x of this.all) {
      if (x.off || x === this.best || x.ev > this.best.ev - this.o.behind) continue;
      const to = this._to(x, here);
      if (Math.abs(whole.f.bar[this._full(x, x.f.r)] - whole.f.bar[this._full(x, to)]) > 2) x.f.jumpTo(to);
    }
  }

  _full(x, k) { return x.map ? x.map[k] : k; }

  _mayGo(i) {
    if (!this.asking || !this.view || this.range) return true;
    const m = this.perf[i].measureIndex, now = this.perf[this._state.perfIndex].measureIndex;
    return (m >= this.view[0] && m <= this.view[1]) || Math.abs(m - now) <= this.o.nearBars;
  }

  tick(timeMs) { for (const x of this.all) if (!x.off) x.f.tick(timeMs); this._publish(); }

  // ---- Einstellen: alle gleich ----

  setMode(mode) { for (const x of this.all) x.f.setMode(mode); this.asking = !!this.whole.f.opts.ask; this.far = -1; this._publish(); }
  setView(from, to, byHand) { for (const x of this.all) x.f.setView(from, to, byHand); this.view = this.whole.f.view; }
  get tempo() { return this.best.f.tempo; }
  set tempo(bpm) { for (const x of this.all) x.f.tempo = bpm; }

  // ---- Auskunft ----

  /** Wohin es wohl geht, wenn das zu weit weg ist, um ungefragt zu springen: Stelle im Ablauf oder -1. */
  get suggestion() { return this._state.suggestion; }

  refuseSuggestion() {
    const no = this.suggestion;
    if (no < 0) return;
    if (no === this.far) { this.refused = no; this.far = -1; }
    for (const x of this.all) x.f.refuseSuggestion(this._to(x, no));
    this._publish();
  }

  /** Wahrscheinlichkeit je notiertem Takt (zum Anzeigen). */
  distribution() { return this.best.f.distribution(); }

  /** Töne, die als Nächstes kommen können, als Hinweis für die Audioerkennung. Die andere Hand darf jederzeit einsetzen. */
  expectedPitches(lookahead = 2) {
    const { f } = this.whole, i = this._state.perfIndex;
    return [...new Set([...f.pitches.slice(i, i + lookahead + 1).flat(), ...this.best.f.expectedPitches(lookahead)])];
  }

  /** @returns {() => void} abmelden */
  onPosition(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

  /** Wie bei `ScoreFollower`, dazu `lines`: die Notenzeilen, die gerade gespielt werden, null = alle. */
  get state() { return this._state; }

  _publish() {
    const x = this.best, s = x.f.state, ask = x.f.suggestion, set = this.set >= 0, prev = this._state;
    const perfIndex = set ? this.set : this._full(x, s.perfIndex), pe = this.perf[perfIndex];
    const st = {
      ...s, perfIndex, eventId: pe?.eventId ?? -1, measureIndex: pe?.measureIndex ?? 0, perfBeat: set ? pe?.perfBeat ?? 0 : s.perfBeat,
      suggestion: this.far >= 0 ? this.far : ask >= 0 ? this._full(x, ask) : -1, lines: x.lines,
    };
    this._state = st;
    if (prev && ['perfIndex', 'lost', 'waiting', 'suggestion', 'lines'].every((k) => prev[k] === st[k])
      && Math.abs(prev.perfBeat - st.perfBeat) < 1e-6 && Math.abs(prev.confidence - st.confidence) < 1e-4 && Math.abs(prev.tempoBpm - st.tempoBpm) < 1e-6) return;
    for (const fn of this._listeners) {
      try { fn(st); } catch (err) { console.error(err); }
    }
  }
}
