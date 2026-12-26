/**
 * Leggio – Griffkarte: So spielt man einen Akkord. Name, Töne, Klaviatur, Umkehrungen, anhören, weiter zum nächsten.
 *
 * Kennt weder Noten noch Liedtexte, damit jede Seite sie benutzen kann; das Aussehen steht in griffkarte.css.
 *
 *   const card = createChordCard({ onStep, onGo, onClose });
 *   card.show({ chord, german, notes, also, before, after, where, extra }, () => ({ name: DOMRect, notes: DOMRect }));
 */
import { chordNotes, gripOf, noteName, strangeBass, turnsOf } from '../score/chords.js';
import { rolesOf } from '../score/harmony.js';
import { nameNode } from '../view/chordband.js';
import { noteOff, noteOn, resumeSynth } from '../input/synth.js';
import { marked, tr } from '../i18n.js';

const ROLE = marked({ root: 'Grundton', third: 'Terz', fifth: 'Quinte', seventh: 'Septime', bass: 'Bass' });
const STEP = marked({ 1: 'Sekunde', 3: 'Quarte', 5: 'Sexte' });
const LETTERS = 'CDEFGAB';
const BLACK = new Set([1, 3, 6, 8, 10]);
const FLAT = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]].map(([step, alter]) => ({ step, alter }));

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (cls, text, onclick) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };

/** Wie der Ton zum Akkord steht, in Worten. */
function roleName(note, chord, tones) {
  if (ROLE[note.role]) return tr(ROLE[note.role]);
  const away = (LETTERS.indexOf(note.step) - LETTERS.indexOf(chord.root.step) + 7) % 7;
  if (away === 1 && tones.some((t) => t.role === 'third')) return tr('None');
  return STEP[away] ? tr(STEP[away]) : tr('Zusatzton');
}

/** Klaviatur als SVG; die Tasten der Töne tragen Farbe und Namen. @param {[number, number]} [span]  so weit reicht sie mindestens */
export function keyboard(keys, nameOf, span = []) {
  const NS = 'http://www.w3.org/2000/svg', make = (tag, a, text) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (text != null) e.textContent = text; return e; };
  const midis = [...keys.map((k) => k.midi), ...span];
  let lo = Math.min(...midis), hi = Math.max(...midis);
  lo -= lo % 12 >= 5 ? (lo % 12) - 5 : lo % 12;
  hi += (hi % 12 <= 4 ? 4 : 11) - (hi % 12);
  while (hi - lo < 26) hi += hi % 12 === 4 ? 7 : 5;
  const wide = hi - lo > 38, W = 20, H = wide ? 122 : 92, bw = 12, bh = H * 0.62, on = new Map(keys.map((k) => [k.midi, k]));
  const svg = make('svg', { class: 'grip-keys', role: 'img' }), white = make('g', {}), black = make('g', {});
  let x = 0;
  for (let m = lo; m <= hi; m++) {
    const key = on.get(m), dark = BLACK.has(m % 12), cls = `${dark ? 'black' : 'white'}${key ? ` ${key.role || 'other'}` : ''}`;
    if (dark) {
      black.append(make('rect', { x: x - bw / 2 - 0.5, width: bw, height: bh, rx: 1.5, class: cls }));
      if (key && !wide) black.append(make('text', { x: x - 0.5, y: bh - 6, 'font-size': 8.5 }, nameOf(m))); // sonst unlesbar klein, die Farbe sagt es
    } else {
      white.append(make('rect', { x, width: W - 1, height: H, rx: 1.5, class: cls }));
      if (key) white.append(make('text', { x: x + W / 2 - 0.5, y: H - 8, 'font-size': wide ? 15 : 11 }, nameOf(m)));
      x += W;
    }
  }
  svg.setAttribute('viewBox', `0 0 ${x} ${H}`);
  svg.setAttribute('aria-label', keys.map((k) => nameOf(k.midi)).join(' '));
  svg.append(white, black);
  return svg;
}

let ringing = [];
/** Einen Griff vorspielen: erst Ton für Ton von unten nach oben, dabei liegen lassen, dann alle zusammen. */
async function play(midis) {
  await resumeSynth();
  for (const r of ringing) { clearTimeout(r.t); noteOff(r.midi); }
  ringing = [];
  const gap = Math.min(230, 1400 / midis.length), all = midis.length * gap + 250;
  midis.forEach((midi, i) => {
    const at = (ms, fn) => ringing.push({ midi, t: setTimeout(fn, ms) });
    at(i * gap, () => noteOn(midi, 72));
    at(all, () => { noteOff(midi); noteOn(midi, 72); });
    at(all + 1800, () => noteOff(midi));
  });
}

/**
 * Eine Karte neben das setzen, was sie erklärt: unter seine Zeile, sonst darüber; `name` und `notes` bleiben frei.
 * Schmal: unten über dem Pult.
 * @param {HTMLElement} root @param {{name:DOMRect, notes:DOMRect}|null} [a]
 */
