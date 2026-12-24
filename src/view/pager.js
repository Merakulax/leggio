// Blätterfläche: Seiten („panes“) liegen nebeneinander in einem waagerechten Scroll-Container mit
// Einrasten (scroll-snap). Wischen erledigt damit der Browser selbst in seinem Compositor-Thread:
// die Seite klebt am Finger, auch wenn JavaScript gerade beschäftigt ist.
//
// Blättern per Tipp, Taste, Pedal oder Mitverfolgen springt sofort auf die Zielseite und spielt dazu
// eine kurze Transform-Animation ab (ebenfalls im Compositor).

const TURN_MS = 240;
const EASE = 'cubic-bezier(.2,.7,.2,1)';
const SETTLE_MS = 160; // Ersatz für „scrollend“ in älteren Browsern

export class Pager {
  /**
   * @param {HTMLElement} host
   * @param {{onChange?:(index:number)=>void, onUserSettle?:(from:number,to:number)=>void}} opts
   *   onChange: eine andere Seite ist (überwiegend) sichtbar, egal wodurch.
   *   onUserSettle: von Hand gewischt und eingerastet.
   */
  constructor(host, opts = {}) {
    this.opts = opts;
    this.index = 0;
    this.panes = [];
    this.el = document.createElement('div');
    this.el.className = 'pager';
    this.track = document.createElement('div');
    this.track.className = 'pager-track';
    this.el.appendChild(this.track);
    host.appendChild(this.el);
    this._touches = 0;
    this._from = null;   // Seite, auf der eine Wischgeste begann
    this._anim = null;
    this._tries = 0;
    const touch = (e) => {
      this._touches = e.touches.length;
      if (e.type === 'touchstart') this._finishTurn();
      else if (!this._touches && this._from != null) this._armSettle();
    };
    for (const t of ['touchstart', 'touchend', 'touchcancel']) this.el.addEventListener(t, touch, { passive: true });
    this.el.addEventListener('scroll', (e) => { if (e.target === this.el) this._onScroll(); }, { passive: true });
    this.el.addEventListener('scrollend', (e) => { if (e.target === this.el) this._settle(); }, { passive: true });
  }

  get width() { return this.el.clientWidth; }
  get current() { return this.panes[this.index] || null; }
  /** true, solange ein Finger auf den Noten liegt oder die Seite noch nicht eingerastet ist. */
  get busy() { return this._touches > 0 || this._from != null; }

  setPanes(panes, index = 0) {
    this._finishTurn();
    this.panes = panes;
    this.track.replaceChildren(...panes);
    this.index = Math.max(0, Math.min(panes.length - 1, index));
    this._from = null;
    this.realign();
  }

  /** Nach Größenänderungen wieder genau auf die aktuelle Seite stellen. */
  realign() { this._w = this.width; this.el.scrollLeft = this.index * this._w; }

  /** @param {{animate?:boolean}} [o] */
  goTo(index, { animate = true } = {}) {
    if (index < 0 || index >= this.panes.length || index === this.index) return false;
    this._finishTurn();
    const old = this.index;
    this._from = null;
    clearTimeout(this._settleT);
    this.index = index;
    const slide = animate && Math.abs(index - old) === 1 && this.track.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Während der Animation nicht einrasten: der verschobene Inhalt würde den Browser zum Nachstellen verleiten
    if (slide) this.el.style.scrollSnapType = 'none';
    this.realign();
    if (slide) {
      const a = this.track.animate(
        [{ transform: `translate3d(${(index - old) * this.width}px,0,0)` }, { transform: 'translate3d(0,0,0)' }],
        { duration: TURN_MS, easing: EASE });
      this._anim = a;
      a.onfinish = () => { if (this._anim === a) this._finishTurn(); };
    }
    this.opts.onChange?.(index);
    return true;
  }

  _finishTurn() {
    if (!this._anim) return;
    const a = this._anim;
    this._anim = null;
    a.cancel();
    this.el.style.scrollSnapType = '';
    this.realign();
  }

  _onScroll() {
    const w = this.width;
    if (!w || this._anim || !this.panes.length) return;
    if (w !== this._w) { this.realign(); return; } // Fenster gedreht oder verkleinert, nicht gewischt
    const pos = this.el.scrollLeft / w;
    const i = Math.max(0, Math.min(this.panes.length - 1, Math.round(pos)));
    if (this._from == null) {
      if (Math.abs(pos - this.index) < 0.01) return; // eigene Positionierung
      this._from = this.index;
    }
    this._armSettle();
    if (i !== this.index) { this.index = i; this.opts.onChange?.(i); }
  }

  _armSettle() {
    clearTimeout(this._settleT);
    this._tries = 0;
    this._settleT = setTimeout(() => this._settle(), SETTLE_MS);
  }

  _settle() {
    clearTimeout(this._settleT);
    if (this._from == null || this._touches > 0) return;
    const w = this.width;
    // noch zwischen zwei Seiten: der Browser rastet gerade ein
    if (w && Math.abs(this.el.scrollLeft / w - this.index) > 0.02) {
      if (++this._tries < 5) { this._settleT = setTimeout(() => this._settle(), SETTLE_MS); return; }
      this.realign();
    }
    const from = this._from;
    this._from = null;
    if (from !== this.index) this.opts.onUserSettle?.(from, this.index);
  }

  destroy() {
    clearTimeout(this._settleT);
    this._finishTurn();
    this.el.remove();
  }
}
