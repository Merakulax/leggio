/**
 * Leggio – Ruhe: wann das Pult beim Spielen zurücktritt. Sein Platz bleibt frei, die Noten rücken nicht.
 *
 *   Maus:         zeigt sich bei jeder Bewegung und geht beim Zuhören nach HIDE_MS von selbst, nie aber unter dem Zeiger.
 *   Finger/Stift: bleibt stehen, bis man in die Noten tippt (app.js, tapScore). Keine Uhr.
 *
 * Es zählt, womit zuletzt bedient wurde: Ein Laptop mit Touchscreen verhält sich je nachdem wie das eine oder das andere.
 */

export const HIDE_MS = 2500;

/**
 * @param {object} o
 * @param {HTMLElement} o.body            bekommt die Klasse chrome-hidden
 * @param {boolean} o.touch               Annahme bis zur ersten Eingabe
 * @param {() => boolean} o.listening     es wird zugehört oder vorgespielt
 * @param {() => boolean} o.busy          am Pult ist etwas offen, das man noch braucht
 * @param {() => boolean} o.ready         es sind Noten zu sehen
 * @param {() => void} [o.onRest]         unmittelbar bevor es von selbst geht
 */
export function createRuhe(o) {
  let timer = 0, touch = o.touch, over = false, x = -1, y = -1;

  function hide() {
    if (!o.ready() || o.busy() || over) return;
    o.body.classList.add('chrome-hidden');
  }
  /** Die Uhr neu stellen; bei Finger und Stift und unter dem Mauszeiger läuft keine. */
  function arm() {
    clearTimeout(timer);
    if (touch || over || !o.listening()) return;
    timer = setTimeout(() => {
      if (!o.listening()) return;
      if (o.busy()) { arm(); return; }
      o.onRest?.();
      hide();
    }, HIDE_MS);
  }
  function show() {
    o.body.classList.remove('chrome-hidden');
    arm();
  }

  return {
    show, hide, arm,
    get hidden() { return o.body.classList.contains('chrome-hidden'); },
    get touch() { return touch; },
    /** Jedes pointerdown und pointermove. atPult: Der Zeiger steht über dem Pult oder seinem leeren Platz. */
    pointer(e, atPult) {
      const mouse = e.pointerType === 'mouse';
      if (!mouse && e.type !== 'pointerdown') return; // ein schwebender Stift bedient noch nichts
      if (mouse && e.type === 'pointermove' && Math.abs(e.clientX - x) + Math.abs(e.clientY - y) < 4 && atPult === over) return; // Zittern
      touch = !mouse;
      over = mouse && atPult;
      if (mouse) { x = e.clientX; y = e.clientY; }
      if (mouse && e.type === 'pointermove') show(); else arm();
    },
    /** Die Maus hat das Fenster verlassen. */
    left() { if (over) { over = false; arm(); } },
  };
}
