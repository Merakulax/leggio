/**
 * Leggio – Schwere Stellen: Was beim Üben hakt, je notiertem Takt mitzählen und daraus die Stellen finden, an denen es
 * sich zu üben lohnt. Rein rechnend, ohne DOM, auch in Node.
 *
 * `PracticeLog` hört neben dem Follower zu und meldet jeden gespielten Takt einmal, wenn er zu Ende ist: Wurde neu
 * angesetzt? Gezögert? Falsch gegriffen? Nur Zeit und Reihenfolge sind auch übers Mikrofon verlässlich, falsche Töne
 * zählen deshalb nur bei MIDI (docs/MITHOEREN.md, „Schwere Stellen“).
 */

import { tempoWarp } from '../score/tempomap.js';

/** Was in einem Takt passiert ist; ein gespielter Takt ist die Summe davon, 0 = ohne Stocken durch. */
export const BROKE = 1, SLOW = 2, WRONG = 4;
/** So viele Male je Takt bleiben gemerkt, die ältesten fallen heraus. */
export const KEPT = 12;

const OPTS = {
  step: 4,            // so viele Anschläge weiter ist noch Weiterspielen (überhörte dazwischen)
  back: 3,            // so viele zurück ist Stottern, kein Neuansatz
  slowMs: 800,        // gezögert: vor einem Anschlag so viel länger als erwartet, …
  slowShare: 1.5,     // … und mindestens so viele Schläge im eigenen Tempo (in kurzen Takten entsprechend weniger)
  restMs: 20000,      // länger still: Da war jemand weg, das sagt nichts über die Stelle
  endMs: 1500,        // Stille am Ende der Stelle, nach der sie als gespielt gilt
  tempoGaps: 12,      // aus so vielen Abständen kommt das eigene Tempo
  sure: 3,            // so viele Anschläge muss es an der neuen Stelle weitergehen, sonst hat sich nur die Verfolgung geirrt
  wrongMin: 2,        // falsche Töne in einem Takt, ab denen er als falsch gegriffen gilt …
  wrongOver: 3,       // … wenn es zugleich so vielmal mehr sind als sonst in diesem Stück
};

const median = (a) => { const b = [...a].sort((x, y) => x - y), k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };

export class PracticeLog {
  /**
   * @param {object} score  Score-Modell, derselbe Ablauf wie beim Follower
   * @param {(measureIndex:number, what:number) => void} onBar  ein notierter Takt wurde gespielt
   */
  constructor(score, onBar, opts = {}) {
    this.o = { ...OPTS, ...opts };
    this.onBar = onBar;
    this.perf = score.performance;
    const byId = new Map(score.events.map((e) => [e.id, e]));
    this.pitches = this.perf.map((p) => byId.get(p.eventId)?.pitches || []);
    this.lines = this.perf.map((p) => byId.get(p.eventId)?.lines || []);
    this.who = null;       // Notenzeilen, die gerade gespielt werden, null = alle (`lines` des Followers)
    this.counts = new Map();
    const warp = tempoWarp(score);
    this.beat = this.perf.map((p) => (warp ? warp.at(p.perfBeat) : p.perfBeat));
    const bars = score.performanceMeasures;
    this.bar = [];
    for (let i = 0, k = 0; i < this.perf.length; i++) {
      while (k + 1 < bars.length && bars[k + 1].perfBeat <= this.perf[i].perfBeat + 1e-6) k++;
      this.bar.push(k);
    }
    this.msPerBeat = 60000 / (score.tempoBpm || 100);
    this.gaps = [];
    this.wrongs = 1; this.groups = 25; // Vorwissen: ein falscher Ton auf 25 Anschläge
    this.range = null;
    this.odd = new Map(); // Takt → falsche Töne dort bisher: Immer dieselben sind falsch gelesene Noten oder ein Triller
    this.cut();
  }

  /** Übebereich wie beim Follower: Von seinem Ende wieder an den Anfang ist kein Abbruch. */
  setRange(from, to) { this.range = Number.isFinite(from) && Number.isFinite(to) ? [from, to] : null; }