export function placeCard(root, a) {
  const narrow = innerWidth < 700;
  root.classList.toggle('docked', narrow || !a);
  root.style.left = root.style.top = '';
  if (narrow || !a) return;
  const css = getComputedStyle(document.body), left = parseFloat(css.getPropertyValue('--pult-w')) + 8 || 8, floor = innerHeight - (parseFloat(css.getPropertyValue('--pult-h')) || 0);
  const w = root.offsetWidth, h = root.offsetHeight, low = Math.max(a.name.bottom, a.notes.bottom) + 10, high = Math.min(a.name.top, a.notes.top) - 10;
  let x = Math.min(Math.max(left, a.name.left - 14), innerWidth - w - 14), y;
  if (low + h <= floor - 6) y = low;
  else if (high - h >= 6) y = high - h;
  else { // passt weder darunter noch darüber: daneben
    y = Math.max(6, Math.min(floor - h - 8, low));
    const right = Math.max(a.name.right, Math.min(a.notes.right, a.name.right + 120)) + 16;
    x = right + w <= innerWidth - 8 ? right : Math.max(left, a.name.left - w - 16);
  }
  root.style.left = `${x}px`; root.style.top = `${y}px`;
}

/**
 * @param {object} on
 * @param {(dir:-1|1) => void} on.onStep   zum vorigen oder nächsten Akkord
 * @param {(index:number) => void} on.onGo  zu einer anderen Stelle mit demselben Akkord
 * @param {() => void} on.onClose
 * @param {(e:Error) => void} [on.onError]  Ton ging nicht
 */
export function createChordCard({ onStep, onGo, onClose, onError = () => {} }) {
  const root = el('section', 'grip-card');
  root.hidden = true;
  document.body.append(root);
  let data = null, anchor = null, turn = 'here', left = false; // turn: 'here' = wie in den Noten, sonst Zahl der Umkehrung; left: Bass in der linken Hand dazu

  function draw() {
    const { chord, german, notes, also = [], before, after, where, extra } = data;
    const tones = chordNotes(chord), turns = turnsOf(chord);
    if (!notes?.length && turn === 'here') turn = 0;
    if (turn !== 'here' && turn >= turns) turn = 0;
    const keys = turn === 'here' ? rolesOf(chord, notes) : gripOf(chord, turn, left);
    const nameOf = (midi) => { const t = tones.find((n) => n.pc === midi % 12); return noteName(t && Math.abs(t.alter) < 2 ? t : FLAT[midi % 12], german); };
    root.setAttribute('aria-label', tr('Griff'));

    const head = el('header'), name = el('strong', 'grip-name');
    name.append(nameNode(chord, german));
    const x = button('grip-x', '✕', onClose);
    x.setAttribute('aria-label', tr('Schließen'));
    head.append(name, button('', tr('Anhören'), () => play(keys.map((k) => k.midi)).catch(onError)), x);

    const list = el('p', 'grip-tones');
    for (const t of tones) {
      const s = el('span'), dot = el('i', t.role);
      s.append(dot, el('b', '', noteName(t, german)), ` ${roleName(t, chord, tones)}`);
      list.append(s);
    }
    if (keys.some((k) => !k.role)) { const s = el('span'); s.append(el('i', 'other'), tr('andere Töne')); list.append(s); }

    const tabs = el('div', 'grip-turns');
    const tab = (v, text) => { const b = button('', text, () => { turn = v; draw(); place(); }); b.setAttribute('aria-pressed', String(turn === v)); tabs.append(b); };
    if (notes?.length) tab('here', tr('Im Stück'));
    tab(0, tr('Grund'));
    for (let i = 1; i < turns; i++) tab(i, tr`${i}. Umk.`);

    root.replaceChildren(head, tabs, keyboard(keys, nameOf), list);
    if (turn !== 'here') {
      const bass = noteName(chord.bass || chord.root, german), odd = strangeBass(chord);
      if (!odd) { const b = button('grip-left', tr`Linke Hand spielt ${bass} dazu`, () => { left = !left; draw(); place(); }); b.setAttribute('aria-pressed', String(left)); root.append(b); }
      if ((left || odd) && turn) root.append(el('p', 'say', tr`Unten klingt ${bass}, umgekehrt ist nur die rechte Hand.`));
    }
    if (where || also.length > 1) {
      const p = el('div', 'grip-also');
      if (also.length > 1) {
        p.append(el('span', '', tr('Steht in Takt')));
        for (const a of also) { const b = button('', a.label, () => onGo(a.index)); if (a.here) b.setAttribute('aria-current', 'true'); p.append(b); }
      } else p.append(el('span', '', where));
      root.append(p);
    }
    if (extra) root.append(extra);
    if (before || after) {
      const foot = el('footer');
      const step = (c, dir) => { const b = button('', dir < 0 ? '‹ ' : `${tr('danach')} `, () => onStep(dir)); b.append(nameNode(c, german), dir < 0 ? '' : ' ›'); if (dir < 0) b.setAttribute('aria-label', tr`Davor: ${b.textContent.slice(2)}`); foot.append(b); };
      if (before) step(before, -1);
      if (after) step(after, 1);
      root.append(foot);
    }
  }

  const place = () => { if (!root.hidden) placeCard(root, anchor?.()); };
  addEventListener('resize', place);

  return {
    el: root,
    /** @param {object} d  siehe oben @param {() => ({name:DOMRect, notes:DOMRect}|null)} [at]  wo der Akkord steht */
    show(d, at = null) { data = d; anchor = at; root.hidden = false; draw(); place(); },
    /** Neu schreiben, z. B. nach dem Wechsel der Sprache. */
    redraw() { if (!root.hidden) { draw(); place(); } },
    place,
    hide() { root.hidden = true; data = null; },
    get open() { return !root.hidden; },
  };
}
