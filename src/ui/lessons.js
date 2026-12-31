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
const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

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
 * @param {() => void} [app.changed]  durchgespielt oder von vorn: Das Tablet soll es gleich wissen
 * @param {() => void} app.close    zurück zum Kurs
 * @param {object} [far]            am Tablet: der Kurs läuft am Laptop, dieses Gerät zeigt und bedient ihn
 * @param {() => Record<string,string>} far.progress  Stand, vom Laptop
 * @param {(id:string) => boolean} far.open
 * @param {() => boolean} far.can   darf dieses Tablet Schritte öffnen?
 * @param {() => object|null} far.score
 * @param {(how:string) => void} far.passed  hier durchgespielt, weil das Tablet selbst zuhört
 */
export function createLessons(els, app, far = null) {
  const load = far ? far.progress : stored;
  let wanted = null; // Tablet: diesen Schritt hat es gerade geöffnet
  let lesson = null, through = null, ended = null; // ended: null | 'done' | 'smooth'

  const german = () => lang() === 'de';
  const number = (l) => LESSONS.indexOf(l) + 1;
  const after = (l) => LESSONS[number(l)];
  /** Der erste Schritt, der noch offen ist. */
  const current = (done) => LESSONS.find((l) => !done[l.id]);

  /** @param {boolean} [quiet]  ohne die Erklärung, die liest gerade jemand am Tablet */
  async function open(l, quiet = false) {
    if (far) { if (far.open(l.id)) wanted = l.id; return true; }
    if (quiet) return app.open(l, lessonXml(l, german()));
    if (!await app.open(l, lessonXml(l, german()))) return false;
    explain();
    return true;
  }
  const barsOf = (score) => new Through([...new Set(score.performance.map((p) => p.measureIndex))].sort((a, b) => a - b));
  function again() { ended = null; through?.again(); render(); app.again(); app.changed?.(); }
  function save(how) {
    const done = stored();
    if (done[lesson.id] !== 'smooth') try { localStorage.setItem(KEY, JSON.stringify({ ...done, [lesson.id]: how })); } catch { /* gesperrt: gilt dann nur jetzt */ }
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
    const may = !far || far.can(), next = may && after(lesson), row = el('div', 'g2');
    row.append(button('mid', tr('Noch mal'), again), ...(may ? [button('mid', tr('Zum Kurs'), app.close)] : []));
    els.ask.replaceChildren(
      el('p', '', `${ended === 'smooth' ? tr('Ohne Stocken durchgespielt!') : tr('Durchgespielt!')} ${next ? tr('Weiter?') : after(lesson) ? '' : tr('Das war der ganze Kurs.')}`),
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
      through = l && barsOf(score);
      render();
    },
    /** Ein Takt wurde gespielt; vom Simulator zählt er nur zum Ausprobieren. */
    bar(measureIndex, what, trial) {
      const how = lesson && !ended && through?.bar(measureIndex, what);
      if (!how) return;
      ended = how;
      if (far) far.passed(how); else if (!trial) save(how);
      render(); app.changed?.();
    },
    /** Laptop: Das Tablet hat selbst zugehört, und der Schritt ist durch. */
    passed(how) { if (!lesson) return; ended = how; save(how); render(); app.changed?.(); },
    open, again, progress: load,
    get now() { return lesson; },
    /** Laptop: was das Tablet vom offenen Schritt wissen muss, und dort */
    get state() { return lesson && { id: lesson.id, ended }; },
    set state(s) {
      const l = s && LESSONS.find((x) => x.id === s.id);
      if ((l || null) !== lesson) {
        lesson = l || null;
        through = l && far.score() ? barsOf(far.score()) : null;
        if (l && l.id === wanted) explain();
        wanted = null;
      } else if ((s?.ended || null) === ended) return;
      ended = s?.ended || null;
      render();
    },
    refresh: render,
  };
}