  /** Die Stelle wurde von Hand gesetzt, oder das Zuhören beginnt oder endet: Was davor war, gehört nicht zum Folgenden. */
  cut() {
    if (this.held) this._settle();
    this.at = -1; this.time = this.last = NaN; this.cur = null; this.pending = []; this.held = null; this.ended = -1;
  }

  /** Regelmäßig aufrufen: Nach dem letzten Ton der Stelle kommt keiner mehr, der ihren letzten Takt abschließt. */
  tick(time) {
    if (this.at < 0 || !(time - this.last > this.o.endMs) || !this._isEnd(this.at)) return;
    const { cur } = this;
    if (this.held) this._settle();
    this._finish(cur, 0);
    this.ended = this.at;
    this.at = -1; this.cur = null;
  }

  /** Anschläge von a bis b, die der Spieler zu spielen hat: Wer nur eine Hand übt, überspringt die der anderen nicht. */
  _steps(a, b) {
    if (!this.who) return b - a;
    const key = String(this.who);
    if (!this.counts.has(key)) { let n = 0; this.counts.set(key, this.lines.map((ls) => (ls.some((l) => this.who.includes(l)) ? ++n : n))); }
    const n = this.counts.get(key);
    return n[b] - n[a] || Math.sign(b - a);
  }

  /** Der nächste (dir = 1) oder vorige (-1) Anschlag, den der Spieler zu spielen hat. */
  _next(i, dir = 1) {
    do i += dir; while (this.who && this.lines[i] && !this.lines[i].some((l) => this.who.includes(l)));
    return i;
  }

  /** Ist nach diesem Anschlag das Stück oder der Übebereich zu Ende? */
  _isEnd(i) {
    const here = this.perf[i].measureIndex, next = this.perf[this._next(i)]?.measureIndex;
    return next === undefined || (!!this.range && here === this.range[1] && next !== here);
  }

  /** Nach `follower.onNote(ev)` aufrufen. @param {{perfIndex:number, lost:boolean, lines?:string[]|null}} st */
  note(ev, st) {
    if (ev.type !== 'on') return;
    const r = st.perfIndex;
    this.who = st.lines || null;
    this.last = ev.time;
    if (this.at < 0) { if (r !== this.ended) this._start(r, ev.time); return; } // `ended`: der Follower steht noch am Ende
    const d = this._steps(this.at, r);
    // Kurz nach einem Sprung wieder dort, wo es vorher weiterging: Neu angesetzt hat niemand
    if (this.held && d && r >= this.held.at && this._steps(this.held.at, r) <= this.o.step) { this._resume(r, ev.time); return; }
    if (d > 0 && d <= this.o.step) this._on(r, ev);
    else if (d < -this.o.back || d > 0) this._jump(r, ev);
    else if (ev.source !== 'audio' && !this._fits(ev.pitch)) this.pending.push(ev.pitch);
  }

  _start(r, time) {
    this.at = r; this.time = time; this.pending = []; this.ended = -1;
    this.cur = { bar: this.bar[r], late: 0, beats: 0, wrong: [], groups: 1 };
  }

  /** Passt der Ton hierher, wenn auch etwas zu früh, zu spät oder in der falschen Oktave? */
  _fits(p) {
    const near = [this.at, 1, -1].flatMap((x, k, [at]) => (k ? [this._next(at, x), this._next(this._next(at, x), x)] : at));
    return near.some((i) => this.pitches[i]?.some((q) => (q - p) % 12 === 0));
  }

