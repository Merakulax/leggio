/**
 * Leggio – „Fallende Tasten“, der rechnende Teil: aus den Noten wird eine Bahn mit Zeiten, und ein Spiel darauf entscheidet, was
 * getroffen ist. Ohne DOM, läuft auch in Node. Bild und Bedienung: src/ui/falling.js.
 *
 * Zwei Spielarten:
 *   wait   die Bahn geht mit: Sie richtet sich nach den gespielten Tönen und hält erst an, wenn eine Note deutlich ausbleibt
 *   flow   die Bahn läuft im Tempo durch, gezählt wird, was rechtzeitig kam
 */
import { staffOf } from '../score/sublines.js';
import { swingWarp } from '../score/swing.js';
import { tempoWarp } from '../score/tempomap.js';

const LEAD_MS = 2600;      // so lange fällt die erste Note, bevor sie ankommt
const TAIL_MS = 900;       // nach dem letzten Ton, bevor abgerechnet wird
const WINDOW_MS = 180;     // „Im Tempo“: so weit daneben zählt noch
const EXACT_MS = 70;       // … und bis hier heißt es „Genau“
const EARLY_MS = 1200;     // „Wartet“: ist die nächste Note noch weiter weg, zählt eine fremde Taste nicht als falsch
const STUCK_MS = 1200;     // „Wartet“: länger stillgestanden ist gestockt
const LATE_POINTS = 0.6;   // „Wartet“: so viel zählt ein Griff, der stockte. Wer alles findet, bekommt immer einen Stern
const CATCH_UP = 6;        // „Wartet“: wer schneller ist als das Tempo, den holt die Bahn höchstens so viel schneller ein
const EAR_CATCH_UP = 2.5;  // … übers Mikrofon ruhiger, denn der Griff kann verhört sein
/**
 * „Wartet“, damit die Bahn nicht an jeder Note ruckt: Eine Note darf `hold` ms über die Tasten hinauslaufen, bevor die Bahn
 * binnen `brake` ms bremst und dann in `back` ms zur Note zurückgleitet. Kommt der Ton in dieser Zeit, läuft sie einfach weiter.
 * Übers Mikrofon ist `hold` länger, weil die Erkennung einen Anschlag erst nach 110 bis 230 ms meldet.
 */
const GLIDE = { hold: 80, earHold: 240, brake: 110, back: 260, pull: 130, ease: 45 };
/**
 * „Geht mit“: So stark zieht ein Griff das Tempo zu sich, und in diesen Grenzen bleibt es, bezogen auf das eingestellte.
 * Übers Mikrofon nie darüber: Dort macht sonst jeder zu Unrecht gezählte Ton die Bahn schneller, und der nächste kommt noch früher
 */
const FOLLOW = { weight: 0.3, jump: 1.6, min: 0.25, max: 1.6, earMax: 1, gapMs: 150 };
/** „Im Tempo“ übers Mikrofon: Liegen alle gleich weit daneben, geht die Uhr des Mikrofons falsch, nicht der Mensch */
const SHIFT = { hits: 6, keep: 12, max: 150 };

/**
 * Was übers Mikrofon anders ist: Töne kommen später an, und in Akkorden überhört die Erkennung einzelne. Gemessen mit
 * tools/eval-fallend.mjs (docs/MITHOEREN.md, „Fallende Tasten“).
 *   share, least  dieser Teil des Griffs muss zu hören sein, bei Akkorden und zwei Händen mindestens so viele Töne;
 *                 klang sonst nichts Fremdes mit, reicht der Teil
 *   quiet, recall so viel leiser (Stufen von `velocity`, zwei je dB) als die letzten Anschläge: kein Ton, sondern Klopfen, Rascheln, Nachklang
 *   near, nearMs  fehlt ein Ton, und klang gleichzeitig eine Taste höchstens so viele Halbtöne daneben, war es ein anderer Griff
 *   sameMs        so dicht nach dem fertigen Griff gehört ein Ton noch zu ihm
 *   ahead         so viele Griffe voraus wird gesucht, wenn jemand weiterspielt, obwohl ein Griff überhört wurde
 */
