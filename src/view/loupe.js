// Lupe beim Setzen mit dem Finger: zeigt über dem Finger vergrößert, was er verdeckt. In der Mitte steht,
// was beim Loslassen gesetzt wird. Arbeitet auf einer Kopie des Notenblatts, funktioniert also für
// PDF, Zeilen und MusicXML gleich.

const SIZE = 148;      // Durchmesser (px)
const ZOOM = 2.2;
const LIFT = 28;       // Abstand zwischen Finger und Lupenrand (px)
const SHEET = '.pdf-page, .pdf-row, .xml-content';

export class Loupe {
  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'loupe';
    this.el.hidden = true;
    this.el.style.width = this.el.style.height = `${SIZE}px`;
    this.mark = document.createElement('div');
    this.mark.className = 'loupe-mark';
    this.el.appendChild(this.mark);
    document.body.appendChild(this.el);
  }

  /** @param {HTMLElement|null} ghost  Vorschau dessen, was gesetzt wird (in Blattgröße, wird mitvergrößert) */
  show(x, y, ghost) {
    this.mark.replaceChildren(...(ghost ? [ghost] : []));
    this.mark.classList.toggle('empty', !ghost);
    this.mark.style.transform = `scale(${ZOOM})`;
    this.el.hidden = false;
    this.move(x, y);
  }

  move(x, y) {
    if (this.el.hidden) return;
    const sheet = document.elementFromPoint(x, y)?.closest(SHEET);
    if (sheet && sheet !== this.sheet) this._copy(sheet);
    if (this.copy) {
      const r = this.sheet.getBoundingClientRect();
      this.copy.style.transform = `translate(${SIZE / 2 - (x - r.left) * ZOOM}px, ${SIZE / 2 - (y - r.top) * ZOOM}px) scale(${ZOOM})`;
    }
    // über dem Finger; ganz oben ist dort kein Platz, dann daneben
    const above = y - LIFT - SIZE >= 4;
    const cx = above ? x : x + (x > innerWidth / 2 ? -1 : 1) * (SIZE / 2 + LIFT + 16);
    const left = Math.max(4, Math.min(innerWidth - SIZE - 4, cx - SIZE / 2));
    const top = above ? y - LIFT - SIZE : Math.max(4, y - SIZE / 2);
    this.el.style.transform = `translate(${left}px, ${top}px)`;
  }

  hide() {
    this.el.hidden = true;
    this.copy?.remove();
    this.copy = this.sheet = null;
  }

  _copy(sheet) {
    this.copy?.remove();
    this.sheet = sheet;
    this.copy = sheet.cloneNode(true);
    // cloneNode kopiert den Inhalt von Leinwänden nicht mit
    const from = sheet.querySelectorAll('canvas');
    this.copy.querySelectorAll('canvas').forEach((c, i) => { if (c.width && c.height) c.getContext('2d').drawImage(from[i], 0, 0); });
    this.copy.classList.add('loupe-sheet');
    this.el.prepend(this.copy);
  }
}
