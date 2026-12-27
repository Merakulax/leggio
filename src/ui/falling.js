/**
 * Leggio – „Fallende Tasten“: die Noten fallen als Balken auf eine Klaviatur, gespielt wird, was unten ankommt.
 * Hier stehen Bild und Bedienung; was als getroffen gilt, entscheidet src/game/falling.js.
 *
 * Eine Karte in der Mitte ist zugleich Start, Pause und Ergebnis: Eingestellt wird nur dort, beim Spielen ist nichts im Weg.
 */
import { NoteBus } from '../core/bus.js';
import { buildTrack, FallingGame, handLines, isBlack, keyboardFor, placeChords, staffLines, starsOf } from '../game/falling.js';
import { Embers, glowDot, glowRect } from './glow.js';
import { lang, onLang, tr } from '../i18n.js';
import { chordName, noteName } from '../score/chords.js';

const SHOWN_MS = 2600;     // so viel Bahn ist über den Tasten zu sehen
const NARROW = 24;         // Pixel je weißer Taste
const FLASH_MS = 520, WORD_MS = 800;
const HELP_MS = 1500, STUCK_MS = 6000; // so lange steht die Bahn, bis Hilfe kommt, und bis man die Note auslassen kann
const BEST_KEY = 'leggio.fallend', BEST_MAX = 300;
/**
 * Je Notenzeile eine Familie: rechts warm, links kalt. Darin hat die weiße Taste den hellen Ton, die schwarze einen anderen, kräftigen.
 * Je Taste: Farbe, heller Kern, Schrift darauf
 */