const EAR = { windowMs: 220, lagMs: 300, share: 0.5, least: 2, quiet: 40, recall: 8, near: 2, nearMs: 250, sameMs: 60, ahead: 8 };
/** So viele von `all` Tönen eines Griffs muss das Mikrofon gehört haben */
const needed = (all, clean) => Math.min(all, Math.max(clean ? 1 : EAR.least, Math.ceil(all * EAR.share)));

/** Notenzeilen, die etwas zu spielen haben, von oben nach unten: am Klavier rechte und linke Hand. */
export function staffLines(score) {
  const out = new Set();
  for (const ev of score.events) for (const l of ev.lines || []) out.add(staffOf(l));
  return [...out].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/** Rechte und linke Hand unter den Zeilen, auch wenn Gesang oder andere Instrumente dabei sind; sonst leer. */
export function handLines(lines) {
  if (lines.length === 2) return lines;
  const parts = [...new Set(lines.map((l) => l.split('/')[0]))].map((p) => lines.filter((l) => l.split('/')[0] === p)).filter((l) => l.length === 2);
  return parts.length === 1 ? parts[0] : [];
}

/**
 * @param {object} score  Score-Modell (musicxml.js)
 * @param {object} [o]
 * @param {number} [o.bpm]      Viertel pro Minute
 * @param {number} [o.speed]    1 = im Tempo, 0.5 = halb so schnell
 * @param {string[]|null} [o.lines]  nur diese Notenzeilen spielt der Mensch, null = alle
 * @param {[number,number]|null} [o.range]  notierte Takte, einschließlich
 * @param {number} [o.from]     ab dieser Stelle im Ablauf
 * @param {boolean} [o.steady]  Tempowechsel auslassen
 * @param {object} [o.swing]
 * @returns {{groups:object[], bars:{t:number, measureIndex:number}[], end:number, low:number, high:number, timeOf:(perfBeat:number)=>number}}
 *   groups: { t, perfIndex, measureIndex, notes: [{ pitch, t, dur, line, mine }], extras }, Zeiten in ms, die erste Note bei LEAD_MS
 *   extras: Tasten, die dort als Vorschlag oder Verzierung vorkommen dürfen; verlangt werden sie nicht
 */
export function buildTrack(score, { bpm = score.tempoBpm || 100, speed = 1, lines = null, range = null, from = 0, steady = false, swing = null } = {}) {
  const byId = new Map(score.events.map((e) => [e.id, e])), perf = score.performance;
  const inside = (p) => !range || (p.measureIndex >= range[0] && p.measureIndex <= range[1]);
  let a = Math.max(0, from);
  while (a < perf.length && !inside(perf[a])) a++;
  let b = a;
  while (b < perf.length && inside(perf[b])) b++;
  const none = { groups: [], bars: [], end: 0, low: 60, high: 72, timeOf: () => 0 };
  if (a >= b) return none;

  const warp = steady ? null : tempoWarp(score), sway = swingWarp(score, swing), ms = 60000 / (bpm * speed);
  const at = (beat) => { const x = sway ? sway.at(beat) : beat; return (warp ? warp.at(x) : x) * ms; };
  const zero = at(perf[a].perfBeat) - LEAD_MS, timeOf = (beat) => at(beat) - zero;
  const groups = [];
  let low = 127, high = 0;
  for (let i = a; i < b; i++) {
    const p = perf[i], ev = byId.get(p.eventId), t = timeOf(p.perfBeat);
    if (!ev?.pitches.length) continue;
    const notes = ev.pitches.map((pitch, k) => {
      const on = (ev.shared?.[k]?.map((o) => o.line) || [ev.lines?.[k] || '0/1']).map(staffOf), own = lines && on.find((l) => lines.includes(l));
      low = Math.min(low, pitch); high = Math.max(high, pitch);
      return { pitch, t, dur: Math.max(60, timeOf(p.perfBeat + (ev.lens?.[k] || 1)) - t), line: own || on[0], mine: !lines || !!own, state: '' };
    });
    const turned = ev.pitches.filter((_, k) => ev.ornaments?.[k]).flatMap((x) => [x - 2, x - 1, x + 1, x + 2]);
    groups.push({ t, perfIndex: i, measureIndex: p.measureIndex, notes, extras: new Set([...(ev.graces || []).flat(), ...turned]) });
  }
  if (!groups.length) return none;
  const last = groups.at(-1), until = perf[b]?.perfBeat ?? Infinity;
  // Ab dem Takt, in dem es losgeht, auch wenn er mit einer Pause beginnt
  const start = score.performanceMeasures.findLast((m) => m.perfBeat <= perf[a].perfBeat + 1e-6)?.perfBeat ?? 0;
  const bars = score.performanceMeasures.filter((m) => m.perfBeat >= start - 1e-6 && m.perfBeat < until - 1e-6 && inside(m))
    .map((m) => ({ t: timeOf(m.perfBeat), measureIndex: m.measureIndex, perfBeat: m.perfBeat }));
  return { groups, bars, end: last.t + Math.max(...last.notes.map((n) => n.dur)) + TAIL_MS, low, high, timeOf };
}

/**
 * Akkordnamen an ihre Stelle auf der Bahn legen.
 * @param {ReturnType<typeof buildTrack>} track
 * @param {{from:{measureIndex:number, beat:number}}[]|null} list  Funde aus harmony.js
 */
export const placeChords = (track, list) => (list ? track.bars.flatMap((bar) => list.filter((f) => f.from.measureIndex === bar.measureIndex)
  .map((f) => ({ t: track.timeOf(bar.perfBeat + f.from.beat), chord: f }))) : []);

export class FallingGame {
  /**
   * @param {ReturnType<typeof buildTrack>} track
   * @param {object} [o]
   * @param {'wait'|'flow'} [o.mode]
   * @param {boolean} [o.ear]        gehört wird übers Mikrofon
   * @param {boolean} [o.follow]     „Wartet“: das Tempo passt sich dem an, wie schnell gespielt wird
   * @param {boolean} [o.anyOctave]  Akkorde aus einem Songtext: Jede Lage gilt
   * @param {(name:'hit'|'miss'|'wrong'|'pass', x:object) => void} [o.on]
   *   hit: { note, grade: 'exact'|'good', late: ms }, miss: { note }, wrong: { pitch }, pass: { note } (Ton der anderen Hand ist dran)
   */
  constructor(track, { mode = 'wait', ear = false, follow = false, anyOctave = false, on = () => {} } = {}) {
    Object.assign(this, { track, mode, ear, follow, anyOctave, on });
    this.window = ear ? EAR.windowMs : WINDOW_MS;
    this.mine = track.groups.filter((g) => g.notes.some((n) => n.mine));
    for (const g of track.groups) { g.done = false; g.stood = 0; g.slips = 0; for (const n of g.notes) n.state = ''; }
    this.pos = 0;
    this.last = null;      // Uhrzeit des letzten Bilds, null = steht
    this.seen = 0;         // … auch wenn es steht
    this.tempo = 1;        // beim Spielen umgestellt, bezogen auf das Tempo der Bahn
    this.rate = 1;         // „Geht mit“: so schnell wird wirklich gespielt, bezogen darauf
    this.moving = 1;       // „Wartet“: Bahn-ms je ms, geglättet
    this.mark = null;      // „Wartet“: zuletzt gespielter Griff { t: auf der Bahn, at: Uhrzeit }
    this.lates = [];       // „Im Tempo“, Mikrofon: wie weit die letzten Treffer danebenlagen
    this.next = 0;         // erste offene Gruppe in `mine`
    this.passed = 0;       // Gruppen, deren fremde Töne schon klangen
    this.struck = -1e9;    // Anschlagszeit, mit der die letzte Gruppe fertig war
    this.fresh = null;     // Mikrofon: letzter passender Anschlag, über den noch nicht entschieden ist
    this.strange = [];     // Mikrofon: was seit dem letzten Griff nicht passte
    this.strikes = [];     // … und die letzten Anschläge { time, pitches }, auch die passenden
    this.loud = [];        // … und wie laut die letzten waren { time, v }
    this.points = 0;
    this.stats = { total: this.mine.reduce((n, g) => n + (mode === 'wait' ? 1 : g.notes.filter((x) => x.mine).length), 0), done: 0, good: 0, skipped: 0, wrong: 0, streak: 0, best: 0 };
  }

  get over() { return this.pos >= this.track.end; }
  /** Gruppe, an der es weitergeht, oder null */
  get current() { return this.mine[this.next] || null; }
  /** „Wartet“: Steht die Bahn gerade? Dann seit wie vielen ms */
  get standing() { return this.mode === 'wait' ? this.current?.stood || 0 : 0; }
  /** … so lange, dass es kein normaler Anschlag mehr ist: Erst dann soll das Bild umschalten */
  get waiting() { return this.standing > this._hold + GLIDE.brake; }
  get _hold() { return this.ear ? GLIDE.earHold : GLIDE.hold; }
  /** Bahn-ms je ms, eingestellt mal mitgegangen */
  get pace() { return this.tempo * this.rate; }
  /** So viel kommt vom Mikrofon alles zu spät, ms */
  get shift() { const a = [...this.lates].sort((x, y) => x - y); return a.length < SHIFT.hits ? 0 : Math.max(-SHIFT.max, Math.min(SHIFT.max, a[a.length >> 1])); }

  /** Beim Spielen schneller oder langsamer. @param {number} tempo  1 = so, wie die Bahn gebaut ist */
  setTempo(tempo) {
    if (this.mark) this.mark = { t: this._goal(this.last ?? this.seen), at: this.last ?? this.seen, soft: true };
    this.tempo = tempo; this.rate = 1; this.lates = [];
  }
  /** Wofür es Sterne gibt, 0..1; „Im Tempo“ zählen falsche Tasten dagegen, sonst gewönne, wer auf alles drückt */
  get share() { const s = this.stats, all = s.done + (this.mode === 'flow' ? s.wrong : 0); return all ? this.points / all : 0; }

  pause() { this.last = null; }

  /** Je Bild aufrufen. @param {number} now  ms, dieselbe Uhr wie `ev.time` */
  advance(now) {
    if (this.last === null && this.mark) this.mark.at += now - this.seen; // angehalten vergeht keine Zeit
    const dt = this.last === null ? 0 : Math.max(0, now - this.last);
    this.last = this.seen = now;
    if (this.mode === 'flow') {
      this.pos += dt * this.tempo;
      const late = (this.window + (this.ear ? EAR.lagMs : 0) + Math.max(0, this.shift)) * this.tempo;
      while (this.current && this.pos > this.current.t + late) this._close(this.current);
    } else {
      this._glide(now, dt);
      this._settle();
    }
    this._pass();
  }

  /** Wo die Bahn stünde, wenn ab dem letzten Griff im selben Tempo weitergespielt würde */
  _goal(now) { return this.mark ? this.mark.t + (now - this.mark.at) * this.pace : this.pos; }

  /** „Wartet“: der gespielten Stelle weich nachfahren, statt an jeder Note zu halten und zu springen */
  _glide(now, dt) {
    if (!dt) return;
    const g = this.current, { pace } = this;
    this.mark ||= { t: this.pos, at: now - dt };
    let goal = this._goal(now), max = (this.ear ? EAR_CATCH_UP : CATCH_UP) * pace, flow = pace; // flow: so schnell bewegt sich das Ziel selbst
    if (g && goal > g.t) {
      g.stood += Math.min(dt, (goal - g.t) / pace);
      const over = (goal - g.t) / pace, hold = this._hold, { brake, back } = GLIDE;
      // laufen lassen, bremsen, zurück an die Note
      const x = over <= hold ? over : hold + brake * (1 - Math.exp(-(over - hold) / brake)), home = Math.max(0, over - hold - 2 * brake);
      goal = g.t + x * pace * Math.exp(-((home / back) ** 2));
      flow = over <= hold ? pace : home ? 0 : pace * Math.exp(-(over - hold) / brake);
      max = pace * 2;
    }
    const want = Math.max(-0.6 * pace, Math.min(max, (goal - this.pos) / GLIDE.pull + flow));
    this.moving += (want - this.moving) * (1 - Math.exp(-dt / GLIDE.ease));
    let to = this.pos + this.moving * dt;
    // nie an der offenen Note vorbei, und nach einer langen Lücke im Bild nicht übers Ziel
    if (g) to = Math.min(to, Math.max(g.t + (this._hold + GLIDE.brake) * pace, this.pos));
    if (this.moving * dt > 200 && to > goal) to = Math.max(this.pos, goal);
    this.pos = to;
  }

  /** Töne der anderen Hand, die jetzt dran sind. Liegen sie mit eigenen zusammen, klingen sie erst mit diesen. */
  _pass() {
    const { groups } = this.track;
    while (this.passed < groups.length && groups[this.passed].t <= this.pos + 5) { // die Bahn gleitet an eine Note heran und steht dann um Bruchteile davor
      const g = groups[this.passed];
      if (this.mode === 'wait' && !g.done && g.notes.some((n) => n.mine)) return;
      for (const note of g.notes) if (!note.mine) this.on('pass', { note });
      this.passed++;
    }
  }

  /** Ein Ton kam. @param {{pitch:number, time:number, velocity?:number}} ev  time: Anschlag, nicht Meldung */
  press(ev) {
    if (this.ear && this._faint(ev)) return;
    return this.mode === 'flow' ? this._pressFlow(ev) : this._pressWait(ev);
  }

  /**
   * Mikrofon: viel leiser als zuletzt gespielt? Die Erkennung meldet erwartete Töne auch in Geräuschen. Gemessen an den letzten Anschlägen,
   * auch den verworfenen: Wer wirklich so leise weiterspielt, wird nach ein paar Griffen wieder gehört.
   */
  _faint({ time, velocity }) {
    if (!velocity) return false;
    const last = this.loud.at(-1);
    if (last && time < last.time + EAR.sameMs) last.v = Math.max(last.v, velocity); else this.loud = [...this.loud, { time, v: velocity }].slice(-EAR.recall - 1);
    const old = this.loud.slice(0, -1).map((x) => x.v).sort((a, b) => a - b);
    return old.length > 0 && velocity < old[old.length >> 1] - EAR.quiet;
  }

  _fits(note, pitch) { return note.pitch === pitch || (this.anyOctave && (note.pitch - pitch) % 12 === 0); }
  _open(g) { return g.notes.filter((n) => n.mine && !n.state); }

  /** Gehört die Taste zu einem Vorschlag oder Triller hier oder beim Griff davor? */
  _extra(i, pitch) { return [this.mine[i - 1], this.mine[i]].some((g) => g?.extras?.has(pitch)); }

  _pressWait({ pitch, time }) {
    const g = this.current;
    if (!g) return;
    const own = g.notes.filter((n) => n.mine);
    // Nachzügler des vorigen Griffs: Tiefe Töne meldet das Mikrofon später, angeschlagen wurden sie mit ihm
    if (this.ear && time < this.struck + EAR.sameMs) return;
    if (this.ear) this._remember(pitch, time);
    const hits = own.filter((n) => !n.state && this._fits(n, pitch));
    if (!hits.length) {
      if (own.some((n) => this._fits(n, pitch))) { if (this.ear) this.fresh = Math.max(this.fresh ?? 0, time); return; } // schon getroffen, noch einmal gedrückt
      if (g.t - this.pos > EARLY_MS || this._extra(this.next, pitch)) return;
      if (this.ear) { this.strange.push({ pitch, time }); } else { g.slips++; this.stats.wrong++; }
      this.on('wrong', { pitch });
      return;
    }
    for (const note of hits) { note.state = 'hit'; this.on('hit', { note, grade: 'exact', late: 0 }); }
    if (this.ear) this.fresh = Math.max(this.fresh ?? 0, time);
    else if (this._enough(g)) { this.struck = time; this._finish(g); }
  }

  /** Mikrofon: Alle Töne eines Anschlags kommen auf einmal, der falsche vielleicht zuletzt. Deshalb entscheidet erst das nächste Bild. */
  _settle() {
    if (this._overheard()) return;
    const g = this.current, at = this.fresh;
    this.fresh = null;
    if (!g || at === null || !this._enough(g, !this.strange.some((x) => x.time >= at - EAR.nearMs)) || this._beside(g, at)) return;
    this.struck = at; this.strange = [];
    this._finish(g);
  }

  _remember(pitch, time) {
    const last = this.strikes.at(-1);
    if (last && time < last.time + EAR.sameMs) last.pitches.add(pitch); else this.strikes = [...this.strikes.slice(-2), { time, pitches: new Set([pitch]) }];
  }

  /**
   * Mikrofon: Ein Griff wurde überhört, und der Mensch spielt weiter. Passen die letzten zwei Anschläge zu zwei Griffen hintereinander
   * (weiter weg: drei), geht die Bahn mit, statt an dem überhörten hängen zu bleiben.
   */
  _overheard() {
    const { strikes, mine, next } = this;
    if (strikes.length < 2 || strikes.at(-1).time <= this.struck) return false;
    const like = (g, x) => { const names = (list) => new Set(list.map((n) => (this.anyOctave ? n.pitch % 12 : n.pitch))).size, own = g.notes.filter((n) => n.mine); return names(own.filter((n) => [...x.pitches].some((p) => this._fits(n, p)))) >= needed(names(own), false); };
    const same = (a, b) => [...a.pitches].every((p) => b.pitches.has(p));
    for (let j = next + 2; j < Math.min(mine.length, next + EAR.ahead); j++) {
      const n = j > next + 2 ? 3 : 2, last = strikes.slice(-n), groups = mine.slice(j - n + 1, j + 1);
      if (last.length < n || last[0].time <= this.struck || !groups.every((g, i) => like(g, last[i])) || last.slice(1).some((x, i) => same(x, last[i]))) continue;
      const pace = (groups.at(-1).t - groups[0].t) / (last.at(-1).time - last[0].time) / this.pace;
      if (pace < 0.45 || pace > 2.2) continue;
      while (this.next < j) { this.struck = last.at(-1).time - (mine[j].t - this.current.t) / this.pace; this._finish(this.current); }
      this.struck = last.at(-1).time; this.fresh = null; this.strange = [];
      this._finish(mine[j]);
      return true;
    }
    return false;
  }

  /** Fehlt ein Ton, und klang gerade eine Taste dicht daneben? Dann war es ein anderer Griff (C-Dur statt c-Moll), nicht überhört. */
  _beside(g, at) {
    const off = (a, b) => { const d = Math.abs(a - b); return this.anyOctave ? Math.min(d % 12, 12 - (d % 12)) : d; };
    return this._open(g).some((n) => this.strange.some((x) => x.time >= at - EAR.nearMs && off(n.pitch, x.pitch) <= EAR.near));
  }

  /** Sind genug Töne da? Übers Mikrofon reicht ein Teil des Griffs. */
  _enough(g, clean = false) {
    const own = g.notes.filter((n) => n.mine), names = (list) => new Set(list.map((n) => (this.anyOctave ? n.pitch % 12 : n.pitch))).size;
    const all = names(own), hit = names(own.filter((n) => n.state === 'hit'));
    return hit >= (this.ear ? needed(all, clean) : all);
  }

  _finish(g) {
    for (const note of this._open(g)) { note.state = 'hit'; this.on('hit', { note, grade: 'exact', late: 0 }); }
    g.done = true;
    // Beim ersten Griff sucht man noch die Tasten, das ist kein Stocken
    const smooth = !g.slips && (g.stood <= STUCK_MS || this.next === 0);
    this._count(smooth, smooth ? 1 : LATE_POINTS);
    this._played(g, this.struck);
    this.next++;
    this._pass();
  }

  /** „Wartet“: Dieser Griff kam um `at`. Von hier läuft die Bahn weiter, bei „Geht mit“ so schnell, wie gespielt wird. */
  _played(g, at) {
    const was = this.mark, gap = was ? g.t - was.t : 0, took = was ? at - was.at : 0;
    if (this.follow && was && !was.soft && this.next > 0 && gap >= FOLLOW.gapMs && took > 0 && g.slips === 0) {
      const off = Math.max(1 / FOLLOW.jump, Math.min(FOLLOW.jump, gap / took / this.pace)); // eine lange Suche zählt nicht mehr als deutliches Zögern
      this.rate = Math.max(FOLLOW.min, Math.min(this.ear ? FOLLOW.earMax : FOLLOW.max, this.rate * off ** FOLLOW.weight));
    }
    this.mark = { t: g.t, at: was ? Math.max(was.at, at) : at };
  }

  /** „Wartet“: die Note auslassen, an der es nicht weitergeht. */
  skip() {
    const g = this.current;
    if (this.mode !== 'wait' || !g) return;
    for (const note of this._open(g)) { note.state = 'miss'; this.on('miss', { note }); }
    g.done = true;
    this.stats.skipped++;
    this.fresh = null; this.strange = [];
    this._count(false);
    this.mark = { t: Math.max(g.t, Math.min(this.pos, g.t + 200)), at: this.last ?? this.seen, soft: true };
    this.next++;
    this._pass();
  }

  _pressFlow({ pitch, time }) {
    // In ms, wie sie vergehen: p und jeder Abstand sind durch das Tempo geteilt
    const { tempo } = this, p = this.pos / tempo - (this.last === null ? 0 : this.last - time) - this.shift;
    let best = null, near = false;
    for (let i = this.next; i < this.mine.length && this.mine[i].t / tempo <= p + this.window; i++) {
      const g = this.mine[i], off = Math.abs(p - g.t / tempo);
      if (off > this.window) continue;
      const hits = g.notes.filter((n) => n.mine && this._fits(n, pitch));
      if (hits.some((n) => n.state)) near = true;
      const open = hits.filter((n) => !n.state);
      if (open.length && (!best || off < best.off)) best = { g, off, open };
    }
    if (!best) {
      if (near) return; // derselbe Ton noch einmal
      const i = this.mine.findIndex((g) => g.t / tempo > p), last = i < 0 ? this.mine.length - 1 : i;
      if (this._extra(last, pitch)) return;
      if (!this.ear) { this.stats.wrong++; this.stats.streak = 0; }
      this.on('wrong', { pitch });
      return;
    }
    const hit = (list) => { for (const note of list) { note.state = 'hit'; this._count(true); this.on('hit', { note, grade: best.off <= EXACT_MS ? 'exact' : 'good', late: p - best.g.t / tempo }); } };
    if (this.ear) this.lates = [...this.lates, p + this.shift - best.g.t / tempo].slice(-SHIFT.keep);
    hit(best.open);
    if (this.ear && this._enough(best.g)) hit(this._open(best.g));
  }

  /** „Im Tempo“: Die Zeit für diese Gruppe ist um. */
  _close(g) {
    for (const note of this._open(g)) { note.state = 'miss'; this._count(false); this.on('miss', { note }); }
    g.done = true;
    this.next++;
  }

  _count(ok, points = ok ? 1 : 0) {
    const s = this.stats;
    this.points += points;
    s.done++;
    if (ok) s.good++;
    s.streak = ok ? s.streak + 1 : 0;
    s.best = Math.max(s.best, s.streak);
  }
}

/** 0 bis 3 Sterne */
export const starsOf = (share) => (share >= 0.95 ? 3 : share >= 0.8 ? 2 : share >= 0.5 ? 1 : 0);

const BLACK = new Set([1, 3, 6, 8, 10]);
export const isBlack = (pitch) => BLACK.has(pitch % 12);

/**
 * Die Klaviatur unter der Bahn: ganze Oktaven um den Tonumfang, mindestens zwei. Ist Platz, kommen Oktaven dazu, abwechselnd
 * unten und oben, bis zum ganzen Klavier: So bleiben die Tasten schmal, und man erkennt die eigene Klaviatur wieder.
 * @param {number} [room]  so viele weiße Tasten passen hin
 * @returns {{keys:Map<number, {x:number, w:number, black:boolean}>, width:number, white:number}}  x und w in weißen Tasten
 */
export function keyboardFor(low, high, room = 0) {
  let a = Math.max(21, low - (low % 12)), b = Math.min(108, high + (11 - (high % 12)));
  while (b - a < 23) { if (a > 36) a -= 12; if (b - a < 23) b += 12; }
  const whites = (from, to) => { let n = 0; for (let p = from; p <= to; p++) if (!isBlack(p)) n++; return n; };
  for (let down = a - 21 > 108 - b, stuck = 0; stuck < 2; down = !down) {
    const from = down ? Math.max(21, a - 12) : a, to = down ? b : Math.min(108, b + 12);
    if ((from === a && to === b) || whites(from, to) > room) { stuck++; continue; }
    a = from; b = to; stuck = 0;
  }
  const keys = new Map();
  let white = 0;
  for (let p = a; p <= b; p++) {
    if (isBlack(p)) keys.set(p, { x: white - 0.3, w: 0.6, black: true });
    else { keys.set(p, { x: white, w: 1, black: false }); white++; }
  }
  return { keys, white };
}
