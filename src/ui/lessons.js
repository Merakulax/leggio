/**
 * Leggio – „Klavier lernen“: der Kurs im Regal, die Erklärung zu jedem Schritt und das Ende eines Schritts.
 * Was darin gespielt wird, steht in src/learn/course.js. Erledigt ist ein Schritt, wenn Leggio das Stück einmal ganz gehört hat;
 * weitergehen darf man immer.
 */
import { CHAPTERS, freshNotes, LESSONS, lessonXml, Through } from '../learn/course.js';
import { noteName } from '../score/chords.js';
import { lang, tr } from '../i18n.js';
import { keyboard } from './chordcard.js';
import { ask } from './regal.js';

const KEY = 'leggio.kurs'; // Schritt → 'done' (durchgespielt) | 'smooth' (ohne Stocken)
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(cls, text, onclick) {
  const b = el('button', `key ${cls}`);
  b.type = 'button';
  b.append(el('span', '', text));
  b.onclick = onclick;
  return b;
}

/**
 * @param {{now:HTMLElement, step:HTMLElement, ask:HTMLElement}} els  Taste mit der Erklärung, ihr Text, Frage am Ende eines Schritts
 * @param {object} app
 * @param {(lesson:object, xml:string) => Promise<boolean>} app.open
 * @param {() => void} app.listen   zuhören, nie über den Simulator
 * @param {() => void} app.play     vorspielen
 * @param {() => void} app.again    zurück an den Anfang
 * @param {() => void} app.close    zurück zum Kurs
 */
export function createLessons(els, app) {
  let lesson = null, through = null, ended = null; // ended: null | 'done' | 'smooth'

  const german = () => lang() === 'de';
  const number = (l) => LESSONS.indexOf(l) + 1;
  const after = (l) => LESSONS[number(l)];
  /** Der erste Schritt, der noch offen ist. */
  const current = (done) => LESSONS.find((l) => !done[l.id]);

  async function open(l) {
    if (await app.open(l, lessonXml(l, german()))) await explain();
  }

  async function explain() {
    const l = lesson, fresh = freshNotes(l), body = [];
    body.push(el('p', '', tr(l.say)));
    if (fresh.length) {
      const map = new Map([[60, { pitch: { step: 'C', alter: 0 } }], ...fresh.map((n) => [n.midi, n])]), box = el('figure', 'fresh'), known = fresh.every((n) => n.midi !== 60);
      box.append(keyboard([...fresh.map((n) => ({ midi: n.midi, role: 'root' })), ...(known ? [{ midi: 60 }] : [])], (m) => noteName(map.get(m).pitch, german()), [48, 76]),
        el('figcaption', '', `${fresh.length === 1 ? tr('Neu ist dieser Ton.') : tr('Neu sind diese Töne.')}${known ? ` ${tr('Grau ist das mittlere C.')}` : ''}`));
      body.push(box);
    }
    const what = await ask({ title: tr`Schritt ${number(l)}: ${tr(l.title)}`, body, keys: [[tr('Erst vorspielen'), 'quiet', 'play'], [tr('Selbst spielen'), 'lit first', 'listen']] });
    if (what && lesson === l) app[what]();
  }

  function render() {
    els.now.hidden = !lesson;
    els.ask.hidden = !lesson || !ended;
    if (!lesson) return;
    els.step.textContent = tr`Schritt ${number(lesson)} von ${LESSONS.length}`;
    if (!ended) return;
    const next = after(lesson), row = el('div', 'g2');
    row.append(button('mid', tr('Noch mal'), () => { ended = null; through.again(); render(); app.again(); }), button('mid', tr('Zum Kurs'), app.close));
    els.ask.replaceChildren(
      el('p', '', `${ended === 'smooth' ? tr('Ohne Stocken durchgespielt!') : tr('Durchgespielt!')} ${next ? tr('Weiter?') : tr('Das war der ganze Kurs.')}`),
      ...(next ? [button('lit', tr`Schritt ${number(next)}`, () => open(next))] : []), row,
    );
  }

  els.now.onclick = explain;

  return {
    /** Fortschritt für die Taste im Regal */
    count: () => `${LESSONS.filter((l) => load()[l.id]).length}/${LESSONS.length}`,
    /** Der Kurs als Liste. @returns {HTMLElement[]} */
    draw() {
      const done = load(), here = current(done), out = [el('h1', '', tr('Klavier lernen')), el('p', 'intro', tr('Vom ersten Ton bis zu einem Lied mit beiden Händen. Leggio hört zu, zeigt die Stelle und merkt, wenn du ein Stück durchgespielt hast. Du brauchst ein Klavier oder Keyboard, Vorwissen nicht.'))];
      for (const [id, name] of Object.entries(CHAPTERS)) {
        const head = el('header', 'bar');
        head.append(el('h2', '', tr(name)));
        out.push(head);
        for (const l of LESSONS.filter((x) => x.chapter === id)) {
          const r = el('article', `row lesson${l === here ? ' here' : ''}`), n = el('span', 'step-no', String(number(l)));
          r.append(n, el('h3', '', tr(l.title)), el('span', 'by-whom', tr(l.by)),
            el('p', 'state', done[l.id] === 'smooth' ? tr('ohne Stocken') : done[l.id] ? tr('durchgespielt') : ''),
            button(l === here ? 'lit mid' : 'lift mid', l === here && number(l) === 1 ? tr('Anfangen') : l === here ? tr('Weiter') : tr('Öffnen'), () => open(l)));
          if (done[l.id]) r.classList.add('done');
          out.push(r);
        }
      }
      return out;
    },
    /** Ein anderes Stück ist offen, vielleicht ein Schritt des Kurses. */
    opened(l, score) {
      lesson = l; ended = null;
      through = l && new Through([...new Set(score.performance.map((p) => p.measureIndex))].sort((a, b) => a - b));
      render();
    },
    /** Ein Takt wurde gespielt; vom Simulator zählt er nur zum Ausprobieren. */
    bar(measureIndex, what, trial) {
      const how = lesson && !ended && through.bar(measureIndex, what);
      if (!how) return;
      ended = how;
      const done = load();
      if (!trial && done[lesson.id] !== 'smooth') try { localStorage.setItem(KEY, JSON.stringify({ ...done, [lesson.id]: how })); } catch { /* gesperrt: gilt dann nur jetzt */ }
      render();
    },
    refresh: render,
  };
}