  /** Weiter im Stück. Die Zeit seit dem weitesten Anschlag zählt, Stottern dazwischen eingeschlossen. */
  _on(r, ev) {
    const beats = this.beat[r] - this.beat[this.at], gap = ev.time - this.time, due = beats * this.msPerBeat, steps = this._steps(this.at, r);
    if (this.held && (this.held.left -= steps) <= 0) this._settle();
    this.cur.wrong.push(...this.pending); // jetzt ist klar, dass sie noch hierher gehörten
    this.pending = [];
    if (this.bar[r] !== this.cur.bar) {
      this._finish(this.cur, 0);
      this.cur = { bar: this.bar[r], late: 0, beats: 0, wrong: [], groups: 0 };
    }
    this.cur.groups += steps;
    this.cur.beats += beats;
    // Vor einem Anschlag gezögert: Schwer ist der Takt, in den man nicht hineinkommt
    if (gap < this.o.restMs) this.cur.late = Math.max(this.cur.late, gap - due);
    if (beats >= 0.2 && gap > 40) {
      this.gaps.push(gap / beats);
      if (this.gaps.length > this.o.tempoGaps) this.gaps.shift();
      if (this.gaps.length >= 4) this.msPerBeat = median(this.gaps);
    }
    this.at = r; this.time = ev.time;
  }

  /** Woanders weiter. Ob das ein Neuansatz war, zeigt sich erst nach ein paar Anschlägen dort. */
  _jump(r, ev) {
    if (!this.held) this.held = { at: this.at, cur: this.cur, left: this.o.sure };
    this.held.left = this.o.sure;
    this.held.to = r;
    this._start(r, ev.time);
  }

  _resume(r, time) {
    this.cur = this.held.cur; this.at = this.held.at; this.held = null;
    if (this.bar[r] !== this.cur.bar) { this._finish(this.cur, 0); this.cur = { bar: this.bar[r], late: 0, beats: 0, wrong: [], groups: 0 }; }
    this.at = r; this.time = time; this.pending = [];
  }

  /** Der Sprung steht fest: zurück heißt neu angesetzt, es sei denn, die Stelle war zu Ende.
   *  Auch wer absichtlich immer wieder dasselbe übt, sagt damit, wo es hakt. */
  _settle() {
    const { at, cur, to } = this.held, here = this.perf[at].measureIndex, there = this.perf[to].measureIndex;
    this.held = null;
    // Von einem Takt in den gedruckt folgenden: nur ein anderer Durchgang der Wiederholung
    this._finish(cur, to < at && !this._isEnd(at) && there !== here + 1 ? BROKE : 0);
  }

  _finish({ bar, late, beats, wrong, groups }, what) {
    const o = this.o, mi = this.perf[this.bar.indexOf(bar)].measureIndex;
    const known = this.odd.get(mi) || new Set(), fresh = wrong.filter((p) => !known.has(p)).length;
    for (const p of wrong) known.add(p);
    if (wrong.length) this.odd.set(mi, known);
    if (late > Math.max(o.slowMs, o.slowShare * Math.min(beats, 2) * this.msPerBeat)) what |= SLOW;
    if (fresh >= o.wrongMin && fresh > o.wrongOver * groups * (this.wrongs / this.groups)) what |= WRONG;
    this.wrongs += fresh; this.groups += groups;
    this.onBar(mi, what);
  }
}

// ---------------------------------------------------------------------------------------------
// Merken: je Takt eine Zeichenkette, eine Ziffer je Mal, das neueste hinten

/** @param {Record<number,string>} bars  wird an Ort und Stelle ergänzt */
export function remember(bars, measureIndex, what) { bars[measureIndex] = ((bars[measureIndex] || '') + (what & 7)).slice(-KEPT); }

const PLACES = {
  fade: 0.9,       // ein Mal früher zählt so viel weniger
  calm: 3,         // so oft hintereinander ohne Stocken durch: sitzt, die Stelle fällt heraus
  weight: { [BROKE]: 1, [SLOW]: 0.7, [WRONG]: 0.7 },
  least: 2.5,      // so viel muss zusammenkommen: Einmal hängen bleiben ist noch keine schwere Stelle
  share: 0.35,     // … und so oft muss es dort haken, …
  over: 1.3,       // … öfter als sonst in diesem Stück
  most: 5,
};

