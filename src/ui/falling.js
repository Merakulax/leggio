/**
 * Leggio – „Fallende Tasten“: die Noten fallen als Balken auf eine Klaviatur, gespielt wird, was unten ankommt.
 * Hier stehen Bedienung und Ablauf; was als getroffen gilt, entscheidet src/game/falling.js, gemalt wird in glut.js oder schlicht.js,
 * verteilt auf Ebenen in fallbuehne.js.
 *
 * Eine Karte in der Mitte ist zugleich Start, Pause und Ergebnis: Eingestellt wird nur dort, beim Spielen ist nichts im Weg.
 */
import { NoteBus } from '../core/bus.js';
import { buildTrack, FallingGame, handLines, isBlack, keyboardFor, placeChords, staffLines, starsOf } from '../game/falling.js';
import { handTones, isColor, lineColor, PALETTES, pairOf, tooClose } from './fallfarben.js';
import { createStage } from './fallbuehne.js';
import { FONT, text } from './fallteile.js';
import { createEmber } from './glut.js';
import { createPlain } from './schlicht.js';
import { lang, onLang, tr } from '../i18n.js';
import { chordName, noteName } from '../score/chords.js';

const SHOWN_MS = 2600;     // so viel Bahn ist über den Tasten zu sehen
const NARROW = 24;         // Pixel je weißer Taste
const WRONG_MS = 950, WORD_MS = 800;
const SLIM = 27;           // so schmal darf eine weiße Taste werden, damit mehr vom Klavier zu sehen ist
const HELP_MS = 1500, STUCK_MS = 6000; // so lange steht die Bahn, bis Hilfe kommt, und bis man die Note auslassen kann
const BEST_KEY = 'leggio.fallend', BEST_MAX = 300;
const GREEN = '#a8f0c4';
const LOOK = { style: 'glut', sparks: true, smoke: true, glow: true, colors: 'glut', right: PALETTES.glut[0], left: PALETTES.glut[1] };
const WIDTH_KEY = 'leggio.fallend.breite';  // gilt für dieses Gerät: { white: Pixel je weißer Taste, slide: weiße Tasten links vom Bild }
const KEY_MM = 23.5;       // eine weiße Taste am Klavier, die Oktave 164 bis 165 mm
const SLOW_MS = 23, SLOW_AFTER = 1500; // dauert ein Bild im Schnitt so lange, und das ms am Stück: dann weniger Effekte
const SPEED = [0.25, 1.5], STEP = 0.05; // so weit und so fein lässt sich das Tempo stellen
const CHORDS = 86;         // so breit ist links der Rand für Akkordnamen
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
 * @param {() => void} [app.unlock]  Tablet: zeigen, wie man sein Mikrofon freischaltet
 * @param {(kind:string, bus:object) => Promise<{stop:() => void}>} app.listen  wirft einen Fehler mit fertigem Text
 * @param {object|null} app.synth
 * @param {() => Promise<void>} app.sound  Klang bereit machen
 * @param {(on:boolean) => void} app.onOpen
 * @param {(smooth:boolean, trial:boolean) => void} app.played  einmal ganz und mit beiden Händen durch; trial: nur am Bildschirm
 */