const COLORS = [
  { white: ['#ffbe45', '#fff3cf', '#1c1300'], black: ['#ff7433', '#ffd9bd', '#1f0a00'] },
  { white: ['#62b5ff', '#dff1ff', '#04182b'], black: ['#8d62ff', '#e2d8ff', '#ffffff'] },
  { white: ['#5fe0a0', '#dcffec', '#04200f'], black: ['#17a37c', '#c4f5e6', '#ffffff'] },
  { white: ['#ff9fce', '#ffe6f3', '#2a0f1c'], black: ['#d64a96', '#ffd0e8', '#ffffff'] },
];
const RED = '#ff4057', GREEN = '#a8f0c4', GREY = '#575044', LINE = '#ffd98a';
const WIDTH_KEY = 'leggio.fallend.breite';  // gilt für dieses Gerät: { white: Pixel je weißer Taste, slide: weiße Tasten links vom Bild }
const KEY_MM = 23.5;       // eine weiße Taste am Klavier, die Oktave 164 bis 165 mm
const SLOW_MS = 27, SLOW_FRAMES = 80; // so lange im Schnitt je Bild: dann weniger Licht
const STEPS = [['C', 0], ['C', 1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];

/**
 * @param {HTMLElement} box  #fall
 * @param {object} app
 * @param {() => object|null} app.piece  { score, title, key, bpm, range, from, steady, swing, song, german, chords, hidden, spelled, sung, lesson } des offenen Stücks
 *   hidden: ausgeblendete Notenzeilen, spelled: `Takt|Ton` → { step, alter } wie gedruckt, sung: [{ measureIndex, beat, text }] eines eingefügten Lieds
 * @param {object} app.settings           `settings.falling` gehört diesem Modul
 * @param {() => void} app.persist
 * @param {(measureIndex:number) => string} app.label
 * @param {{kind:string, can:boolean}[]} app.inputs  'audio' | 'midi' | 'screen'
 * @param {(kind:string, bus:object) => Promise<{stop:() => void}>} app.listen  wirft einen Fehler mit fertigem Text
 * @param {object|null} app.synth
 * @param {() => Promise<void>} app.sound  Klang bereit machen
 * @param {(on:boolean) => void} app.onOpen
 * @param {(smooth:boolean, trial:boolean) => void} app.played  einmal ganz und mit beiden Händen durch; trial: nur am Bildschirm
 */
export function createFalling(box, app) {
  const $ = (s) => box.querySelector(s), canvas = $('canvas');
  let g2 = canvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const bus = new NoteBus();
  const own = { mode: 'wait', speed: 0.75, input: '', real: false, ...app.settings.falling };
  let piece = null, lines = [], hands = [], line = null; // hands: rechts und links, wenn man wählen kann; line: nur diese Hand, null = beide
  let game = null, track = null, chords = [], sung = [], board = null;
  let span = [0, 1];       // erste und letzte Stelle im Ablauf, die zu diesem Spiel gehört
  let state = '';          // '' zu | 'card' | 'starting' | 'play'
  let cardIs = 'start';    // 'start' | 'pause' | 'end'
  let begun = 0;           // Stelle im Ablauf, an der dieses Spiel begann
  let whole = true;        // … und seitdem lief es durch, ohne dass die Bahn neu gebaut wurde
  let changed = false;     // in der Pause etwas umgestellt: neue Bahn ab dem Takt, in dem man steht
  let input = null, turn = 0, raf = 0, resumeAt = 0;
  let size = { w: 0, h: 0 }, geo = null, first = 0;
  let flashes = [], words = [];
  const embers = new Embers();
  let back = null;         // Bahnen und Tasten in Ruhe, einmal gemalt
  let quality = 2, slow = 0, drawn = 0; // 2 alles, 1 ohne Glimmen und mit halber Auflösung, 0 ohne Schein
  let real = null;         // echte Breite, wie zuletzt eingestellt
  try { real = JSON.parse(localStorage.getItem(WIDTH_KEY)); } catch { /* unlesbar: neu einstellen */ }
  if (!(real?.white > 20 && real.white < 400 && Number.isFinite(real.slide))) real = null;
  const down = new Map();    // Taste → wie oft gerade gedrückt
  const fingers = new Map(); // Zeiger auf der gezeichneten Klaviatur → Ton
  let ringing = [];          // Töne der anderen Hand: { pitch, end }

  const save = () => { app.settings.falling = { ...own }; app.persist(); };
  /** So benannt, wie es in diesem Takt gedruckt ist; was dort nicht steht, wie meistens */
  const nameOf = (pitch, measureIndex) => { const [step, alter] = STEPS[pitch % 12]; return noteName(piece?.spelled?.get(`${measureIndex}|${pitch}`) || { step, alter }, piece?.german ?? lang() === 'de'); };
  const inputNow = () => { const can = (k) => app.inputs().find((i) => i.kind === k)?.can; return [own.input, app.settings.input, 'screen'].find((k) => k && can(k)); };
  /** [Farbe, Kern, Schrift] */
  const toneOf = (l, pitch) => colorOf(l)[isBlack(pitch) ? 'black' : 'white'];
  const colorOf = (l) => COLORS[(hands.includes(l) ? hands.indexOf(l) : hands.length + Math.max(0, lines.indexOf(l))) % COLORS.length];
  const ofAll = (n) => tr`${n} von ${game.stats.total}`;

  // ---- Auf und zu ----

  function open() {
    piece = app.piece();
    if (!piece || state) return false;
    lines = staffLines(piece.score);
    if (lines.some((l) => !piece.hidden.includes(l))) lines = lines.filter((l) => !piece.hidden.includes(l));
    hands = handLines(lines);
    line = null; begun = 0; game = null;
    state = 'card';
    box.hidden = false;
    app.onOpen(true);
    measure();
    preview(0);
    span = [track.groups[0]?.perfIndex ?? 0, track.groups.at(-1)?.perfIndex ?? 1];
    showCard('start');
    raf = requestAnimationFrame(frame);
    return true;
  }
  function close() {
    if (!state) return;
    turn++;
    fitting = false; grips.clear(); $('#fallFit').hidden = true;
    halt();
    state = ''; game = track = piece = null;
    cancelAnimationFrame(raf);
    box.hidden = true;
    app.onOpen(false);
  }
  /** Eingabe und Ton aus, das Bild bleibt */
  function halt() {
    input?.stop(); input = null;
    for (const r of ringing) app.synth?.noteOff(r.pitch);
    for (const p of fingers.values()) app.synth?.noteOff(p);
    ringing = []; fingers.clear(); down.clear();
    game?.pause();
  }

  function lay(from) {
    track = buildTrack(piece.score, { bpm: piece.bpm, speed: own.speed, lines: line ? [line] : hands.length ? hands : lines, range: piece.range, from, steady: piece.steady, swing: piece.swing });
    // Die Klaviatur richtet sich nach allem, was zu sehen ist, und bleibt beim Wechsel der Hand stehen. Nur wo die Tasten dann
    // zu schmal für einen Finger sind, zeigt sie allein, was man selbst spielt
    board = keyboardFor(track.low, track.high);
    if (own.real) board = keyboardFor(21, 108);
    const mine = track.groups.flatMap((g) => g.notes.filter((n) => n.mine).map((n) => n.pitch));
    if (!own.real && mine.length && size.w && size.w / board.white < NARROW) board = keyboardFor(mine.reduce((a, b) => Math.min(a, b)), mine.reduce((a, b) => Math.max(a, b)));
    chords = placeChords(track, piece.chords);
    sung = track.bars.flatMap((bar) => (piece.sung || []).filter((x) => x.measureIndex === bar.measureIndex).map((x) => ({ t: track.timeOf(bar.perfBeat + x.beat), text: x.text })));
    flashes = []; words = []; embers.clear(); first = 0;
    fit();
  }
  /** Hinter der Karte liegt schon die Bahn, die gleich kommt */
  function preview(from) {
    lay(from);
    game = new FallingGame(track, { mode: own.mode });
  }

  // ---- Karte ----

  const press = (b, on) => b.setAttribute('aria-pressed', String(on));
  /** Meldung auf der Karte. bad: Es ging schief, dann steht der Weg ohne Klavier gleich daneben */
  function report(text = '', bad = false) {
    $('#fallTrouble').textContent = text;
    $('#fallTrouble').classList.toggle('bad', bad);
    $('#fallScreen').hidden = !bad || inputNow() === 'screen';
  }
  function showCard(kind, trouble = '') {
    cardIs = kind;
    $('#fallCard').hidden = false;
    box.dataset.state = 'card';
    report(trouble, !!trouble);
    renderCard();
    $('#fallGo').focus({ preventScroll: true });
  }
  function renderCard() {
    if (!piece) return;
    const { score, range } = piece, end = cardIs === 'end', paused = cardIs === 'pause';
    $('#fallHead').textContent = end ? (own.mode === 'wait' && starsOf(game.share) ? tr('Geschafft!') : tr('Zu Ende!')) : paused ? tr('Angehalten') : tr('Fallende Tasten');
    $('#fallIntro').hidden = cardIs !== 'start';
    $('#fallResult').hidden = !end;
    for (const b of box.querySelectorAll('[data-fall-mode]')) press(b, b.dataset.fallMode === own.mode);
    for (const b of box.querySelectorAll('[data-fall-speed]')) press(b, Number(b.dataset.fallSpeed) === own.speed);
    $('#fallHands').hidden = !hands.length;
    if (hands.length) for (const b of box.querySelectorAll('[data-fall-hand]')) press(b, (hands[b.dataset.fallHand] ?? null) === line);
    for (const b of box.querySelectorAll('[data-fall-size]')) press(b, (b.dataset.fallSize === 'real') === own.real);
    $('#fallFitOpen').hidden = !own.real;
    const kind = inputNow(), can = new Map(app.inputs().map((i) => [i.kind, i.can]));
    for (const b of box.querySelectorAll('[data-fall-input]')) { b.hidden = !can.has(b.dataset.fallInput); b.disabled = !can.get(b.dataset.fallInput); press(b, b.dataset.fallInput === kind); }
    $('#fallInputSay').textContent = { audio: tr('Leggio hört dein Klavier über das Mikrofon.'), midi: tr('Verbinde dein E-Piano mit einem USB-Kabel.'), screen: piece.lesson ? tr('Zum Ausprobieren ohne Klavier: Tipp die Tasten unten im Bild an. Im Kurs zählt ein Schritt erst am Klavier.') : tr('Zum Ausprobieren ohne Klavier: Tipp die Tasten unten im Bild an.') }[kind];
    $('#fallRange').hidden = !range;
    if (range) $('#fallRange').textContent = range[0] === range[1] ? tr`Nur Takt ${app.label(range[0])}, dein Übebereich.` : tr`Nur Takt ${app.label(range[0])} bis ${app.label(range[1])}, dein Übebereich.`;
    $('#fallGo span').textContent = paused ? tr('Weiterspielen') : end ? tr('Noch einmal') : tr('Los');
    // Zweite Taste: von vorn, ab der Stelle im Blatt, oder langsamer
    const here = barStart(piece.from), second = $('#fallSecond');
    const slower = end && game.share < 0.8 && own.speed > 0.5;
    second.hidden = !(paused || slower || (cardIs === 'start' && !range && here > 0));
    second.textContent = paused ? tr('Von vorn') : slower ? tr('Langsamer noch einmal') : tr`Ab Takt ${app.label(score.performance[here]?.measureIndex ?? 0)}`;
    if (end) renderResult();
  }
  function renderResult() {
    const { stats, share } = game, stars = starsOf(share), wait = own.mode === 'wait';
    $('#fallStars').replaceChildren(...[0, 1, 2].map((i) => Object.assign(document.createElement('i'), { textContent: '★', className: i < stars ? 'on' : '' })));
    $('#fallStars').setAttribute('aria-label', stars === 1 ? tr('1 von 3 Sternen') : tr`${stars} von 3 Sternen`);
    $('#fallShare').textContent = wait ? tr`${ofAll(stats.good)} Griffen ohne Stocken` : tr`${ofAll(stats.good)} Tönen getroffen`;
    const more = [];
    if (stats.best > 1) more.push(wait ? tr`Längste Serie: ${stats.best} Griffe am Stück` : tr`Längste Serie: ${stats.best} Töne am Stück`);
    if (stats.wrong) more.push(stats.wrong === 1 ? tr('1 falsche Taste') : tr`${stats.wrong} falsche Tasten`);
    if (stats.skipped) more.push(tr`${stats.skipped} übersprungen`);
    if (record.say) more.push(record.say);
    if (wait && stars < 3) more.push(tr('Mehr Sterne gibt es, wenn du drückst, sobald die Note die gelbe Linie berührt.'));
    $('#fallMore').replaceChildren(...more.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  }

  let record = { say: '' };
  /** Rekord je Stück, Spielart, Hand und Tempo; nur wer von vorn bis hinten durch ist */
  function keepRecord() {
    record = { say: '' };
    if (begun > 0 || !whole || piece.range || !piece.key) return;
    const what = [own.mode, line || '', own.speed].join('|'), now = game.stats.good;
    let all = {};
    try { all = JSON.parse(localStorage.getItem(BEST_KEY)) || {}; } catch { /* unlesbar: neu anfangen */ }
    const { [piece.key]: mine = {}, ...rest } = all, before = mine[what];
    if (before !== undefined) record.say = now > before ? tr`Neuer Rekord, vorher ${ofAll(before)}` : tr`Dein Rekord: ${ofAll(before)}`;
    if (before !== undefined && now <= before) return;
    try { localStorage.setItem(BEST_KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest), [piece.key, { ...mine, [what]: now }]].slice(-BEST_MAX)))); } catch { /* voll: dann ohne Rekord */ }
  }

  /** Erster Anschlag des gespielten Takts, in dem Stelle `i` liegt */
  function barStart(i) {
    const { performance: perf, performanceMeasures: bars } = piece.score, bar = bars.findLast((b) => b.perfBeat <= (perf[i]?.perfBeat ?? 0) + 1e-6);
    return Math.max(0, perf.findIndex((p) => p.perfBeat >= (bar?.perfBeat ?? 0) - 1e-6));
  }

  function choose(change) {
    Object.assign(own, change);
    save();
    changed = true;
    if (cardIs === 'start') preview(0);
    if (cardIs === 'end') { cardIs = 'start'; preview(0); }
    report();
    fit();
    renderCard();
  }

  // ---- Spielen ----

  /** @param {number|null} from  Stelle im Ablauf, null = weiter, wo es steht */
  async function start(from) {
    if (state !== 'card') return;
    const mine = ++turn, kind = inputNow();
    state = 'starting';
    report(kind === 'audio' ? tr('Mikrofon startet …') : tr('Klang wird geladen …'));
    let got = null;
    try {
      if (kind !== 'audio') await app.sound(); // übers Mikrofon bleibt Leggio still, sonst hörte es sich selbst
      got = kind === 'screen' ? { stop() {} } : await app.listen(kind, bus);
    } catch (e) {
      if (mine !== turn) return;
      state = 'card';
      report(e.message, true);
      return;
    }
    if (mine !== turn) { got?.stop(); return; }
    input = got;
    const go = from === null && changed ? barStart(game.current?.perfIndex ?? 0) : from, fresh = go !== null;
    if (fresh) {
      whole = from !== null;
      if (whole) begun = from;
      lay(go);
      if (!track.groups.some((g) => g.notes.some((n) => n.mine))) {
        halt(); state = 'card';
        report(tr('Diese Hand hat hier nichts zu spielen.'), false);
        return;
      }
      game = new FallingGame(track, { mode: own.mode, ear: kind === 'audio', anyOctave: !!piece.song, on: happened });
    }
    changed = false;
    state = 'play';
    box.dataset.state = 'play';
    box.dataset.input = kind;
    $('#fallCard').hidden = true;
    resumeAt = !fresh && own.mode === 'flow' ? performance.now() + 1500 : 0;
    expect(true);
    document.activeElement?.blur?.();
    if (document.hidden) pause(); // inzwischen weggegangen
  }
  function pause(trouble = '') {
    if (state !== 'play') return;
    halt();
    state = 'card';
    showCard('pause', trouble);
  }
  function finish() {
    halt();
    state = 'card';
    keepRecord();
    showCard('end');
    if (!begun && whole && !line && !piece.range && starsOf(game.share)) app.played(game.stats.good === game.stats.total, box.dataset.input === 'screen');
  }

  /** Der Erkennung sagen, welche Töne kommen */
  let told = null;
  function expect(force = false) {
    const g = game?.current;
    if (g === told && !force) return;
    told = g;
    bus.fire('expected', game.mine.slice(game.next, game.next + 2).flatMap((x) => x.notes.filter((n) => n.mine).map((n) => n.pitch)));
  }

  bus.subscribe((ev) => {
    if (state !== 'play') return;
    if (ev.type === 'off') { release(ev.pitch); return; }
    strike(ev.pitch, ev.time);
  });
  bus.on('level', (v) => { $('#fallMeter i').style.transform = `scaleX(${Math.min(1, v?.meter || 0).toFixed(2)})`; });
  bus.on('audio-ended', () => pause(tr('Das Mikrofon wurde getrennt.')));
  bus.on('midi-devices', (list) => { if (!list.some((i) => i.active)) pause(tr('Das E-Piano wurde getrennt.')); });
  function strike(pitch, time) {
    down.set(pitch, (down.get(pitch) || 0) + 1);
    game.press({ pitch, time });
  }
  function release(pitch) {
    const n = (down.get(pitch) || 0) - 1;
    if (n > 0) down.set(pitch, n); else down.delete(pitch);
  }

  function happened(name, x) {
    const now = performance.now();
    if (name === 'pass') {
      if (box.dataset.input === 'audio') return;
      app.synth?.noteOn(x.note.pitch, 52);
      ringing.push({ pitch: x.note.pitch, end: x.note.t + x.note.dur });
      return;
    }
    const pitch = x.pitch ?? x.note.pitch;
    if (name === 'hit') {
      const [color] = toneOf(x.note.line, pitch), r = geo && keyRect(pitch);
      flashes.push({ pitch, at: now, color, hit: true });
      // Je länger die Serie, desto mehr sprüht es
      if (r && !calm.matches) embers.add(r.x + r.w / 2, geo.top, r.w * 0.7, color, quality ? 16 + Math.min(20, game.stats.streak) : 6);
      if (own.mode === 'flow') say(pitch, x.grade === 'exact' ? tr('Genau') : x.late < 0 ? tr('zu früh') : tr('zu spät'), x.grade === 'exact' ? GREEN : '#f0ebdf');
    } else if (name === 'miss') {
      if (own.mode === 'flow') say(pitch, tr('verpasst'), '#aca495');
    } else {
      // Das Mikrofon hört auch Obertöne und Nachhall: dann nur zeigen, was es hörte, ohne zu tadeln
      const ear = box.dataset.input === 'audio';
      flashes.push({ pitch, at: now, color: ear ? GREY : RED });
      if (!ear) say(pitch, `✕ ${nameOf(pitch, game.current?.measureIndex)}`, RED);
    }
  }
  function say(pitch, text, color) {
    words = words.filter((w) => w.pitch !== pitch);
    words.push({ pitch, text, color, at: performance.now() });
  }

  // ---- Bild ----

  function measure() {
    const r = canvas.getBoundingClientRect(), k = quality > 1 ? Math.min(2, devicePixelRatio || 1) : 1;
    if (!r.width) return;
    size = { w: r.width, h: r.height };
    canvas.width = Math.round(r.width * k); canvas.height = Math.round(r.height * k);
    g2.setTransform(k, 0, 0, k, 0, 0);
    fit();
  }
  /** So viel Bahn passt: in echter Breite ein Ausschnitt des ganzen Klaviers, sonst alles, was vorkommt */
  function fit() {
    if (!board || !size.w) return;
    // Liegt das Tablet auf dem Klavier, geht das Bild unten in die echten Tasten über. Dann reicht ein schmaler Streifen mit den Namen
    if (own.real) {
      real ||= { white: guessWhite(), slide: 0, fresh: true };
      if (real.fresh) { delete real.fresh; real.slide = bestSlide(); }
      const { white } = real, tall = inputNow() === 'screen' ? Math.min(size.h * 0.34, white * 2.6) : Math.min(76, size.h * 0.16);
      real.slide = Math.max(0, Math.min(board.white - size.w / white, real.slide));
      geo = { x0: -real.slide * white, white, top: size.h - tall, tall, ppm: (size.h - tall) / SHOWN_MS, gutter: chords.length ? 86 : 40 };
    } else {
      const gutter = chords.length ? 86 : 40, room = size.w - gutter - 12, white = Math.min(76, room / board.white);
      const tall = Math.max(84, Math.min(190, size.h * 0.24, white * 4.6));
      geo = { x0: gutter + (room - white * board.white) / 2, white, top: size.h - tall, tall, ppm: (size.h - tall) / SHOWN_MS, gutter };
    }
    back = null;
  }
  /** Der Browser verrät die Bildschirmgröße nicht; Tablets haben meist um 132 Pixel je Zoll, Rechner gelten als 96 */
  const guessWhite = () => (KEY_MM / 25.4) * (matchMedia('(pointer: coarse)').matches ? 132 : 96);
  /** Ab dem C, von dem aus die meisten eigenen Noten im Bild liegen */
  function bestSlide() {
    const seen = size.w / real.white, at = track.groups.flatMap((g) => g.notes.filter((n) => n.mine).map((n) => board.keys.get(n.pitch)?.x)), all = [...board.keys].filter(([p]) => p % 12 === 0).map(([, k]) => k.x);
    const count = (x) => at.filter((a) => a >= x && a <= x + seen - 1).length;
    return all.reduce((best, x) => (count(x) > count(best) ? x : best), all[0]);
  }
  const keyRect = (pitch) => { const k = board.keys.get(pitch); return k && { x: geo.x0 + k.x * geo.white, w: k.w * geo.white, black: k.black }; };
  const round = (x, y, w, h, r) => { g2.beginPath(); g2.roundRect(x, y, w, h, r); };
  const text = (t, x, y, font, color, align = 'center') => { g2.font = font; g2.fillStyle = color; g2.textAlign = align; g2.fillText(t, x, y); };
  const FONT = '"Instrument Sans", "Segoe UI", sans-serif';

  function frame(now) {
    if (!state) return;
    raf = requestAnimationFrame(frame);
    const ms = drawn ? now - drawn : 16;
    drawn = now;
    if (state === 'play' && now >= resumeAt) {
      game.advance(now);
      expect();
      ringing = ringing.filter((r) => { if (game.pos < r.end) return true; app.synth?.noteOff(r.pitch); return false; });
      pace(ms);
    }
    if (geo) draw(now, ms);
    status(now);
    if (state === 'play' && game.over) finish();
  }
  /** Kommt das Gerät nicht mit, zuerst am Licht sparen: Ruckeln stört mehr als fehlender Glanz */
  function pace(ms) {
    if (!quality || ms > 250) return; // stand der Tab still, sagt das nichts
    slow = Math.max(0, slow + (ms > SLOW_MS ? 1 : -1));
    if (slow > SLOW_FRAMES) { quality--; slow = 0; measure(); }
  }

  const shades = (y0, y1, ...stops) => { const s = g2.createLinearGradient(0, y0, 0, y1); for (const [at, c] of stops) s.addColorStop(at, c); return s; };
  /** Bahnen und Tasten in Ruhe; ändert sich nur mit der Größe */
  function rest() {
    const k = canvas.width / size.w, main = g2, { top, tall, white, x0 } = geo, right = Math.min(size.w, x0 + white * board.white), left = Math.max(0, x0);
    back = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
    g2 = back.getContext('2d'); g2.scale(k, k);
    g2.fillStyle = shades(0, top, [0, '#0b0a0c'], [0.7, '#12100f'], [1, '#1d1713']); g2.fillRect(left, 0, right - left, top);
    for (const [p, key] of board.keys) {
      const r = keyRect(p);
      if (r.x > size.w || r.x + r.w < 0) continue;
      if (key.black) { g2.fillStyle = 'rgba(0, 0, 0, 0.34)'; g2.fillRect(r.x, 0, r.w, top); }
      else if (p % 12 === 0 || p % 12 === 5) { g2.fillStyle = p % 12 ? 'rgba(255, 240, 215, 0.05)' : 'rgba(255, 240, 215, 0.13)'; g2.fillRect(r.x, 0, 1, top); }
    }
    for (const black of [false, true]) for (const [p, key] of board.keys) {
      const r = keyRect(p);
      if (key.black !== black || r.x > size.w || r.x + r.w < 0) continue;
      const deep = black ? tall * 0.62 : tall;
      if (black) { g2.fillStyle = 'rgba(0, 0, 0, 0.35)'; round(r.x - 1, top, r.w + 5, deep + 5, [0, 0, 6, 6]); g2.fill(); }
      g2.fillStyle = black ? shades(top, top + deep, [0, '#0c0b0b'], [0.8, '#2c2926'], [0.86, '#4a4540'], [1, '#121110']) : shades(top, top + deep, [0, '#b9b2a3'], [0.12, '#ece6d8'], [0.93, '#f7f2e6'], [1, '#c9c1b0']);
      round(r.x + 0.5, top, r.w - 1, deep, [0, 0, 5, 5]); g2.fill();
    }
    g2 = main;
  }

  function draw(now, ms) {
    const { top, ppm, white, x0, gutter } = geo, { w } = size, pos = game.pos, left = Math.max(0, x0), right = Math.min(w, x0 + white * board.white);
    const yOf = (t) => top - (t - pos) * ppm;
    if (!back) rest();
    g2.clearRect(0, 0, w, size.h);
    g2.drawImage(back, 0, 0, w, size.h);
    g2.save();
    g2.beginPath(); g2.rect(0, 0, w, top); g2.clip();
    for (const b of track.bars) {
      const y = yOf(b.t);
      if (y < -20 || y > top + 20) continue;
      g2.fillStyle = 'rgba(255, 240, 215, 0.14)'; g2.fillRect(left, y, right - left, 1);
      if (own.real) text(app.label(b.measureIndex), 8, y - 5, `500 13px ${FONT}`, '#aca495', 'left');
      else text(app.label(b.measureIndex), x0 - 8, y - 5, `500 13px ${FONT}`, '#aca495', 'right');
    }
    while (first < track.groups.length && track.groups[first].notes.every((n) => n.t + n.dur < pos)) first++;
    const wanted = new Map(); // Tasten, die jetzt dran sind → Notenzeile
    const cur = game.current, waiting = state === 'play' && game.standing > 0, glow = calm.matches ? 1 : 0.5 + 0.5 * Math.sin(now / 180);
    if (cur && (waiting || cur.t - pos < 120)) for (const n of cur.notes) if (n.mine && !n.state) wanted.set(n.pitch, n.line);
    if (cur && state === 'play') for (const n of cur.notes) if (n.mine && !n.state) path(n, yOf(n.t));
    const burning = new Map(), away = []; // Tasten, auf denen gerade ein getroffener Ton liegt → Farbe; Noten neben dem Bild
    for (let i = first; i < track.groups.length; i++) {
      const g = track.groups[i];
      if (yOf(g.t) < -30) break;
      for (const n of g.notes) {
        const r = keyRect(n.pitch), y = yOf(n.t);
        if (!r) continue;
        if (n.state === 'hit' && y >= top) burning.set(n.pitch, toneOf(n.line, n.pitch)[0]);
        if (r.x + r.w / 2 < 0 || r.x + r.w / 2 > w) { if (n.mine && !n.state) away.push({ n, y, left: r.x < 0, g }); } else bar(n, r, y, waiting && g === cur, glow, g.measureIndex);
      }
    }
    // Was von oben kommt, taucht aus dem Dunkel auf
    g2.fillStyle = shades(0, 80, [0, '#0b0a0c'], [1, 'rgba(11, 10, 12, 0)']); g2.fillRect(left, 0, right - left, 80);
    elsewhere(away);
    for (const [i, c] of chords.entries()) {
      const next = chords[i + 1], y = Math.max(-40, Math.min(top - 14, yOf(c.t)));
      if (y < 0 || (next && yOf(next.t) >= top - 48 && c.t < pos)) continue;
      const now1 = c.t <= pos + 60, name = chordName(c.chord.chord, { german: piece.german });
      g2.font = `700 ${now1 ? 22 : 17}px ${FONT}`;
      const cw = Math.min(gutter + 30, g2.measureText(name).width + 16);
      g2.fillStyle = now1 ? '#f0ebdf' : '#2b2825'; round(6, y - 25, cw, 30, 4); g2.fill();
      text(name, 14, y - 3, g2.font, now1 ? '#15120d' : '#f0ebdf', 'left');
    }
    g2.restore();
    keyboard(now, wanted, burning, glow);
    light(now, ms, burning, left, right);
    comments(now);
    if (state === 'play' && now < resumeAt) text(String(Math.ceil((resumeAt - now) / 500)), w / 2, top / 2, `700 84px ${FONT}`, '#f0ebdf');
  }

  /** Lichtbahn von der nächsten Note hinunter zu ihrer Taste: Man sieht früh, wohin sie fällt */
  function path(n, y) {
    const r = keyRect(n.pitch), [color] = toneOf(n.line, n.pitch);
    if (!r || y >= geo.top) return;
    g2.fillStyle = shades(y, geo.top, [0, `${color}40`], [1, `${color}0c`]);
    g2.fillRect(r.x, y, r.w, geo.top - y);
  }

  function bar(n, r, y, now, glow, measureIndex) {
    const [color, core, ink] = toneOf(n.line, n.pitch), { top } = geo, hit = n.state === 'hit', miss = n.state === 'miss';
    const tall = Math.max(16, n.dur * geo.ppm - 3), wide = r.black ? r.w : r.w - Math.min(8, r.w * 0.16), x = r.x + (r.w - wide) / 2, corner = Math.min(7, wide / 3);
    if (hit && y - tall > top) return;
    if (n.mine && !miss && quality) glowRect(g2, color, x + 3, y - tall + 3, wide - 6, Math.min(y, top + 20) - (y - tall) - 6, hit ? 0.95 : now ? 0.45 + 0.45 * glow : 0.32);
    g2.globalAlpha = n.mine ? (miss ? 0.45 : 1) : 0.26;
    g2.fillStyle = miss ? GREY : hit ? shades(Math.max(0, y - tall), top, [0, color], [1, core]) : shades(y - tall, y, [0, `${color}b8`], [Math.max(0, 1 - 90 / tall), color], [1, n.mine ? core : color]);
    round(x, y - tall, wide, tall, corner); g2.fill();
    if (n.mine && !miss) {
      g2.globalAlpha = now ? 0.4 + 0.6 * glow : 0.5; g2.strokeStyle = now ? '#ffffff' : core; g2.lineWidth = now ? 3 : 1.2;
      round(x + 0.6, y - tall + 0.6, wide - 1.2, tall - 1.2, corner); g2.stroke();
    }
    g2.globalAlpha = 1;
    if (n.mine && wide >= 15 && !miss && !(hit && y > top)) label(nameOf(n.pitch, measureIndex), x + wide / 2, y - 8, Math.min(20, Math.max(11, wide * 0.42)), ink);
  }
  const label = (t, x, y, px, color) => text(t, x, y, `700 ${px}px ${FONT}`, color);

  /** In echter Breite passt nur ein Ausschnitt ins Bild: Was daneben liegt, zeigt am Rand, wohin die Hand muss. */
  function elsewhere(away) {
    const used = new Map(); // Rand und Griff → so weit ist der Platz schon belegt
    for (const { n, y, left, g } of away.sort((a, b) => (a.left ? b.n.pitch - a.n.pitch : a.n.pitch - b.n.pitch))) {
      if (y < 20) continue;
      const slot = `${left}|${g.perfIndex}`, from = used.get(slot) || 6, [color, , ink] = toneOf(n.line, n.pitch), name = nameOf(n.pitch, g.measureIndex);
      const say = left ? `◀ ${tr`${name} tiefer`}` : `${tr`${name} höher`} ▶`;
      g2.font = `700 16px ${FONT}`;
      const wide = g2.measureText(say).width + 24, x = left ? from : size.w - from - wide;
      used.set(slot, from + wide + 4);
      g2.fillStyle = color; round(x, y - 64, wide, 30, 15); g2.fill();
      label(say, x + wide / 2, y - 43, 16, ink); // über dem Namen der Note, die am Rand noch zu sehen ist
    }
  }

  function keyboard(now, wanted, burning, glow) {
    const { top, tall, white } = geo;
    flashes = flashes.filter((f) => now - f.at < FLASH_MS);
    const lit = (p) => { const f = flashes.findLast((x) => x.pitch === p); return f ? f.color : burning.get(p) || (down.has(p) ? '#cfc7b6' : null); };
    const draw1 = (p) => {
      const r = keyRect(p);
      if (r.x > size.w || r.x + r.w < 0) return;
      const deep = r.black ? tall * 0.62 : tall, want = wanted.has(p), on = lit(p);
      if (on || want) {
        const color = on || toneOf(wanted.get(p), p)[0];
        g2.globalAlpha = on ? 1 : 0.45 + 0.55 * glow;
        g2.fillStyle = shades(top, top + deep, [0, on ? '#ffffff' : color], [0.18, color], [1, on || r.black ? color : `${color}aa`]);
        round(r.x + 0.5, top, r.w - 1, deep, [0, 0, 5, 5]); g2.fill(); g2.globalAlpha = 1;
      }
      if (!r.black && (white >= 24 || p % 12 === 0)) text(nameOf(p), r.x + r.w / 2, top + tall - 9, `${want || on ? 700 : 500} ${Math.min(20, Math.max(11, white * 0.36))}px ${FONT}`, want || on ? '#15120d' : '#7b7466');
      if (own.real && p === 60) { g2.fillStyle = '#15120d'; g2.beginPath(); g2.arc(r.x + r.w / 2, top + 14, 5, 0, 7); g2.fill(); }
      if (fitting && p % 12 === 0) text(p === 60 ? tr('mittleres C') : 'C', r.x + r.w / 2, top - 12, `700 16px ${FONT}`, '#f0ebdf');
    };
    const lay1 = (black) => { for (const [p, k] of board.keys) if (k.black === black) draw1(p); };
    lay1(false);
    // Leuchtet eine weiße Taste, läge ihr Licht sonst über den schwarzen daneben
    if (back && (wanted.size || burning.size || flashes.length || down.size)) {
      const k = canvas.width / size.w;
      for (const [p, key] of board.keys) if (key.black) { const r = keyRect(p); if (r.x >= 0 && r.x + r.w <= size.w) g2.drawImage(back, r.x * k, top * k, r.w * k, tall * 0.62 * k, r.x, top, r.w, tall * 0.62); }
    }
    lay1(true);
  }

  /** Alles, was leuchtet, addiert sich: Auftrefflinie, Schein auf den Tasten, Funken */
  function light(now, ms, burning, left, right) {
    const { top, white, tall } = geo, { w } = size;
    g2.globalCompositeOperation = 'lighter';
    if (quality) glowDot(g2, LINE, (left + right) / 2, top, (right - left) * 1.1, 46, 0.35);
    g2.fillStyle = LINE; g2.fillRect(left, top - 1.5, right - left, 3);
    for (const [pitch, color] of burning) {
      const r = keyRect(pitch), x = r.x + r.w / 2, beat = calm.matches ? 1 : 0.85 + 0.15 * Math.sin(now / 45 + pitch);
      if (x < 0 || x > w) continue;
      glowDot(g2, color, x, top, Math.min(260, white * 4), Math.min(220, tall * 1.5), 0.5 * beat);
      glowDot(g2, '#ffffff', x, top, r.w * 1.9, 34, 0.9 * beat);
      if (quality > 1 && !calm.matches && Math.random() < ms / 45) embers.add(x, top, r.w * 0.6, color, 1, 0.55);
    }
    for (const f of flashes) {
      const r = keyRect(f.pitch), k = 1 - (now - f.at) / FLASH_MS;
      if (!r) continue;
      const x = r.x + r.w / 2, wide = f.hit && !calm.matches ? 1 + (1 - k) * 1.6 : 1;
      glowDot(g2, f.color, x, top, Math.min(320, white * 5) * wide, Math.min(260, tall * 1.7), k * (f.hit ? 0.9 : 0.5));
      if (f.hit) glowDot(g2, '#ffffff', x, top, white * 2.4 * wide, 26, k);
    }
    embers.draw(g2, ms);
    g2.globalCompositeOperation = 'source-over';
  }

  function comments(now) {
    words = words.filter((t) => now - t.at < WORD_MS);
    for (const t of words) {
      const r = keyRect(t.pitch), k = (now - t.at) / WORD_MS, y = geo.top + 28; // auf der Taste, damit keine fallende Note verdeckt ist
      if (!r) continue;
      g2.globalAlpha = Math.min(1, 2 - 2 * k);
      g2.lineWidth = 5; g2.strokeStyle = '#0e0d0c'; g2.lineJoin = 'round'; g2.font = `700 17px ${FONT}`; g2.textAlign = 'center';
      const x = Math.max(40, Math.min(size.w - 40, r.x + r.w / 2));
      if (t.color === RED) { // Weiß auf Rot, sonst ginge es auf der roten Taste unter
        const wide = g2.measureText(t.text).width + 20;
        g2.fillStyle = '#c4122b'; round(x - wide / 2, y - 20, wide, 28, 14); g2.fill();
        text(t.text, x, y, g2.font, '#ffffff');
        continue;
      }
      g2.strokeText(t.text, x, y);
      text(t.text, x, y, g2.font, t.color);
    }
    g2.globalAlpha = 1;
  }

  const setText = (el, t) => { if (el._text !== t) { el._text = t; el.textContent = t; } };
  /** Was zu drücken ist; mit beiden Händen nach Händen getrennt, sonst fiele derselbe Name in beiden zusammen */
  function namesOf(g) {
    const open = g.notes.filter((n) => n.mine && !n.state).sort((a, b) => a.pitch - b.pitch), list = (x) => [...new Set(x.map((n) => nameOf(n.pitch, g.measureIndex)))].join(' + ');
    if (line || !hands.length || piece.song) return list(open);
    const [right, left] = hands.map((l) => list(open.filter((n) => n.line === l)));
    return [left && tr`links ${left}`, right && tr`rechts ${right}`].filter(Boolean).join(', ');
  }
  /** Wie weit im Stück, 0..1; bleibt richtig, wenn die Bahn mittendrin neu beginnt */
  function progress() {
    const a = track.groups[0]?.perfIndex ?? 0, b = track.groups.at(-1)?.perfIndex ?? 1, all = span[1] - span[0] + 1;
    return (a - span[0] + Math.min(1, game.pos / track.end) * (b - a + 1)) / all;
  }
  function status() {
    const g = game?.current || track?.groups.at(-1), { stats } = game;
    setText($('#fallPlace'), g ? tr`Takt ${app.label(g.measureIndex)}` : '');
    $('#fallBar i').style.transform = `scaleX(${(state === 'play' || cardIs !== 'start' ? progress() : 0).toFixed(4)})`;
    setText($('#fallStreak'), stats.streak > 1 ? tr`Serie ${stats.streak}` : '');
    const still = state === 'play' ? game.standing : 0, cur = game.current;
    let help = '';
    if (still > (game.next === 0 ? 1 : HELP_MS)) {
      const names = namesOf(cur);
      help = box.dataset.input === 'audio' && still > 2 * STUCK_MS ? tr`Spiel ${names}. Hört Leggio dich nicht, spiel kräftiger oder überspring die Stelle.` : tr`Leggio wartet. Spiel ${names}`;
    }
    setText($('#fallSay'), help);
    $('#fallSkip').hidden = still < STUCK_MS;
    const at = sung.findLastIndex((x) => x.t <= game.pos + 60);
    setText($('#fallSung b'), sung[at]?.text || '');
    setText($('#fallSung span'), sung[at + 1]?.text || '');
    $('#fallSung').hidden = !sung.length;
  }

  // ---- Echte Breite einstellen: ziehen verschiebt, zwei Finger oder − und + ändern die Breite ----

  let fitting = false;
  const grips = new Map(); // Zeiger → x
  function openFit() {
    fitting = true;
    $('#fallCard').hidden = true; $('#fallFit').hidden = false;
    box.dataset.state = 'fit';
    $('#fallFitDone').focus({ preventScroll: true });
  }
  function closeFit() {
    fitting = false; grips.clear();
    $('#fallFit').hidden = true;
    try { localStorage.setItem(WIDTH_KEY, JSON.stringify(real)); } catch { /* gesperrt: gilt dann nur jetzt */ }
    showCard(cardIs);
  }
  /** Breiter oder schmaler; was unter `x` liegt, bleibt dort */
  function widen(white, x = size.w / 2) {
    const next = Math.max(30, Math.min(320, white)), key = real.slide + x / real.white;
    real.white = next; real.slide = key - x / next;
    fit();
  }
  function grip(e) {
    const was = grips.get(e.pointerId), x = e.clientX - canvas.getBoundingClientRect().left;
    if (was === undefined) return;
    const other = [...grips].find(([id]) => id !== e.pointerId)?.[1];
    if (other === undefined) { real.slide -= (x - was) / real.white; fit(); } else if (Math.abs(was - other) > 20 && Math.abs(x - other) > 20) widen(real.white * Math.abs(x - other) / Math.abs(was - other), other);
    grips.set(e.pointerId, x);
  }

  // ---- Bedienung ----

  function pitchAt(e) {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (!geo || y < geo.top) return null;
    const hit = (black) => [...board.keys].find(([p, k]) => { const q = keyRect(p); return k.black === black && x >= q.x && x < q.x + q.w; })?.[0];
    return (y < geo.top + geo.tall * 0.62 ? hit(true) : undefined) ?? hit(false) ?? null;
  }
  canvas.addEventListener('pointermove', grip);
  canvas.addEventListener('pointerdown', (e) => {
    if (fitting) { e.preventDefault(); canvas.setPointerCapture?.(e.pointerId); if (grips.size < 2) grips.set(e.pointerId, e.clientX - canvas.getBoundingClientRect().left); return; }
    const p = state === 'play' ? pitchAt(e) : null;
    if (p === null) return;
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    fingers.set(e.pointerId, p);
    if (box.dataset.input !== 'audio') app.synth?.noteOn(p, 80);
    strike(p, performance.now());
  });
  for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, (e) => {
    grips.delete(e.pointerId);
    const p = fingers.get(e.pointerId);
    if (p === undefined) return;
    fingers.delete(e.pointerId);
    app.synth?.noteOff(p);
    release(p);
  });
  new ResizeObserver(() => { if (state) measure(); }).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  const second = () => {
    if (cardIs === 'pause') start(begun);
    else if (cardIs === 'end') { own.speed = own.speed > 0.75 ? 0.75 : 0.5; save(); start(begun); }
    else start(barStart(piece.from));
  };
  $('#fallGo').onclick = () => start(cardIs === 'pause' ? null : cardIs === 'end' ? begun : 0);
  $('#fallSecond').onclick = second;
  $('#fallScreen').onclick = () => { choose({ input: 'screen' }); $('#fallGo').click(); };
  $('#fallBack').onclick = close;
  $('#fallPause').onclick = () => pause();
  $('#fallSkip').onclick = () => { game?.skip(); document.activeElement?.blur?.(); };
  for (const b of box.querySelectorAll('[data-fall-mode]')) b.onclick = () => choose({ mode: b.dataset.fallMode });
  for (const b of box.querySelectorAll('[data-fall-speed]')) b.onclick = () => choose({ speed: Number(b.dataset.fallSpeed) });
  for (const b of box.querySelectorAll('[data-fall-input]')) b.onclick = () => choose({ input: b.dataset.fallInput });
  for (const b of box.querySelectorAll('[data-fall-hand]')) b.onclick = () => { line = hands[b.dataset.fallHand] ?? null; choose({}); };
  for (const b of box.querySelectorAll('[data-fall-size]')) b.onclick = () => {
    const first = b.dataset.fallSize === 'real' && !real;
    choose({ real: b.dataset.fallSize === 'real' });
    if (cardIs === 'pause') { lay(barStart(game.current?.perfIndex ?? 0)); game = new FallingGame(track, { mode: own.mode }); renderCard(); }
    if (first) openFit();
  };
  $('#fallFitOpen').onclick = openFit;
  $('#fallFitDone').onclick = closeFit;
  $('#fallFitBest').onclick = () => { real.slide = bestSlide(); fit(); };
  $('#fallThinner').onclick = () => widen(real.white - 1);
  $('#fallWider').onclick = () => widen(real.white + 1);
  onLang(() => { if (state === 'card') renderCard(); });

  return {
    open, close,
    get shown() { return !!state; },
    /** Alles von der Tastatur, solange das Spiel zu sehen ist; true = hier erledigt */
    key(e) {
      if (!state) return false;
      if (e.repeat) { e.preventDefault(); return true; } // gehalten: Sonst löste dieselbe Taste gleich die nächste Karte aus
      if (fitting) { if (e.key === 'Escape') { e.preventDefault(); closeFit(); } return true; }
      if (e.key === 'Escape') { e.preventDefault(); if (state === 'play') pause(); else close(); }
      else if (e.key === ' ' && state === 'play') { e.preventDefault(); pause(); }
      else if (e.key === 'ArrowRight' && state === 'play') { e.preventDefault(); if (game.standing) game.skip(); }
      return true;
    },
    /** Für Tests */
    get game() { return game; },
    set quality(q) { quality = q; slow = -1e9; measure(); },
    get geometry() { return geo && { ...geo, keyRect }; },
  };
}