/** Wie sehr es in einem Takt zuletzt gehakt hat; `n` ist, was höchstens zusammengekommen wäre. */
function trouble(list, p) {
  let sum = 0, n = 0;
  for (let k = list.length - 1, w = 1; k >= 0; k--, w *= p.fade) {
    const all = [BROKE, SLOW, WRONG].filter((bit) => +list[k] & bit).map((bit) => p.weight[bit]);
    if (all.length) sum += w * Math.min(1, Math.max(...all) + 0.2 * (all.length - 1));
    n += w;
  }
  return { sum, n };
}

/**
 * Die Stellen, an denen es am meisten hakt, die schwerste zuerst.
 * @param {Record<number,string>} bars  siehe `remember`
 * @returns {{from:number, to:number, score:number, broke:number, slow:number, wrong:number}[]}  notierte Takte, einschließlich;
 *   broke/slow/wrong: wie oft zuletzt
 */
export function hardPlaces(bars, opts = {}) {
  const p = { ...PLACES, ...opts };
  const all = Object.keys(bars).map(Number).sort((a, b) => a - b).map((m) => ({ m, list: bars[m], ...trouble(bars[m], p) }));
  const total = all.reduce((a, x) => ({ sum: a.sum + x.sum, n: a.n + x.n }), { sum: 0, n: 0 });
  const usual = total.n ? total.sum / total.n : 0;
  const hard = all.filter((x) => !x.list.endsWith('0'.repeat(p.calm)) && x.sum >= p.least && x.sum / x.n >= Math.max(p.share, Math.min(0.75, p.over * usual)));
  const out = [];
  for (const x of hard) {
    const count = (bit) => [...x.list].filter((v) => +v & bit).length;
    const one = { from: x.m, to: x.m, score: x.sum * (x.sum / x.n), broke: count(BROKE), slow: count(SLOW), wrong: count(WRONG) };
    const prev = out.at(-1);
    if (prev && x.m === prev.to + 1 && x.m - prev.from < 4) {
      prev.to = x.m;
      for (const k of ['broke', 'slow', 'wrong']) prev[k] += one[k];
      prev.score = Math.max(prev.score, one.score);
    } else out.push(one);
  }
  return out.sort((a, b) => b.score - a.score).slice(0, p.most);
}

/**
 * Ist das Stück noch neu? Dann ist überall etwas schwer, und einzelne Stellen zu nennen hilft niemandem. Es ist neu, bis
 * mindestens die Hälfte aller Takte geläufig ist: dreimal gespielt, davon zuletzt höchstens einmal mit Stocken.
 * @param {{n:number, bars:Record<number,string>}} practice  n: Zahl der notierten Takte
 */
export function stillNew({ n, bars }) {
  const fluent = Object.values(bars).filter((list) => list.length >= 3 && [...list.slice(-3)].filter((v) => v !== '0').length <= 1);
  return fluent.length * 2 < n;
}

/** Was davon gezeigt wird: die schweren Stellen, sobald das Stück nicht mehr neu ist. @param {object} practice  wie `stillNew` */
export const placesToShow = (practice) => (stillNew(practice) ? [] : hardPlaces(practice.bars));

// ---------------------------------------------------------------------------------------------
// Eine Stelle üben, bis sie sitzt

/** So oft hintereinander ohne Stocken, dann sitzt die Stelle. */
export const CLEAN = 3;

export class Drill {
  /** @param {number[]} bars  die Takte des Übebereichs, in denen etwas zu spielen ist, der Reihe nach */
  constructor(bars) { this.bars = bars; this.clean = 0; this._again(); }
  _again() { this.open = new Set(this.bars); this.ok = true; }

  /** Meldung von `PracticeLog`. @returns {boolean} hat sich die Anzeige geändert? */
  bar(measureIndex, what) {
    if (!this.bars.includes(measureIndex)) return false;
    const before = this.clean;
    if (what) { this.clean = 0; this.ok = false; }
    this.open.delete(measureIndex);
    if (what & BROKE) this._again();
    else if (measureIndex === this.bars.at(-1)) {
      if (this.ok && !this.open.size) this.clean++;
      this._again();
    }
    return this.clean !== before;
  }

  get done() { return this.clean >= CLEAN; }
}