export function createFalling(box, app) {
  const $ = (s) => box.querySelector(s), view = $('#fallStage'), stage = createStage(view);
  let g2 = null; // oberste Ebene, solange sie gemalt wird
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const bus = new NoteBus();
  const own = { mode: 'wait', speed: 0.6, follow: true, input: '', real: false, ...app.settings.falling };
  own.speed = Math.max(SPEED[0], Math.min(SPEED[1], Number(own.speed) || 0.6));
  own.look = { ...LOOK, ...own.look };
  for (const side of ['right', 'left']) if (!isColor(own.look[side])) own.look[side] = LOOK[side];
  let piece = null, lines = [], hands = [], line = null; // hands: rechts und links, wenn man wählen kann; line: nur diese Hand, null = beide
  let game = null, track = null, chords = [], sung = [], board = null;
  let span = [0, 1];       // erste und letzte Stelle im Ablauf, die zu diesem Spiel gehört
  let state = '';          // '' zu | 'card' | 'starting' | 'play' | 'look'
  let cardIs = 'start';    // 'start' | 'pause' | 'end'
  let begun = 0;           // Stelle im Ablauf, an der dieses Spiel begann
  let whole = true;        // … und seitdem lief es durch, ohne dass die Bahn neu gebaut wurde
  let built = 1;           // Tempo, für das die Bahn gebaut ist
  let paced = false;       // beim Spielen am Tempo gedreht: dann kein Rekord
  let changed = false;     // in der Pause etwas umgestellt: neue Bahn ab dem Takt, in dem man steht
  let input = null, turn = 0, raf = 0, resumeAt = 0;
  let size = { w: 0, h: 0 }, geo = null, scene = null, first = 0;
  let wrong = [], words = [];
  let hits = new Map();    // getroffene Note → wann
  let show = 0;            // „Aussehen“: bis hierher spielt sich das Stück zur Ansicht selbst
  const painters = {}, painter = () => (painters[own.look.style === 'schlicht' ? 'schlicht' : 'glut'] ||= own.look.style === 'schlicht' ? createPlain() : createEmber());
  let quality = 2, mean = 16, slow = 0, drawn = 0; // 2 alles, 1 ohne Rauch und obenauf gröber, 0 ohne Schein und Funken
  let real = null;         // echte Breite, wie zuletzt eingestellt
  try { real = JSON.parse(localStorage.getItem(WIDTH_KEY)); } catch { /* unlesbar: neu einstellen */ }
  if (!(real?.white > 20 && real.white < 400 && Number.isFinite(real.slide))) real = null;
  const down = new Map();    // Taste → wie oft gerade gedrückt
  const fingers = new Map(); // Zeiger auf der gezeichneten Klaviatur → Ton
  let ringing = [];          // Töne der anderen Hand: { pitch, end }

  const save = () => { app.settings.falling = { ...own }; app.persist(); };
  /** So benannt, wie es in diesem Takt gedruckt ist; was dort nicht steht, wie meistens */
  const nameOf = (pitch, measureIndex) => { const [step, alter] = STEPS[pitch % 12]; return noteName(piece?.spelled?.get(`${measureIndex}|${pitch}`) || { step, alter }, piece?.german ?? lang() === 'de'); };
  const inputNow = () => { const can = (k) => app.inputs().find((i) => i.kind === k)?.can; return [own.input, app.settings.input, 'screen', 'audio'].find((k) => k && can(k)) || 'audio'; };
  /** Am Tablet, solange sein Mikrofon gesperrt ist: Dann führt eine Taste dorthin, wo man es freischaltet */
  const locked = () => !!app.unlock && !app.inputs().some((i) => i.can);
  const toneOf = (l, pitch) => handTones(lineColor(own.look, indexOf(l)), indexOf(l) === 1)[isBlack(pitch) ? 'black' : 'white'];
  const indexOf = (l) => (hands.includes(l) ? hands.indexOf(l) : hands.length + Math.max(0, lines.indexOf(l)));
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
    fitting = false; grips.clear(); $('#fallFit').hidden = $('#fallLook').hidden = true;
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
    built = own.speed;
    track = buildTrack(piece.score, { bpm: piece.bpm, speed: own.speed, lines: line ? [line] : hands.length ? hands : lines, range: piece.range, from, steady: piece.steady, swing: piece.swing });
    // Die Klaviatur richtet sich nach allem, was zu sehen ist, und bleibt beim Wechsel der Hand stehen. Nur wo die Tasten dann
    // zu schmal für einen Finger sind, zeigt sie allein, was man selbst spielt
    const room = Math.floor((size.w - (piece.chords?.length ? CHORDS : 0)) / SLIM);
    board = keyboardFor(track.low, track.high, room);
    if (own.real) board = keyboardFor(21, 108);
    const mine = track.groups.flatMap((g) => g.notes.filter((n) => n.mine).map((n) => n.pitch));
    if (!own.real && mine.length && size.w && size.w / board.white < NARROW) board = keyboardFor(mine.reduce((a, b) => Math.min(a, b)), mine.reduce((a, b) => Math.max(a, b)), room);
    chords = placeChords(track, piece.chords);
    sung = track.bars.flatMap((bar) => (piece.sung || []).filter((x) => x.measureIndex === bar.measureIndex).map((x) => ({ t: track.timeOf(bar.perfBeat + x.beat), text: x.text })));
    wrong = []; words = []; hits = new Map(); painter().clear(); first = 0;
    fit();
  }
  /** Hinter der Karte liegt schon die Bahn, die gleich kommt */
  function preview(from) {
    lay(from);
    game = new FallingGame(track, { mode: own.mode });
  }

  // ---- Karte ----

  const press = (b, on) => b.setAttribute('aria-pressed', String(on));
  /** Meldung auf der Karte. bad: Es ging schief, dann steht am Laptop der Weg ohne Klavier gleich daneben */
  function report(text = '', bad = false) {
    $('#fallTrouble').textContent = text;
    $('#fallTrouble').classList.toggle('bad', bad);
    $('#fallScreen').hidden = !bad || inputNow() === 'screen' || !app.inputs().some((i) => i.kind === 'screen');
    $('#fallUnlock').hidden = !locked();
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
    renderSpeed();
    $('#fallFollow').hidden = own.mode !== 'wait';
    press($('#fallFollow'), own.follow);
    $('#fallHands').hidden = !hands.length;
    if (hands.length) for (const b of box.querySelectorAll('[data-fall-hand]')) press(b, (hands[b.dataset.fallHand] ?? null) === line);
    for (const b of box.querySelectorAll('[data-fall-size]')) press(b, (b.dataset.fallSize === 'real') === own.real);
    $('#fallFitOpen').hidden = !own.real;
    const kind = inputNow(), can = new Map(app.inputs().map((i) => [i.kind, i.can]));
    for (const b of box.querySelectorAll('[data-fall-input]')) { b.hidden = !can.has(b.dataset.fallInput); b.disabled = !can.get(b.dataset.fallInput); press(b, b.dataset.fallInput === kind); }
    $('#fallInputs').hidden = can.size < 2;
    $('#fallInputSay').textContent = locked() ? tr('Das Mikrofon dieses Tablets ist noch gesperrt. Ohne Mikrofon hört Leggio hier dein Klavier nicht.') : { audio: tr('Leggio hört dein Klavier über das Mikrofon.'), midi: tr('Verbinde dein E-Piano mit einem USB-Kabel.'), screen: piece.lesson ? tr('Zum Ausprobieren ohne Klavier: Tipp die Tasten unten im Bild an. Im Kurs zählt ein Schritt erst am Klavier.') : tr('Zum Ausprobieren ohne Klavier: Tipp die Tasten unten im Bild an.') }[kind];
    $('#fallRange').hidden = !range;
    if (range) $('#fallRange').textContent = range[0] === range[1] ? tr`Nur Takt ${app.label(range[0])}, dein Übebereich.` : tr`Nur Takt ${app.label(range[0])} bis ${app.label(range[1])}, dein Übebereich.`;
    $('#fallGo').disabled = locked();
    $('#fallGo span').textContent = paused ? tr('Weiterspielen') : end ? tr('Noch einmal') : tr('Los');
    // Zweite Taste: von vorn, ab der Stelle im Blatt, oder langsamer
    const here = barStart(piece.from), second = $('#fallSecond');
    const slower = end && game.share < 0.8 && own.speed > SPEED[0];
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
    if (wait && stars < 3) more.push(tr('Mehr Sterne gibt es, wenn du drückst, sobald die Note die Tasten berührt.'));
    $('#fallMore').replaceChildren(...more.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  }

  let record = { say: '' };
  /** Rekord je Stück, Spielart, Hand und Tempo; nur wer von vorn bis hinten durch ist */
  function keepRecord() {
    record = { say: '' };
    if (begun > 0 || !whole || paced || piece.range || !piece.key) return;
    const what = [own.mode, line || '', own.speed, ...(own.mode === 'wait' && own.follow ? ['+'] : [])].join('|'), now = game.stats.good;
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

  const percent = (v) => `${Math.round(v * 100)} %`;
  function renderSpeed() {
    $('#fallSpeed').value = own.speed;
    $('#fallSpeedSay').textContent = `${percent(own.speed)} · ♩ ${Math.round((piece?.bpm || 100) * own.speed)}`;
    $('#fallSlower').disabled = own.speed <= SPEED[0]; $('#fallFaster').disabled = own.speed >= SPEED[1];
  }
  /** Auch mitten im Spiel; die Bahn läuft dann sofort anders weiter */
  function setSpeed(v) {
    const speed = Math.round(Math.max(SPEED[0], Math.min(SPEED[1], v)) / STEP) * STEP, to = Number(speed.toFixed(2));
    if (state !== 'play') { if (to !== own.speed) choose({ speed: to }); return; }
    own.speed = to; paced = true;
    save();
    game.setTempo(to / built);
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
      if (whole) { begun = from; paced = false; }
      lay(go);
      if (!track.groups.some((g) => g.notes.some((n) => n.mine))) {
        halt(); state = 'card';
        report(tr('Diese Hand hat hier nichts zu spielen.'), false);
        return;
      }
      game = new FallingGame(track, { mode: own.mode, ear: kind === 'audio', follow: own.follow, anyOctave: !!piece.song, on: happened });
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
    strike(ev.pitch, ev.time, ev.velocity);
  });
  bus.on('level', (v) => { $('#fallMeter i').style.transform = `scaleX(${Math.min(1, v?.meter || 0).toFixed(2)})`; });
  bus.on('audio-ended', () => pause(tr('Das Mikrofon wurde getrennt.')));
  bus.on('midi-devices', (list) => { if (!list.some((i) => i.active)) pause(tr('Das E-Piano wurde getrennt.')); });
  function strike(pitch, time, velocity) {
    down.set(pitch, (down.get(pitch) || 0) + 1);
    game.press({ pitch, time, velocity });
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
      hits.set(x.note, now);
      if (own.mode === 'flow') say(pitch, x.grade === 'exact' ? tr('Genau') : x.late < 0 ? tr('zu früh') : tr('zu spät'), x.grade === 'exact' ? GREEN : '#f0ebdf');
    } else if (name === 'miss') {
      const it = items.get(x.note);
      if (it) { it.miss = true; stage.touch(it); }
      if (own.mode === 'flow') say(pitch, tr('verpasst'), '#aca495');
    } else {
      // Das Mikrofon hört auch Obertöne und Nachhall: dann nur zeigen, was es hörte, ohne zu tadeln
      wrong = wrong.filter((f) => f.pitch !== pitch);
      wrong.push({ pitch, at: now, heard: box.dataset.input === 'audio', name: nameOf(pitch, game.current?.measureIndex) });
    }
  }
  function say(pitch, text, color) {
    words = words.filter((w) => w.pitch !== pitch);
    words.push({ pitch, text, color, at: performance.now() });
  }

  // ---- Bild ----

  function measure() {
    const r = view.getBoundingClientRect();
    if (!r.width) return;
    size = { w: r.width, h: r.height };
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
      geo = { x0: -real.slide * white, white, top: size.h - tall, tall, ppm: (size.h - tall) / SHOWN_MS, gutter: chords.length ? CHORDS : 0 };
    } else {
      const gutter = chords.length ? CHORDS : 0, room = size.w - gutter, white = Math.min(76, room / board.white);
      const tall = Math.max(84, Math.min(170, size.h * 0.23, white * 5.6));
      geo = { x0: gutter + (room - white * board.white) / 2, white, top: size.h - tall, tall, ppm: (size.h - tall) / SHOWN_MS, gutter };
    }
    const { x0, white, top, tall } = geo, keys = [...board.keys].map(([pitch, k]) => ({ pitch, black: k.black, x: x0 + k.x * white, w: k.w * white })).filter((k) => k.x + k.w > 0 && k.x < size.w);
    scene = { w: size.w, h: size.h, top, tall, keys, left: Math.max(0, x0), right: Math.min(size.w, x0 + white * board.white) };
    restage();
  }
  let items = new Map(); // Ton der Bahn → wie er im Bild steht
  /** Alles, was sich beim Fallen nicht ändert, je Ton einmal; die Bühne malt es vor */
  function restage() {
    if (!scene) return;
    items = new Map();
    const seen = [];
    for (const g of track.groups) for (const n of g.notes) {
      const r = keyRect(n.pitch);
      if (!r) continue;
      const it = { pitch: n.pitch, black: r.black, x: r.x, w: r.w, h: Math.max(16, n.dur * geo.ppm - 3), t: n.t, mine: n.mine, miss: state !== 'look' && n.state === 'miss', tone: toneOf(n.line, n.pitch), name: nameOf(n.pitch, g.measureIndex) };
      items.set(n, it);
      if (r.x + r.w / 2 >= 0 && r.x + r.w / 2 <= size.w) seen.push(it);
    }
    stage.set({ scene: { ...scene, real: own.real }, track, painter: painter(), ppm: geo.ppm, sharp: Math.min(2, devicePixelRatio || 1), fine: quality > 1, notes: seen, label: (b) => app.label(b.measureIndex) });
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
    if (state === 'look') { show += Math.min(60, ms); if (show > track.end) { show = 0; painter().clear(); } }
    if (geo) draw(now, Math.min(60, ms));
    status(now);
    if (state === 'play' && game.over) finish();
  }
  /** Kommt das Gerät nicht mit, zuerst an den Effekten sparen: Ruckeln stört mehr als fehlender Glanz */
  function pace(ms) {
    if (!quality || ms > 250) return; // stand der Tab still, sagt das nichts
    mean += (ms - mean) * 0.05;
    slow = mean > SLOW_MS ? slow + ms : 0;
    if (slow > SLOW_AFTER) { quality--; slow = 0; mean = 16; restage(); }
  }

  /** Alles, was im Bild ist, für den Maler: Lage in Pixeln und Zustand, ohne Wissen über das Spiel */
  function sceneAt(now) {
    const { top, ppm } = geo, demo = state === 'look', pos = demo ? show : game.pos, yOf = (t) => top - (t - pos) * ppm, cur = game.current;
    const isNext = demo ? track.groups.find((g) => g.t > pos && g.notes.some((n) => n.mine)) : cur, waiting = state === 'play' && game.waiting;
    if (demo) { if (first && track.groups[0].t + 1 > pos) first = 0; }
    while (first < track.groups.length && track.groups[first].notes.every((n) => n.t + n.dur < pos - 400)) first++;
    const notes = [], away = [];
    for (let i = first; i < track.groups.length; i++) {
      const g = track.groups[i];
      if (yOf(g.t) < -30) break;
      for (const n of g.notes) {
        const it = items.get(n);
        if (!it) continue;
        const hit = n.mine && (demo ? n.t <= pos : n.state === 'hit'), open = n.mine && !hit && (demo || !n.state), next = open && g === isNext;
        it.y = yOf(n.t); it.next = next; it.wanted = next && waiting;
        if (it.x + it.w / 2 < 0 || it.x + it.w / 2 > size.w) {
          const left = it.x < 0;
          if (open) away.push({ ...it, left, say: left ? tr`${it.name} tiefer` : tr`${it.name} höher` });
          continue;
        }
        it.hit = hit; it.held = hit && n.t + n.dur > pos; it.age = !hit ? -1 : demo ? pos - n.t : now - (hits.get(n) ?? 0);
        notes.push(it);
      }
    }
    wrong = wrong.filter((f) => now - f.at < WRONG_MS);
    const { look } = own;
    return { ...scene, notes, away, waiting, still: waiting ? game.standing : 0, streak: game.stats.streak, real: own.real, calm: calm.matches, fitting, middle: tr('mittleres C'), down,
      wrong: wrong.map((f) => ({ ...f, ...keyRect(f.pitch), age: now - f.at, life: WRONG_MS })).filter((f) => f.w),
      fx: { sparks: look.sparks && quality > 0 && !calm.matches, smoke: look.smoke && quality > 1 && !calm.matches, glow: look.glow && quality > 0 } };
  }

  function draw(now, ms) {
    const pos = state === 'look' ? show : game.pos;
    stage.draw(sceneAt(now), pos, ms, (g) => { g2 = g; over(now, pos); });
  }
  /** Über allem: Akkordnamen, Urteile, Einzählen */
  function over(now, pos) {
    const { top, ppm, gutter } = geo;
    for (const [i, c] of chords.entries()) {
      const next = chords[i + 1], y = Math.min(top - 14, top - (c.t - pos) * ppm);
      if (y < 0) break;
      if (next && top - (next.t - pos) * ppm >= top - 48 && c.t < pos) continue;
      const now1 = c.t <= pos + 60, name = chordName(c.chord.chord, { german: piece.german }), px = now1 ? 22 : 17;
      g2.font = `700 ${px}px ${FONT}`;
      const wide = Math.min(gutter + 30, g2.measureText(name).width + 16);
      g2.fillStyle = now1 ? '#f0ebdf' : '#2b2825'; g2.beginPath(); g2.roundRect(6, y - 25, wide, 30, 4); g2.fill();
      text(g2, name, 14, y - 9, px, now1 ? '#15120d' : '#f0ebdf', 700, 'left');
    }
    comments(now);
    if (state === 'play' && now < resumeAt) text(g2, String(Math.ceil((resumeAt - now) / 500)), size.w / 2, top / 2, 84, '#f0ebdf', 700);
  }

  /** Im Tempo: genau, zu früh, zu spät. Steht auf der Taste, damit keine fallende Note verdeckt ist */
  function comments(now) {
    words = words.filter((t) => now - t.at < WORD_MS);
    for (const t of words) {
      const r = keyRect(t.pitch), y = geo.top + 24;
      if (!r) continue;
      const x = Math.max(40, Math.min(size.w - 40, r.x + r.w / 2));
      g2.globalAlpha = Math.min(1, 2 - 2 * (now - t.at) / WORD_MS);
      g2.lineWidth = 5; g2.strokeStyle = '#0e0d0c'; g2.lineJoin = 'round'; g2.font = `700 17px ${FONT}`; g2.textAlign = 'center'; g2.textBaseline = 'middle';
      g2.strokeText(t.text, x, y);
      text(g2, t.text, x, y, 17, t.color, 700);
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
    const speed = own.mode === 'wait' && own.follow ? own.speed * game.rate : own.speed;
    setText($('#fallPaceSay'), percent(Math.round(speed / STEP) * STEP));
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
    const was = grips.get(e.pointerId), x = e.clientX - view.getBoundingClientRect().left;
    if (was === undefined) return;
    const other = [...grips].find(([id]) => id !== e.pointerId)?.[1];
    if (other === undefined) { real.slide -= (x - was) / real.white; fit(); } else if (Math.abs(was - other) > 20 && Math.abs(x - other) > 20) widen(real.white * Math.abs(x - other) / Math.abs(was - other), other);
    grips.set(e.pointerId, x);
  }

  // ---- Aussehen: Während man wählt, spielt sich das Stück dahinter selbst ----

  function openLook() {
    if (state === 'play') pause();
    if (state !== 'card') return;
    state = 'look';
    show = Math.max(0, Math.min(track.end - 1, game.pos)); first = 0;
    $('#fallCard').hidden = true; $('#fallLook').hidden = false;
    box.dataset.state = 'look';
    painter().clear(); restage();
    renderLook();
    $('#fallLookDone').focus({ preventScroll: true });
  }
  function closeLook() {
    state = 'card'; first = 0;
    $('#fallLook').hidden = true;
    painter().clear(); restage();
    showCard(cardIs);
  }
  function setLook(change) {
    const before = own.look.style;
    Object.assign(own.look, change);
    if (own.look.style !== before) painter().clear();
    if (quality < 2 && (change.sparks || change.smoke || change.glow)) { quality = 2; slow = 0; mean = 16; } // ausdrücklich gewünscht: noch einmal versuchen
    restage();
    save();
    renderLook();
  }
  function renderLook() {
    const { look } = own, pair = pairOf(look);
    for (const [i, side] of ['right', 'left'].entries()) box.style.setProperty(`--fall-${side}`, pair[i]);
    for (const b of box.querySelectorAll('[data-fall-style]')) press(b, b.dataset.fallStyle === look.style);
    for (const b of box.querySelectorAll('[data-fall-fx]')) press(b, look[b.dataset.fallFx]);
    $('#fallFx').hidden = look.style !== 'glut';
    $('#fallSlow').hidden = look.style !== 'glut' || quality > 1 || !(look.sparks || look.smoke || look.glow);
    for (const b of box.querySelectorAll('[data-fall-colors]')) press(b, b.dataset.fallColors === look.colors);
    $('#fallOwn').hidden = look.colors !== 'own';
    $('#fallRight').value = look.right; $('#fallLeft').value = look.left;
    $('#fallAlike').hidden = look.colors !== 'own' || !tooClose(look.right, look.left);
  }

  // ---- Bedienung ----

  function pitchAt(e) {
    const r = view.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (!geo || y < geo.top) return null;
    const hit = (black) => [...board.keys].find(([p, k]) => { const q = keyRect(p); return k.black === black && x >= q.x && x < q.x + q.w; })?.[0];
    return (y < geo.top + geo.tall * 0.62 ? hit(true) : undefined) ?? hit(false) ?? null;
  }
  view.addEventListener('pointermove', grip);
  view.addEventListener('pointerdown', (e) => {
    if (fitting) { e.preventDefault(); view.setPointerCapture?.(e.pointerId); if (grips.size < 2) grips.set(e.pointerId, e.clientX - view.getBoundingClientRect().left); return; }
    const p = state === 'play' && box.dataset.input === 'screen' ? pitchAt(e) : null; // sonst zählte jede Berührung des Bilds als Anschlag
    if (p === null) return;
    e.preventDefault();
    view.setPointerCapture?.(e.pointerId);
    fingers.set(e.pointerId, p);
    app.synth?.noteOn(p, 80);
    strike(p, performance.now());
  });
  for (const type of ['pointerup', 'pointercancel']) view.addEventListener(type, (e) => {
    grips.delete(e.pointerId);
    const p = fingers.get(e.pointerId);
    if (p === undefined) return;
    fingers.delete(e.pointerId);
    app.synth?.noteOff(p);
    release(p);
  });
  new ResizeObserver(() => { if (state) measure(); }).observe(view);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  const second = () => {
    if (cardIs === 'pause') start(begun);
    else if (cardIs === 'end') { own.speed = Number(Math.max(SPEED[0], own.speed - 0.2).toFixed(2)); save(); start(begun); }
    else start(barStart(piece.from));
  };
  $('#fallGo').onclick = () => start(cardIs === 'pause' ? null : cardIs === 'end' ? begun : 0);
  $('#fallSecond').onclick = second;
  $('#fallScreen').onclick = () => { choose({ input: 'screen' }); $('#fallGo').click(); };
  $('#fallUnlock').onclick = () => { close(); app.unlock(); };
  $('#fallBack').onclick = close;
  $('#fallPause').onclick = () => pause();
  $('#fallSkip').onclick = () => { game?.skip(); document.activeElement?.blur?.(); };
  for (const b of box.querySelectorAll('[data-fall-mode]')) b.onclick = () => choose({ mode: b.dataset.fallMode });
  $('#fallSpeed').oninput = (e) => setSpeed(Number(e.target.value));
  for (const id of ['#fallSlower', '#fallSlow1']) $(id).onclick = () => setSpeed(own.speed - STEP);
  for (const id of ['#fallFaster', '#fallFast1']) $(id).onclick = () => setSpeed(own.speed + STEP);
  $('#fallFollow').onclick = () => choose({ follow: !own.follow });
  for (const b of box.querySelectorAll('[data-fall-input]')) b.onclick = () => choose({ input: b.dataset.fallInput });
  for (const b of box.querySelectorAll('[data-fall-hand]')) b.onclick = () => { line = hands[b.dataset.fallHand] ?? null; choose({}); };
  for (const b of box.querySelectorAll('[data-fall-size]')) b.onclick = () => {
    const first = b.dataset.fallSize === 'real' && !real;
    choose({ real: b.dataset.fallSize === 'real' });
    if (cardIs === 'pause') { lay(barStart(game.current?.perfIndex ?? 0)); game = new FallingGame(track, { mode: own.mode }); renderCard(); }
    if (first) openFit();
  };
  $('#fallLookOpen').onclick = $('#fallLookTop').onclick = openLook;
  $('#fallLookDone').onclick = closeLook;
  for (const b of box.querySelectorAll('[data-fall-style]')) b.onclick = () => setLook({ style: b.dataset.fallStyle });
  for (const b of box.querySelectorAll('[data-fall-fx]')) b.onclick = () => setLook({ [b.dataset.fallFx]: !own.look[b.dataset.fallFx] });
  for (const b of box.querySelectorAll('[data-fall-colors]')) {
    const [right, left] = PALETTES[b.dataset.fallColors] || [];
    if (right) b.prepend(...[left, right].map((c) => { const i = document.createElement('i'); i.style.background = c; return i; })); // links wie am Klavier die linke Hand
    // Eigene Farben gehen von denen aus, die gerade zu sehen sind
    b.onclick = () => { if (right) setLook({ colors: b.dataset.fallColors }); else { const now = pairOf(own.look); setLook({ colors: 'own', right: now[0], left: now[1] }); } };
  }
  $('#fallRight').oninput = (e) => setLook({ right: e.target.value });
  $('#fallLeft').oninput = (e) => setLook({ left: e.target.value });
  renderLook();
  $('#fallFitOpen').onclick = openFit;
  $('#fallFitDone').onclick = closeFit;
  $('#fallFitBest').onclick = () => { real.slide = bestSlide(); fit(); };
  $('#fallThinner').onclick = () => widen(real.white - 1);
  $('#fallWider').onclick = () => widen(real.white + 1);
  onLang(() => { if (state === 'card') { renderCard(); restage(); } });

  return {
    open, close,
    get shown() { return !!state; },
    /** Alles von der Tastatur, solange das Spiel zu sehen ist; true = hier erledigt */
    key(e) {
      if (!state) return false;
      if (e.repeat) { e.preventDefault(); return true; } // gehalten: Sonst löste dieselbe Taste gleich die nächste Karte aus
      if (fitting) { if (e.key === 'Escape') { e.preventDefault(); closeFit(); } return true; }
      if (state === 'look') { if (e.key === 'Escape') { e.preventDefault(); closeLook(); } return true; }
      if (e.key === 'Escape') { e.preventDefault(); if (state === 'play') pause(); else close(); }
      else if (e.key === ' ' && state === 'play') { e.preventDefault(); pause(); }
      else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && state === 'play') { e.preventDefault(); setSpeed(own.speed + (e.key === 'ArrowUp' ? STEP : -STEP)); }
      else if (e.key === 'ArrowRight' && state === 'play') { e.preventDefault(); if (game.standing) game.skip(); }
      return true;
    },
    /** Für Tests */
    get game() { return game; },
    get look() { return { ...own.look, quality }; },
    set quality(q) { quality = q; slow = -1e9; restage(); },
    get geometry() { return geo && { ...geo, keyRect }; },
  };
}
