// PDF-Ansicht (pdf.js).
//
// Zwei Darstellungen:
//  • Seiten: ein Blatt (eine bis drei Seiten nebeneinander) je Bildschirm, eingepasst auf Höhe oder
//    Breite. Alle Blätter liegen nebeneinander im Pager (src/view/pager.js), man wischt wie in einem
//    Buch. Gezeichnet werden nur das sichtbare Blatt und seine Nachbarn, der Rest hat kleine
//    Vorschaubilder. Ist bekannt, wo die Takte stehen (Takt-Layout), scrollt die Ansicht beim Spielen
//    mit, wenn die Seite höher als der Bildschirm ist (Breite einpassen, Zoom).
//  • Zeilen: die Takte werden aus den Seiten ausgeschnitten und neu umbrochen – so viele pro Zeile,
//    wie in die Bildschirmbreite passen. Zeilen, die mitten im System beginnen, bekommen Schlüssel
//    und Tonart vorangestellt; alte Zeilenanfänge mitten in einer Zeile verlieren sie (rowcut.js), Bögen
//    über den Umbruch werden neu gezogen (rowbows.js). Die Ansicht scrollt beim Spielen mit. Braucht das Takt-Layout.
//
// Annotationen bleiben in Seitenkoordinaten (Seite, x, y in 0..1) gespeichert und werden in beiden
// Darstellungen an die richtige Stelle gerechnet.

import { followStop, nextStop } from './stops.js';
import { beatX, cellV, cellY, flowRows, measureRect, measuresBySystem } from '../score/layout.js';
import { arcPath, pageBows, rowBows, scaleMarks } from '../score/rowbows.js';
import { validCut } from '../score/rowcut.js';
import { WHOLE, cropLayout, normalizeCrop } from '../score/crop.js';
import { openPdf } from './pdfhost.js';
import { Pager } from './pager.js';
import { hardMark } from './hardmark.js';
import { pale, veils } from './voiceveil.js';
import { tr } from '../i18n.js';

const CACHE_PIXELS = 40e6;      // so viele Bildpunkte dürfen gezeichnete Seiten zusammen belegen (4 Byte je Punkt)
const MAX_EDGE = 4096;          // größte Kante eines Seiten-Bildpuffers (px)
const MAX_PIXELS = 4096 * 4096;
const THUMB_W = 260;            // Breite der Vorschaubilder (px)
const THUMB_RANGE = 24;         // Vorschaubilder für so viele Seiten vor und hinter der aktuellen
const GAP = 6;         // Abstand zwischen zwei Seiten (px), wie in styles.css (.pdf-spread)
const PAD = 8;         // Rand um die Seiten (px)
const MAX_SPREAD = 3;  // höchstens so viele Seiten nebeneinander (Seiten: auto)
const USER_SCROLL_HOLD_MS = 2500; // nach eigenem Scrollen so lange nicht automatisch mitscrollen
const INK_W = 760;     // Breite der Schwarzkarte einer Seite (Bildpunkte): fein genug für Notenhälse, klein genug für lange Stücke

/**
 * Zoom beim Loslassen: knapp über „ganz zu sehen“ rastet ein, sonst fehlt unten ein Streifen der letzten Zeile.
 * Beim Verkleinern großzügiger als beim Vergrößern, da will man die ganze Seite.
 */
export const snapZoom = (z, from) => (z < (z < from ? 1.12 : 1.04) ? 1 : z);

export class PdfView {
  /**
   * @param {HTMLElement} host
   * @param {object} opts { onRendered(), onPageChange(page), onUserTurn(fromPages, toPages), findCut(layout) }
   *   findCut: Schnittstellen für die Zeilen suchen, falls sie dem Layout noch fehlen; danach refreshCut().
   *   onPageChange feuert bei jedem Seitenwechsel, onUserTurn zusätzlich nach dem Wischen.
   */
  constructor(host, opts = {}) {
    this.mode = 'pdf';
    this.host = host;
    this.opts = opts;
    this.doc = null;
    this.pageSizes = [];       // [{w,h}] in PDF-Punkten
    this.page = 1;             // erste angezeigte Seite
    this.fit = 'height';       // 'height' | 'width' | 'rows'
    this.zoom = 1;             // Faktor auf die eingepasste Größe; > 1 = scrollbar
    this.spread = 'auto';
    this.cache = new Map();    // key → { canvas, promise, used }
    this.thumbs = new Map();   // Seite → { canvas, promise } (kleine Vorschau)
    this.spreads = [];         // Seitenmodus: je Blatt { pages, pane, el, slots }
    this.slots = [];           // Seitenmodus: alle Seiten { page, el, layer, hl, dbg, w, h, shown }
    this.rows = [];            // Zeilenmodus: { el, layer, hl, dbg, cells, width, height, firstMeasureIndex, drawn }
    this.layoutData = null;    // Takt-Layout (Seitenanteile), siehe src/score/layout.js; auf den Zuschnitt begrenzt
    this.fullLayout = null;    // dasselbe, wie es gesetzt wurde
    this.crop = null;          // Zuschnitt je Seite, siehe src/score/crop.js
    this.asleep = false;       // „Gesetzt“ ist zu sehen: alles bleibt geladen, gebaut wird erst wieder beim Aufwachen
    this.debug = false;
    this.labelFor = (mi) => String(mi + 1);
    this.highlight = null;
    this.range = null;         // Übebereich [von, bis] (Taktindizes): der Rest tritt zurück
    this._queue = [];
    this._rendering = false;
    this._drawing = null;      // was _pump gerade zeichnet
    this._epoch = 0;
    this._userScrollAt = -Infinity;
    this._visibleKey = '';
    this._marks = new Map();   // Seite → { promise, list } Bögen und Zeichen der PDF (nur Zeilenmodus)
    this._inkMaps = new Map(); // Seite → { w, h, dark }, nur wenn Akkordnamen an sind

    this.stage = document.createElement('div');
    this.stage.className = 'pdf-stage';
    host.appendChild(this.stage);
    this.pager = new Pager(this.stage, {
      onChange: (i) => this._paneChanged(i),
      onUserSettle: (from, to) => this.opts.onUserTurn?.(this.spreads[from]?.pages || [], this.spreads[to]?.pages || []),
    });
    this._ro = new ResizeObserver(() => this._onResize());
    this._ro.observe(host);
    this._lastSize = { w: host.clientWidth, h: host.clientHeight };
    const userScroll = () => { this._userScrollAt = performance.now(); };
    this.stage.addEventListener('wheel', userScroll, { passive: true });
    this.stage.addEventListener('touchmove', userScroll, { passive: true });
    this.stage.addEventListener('pointerdown', (e) => { if (e.target === this.scroller) userScroll(); });
  }

  async load(bytes) {
    const doc = await openPdf(bytes);
    if (this._dead) { doc.destroy(); return; } // inzwischen andere Noten geöffnet
    this.doc = doc;
    this.pageSizes = doc.sizes;
    this.page = 1;
    this.layout();
  }

  get pageCount() { return this.doc ? this.doc.numPages : 0; }

  /** true im Zeilenmodus (fortlaufend, kein Blättern im eigentlichen Sinn). */
  get continuous() { return this.fit === 'rows' && !!this.layoutData; }

  /** true, solange gerade gewischt wird: automatisches Blättern soll dann warten. */
  get busy() { return !this.continuous && this.pager.busy; }

  /** Das Element, das senkrecht scrollt: die Zeilen oder das aktuelle Blatt. */
  get scroller() { return this.continuous ? this.rowsBox : this.spreads[this.pager.index]?.pane || this.stage; }

  /** Wie viele Seiten nebeneinander stehen (Seitenmodus). */
  get spreadCount() {
    if (this.continuous) return 1;
    const n = this.pageCount;
    if (this.spread === 'double') return Math.min(2, Math.max(1, n));
    if (this.spread === 'triple') return Math.min(3, Math.max(1, n));
    if (this.spread === 'single' || n < 2) return 1;
    if (this.fit === 'width') return 1;
    const { w, h } = this._avail();
    const ps = this.pageSizes[0] || { w: 595, h: 842 };
    // so viele auf Höhe eingepasste Seiten, wie in die Breite passen (breite Bildschirme: drei)
    const [x0, y0, x1, y1] = this._box(1), pageW = ((ps.w * (x1 - x0)) / (ps.h * (y1 - y0))) * h;
    let k = 1;
    while (k < Math.min(MAX_SPREAD, n) && w >= (k + 1) * pageW * 0.92 + k * GAP) k++;
    return k;
  }

  /** Kompatibilität: true, wenn mehr als eine Seite gezeigt wird. */
  get isDouble() { return this.spreadCount > 1; }

  /** Seiten, die zu einem Blatt gehören. */
  pagesFor(page) {
    page = Math.max(1, Math.min(this.pageCount || 1, page));
    const n = this.spreadCount;
    if (n === 1) return [page];
    const first = Math.floor((page - 1) / n) * n + 1;
    const out = [];
    for (let p = first; p < first + n && p <= this.pageCount; p++) out.push(p);
    return out;
  }

  visiblePages() {
    if (this.continuous) return this._rowsVisiblePages();
    return this.spreads[this.pager.index]?.pages.slice() || [];
  }

  setLayout({ fit, spread, zoom } = {}) {
    if (fit) this.fit = fit;
    if (zoom) this.zoom = this._clampZoom(zoom);
    if (spread) this.spread = spread;
    if (!this.doc) return;
    if (this.continuous) {
      const keep = this._firstVisibleMeasure();
      this.layout();
      if (keep != null) this._scrollToMeasure(keep, { smooth: false });
      return;
    }
    if (!zoom || fit || spread) { this.layout(); return; }
    const r = this.stage.getBoundingClientRect();
    this._zoomAround(this.zoom, r.left + r.width / 2, r.top + r.height / 2);
  }

  _clampZoom(z) { return Math.max(this.fit === 'rows' ? 0.5 : 1, Math.min(4, z)); }

  // ---- Zwei-Finger-Zoom: Vorschau per Transform, scharf erst am Ende ------------------------------

  /** Vorschau während der Geste. (x, y) = Mitte der Finger am Anfang, (dx, dy) = ihre Verschiebung. */
  previewZoom(f, x, y, dx = 0, dy = 0) {
    const el = this.continuous ? this.rowsInner : this.spreads[this.pager.index]?.el;
    if (!el) return;
    if (!this._pinch) {
      const r = el.getBoundingClientRect();
      this._pinch = { el, zoom: this.zoom, ox: x - r.left, oy: y - r.top };
      el.style.transformOrigin = `${this._pinch.ox}px ${this._pinch.oy}px`;
      el.style.willChange = 'transform';
    }
    const real = this._clampZoom(this._pinch.zoom * f) / this._pinch.zoom;
    el.style.transform = `translate3d(${dx}px,${dy}px,0) scale(${real})`;
  }

  /** Geste beendet: Vorschau weg, richtige Größe setzen. Gibt den neuen Zoom zurück. */
  commitZoom(f, x, y, dx = 0, dy = 0) {
    const p = this._pinch;
    this._pinch = null;
    if (p) { p.el.style.transform = ''; p.el.style.transformOrigin = ''; p.el.style.willChange = ''; }
    const z = Math.round(this._clampZoom((p?.zoom || this.zoom) * f) * 100) / 100;
    if (this.continuous) { if (z !== this.zoom) this.setLayout({ zoom: z }); return this.zoom; }
    this._zoomAround(snapZoom(z, p?.zoom || this.zoom), x, y, dx, dy);
    return this.zoom;
  }

  /** Zoomen und dabei die Stelle unter (x, y) festhalten, verschoben um (dx, dy). */
  _zoomAround(zoom, x, y, dx = 0, dy = 0) {
    const sp = this.spreads[this.pager.index];
    let near = null;
    for (const s of sp?.slots || []) {
      const r = s.el.getBoundingClientRect();
      const f = (s.frame || s.el).getBoundingClientRect(), d = Math.max(f.left - x, x - f.right, 0) + Math.max(f.top - y, y - f.bottom, 0);
      if (!near || d < near.d) near = { d, s, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
    }
    this.zoom = zoom;
    this.layout();
    if (!near) return;
    const r = near.s.el.getBoundingClientRect();
    const pane = this.scroller;
    pane.scrollLeft += r.left + near.fx * r.width - (x + dx);
    pane.scrollTop += r.top + near.fy * r.height - (y + dy);
  }

  /** Takt-Layout setzen (oder entfernen). Baut den Zeilenmodus neu und zeichnet Markierung/Rahmen. */
  setMeasureLayout(layout) {
    this.fullLayout = layout || null;
    this.layoutData = cropLayout(this.fullLayout, this.crop);
    if (!this.doc) return;
    if (this.asleep) { this._dirty = true; return; }
    if (this.fit === 'rows') { this.layout(); this.opts.onPageChange?.(this.page); return; }
    this._drawOverlays();
  }

  /** Zuschnitt der Seiten setzen; null = alles ganz. Bilder und Koordinaten bleiben die der ganzen Seite. */
  setCrop(crop) {
    const next = normalizeCrop(crop);
    if (JSON.stringify(next) === JSON.stringify(this.crop)) return;
    this.crop = next;
    this.layoutData = cropLayout(this.fullLayout, next);
    if (!this.doc) return;
    const keep = this.continuous && this.rowsBox ? this._firstVisibleMeasure() : null;
    this.layout();
    if (keep !== null) this._scrollToMeasure(keep, { smooth: false });
  }
  _box(page) { return this.crop?.[page] || WHOLE; }

  /** Schlafen legen, solange eine andere Ansicht desselben Stücks zu sehen ist. */
  setAsleep(on) {
    if (on === this.asleep) return;
    this.asleep = on;
    this.stage.hidden = on;
    if (on) return;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (this._dirty || w !== this._lastSize.w || h !== this._lastSize.h) { this._lastSize = { w, h }; this.layout(); }
  }

  setDebug(on) {
    this.debug = !!on;
    this.stage.classList.toggle('debug', this.debug);
    this._drawOverlays();
  }

  /** Bild-↓ bei Zoom: erst innerhalb des Blatts scrollen. Gibt true zurück, wenn gescrollt wurde. */
  scrollStep(dir) {
    const st = this.scroller;
    const max = st.scrollHeight - st.clientHeight;
    if (max <= 4) return false;
    if (dir > 0 && st.scrollTop >= max - 4) return false;
    if (dir < 0 && st.scrollTop <= 4) return false;
    // Beim schnellen Weiterblättern vom Ziel aus rechnen, nicht von irgendwo unterwegs
    const now = performance.now(), aim = this._aim, from = aim && aim.st === st && now - aim.at < 500 && this._userScrollAt < aim.at ? aim.top : st.scrollTop;
    const bands = this._bands(), top = bands.length ? nextStop(bands, from, st.clientHeight, dir) : from + dir * st.clientHeight * 0.85;
    if (top === null && this.continuous) return false;
    // auf der Seite kommt hinter der letzten Zeile noch ihr Rand
    const to = Math.max(0, Math.min(max, top ?? (dir > 0 ? max : 0)));
    this._aim = { st, top: to, at: now };
    st.scrollTo({ top: to, behavior: 'smooth' });
    return true;
  }

  /** Lage der Zeilen im Scrollbereich; leer, wenn sie nicht bekannt sind oder zwei Seiten nebeneinander liegen. */
  _bands() {
    if (this.continuous) return this.rows.map((r) => ({ top: r.index ? r.el.offsetTop : 0, bottom: r.el.offsetTop + r.height }));
    const slots = this.spreads[this.pager.index]?.slots || [], L = this.layoutData;
    if (!L || slots.length !== 1) return [];
    const y = slots[0].el.getBoundingClientRect(), y0 = y.top - this.scroller.getBoundingClientRect().top + this.scroller.scrollTop;
    return L.systems.filter((s) => s.page === slots[0].page).map((s) => ({ top: y0 + s.bandTop * y.height, bottom: y0 + s.bandBottom * y.height })).sort((a, b) => a.top - b.top);
  }

  canNext() {
    if (this.continuous) { const st = this.scroller; return nextStop(this._bands(), st.scrollTop, st.clientHeight, 1) !== null; }
    return this.pager.index < this.spreads.length - 1;
  }
  canPrev() {
    if (this.continuous) return this.scroller.scrollTop > 4;
    return this.pager.index > 0;
  }
  next() { return this.continuous ? this.scrollStep(1) : this.pager.goTo(this.pager.index + 1); }
  prev() { return this.continuous ? this.scrollStep(-1) : this.pager.goTo(this.pager.index - 1); }

  /** Zeigt das Blatt mit der Seite `page`. Gibt true zurück, wenn sich etwas geändert hat. */
  showPage(page, { animate = true } = {}) {
    if (!this.doc) return false;
    if (page < 1 || page > this.pageCount) return false;
    if (this.continuous) {
      const r = this.rows.find((row) => row.cells.some((c) => c.page >= page));
      if (!r) return false;
      if (this.visiblePages().includes(page)) return false;
      this._scrollRowTo(r);
      return true;
    }
    return this.pager.goTo(this.spreads.findIndex((s) => s.pages.includes(page)), { animate });
  }

  /** Neu aufbauen (nach Laden, Größenänderung, Layoutwechsel). */
  layout() {
    if (!this.doc) return;
    if (this.asleep) { this._dirty = true; return; }
    this._dirty = false;
    if (this.continuous) { this._buildRows(); return; }
    this._buildPages();
  }

  /** Platz für die Noten. */
  _avail() {
    return { w: Math.max(100, this.host.clientWidth - 2 * PAD), h: Math.max(100, this.host.clientHeight - 2 * PAD) };
  }

  /** CSS-Größe einer ganzen Seite im aktuellen Layout (w, h) und, wo sie zugeschnitten ist, des sichtbaren Teils (box). */
  _cssSize(page, count) {
    const ps = this.pageSizes[page - 1];
    const { w, h } = this._avail();
    const colW = (w - (count - 1) * GAP) / count;
    const [x0, y0, x1, y1] = this._box(page), pw = ps.w * (x1 - x0), ph = ps.h * (y1 - y0);
    let scale = this.fit === 'width' ? colW / pw : Math.min(h / ph, colW / pw);
    scale *= this.zoom || 1;
    const size = { w: Math.floor(ps.w * scale), h: Math.floor(ps.h * scale) };
    if (this.crop?.[page]) size.box = { x: Math.round(x0 * size.w), y: Math.round(y0 * size.h), w: Math.floor(pw * scale), h: Math.floor(ph * scale) };
    return size;
  }

  // ---- Seitenmodus ------------------------------------------------------

  /** Blätter anlegen oder, wenn die Aufteilung gleich bleibt, nur ihre Größe ändern. */
  _buildPages() {
    this._epoch++;
    this._teardownRows();
    this.pager.el.hidden = false;
    const count = this.spreadCount;
    const groups = [];
    for (let p = 1; p <= this.pageCount; p += count) groups.push(this.pagesFor(p));
    const index = groups.findIndex((g) => g.includes(this.page));
    const same = groups.length === this.spreads.length && groups.every((g, i) => g.join() === this.spreads[i].pages.join());
    if (!same) {
      const old = new Map(this.slots.map((s) => [s.page, s]));
      this.spreads = groups.map((pages) => {
        const pane = document.createElement('section');
        pane.className = 'pane';
        const el = document.createElement('div');
        el.className = 'pdf-spread';
        const slots = pages.map((p) => old.get(p) || this._makeSlot(p));
        el.append(...slots.map((s) => s.frame || s.el));
        pane.appendChild(el);
        return { pages, pane, el, slots };
      });
      this.slots = this.spreads.flatMap((s) => s.slots);
      this.pager.setPanes(this.spreads.map((s) => s.pane), index);
    }
    for (const sp of this.spreads) {
      this._paneClasses(sp);
      for (const s of sp.slots) {
        const size = this._cssSize(s.page, sp.pages.length);
        s.el.style.width = `${size.w}px`; s.el.style.height = `${size.h}px`;
        s.w = size.w; s.h = size.h;
        this._frame(s, size.box);
      }
    }
    if (!same) for (const sp of this.spreads) sp.pane.scrollTop = 0;
    this.pager.realign();
    this.page = this.spreads[this.pager.index]?.pages[0] || 1;
    this._fill();
    this._drawOverlays();
    this.opts.onRendered?.();
  }

  /** Ist das Blatt höher oder breiter als der Bildschirm (dann lässt es sich verschieben)? */
  get _tall() { return this.fit === 'width' || this.zoom > 1; }

  _paneClasses(sp) {
    sp.pane.classList.toggle('scrolls', this._tall);
  }

  _makeSlot(page) {
    const el = document.createElement('div');
    el.className = 'pdf-page';
    el.dataset.page = String(page);
    const hl = document.createElement('div'); hl.className = 'hl-layer';
    const dbg = document.createElement('div'); dbg.className = 'dbg-layer';
    const layer = document.createElement('div'); layer.className = 'annot-layer';
    el.append(hl, dbg, layer);
    return { page, el, layer, hl, dbg, w: 0, h: 0, shown: null };
  }

  /**
   * Zugeschnittene Seite: Das Blatt behält seine volle Größe und liegt verschoben in einem kleineren Rahmen, der den Rest
   * abschneidet. So bleiben Bild, Markierungen und Eintragungen unberührt.
   */
  _frame(slot, box) {
    const { el } = slot;
    if (!box) {
      if (slot.frame) { slot.frame.replaceWith(el); slot.frame = null; el.style.transform = ''; }
      return;
    }
    if (!slot.frame) {
      slot.frame = document.createElement('div');
      slot.frame.className = 'pdf-crop';
      el.replaceWith(slot.frame);
      slot.frame.append(el);
    }
    slot.frame.style.width = `${box.w}px`; slot.frame.style.height = `${box.h}px`;
    el.style.transform = `translate(${-box.x}px, ${-box.y}px)`;
  }

  /** Ein anderes Blatt ist sichtbar (gewischt oder geblättert). */
  _paneChanged(i) {
    const sp = this.spreads[i];
    if (!sp) return;
    this.page = sp.pages[0];
    // Alle anderen Blätter wieder nach oben links stellen, sobald sie sicher nicht mehr zu sehen sind
    clearTimeout(this._homeT);
    this._homeT = setTimeout(() => this._homeOthers(), 450);
    this._fill();
    this.opts.onPageChange?.(this.page);
  }

  _homeOthers() {
    if (this.busy) { this._homeT = setTimeout(() => this._homeOthers(), 450); return; }
    this.spreads.forEach((s, k) => { if (k !== this.pager.index) { s.pane.scrollLeft = 0; s.pane.scrollTop = 0; } });
  }

  _near(k) { return Math.abs(k - this.pager.index) <= 1; }

  /**
   * Bilder für das sichtbare Blatt und die Nachbarn besorgen. Reihenfolge = Dringlichkeit:
   * sichtbar, nächstes, voriges, übernächstes; danach kleine Vorschaubilder für die Umgebung.
   */
  _fill() {
    const i = this.pager.index;
    this._queue = []; // was noch wartet, gehört evtl. zu einem längst überblätterten Blatt
    const order = [i, i + 1, i - 1];
    if (this.zoom <= 1) order.push(i + 2);
    for (const k of order) {
      for (const s of this.spreads[k]?.slots || []) {
        const e = this._enqueue(s.page, s.w, s.h);
        if (this._near(k)) this._show(s, e);
      }
    }
    // gleich etwas zeigen: ältere Größe derselben Seite oder die Vorschau
    this.spreads.forEach((sp, k) => { if (this._near(k)) for (const s of sp.slots) if (!s.shown) this._placeholder(s); });
    const p0 = this.page;
    for (let d = 1; d <= THUMB_RANGE; d++) for (const p of [p0 + d, p0 - d]) if (p >= 1 && p <= this.pageCount) this._enqueueThumb(p);
    this._pump();
  }

  _show(slot, entry) {
    const want = (slot.want = entry.key);
    entry.used = performance.now();
    const place = () => {
      if (slot.want !== want || !entry.canvas.width) return; // inzwischen andere Größe gewünscht
      this._setCanvas(slot, entry.canvas);
    };
    if (entry.done) place(); else entry.promise.then(place, () => {});
  }

  _setCanvas(slot, canvas) {
    if (slot.shown === canvas) return;
    canvas.className = 'pdf-canvas';
    if (slot.shown?.parentNode === slot.el) slot.shown.replaceWith(canvas); else slot.el.prepend(canvas);
    slot.shown = canvas;
  }

  _placeholder(slot) {
    const stale = [...this.cache.values()].find((e) => e.page === slot.page && e.done && !e.canvas.isConnected);
    const c = stale?.canvas || (this.thumbs.get(slot.page)?.done ? this.thumbs.get(slot.page).canvas : null);
    if (c) this._setCanvas(slot, c);
  }

  // ---- Zeichnen: eine Seite nach der anderen, im Worker (pdfhost.js) --------------------------------

  _key(page, w, h, bare) { return `${page}|${w}x${h}|${devicePixelRatio}${bare ? '|b' : ''}`; }

  /** @param {boolean} [bare]  ohne die Bögen, die der Zeilenmodus selbst zieht */
  _enqueue(page, w, h, bare = false) {
    const key = this._key(page, w, h, bare);
    let entry = this.cache.get(key);
    if (!entry) {
      entry = { key, page, w, h, bare, canvas: document.createElement('canvas'), done: false, used: performance.now() };
      entry.promise = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; });
      entry.promise.catch(() => {});
      this.cache.set(key, entry);
    }
    if (!entry.done && !entry.busy && !this._queue.includes(entry)) this._queue.push(entry);
    return entry;
  }

  _enqueueThumb(page) {
    if (this.thumbs.has(page)) {
      const t = this.thumbs.get(page);
      if (!t.done && !t.busy && !this._queue.includes(t)) this._queue.push(t);
      return;
    }
    const ps = this.pageSizes[page - 1];
    const t = { page, w: THUMB_W, h: Math.round((THUMB_W * ps.h) / ps.w), canvas: document.createElement('canvas'), done: false, thumb: true, resolve() {}, reject() {} };
    this.thumbs.set(page, t);
    this._queue.push(t);
  }

  async _pump() {
    if (this._rendering) return;
    this._rendering = true;
    try {
      while (this._queue.length && this.doc) {
        // Zeilen: das zuletzt Angeforderte zuerst (dort ist man beim schnellen Scrollen gerade angekommen)
        const entry = this.continuous ? this._queue.pop() : this._queue.shift();
        if (entry.done) continue;
        entry.busy = true;
        this._drawing = entry;
        try {
          await this._renderEntry(entry);
          entry.done = true;
          entry.resolve(entry.canvas);
          if (!entry.thumb) this.opts.onDrawn?.(entry.page);
        } catch (e) {
          if (entry.thumb) this.thumbs.delete(entry.page); else this.cache.delete(entry.key);
          entry.reject(e);
          if (e?.name !== 'RenderingCancelledException' && !this._dead) console.warn('PDF-Seite konnte nicht gerendert werden', e);
        }
        entry.busy = false;
        this._drawing = null;
        this._evict();
        if (!this._pagesPending()) this._releaseIdle();
      }
    } finally {
      this._rendering = false;
      this._drawing = null;
      this._releaseIdle();
    }
  }

  /** Wartet noch eine richtige Seite aufs Zeichnen? Vorschaubilder zählen nicht. */
  _pagesPending() { return (!!this._drawing && !this._drawing.thumb) || this._queue.some((e) => !e.thumb && !e.done); }
  _releaseIdle() { this._idle?.resolve(); this._idle = null; }

  /** Erfüllt, sobald das sichtbare Blatt und seine Nachbarn gezeichnet sind (für Nebenarbeiten wie die Takt-Suche). */
  whenIdle() {
    if (!this._rendering || !this._pagesPending()) return Promise.resolve();
    if (!this._idle) { this._idle = {}; this._idle.promise = new Promise((r) => { this._idle.resolve = r; }); }
    return this._idle.promise;
  }

  async _renderEntry(entry) {
    const base = this.pageSizes[entry.page - 1];
    const dpr = entry.thumb ? 1 : Math.min(3, window.devicePixelRatio || 1);
    // Bildpuffer begrenzen (Kante ≤ 4096 px, ≤ 16 Mio. Pixel): sonst bleiben Seiten bei starkem Zoom
    // auf großen/HiDPI-Bildschirmen leer oder der Tab läuft voll. Darüber wird der Puffer gestreckt.
    const scale = Math.min((entry.w / base.w) * dpr, MAX_EDGE / Math.max(base.w, base.h), Math.sqrt(MAX_PIXELS / (base.w * base.h)));
    const bows = entry.bows = entry.bare ? await this._bowsOf(entry.page) : [];
    const bitmap = await this.doc.render(entry.page, scale, bows.flatMap((b) => b.ops));
    const c = entry.canvas;
    c.width = bitmap.width; c.height = bitmap.height;
    c.getContext('bitmaprenderer').transferFromImageBitmap(bitmap); // übernimmt das Bild, ohne es zu kopieren
  }

  /** Bilder freigeben, die am längsten nicht gebraucht wurden, bis das Budget wieder reicht. */
  _evict() {
    const keep = new Set();
    this.spreads.forEach((sp, k) => { if (this._near(k)) for (const s of sp.slots) { keep.add(s.shown); keep.add(this.cache.get(s.want)?.canvas); } });
    for (const [k, n] of this._pinned || []) if (n > 0) keep.add(this.cache.get(k)?.canvas); // Zeilen warten noch auf diese Seiten
    let used = 0;
    const free = [];
    for (const e of this.cache.values()) {
      if (!e.done) continue;
      used += e.canvas.width * e.canvas.height;
      if (!keep.has(e.canvas)) free.push(e);
    }
    free.sort((a, b) => a.used - b.used);
    while (used > CACHE_PIXELS && free.length) {
      const e = free.shift();
      used -= e.canvas.width * e.canvas.height;
      this.cache.delete(e.key);
      const s = this.slots.find((x) => x.shown === e.canvas);
      if (s) { e.canvas.remove(); s.shown = null; }
      e.canvas.width = e.canvas.height = 0; // Speicher freigeben
    }
  }

  _onResize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (this.asleep || (w === this._lastSize.w && h === this._lastSize.h)) return;
    // Bildschirmtastatur beim Notizschreiben: Noten nicht neu aufbauen, sonst verliert das Textfeld den Fokus
    if (w === this._lastSize.w && document.activeElement?.isContentEditable) return;
    this._lastSize = { w, h };
    if (!this.doc) return;
    if (!this.continuous) this.pager.realign();
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      if (this.asleep) { this._dirty = true; return; }
      const keep = this.continuous ? this._firstVisibleMeasure() : null;
      this.layout();
      if (keep != null) this._scrollToMeasure(keep, { smooth: false });
      this.opts.onPageChange?.(this.page); // Seitenzahl nebeneinander kann sich geändert haben
    }, 120);
  }

  _onRowsScroll() {
    if (this._scrollRaf) return;
    this._scrollRaf = requestAnimationFrame(() => {
      this._scrollRaf = 0;
      if (!this.continuous) return;
      const key = this.visiblePages().join();
      if (key !== this._visibleKey) {
        this._visibleKey = key;
        this.page = this.visiblePages()[0] || 1;
        this.opts.onPageChange?.(this.page);
      }
    });
  }

  // ---- Zeilenmodus ------------------------------------------------------

  /** CSS-Größe einer Seite im Zeilenmodus: Notengröße wie „Auf Höhe“, mal Zoom; `row` weicht davon etwas ab (flowRows). */
  _rowPageSize(page, row = null) {
    const ps = this.pageSizes[page - 1] || this.pageSizes[0];
    const ps1 = this.pageSizes[0];
    const { h } = this._avail();
    const [, y0, , y1] = this._box(1), scale = (h / (ps1.h * (y1 - y0))) * (this.zoom || 1) * (row?.scale || 1);
    return { w: ps.w * scale, h: ps.h * scale };
  }

  _teardownRows() {
    this._io?.disconnect(); this._io = null;
    this.rows = [];
    this._pinned = new Map(); // Seitenbild-Schlüssel → Zahl der Zeilen, die noch darauf warten
    this.rowsBox?.remove();
    this.rowsBox = this.rowsInner = null;
  }

  _buildRows() {
    this._epoch++;
    this._teardownRows();
    this._queue = [];
    this.pager.el.hidden = true;
    this.pager.setPanes([]);
    this.spreads = []; this.slots = [];
    // Die Scrollleiste nimmt am Laptop Breite weg, am Tablet nicht: am leeren Kasten messen
    const box = document.createElement('div');
    box.className = 'pdf-rows-box';
    this.stage.appendChild(box);
    const width = Math.max(100, box.clientWidth - 2 * PAD);
    const cut = this._cut = validCut(this.layoutData) ? this.layoutData.cut : null;
    if (!cut) this.opts.findCut?.(this.fullLayout);
    const rows = flowRows(this.layoutData, (p) => this._rowPageSize(p), width, cut);
    if (this._chordRoom === 'over' || this._chordRoom === 'under') {
      for (const r of rows) {
        const c = r.cells.find((x) => x.kind === 'measure');
        const extra = Math.round(c ? 4 * this.layoutData.systems[this.layoutData.measures[c.mi].system].spacing * this._rowPageSize(c.page, r).h : 0);
        r.height += extra;
        if (this._chordRoom === 'over') for (const x of r.cells) x.y += extra;
      }
    }
    this._sharpest = { scale: Math.max(1, ...rows.map((r) => r.scale)) }; // ein Bild je Seite, scharf genug für die größte Zeile
    const inner = document.createElement('div');
    inner.className = 'pdf-rows';
    // Die gedruckte Überschrift fällt beim Ausschneiden weg
    const { title, by } = this.heading?.() || {};
    if (rows.length && title) {
      const head = document.createElement('div'), name = document.createElement('b'), who = document.createElement('span');
      head.className = 'rows-title'; name.textContent = title; who.textContent = by || '';
      head.append(name, who);
      inner.appendChild(head);
    }
    this.rows = rows.map((r, i) => {
      const el = document.createElement('div');
      el.className = 'pdf-row';
      el.style.width = `${r.width}px`;
      el.style.height = `${r.height}px`;
      el.dataset.row = String(i);
      const label = document.createElement('span');
      label.className = 'row-num';
      label.textContent = this.labelFor(r.firstMeasureIndex);
      const hl = document.createElement('div'); hl.className = 'hl-layer';
      const dbg = document.createElement('div'); dbg.className = 'dbg-layer';
      const layer = document.createElement('div'); layer.className = 'annot-layer';
      el.append(hl, dbg, layer, label);
      inner.appendChild(el);
      return { ...r, index: i, el, hl, dbg, layer, canvas: null, near: false };
    });
    box.appendChild(inner);
    // unten Luft, damit auch die letzte Zeile ganz nach oben kann
    if (rows.length) inner.style.paddingBottom = `${Math.max(8, Math.ceil(box.clientHeight - rows.at(-1).height))}px`;
    box.addEventListener('scroll', () => this._onRowsScroll(), { passive: true });
    this.rowsBox = box; this.rowsInner = inner;
    // Zeilen nur in der Nähe des sichtbaren Bereichs zeichnen und danach wieder freigeben:
    // lange Stücke würden sonst den Speicher eines Tablets füllen
    this._io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const row = this.rows[+e.target.dataset.row];
        if (!row) continue;
        row.near = e.isIntersecting;
        if (row.near) this._drawRow(row); else this._clearRow(row);
      }
    }, { root: box, rootMargin: '150% 0px' });
    for (const r of this.rows) this._io.observe(r.el);
    this._visibleKey = '';
    this._drawOverlays();
    this.opts.onRendered?.();
    this._onRowsScroll();
  }

  _clearRow(row) {
    if (!row.canvas) return;
    row.canvas.remove();
    row.canvas.width = row.canvas.height = 0;
    row.canvas = null;
  }

  _drawRow(row) {
    if (row.canvas || row.pending) return;
    row.pending = true;
    const epoch = this._epoch;
    const pages = [...new Set(row.cells.flatMap((c) => [c.page, ...(c.swap || []).map(([k]) => this.layoutData.systems[k].page)]))];
    const entries = pages.map((p) => { const s = this._rowPageSize(p, this._sharpest); return [p, this._enqueue(p, Math.round(s.w), Math.round(s.h), !!this._cut)]; });
    // Seitenbilder festhalten, bis diese Zeile gezeichnet ist (Referenzzähler: mehrere Zeilen teilen Seiten)
    const pins = this._pinned;
    for (const [, e] of entries) { e.used = performance.now(); pins.set(e.key, (pins.get(e.key) || 0) + 1); }
    const unpin = () => {
      row.pending = false;
      for (const [, e] of entries) {
        const n = (pins.get(e.key) || 0) - 1;
        if (n > 0) pins.set(e.key, n); else pins.delete(e.key);
      }
    };
    this._pump();
    Promise.all([Promise.all(entries.map(([, e]) => e.promise)), this._cut ? Promise.all(pages.map((p) => this._bowsOf(p))) : []]).then(([, bows]) => {
      if (epoch !== this._epoch || !row.near) return;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const c = document.createElement('canvas');
      c.className = 'pdf-canvas';
      c.width = Math.round(row.width * dpr); c.height = Math.round(row.height * dpr);
      const ctx = c.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      const map = new Map(entries);
      for (const cell of row.cells) {
        const src = map.get(cell.page).canvas;
        const sx = cell.sx0 * src.width, sw = (cell.sx1 - cell.sx0) * src.width, x = cell.x * dpr, w = cell.w * dpr;
        let from = cell.sy0;
        for (const to of [...(cell.gaps || []).map((g) => g.at), cell.sy1]) {
          const y = cellY(cell, from + 1e-9) * dpr, h = cellY(cell, to) * dpr - y;
          ctx.drawImage(src, sx, from * src.height, sw, (to - from) * src.height, x, y, w, h);
          // gestreckt wird eine einzige Bildzeile: Hälse und Taktstriche laufen durch
          if (to < cell.sy1) ctx.drawImage(src, sx, Math.round(to * src.height), sw, 1, x, y + h - 0.5, w, cellY(cell, to + 1e-9) * dpr - y - h + 1);
          from = to;
        }
        if (cell.kind === 'measure') this._wipe(ctx, cell, dpr);
        if (cell.swap) this._swapHead(ctx, map, cell, dpr, row);
        for (const t of cell.move || []) this._moveText(ctx, src, cell, t, dpr, row);
      }
      if (this._cut) { this._tidyEnd(ctx, map, row, dpr); this._tidyNumbers(ctx, row, dpr); }
      this._drawBows(ctx, row, new Map(pages.map((p, i) => [p, bows[i] || []])), dpr);
      row.canvas = c;
      row.el.prepend(c);
    }).catch(() => {}).finally(unpin);
  }

  /** Was im Ausschnitt steht, aber zur Zeile darüber oder darunter gehört (rowink.js), weiß übermalen. */
  _wipe(ctx, cell, dpr) {
    const kx = cell.w / (cell.sx1 - cell.sx0);
    ctx.fillStyle = '#fff';
    for (const [x0, y0, x1, y1] of this._cut?.bands[cell.system]?.wipe || []) {
      const a = Math.max(cell.sx0, x0), b = Math.min(cell.sx1, x1), top = Math.max(cell.sy0, y0), low = Math.min(cell.sy1, y1);
      if (a >= b || top >= low) continue;
      const y = cellY(cell, top);
      ctx.fillRect(Math.floor((cell.x + (a - cell.sx0) * kx) * dpr) - 1, Math.floor(y * dpr) - 1, Math.ceil((b - a) * kx * dpr) + 2, Math.ceil((cellY(cell, low) - y) * dpr) + 2);
    }
  }

  /** Kopf vor einer Zeile: je Notenzeile den Ausschnitt mit dem Schlüssel nehmen, der hier gilt. */
  _swapHead(ctx, images, cell, dpr, row) {
    const L = this.layoutData, own = L.systems[cell.system], k = this._rowPageSize(cell.page, row).h * dpr;
    cell.swap.forEach(([sys, j], i) => {
      const s = L.systems[sys], from = s.staves[j], to = own.staves[i], img = images.get(s.page)?.canvas;
      if (!img || (sys === cell.system && j === i)) return;
      // bis zur Mitte zwischen den Zeilen, höchstens zwei Linienabstände
      const room = (list, n, sp) => Math.min(1.9 * sp, ...[n - 1, n].filter((q) => list[q] && list[q + 1]).map((q) => (list[q + 1].top - list[q].bottom) / 2));
      const pad = Math.min(room(own.staves, i, own.spacing), room(s.staves, j, s.spacing)), x = cell.x * dpr + 0.35 * own.spacing * k, w = (cell.x + cell.w) * dpr - x;
      const sx0 = (s.x0 + 0.35 * s.spacingX) * img.width, sx1 = this._cut.heads[sys].x1 * img.width;
      const y = cellY(cell, to.top) * dpr - pad * k, h = (to.bottom - to.top + 2 * pad) * k;
      ctx.fillStyle = '#fff';
      ctx.fillRect(x, y, w, h);
      ctx.drawImage(img, sx0, (from.top - pad) * img.height, sx1 - sx0, (from.bottom - from.top + 2 * pad) * img.height, x, y, w, h);
    });
  }

  /** Text, der über einem weggefallenen Kopf begann, an den Taktanfang rücken. */
  _moveText(ctx, img, cell, t, dpr, row) {
    const kx = (cell.w * dpr) / (cell.sx1 - cell.sx0), ky = this._rowPageSize(cell.page, row).h * dpr, x = cell.x * dpr, y = cellY(cell, t.y0) * dpr;
    const w = (t.x1 - t.x0) * kx, h = (t.y1 - t.y0) * ky;
    ctx.fillStyle = '#fff';
    ctx.fillRect(x, y - 1, Math.max(0, (t.x1 - cell.sx0) * kx) + 1, h + 2);
    ctx.drawImage(img, t.x0 * img.width, t.y0 * img.height, (t.x1 - t.x0) * img.width, (t.y1 - t.y0) * img.height, x, y, w, h);
  }

  /** Schrift, die über das Zeilenende hinausreicht: Steht sie überwiegend hier, rückt sie herein, sonst steht sie ganz in der nächsten Zeile. */
  _tidyEnd(ctx, images, row, dpr) {
    const c = row.cells.at(-1), M = this.layoutData.measures;
    if (c.kind !== 'measure' || M[c.mi + 1]?.system !== c.system) return;
    const img = images.get(c.page).canvas, kx = (c.w * dpr) / (c.sx1 - c.sx0);
    for (const [x0, y0, x1, y1] of this._cut.words[c.mi + 1] || []) {
      const y = cellY(c, y0) * dpr, h = cellY(c, y1) * dpr - y, x = Math.max(0, c.x * dpr + (x0 - c.sx0) * kx), w = (x1 - x0) * kx, end = row.width * dpr;
      ctx.fillStyle = '#fff';
      ctx.fillRect(x, y - 1, end - x, h + 2);
      if (x0 + x1 < 2 * M[c.mi + 1].x0) ctx.drawImage(img, x0 * img.width, y0 * img.height, (x1 - x0) * img.width, (y1 - y0) * img.height, end - w, y, w, h);
    }
  }

  /** Gedruckte Taktnummern am Anfang und Ende einer Zeile weg: Sie stünden halb abgeschnitten da, und die Zeile trägt ihre eigene. */
  _tidyNumbers(ctx, row, dpr) {
    const { nums } = this._cut, M = this.layoutData.measures, last = row.cells.at(-1), first = row.cells.find((c) => c.kind === 'measure');
    const wipe = (cell, n) => {
      if (!n) return;
      const kx = cell.w / (cell.sx1 - cell.sx0), x0 = Math.max(cell.x, cell.x + (n[0] - cell.sx0) * kx), x1 = Math.min(cell.x + cell.w, cell.x + (n[2] - cell.sx0) * kx);
      const y0 = Math.max(cell.y, cellY(cell, n[1])), y1 = cellY(cell, n[3]);
      ctx.fillStyle = '#fff';
      if (x1 > x0 && y1 > y0) ctx.fillRect(x0 * dpr, y0 * dpr, (x1 - x0) * dpr, (y1 - y0) * dpr);
    };
    for (const c of row.cells) {
      if (c.kind === 'header') wipe(c, nums[this._firstOf(c.system)]);
      else if (c.kind === 'pad' || c === first) wipe(c, nums[first.mi]);
    }
    if (last.kind === 'measure' && M[last.mi + 1]?.system === last.system) wipe(last, nums[last.mi + 1]);
  }

  /** Bögen einer Seite, die der Zeilenmodus selbst zieht, in PDF-Punkten (rowbows.js). */
  async _bowsOf(page) {
    let m = this._marks.get(page);
    if (!m) this._marks.set(page, m = this.doc.marks(page).catch((e) => { console.warn('Bögen der PDF:', e.message); return []; }));
    const { w, h } = this.pageSizes[page - 1];
    return this.layoutData ? pageBows(this.layoutData, page, await m, w, h) : [];
  }

  _drawBows(ctx, row, bows, dpr) {
    const scaled = new Map([...bows].map(([p, list]) => {
      const f = this._rowPageSize(p, row).w / this.pageSizes[p - 1].w;
      return [p, scaleMarks(list, f).map((b) => ({ ...b, sp: b.sp * f, off: b.off * f, paths: scaleMarks(b.paths, f) }))];
    }));
    const trace = (path) => {
      ctx.beginPath();
      for (const [op, ...v] of path) { if (op === 0) ctx.moveTo(...v); else if (op === 1) ctx.lineTo(...v); else if (op === 2) ctx.bezierCurveTo(...v); else if (op === 3) ctx.quadraticCurveTo(...v); else ctx.closePath(); }
    };
    ctx.fillStyle = ctx.strokeStyle = '#000';
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const b of rowBows(this.layoutData, row, scaled, (p) => this._rowPageSize(p, row))) {
      ctx.setTransform(dpr * (b.wide || 1), 0, 0, dpr, (b.dx || 0) * dpr, (b.dy || 0) * dpr);
      if (b.arc) { trace(arcPath(b.arc)); ctx.lineWidth = 0.08 * b.arc.sp; ctx.fill(); ctx.stroke(); }
      for (const { path, stroke } of b.paths || []) { trace(path); if (stroke) { ctx.lineWidth = stroke; ctx.stroke(); } if (!stroke || path.length > 2) ctx.fill(); }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  _rowsVisiblePages() {
    const st = this.scroller;
    if (!st) return [];
    const top = st.scrollTop, bottom = top + st.clientHeight;
    const pages = new Set();
    for (const r of this.rows) {
      const y0 = r.el.offsetTop, y1 = y0 + r.height;
      if (y1 <= top + 1 || y0 >= bottom - 1) continue;
      for (const c of r.cells) pages.add(c.page);
    }
    if (!pages.size && this.rows.length) for (const c of this.rows[0].cells) pages.add(c.page);
    return [...pages].sort((a, b) => a - b);
  }

  /** Schnittstellen sind da: Zeilen neu umbrechen, die Stelle bleibt. */
  refreshCut() {
    this.layoutData = cropLayout(this.fullLayout, this.crop);
    if (!this.continuous || this._dead) return;
    if (this.asleep) { this._dirty = true; return; }
    const mi = this._firstVisibleMeasure(), moved = this.scroller.scrollTop > 4;
    this.layout();
    if (moved && mi !== null) this._scrollToMeasure(mi, { smooth: false });
  }

  _firstVisibleMeasure() {
    if (!this.rows.length) return null;
    const top = this.scroller.scrollTop;
    const r = this.rows.find((row) => row.el.offsetTop + row.height > top + 4) || this.rows[0];
    return r.firstMeasureIndex;
  }

  _rowOfMeasure(mi) {
    return this.rows.find((r) => r.cells.some((c) => c.kind === 'measure' && c.mi === mi)) || null;
  }

  /** Die Zeile genau an den oberen Rand: Darüber soll kein Rest der vorigen stehen. */
  _scrollRowTo(row, smooth = true) {
    this.scroller.scrollTo({ top: row.index ? row.el.offsetTop : 0, behavior: smooth ? 'smooth' : 'auto' });
  }

  _scrollToMeasure(mi, { smooth = true } = {}) {
    const row = this._rowOfMeasure(mi);
    if (row) this._scrollRowTo(row, smooth);
  }

  /**
   * Beim Spielen mitscrollen: Takt `mi` (aktuell) und `aheadMi` (ein paar Schläge voraus) sollen
   * sichtbar sein. Scrollt nur, wenn nötig, und nicht direkt nachdem man selbst gescrollt hat.
   */
  followMeasure(mi, aheadMi = mi, path = [mi]) {
    if (mi == null || !this.layoutData) return;
    if (this.busy || performance.now() - this._userScrollAt < USER_SCROLL_HOLD_MS) return;
    if (!this.continuous && !this._tall) return;
    const st = this.scroller;
    const H = st.clientHeight;
    if (st.scrollHeight - H <= 4) return; // nichts zu scrollen
    const cur = this._measureBand(mi);
    if (!cur) return;
    const ahead = aheadMi != null && aheadMi !== mi ? this._measureBand(aheadMi) : null;
    const viewTop = st.scrollTop, viewBottom = viewTop + H;
    const margin = Math.min(40, H * 0.05);
    let need = cur.top < viewTop || cur.bottom > viewBottom - margin;
    if (!need && ahead && ahead.bottom > viewBottom && ahead.top > cur.top) need = true;
    if (!need) return;
    // aktuelle Zeile oben, damit möglichst viel Kommendes sichtbar ist; eine kurze Wiederholung bleibt ganz im Bild
    const bands = function* (view) { for (const m of path) yield view._measureBand(m); };
    const top = Math.max(0, followStop(bands(this), H) ?? cur.top);
    st.scrollTo({ top, behavior: 'smooth' });
  }

  /** Zum Takt springen („Hier bin ich“, Taktnummer): Seite zeigen bzw. hinscrollen. */
  revealMeasure(mi) {
    const r = measureRect(this.layoutData, mi);
    if (!r) return false;
    if (this.continuous) { this._scrollToMeasure(mi); return true; }
    if (!this.visiblePages().includes(r.page)) this.showPage(r.page);
    this._userScrollAt = -Infinity;
    requestAnimationFrame(() => this.followMeasure(mi));
    return true;
  }

  /** Senkrechte Lage (px im Scrollbereich) des Bands, in dem Takt `mi` steht – oder null. */
  _measureBand(mi) {
    if (this.continuous) {
      const row = this._rowOfMeasure(mi);
      return row ? { top: row.index ? row.el.offsetTop : 0, bottom: row.el.offsetTop + row.height } : null;
    }
    const r = measureRect(this.layoutData, mi);
    if (!r) return null;
    const slot = this.spreads[this.pager.index]?.slots.find((s) => s.page === r.page);
    if (!slot) return null;
    const st = this.scroller;
    const sr = slot.el.getBoundingClientRect(), stR = st.getBoundingClientRect();
    const y0 = sr.top - stR.top + st.scrollTop;
    return { top: y0 + r.bandTop * sr.height, bottom: y0 + r.bandBottom * sr.height };
  }

  // ---- Markierung und Fehlersuche ----------------------------------------

  /**
   * @param {{measureIndex?:number, beat?:number, beats?:number, uncertain?:boolean, page?:number}|null} info  beats = Länge des Takts
   *   Mit Takt-Layout wird der Takt dezent hinterlegt; ohne nur die Seite am Rand markiert.
   */
  setHighlight(info) {
    this.highlight = info || null;
    this._drawHighlight();
  }

  _drawHighlight() {
    const info = this.highlight;
    const r = info && this.layoutData && info.measureIndex != null ? measureRect(this.layoutData, info.measureIndex) : null;
    const x = r && info.beat != null && info.beats > 0 ? beatX(this.layoutData, info.measureIndex, info.beat, info.beats) : null;
    /** Lage der Linie im Kasten, der den Seitenausschnitt x0 bis x1 zeigt */
    const line = (x0, x1, w) => (x === null ? null : Math.max(0, Math.min(1, (x - x0) / (x1 - x0))) * w);
    if (this.continuous) {
      for (const row of this.rows) {
        const cell = r ? row.cells.find((c) => c.kind === 'measure' && c.mi === info.measureIndex) : null;
        this._placeHl(row.hl, cell ? { left: cell.x, top: cellY(cell, r.top), width: cell.w,
          height: cellY(cell, r.bottom) - cellY(cell, r.top), line: line(cell.sx0, cell.sx1, cell.w), pad: r.spacing * this._rowPageSize(cell.page, row).h } : null, info);
      }
      return;
    }
    for (const s of this.slots) {
      (s.frame || s.el).classList.toggle('is-current', !!info && !r && info.page === s.page);
      this._placeHl(s.hl, r && r.page === s.page ? { left: r.x0 * s.w, top: r.top * s.h, width: (r.x1 - r.x0) * s.w, height: (r.bottom - r.top) * s.h, line: line(r.x0, r.x1, (r.x1 - r.x0) * s.w), pad: r.spacing * s.h } : null, info);
    }
  }

  _placeHl(layer, box, info) {
    let el = layer.querySelector('.hl-pdf');
    if (!box) { layer.classList.remove('on'); return; }
    if (!el) {
      el = document.createElement('div'); el.className = 'hl-pdf';
      const beat = document.createElement('div'); beat.className = 'hl-pdf-beat';
      el.appendChild(beat);
      layer.appendChild(el);
    }
    const pad = Math.max(4, box.pad * 2.2); // etwas über und unter die Notenlinien hinaus
    const key = `${box.left}|${box.top}|${box.width}|${box.height}|${pad}`;
    const moved = el._box !== key;
    if (moved) { // nur beim Taktwechsel: Breite und Höhe lösen ein Layout aus
      el._box = key;
      el.style.transform = `translate(${box.left}px, ${box.top - pad}px)`;
      el.style.width = `${box.width}px`;
      el.style.height = `${box.height + 2 * pad}px`;
    }
    const beat = el.firstChild;
    beat.hidden = box.line === null;
    if (!beat.hidden) {
      // Gleiten nur vorwärts im selben Takt: Im neuen Kasten liefe die Linie sonst von ihrer alten Lage aus zurück
      beat.style.transition = moved || box.line < beat._x ? 'none' : '';
      beat.style.transform = `translateX(${box.line.toFixed(1)}px)`;
      beat._x = box.line;
    }
    layer.classList.add('on');
    layer.classList.toggle('uncertain', !!info?.uncertain);
  }

  /** Übebereich zeigen: was davor und danach kommt, liegt unter einem Schleier. null = ganzes Stück, force = neu beschriften. */
  setRange(range, force = false) {
    if (!force && String(range) === String(this.range)) return;
    this.range = range || null;
    this._drawRange();
  }

  _drawRange() {
    const R = this.range, L = this.layoutData;
    for (const el of this.stage.querySelectorAll('.range-layer')) el.remove();
    if (!R || !L) return;
    const [a, b] = R;
    const draw = (target, height) => {
      const layer = document.createElement('div');
      layer.className = 'range-layer';
      target.el.insertBefore(layer, target.hl);
      const box = (cls, x, y, w, h, text) => {
        const d = document.createElement('div');
        d.className = cls;
        Object.assign(d.style, { left: `${x}px`, top: `${y}px`, height: `${Math.min(h, height - y)}px` });
        if (w != null) d.style.width = `${w}px`;
        if (text) { const t = document.createElement('span'); t.textContent = text; d.append(t); }
        layer.append(d);
      };
      return {
        veil: (x, y, w, h) => { if (w > 0.5) box('range-veil', x, y, w, h); },
        from: (x, y, h) => box('range-mark from', x - 3, y, null, h, tr`ab ${this.labelFor(a)}`),
        to: (x, y, h) => box('range-mark to', x, y, null, h, tr`bis ${this.labelFor(b)}`),
      };
    };
    if (this.continuous) {
      for (const row of this.rows) {
        const d = draw(row, row.height);
        for (const c of row.cells) {
          if (c.kind !== 'measure') continue;
          if (c.mi < a || c.mi > b) d.veil(c.x, 0, c.w, row.height);
          if (c.mi === a) d.from(c.x, 0, row.height - 20);
          if (c.mi === b) d.to(c.x + c.w, 0, row.height - 20);
        }
      }
      return;
    }
    const bySystem = measuresBySystem(L);
    for (const s of this.slots) {
      const d = draw(s, s.h);
      L.systems.forEach((sys, k) => {
        if (sys.page !== s.page || !bySystem[k].length) return;
        // Titel über dem ersten System bleibt klar
        const y = (L.systems[k - 1]?.page === s.page ? sys.bandTop : Math.max(sys.bandTop, sys.top - 5 * sys.spacing)) * s.h;
        const h = sys.bandBottom * s.h - y;
        const inside = bySystem[k].filter((mi) => mi >= a && mi <= b);
        if (!inside.length) { d.veil(0, y, s.w, h); return; }
        const m0 = L.measures[inside[0]], m1 = L.measures[inside[inside.length - 1]];
        const my = Math.max(0, sys.top - 2 * sys.spacing) * s.h, mh = (sys.bottom - sys.top + 4 * sys.spacing) * s.h;
        if (inside[0] === a) { d.veil(0, y, m0.x0 * s.w, h); d.from(m0.x0 * s.w, my, mh); }
        if (inside[inside.length - 1] === b) { d.veil(m1.x1 * s.w, y, s.w - m1.x1 * s.w, h); d.to(m1.x1 * s.w, my, mh); }
      });
    }
  }

  /**
   * Stimmen hervorheben: Die übrigen Zeilen liegen unter einem Schleier.
   * @param {{on:number[], of:number}|null} front  Zeilen von oben (ab 0) und wie viele ein System hat; Systeme mit anderer Zahl bleiben, wie sie sind
   */
  setFront(front) {
    if (JSON.stringify(front) === JSON.stringify(this.front)) return;
    this.front = front;
    this._drawVoices();
  }

  _drawVoices() {
    for (const el of this.stage.querySelectorAll('.voice-layer')) el.remove();
    const L = this.layoutData;
    if (!this.front || !L) return;
    const bands = L.systems.map((s) => pale(s.staves, this.front, s.bandTop, s.bandBottom, s.spacing));
    if (this.continuous) {
      for (const row of this.rows) {
        row.el.insertBefore(veils(row.cells.flatMap((c) => (bands[c.system] || []).map(([a, b]) => {
          const y0 = Math.max(c.y, cellY(c, a)), y1 = Math.min(c.y + c.h, cellY(c, b));
          return [c.x, y0, c.w, y1 - y0];
        }))), row.hl);
      }
      return;
    }
    for (const s of this.slots) {
      s.el.insertBefore(veils(L.systems.flatMap((sys, k) => (sys.page !== s.page ? [] : bands[k].map(([a, b]) => {
        const x = sys.x0 - 2 * sys.spacingX, w = sys.x1 - sys.x0 + 4 * sys.spacingX;
        return [x * s.w, a * s.h, w * s.w, (b - a) * s.h];
      })))), s.hl);
    }
  }

  /** Schwere Stellen [{from, to}] mit einer Wellenlinie unter den Takten zeigen, wie sie Lehrer mit Bleistift ziehen. */
  setHard(places) {
    if (JSON.stringify(places) === JSON.stringify(this.hard)) return;
    this.hard = places;
    this._drawHard();
  }

  _drawHard() {
    for (const el of this.stage.querySelectorAll('.hard-mark')) el.remove();
    const L = this.layoutData;
    if (!L || !this.hard?.length) return;
    const hit = (mi) => this.hard.some((p) => mi >= p.from && mi <= p.to);
    if (this.continuous) {
      for (const row of this.rows) for (const c of row.cells) {
        if (c.kind !== 'measure' || !hit(c.mi)) continue;
        const r = measureRect(L, c.mi), gap = r.spacing * this._rowPageSize(c.page, row).h;
        row.el.insertBefore(hardMark(c.x, cellY(c, r.bottom) + 1.3 * gap, c.w, gap), row.hl);
      }
      return;
    }
    L.measures.forEach((m, mi) => {
      const r = hit(mi) && measureRect(L, mi), s = r && this.slots.find((x) => x.page === r.page);
      if (s) s.el.insertBefore(hardMark(r.x0 * s.w, (r.bottom + 1.3 * r.spacing) * s.h, (r.x1 - r.x0) * s.w, r.spacing * s.h), s.hl);
    });
  }

  _drawOverlays() {
    this._drawHighlight();
    this._drawRange();
    this._drawVoices();
    this._drawHard();
    this._drawDebug();
  }

  _drawDebug() {
    const layers = this.continuous ? this.rows.map((r) => r.dbg) : this.slots.map((s) => s.dbg);
    for (const l of layers) l.textContent = '';
    if (!this.debug || !this.layoutData) return;
    const L = this.layoutData;
    const mk = (layer, cls, x, y, w, h, text) => {
      const d = document.createElement('div');
      d.className = cls;
      d.style.left = `${x}px`; d.style.top = `${y}px`; d.style.width = `${w}px`; d.style.height = `${h}px`;
      if (text != null) { const t = document.createElement('span'); t.textContent = text; d.appendChild(t); }
      layer.appendChild(d);
    };
    if (this.continuous) {
      for (const row of this.rows) for (const c of row.cells) {
        mk(row.dbg, c.kind === 'header' ? 'dbg-box dbg-head' : 'dbg-box', c.x, c.y, c.w, c.h, c.kind === 'measure' ? `${this.labelFor(c.mi)} · S.${c.page}` : tr('Kopf'));
      }
      return;
    }
    for (const s of this.slots) {
      L.systems.forEach((sys, k) => {
        if (sys.page !== s.page) return;
        mk(s.dbg, 'dbg-band', 0, sys.bandTop * s.h, s.w, (sys.bandBottom - sys.bandTop) * s.h, tr`System ${k + 1}`);
        mk(s.dbg, 'dbg-head', sys.x0 * s.w, sys.top * s.h, (sys.headerX1 - sys.x0) * s.w, (sys.bottom - sys.top) * s.h, null);
      });
      L.measures.forEach((m, mi) => {
        if (!m) return;
        const sys = L.systems[m.system];
        if (sys.page !== s.page) return;
        mk(s.dbg, 'dbg-box', m.x0 * s.w, sys.top * s.h, (m.x1 - m.x0) * s.w, (sys.bottom - sys.top) * s.h, this.labelFor(mi));
      });
    }
  }

  // ---- Akkordnamen: Zeilen auf dem Blatt und was dort schon gedruckt ist (chordband.js) ----

  /** @returns {import('./chordband.js').Line[]} */
  chordLines() {
    const L = this.layoutData;
    if (!L) return [];
    const staffs = (s) => (s.staves?.length > 1 ? [s.staves[0].bottom, s.staves[s.staves.length > 2 ? s.staves.length >> 1 : 1].top] : null);
    if (this.continuous) {
      return this.rows.map((row) => {
        const cells = row.cells.filter((c) => c.kind === 'measure' && L.measures[c.mi]);
        if (!cells.length) return null;
        const s = L.systems[L.measures[cells[0].mi].system], c0 = cells[0], k = this._rowPageSize(c0.page, row).h, y = (v) => cellY(c0, v);
        const gap = staffs(s);
        // Takt am Anfang eines alten Systems: Der Kopf steht noch davor oder ist weggefallen, die Musik beginnt danach
        const from = (c) => {
          if (c.mi !== this._firstOf(c.system)) return undefined;
          const end = this._cut?.heads[c.system]?.x1 ?? L.systems[c.system].headerX1;
          return c.x + Math.max(0, (end - c.sx0) / (c.sx1 - c.sx0)) * c.w;
        };
        return {
          el: row.el, before: row.hl, page: c0.page, sp: s.spacing * k, top: y(s.top), bottom: y(s.bottom), gap: gap && gap.map(y), room: [0, row.height],
          left: c0.x, right: cells.at(-1).x + cells.at(-1).w,
          bars: cells.map((c) => ({ mi: c.mi, x0: c.x, x1: c.x + c.w, from: from(c) })),
          ready: cells.every((c) => this._ink(c.page)),
          hit: (x0, y0, x1, y1) => row.cells.some((c) => {
            const a = Math.max(x0, c.x), b = Math.min(x1, c.x + c.w), top = Math.max(y0, c.y), low = Math.min(y1, c.y + c.h);
            if (a >= b || top >= low) return false; // daneben ist das Blatt leer
            const fx = (x) => c.sx0 + ((x - c.x) / c.w) * (c.sx1 - c.sx0), fy = (v) => cellV(c, v);
            return this._inked(c.page, fx(a), fy(top), fx(b), fy(low));
          }),
        };
      }).filter(Boolean);
    }
    const bySystem = measuresBySystem(L), slots = new Map(this.slots.map((s) => [s.page, s]));
    return L.systems.map((s, k) => {
      const slot = slots.get(s.page);
      if (!slot || !bySystem[k].length) return null;
      const { w, h } = slot, gap = staffs(s);
      const [, top, , low] = this._box(s.page), above = L.systems[k - 1]?.page === s.page ? L.systems[k - 1].bottom : top, below = L.systems[k + 1]?.page === s.page ? L.systems[k + 1].top : low;
      const bars = bySystem[k].map((mi) => ({ mi, x0: L.measures[mi].x0 * w, x1: L.measures[mi].x1 * w }));
      return {
        el: slot.el, before: slot.hl, page: s.page, sp: s.spacing * h, top: s.top * h, bottom: s.bottom * h, gap: gap && gap.map((v) => v * h),
        room: [above * h, below * h], left: Math.max(bars[0].x0, s.headerX1 * w), right: bars.at(-1).x1, bars, ready: !!this._ink(s.page),
        hit: (x0, y0, x1, y1) => this._inked(s.page, x0 / w, y0 / h, x1 / w, y1 / h),
      };
    }).filter(Boolean);
  }

  /**
   * Ein Takt im Druck, zum Setzen von Ziffern an seine Noten. Längen in Tausendsteln der Seitenbreite, für jede Ansicht gleich.
   * @returns {null | {page:number, ready:boolean, sp:number, staves:{top:number, bottom:number, spacing:number}[], x0:number, x1:number,
   *   start:number, x:((beat:number, beats:number)=>number)|null, hit:(x0:number, y0:number, x1:number, y1:number)=>boolean,
   *   anchor:(x:number, y:number, beat:number)=>object, point:(anchor:object)=>{x:number, y:number}}}  x fehlt, solange die Schläge im Druck nicht gesucht sind
   */
  noteSpace(mi) {
    const L = this.layoutData, m = L?.measures[mi], s = m && L.systems[m.system];
    if (!s) return null;
    const ps = this.pageSizes[s.page - 1] || this.pageSizes[0], W = 1000, H = (W * ps.h) / ps.w, first = mi === this._firstOf(m.system);
    return {
      page: s.page, ready: !!this._ink(s.page), sp: s.spacing * H, x0: m.x0 * W, x1: m.x1 * W, start: (first ? Math.max(m.x0, s.headerX1) : m.x0) * W,
      staves: (s.staves?.length ? s.staves : [s]).map((t) => ({ top: t.top * H, bottom: t.bottom * H, spacing: ((t.bottom - t.top) * H) / 4 })),
      x: L.spots?.bars[mi] ? (beat, beats) => beatX(L, mi, beat, beats) * W : null,
      hit: (x0, y0, x1, y1) => y0 < 0 || y1 > H || this._inked(s.page, x0 / W, y0 / H, x1 / W, y1 / H),
      anchor: (x, y) => ({ mode: 'pdf', page: s.page, x: round4(x / W), y: round4(y / H) }),
      point: (a) => ({ x: a.x * W, y: a.y * H }),
    };
  }
  /** Gedruckte Fingersätze einer Seite, wie noteSpace gemessen (Mitte der Ziffer); leer bei Scans. sure = aus einer Notenschrift, sonst nur eine Zahl im Text. */
  async printedFingers(page) {
    const ps = this.pageSizes[page - 1], k = 1000 / ps.w, marks = await this.doc.marks(page).catch(() => []);
    return marks.filter((g) => (g.type === 'finger' || g.type === 'number') && g.value >= 1 && g.value <= 5)
      .map((g) => ({ value: g.value, sure: g.type === 'finger', x: (g.x + g.w / 2) * k, y: (g.type === 'number' ? g.y + g.h / 2 : g.y - 0.25 * g.size) * k, h: (g.type === 'number' ? g.h : 0.5 * g.size) * k }));
  }

  /** Zeilenmodus: Platz für Akkordnamen über oder unter jeder Zeile lassen. true = es wird gerade neu umbrochen. */
  setChordRoom(place) {
    if ((place || null) === (this._chordRoom || null)) return false;
    this._chordRoom = place || null;
    if (!this.continuous || this._dead || this.asleep) return false;
    const mi = this._firstVisibleMeasure();
    this.layout();
    if (mi !== null) this._scrollToMeasure(mi, { smooth: false });
    return true;
  }

  /** Grobe Schwarzkarte einer Seite aus einem schon gezeichneten Bild; null, solange es keins gibt. */
  _ink(page) {
    const known = this._inkMaps.get(page);
    if (known) return known;
    const src = [...this.cache.values()].find((e) => e.page === page && e.done && e.canvas.width);
    if (!src) return null;
    const w = INK_W, h = Math.round((INK_W * src.canvas.height) / src.canvas.width);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.drawImage(src.canvas, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data, dark = new Uint8Array(w * h);
    for (let i = 0; i < dark.length; i++) dark[i] = px[4 * i + 1] < 215 ? 1 : 0;
    if (src.bare) {
      // von der Zeilenansicht weggelassene Bögen: grob entlang der Kurve
      const f = w / this.pageSizes[page - 1].w, at = (a, b, c, d, t) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;
      for (const { path: [[, x0, y0], curve] } of (src.bows || []).flatMap((b) => b.paths)) {
        const [, xa, ya, xb, yb, x1, y1] = curve;
        for (let t = 0; t <= 1; t += 1 / 64) {
          const i = Math.round(at(y0, ya, yb, y1, t) * f) * w + Math.round(at(x0, xa, xb, x1, t) * f);
          if (i >= 0 && i < dark.length) dark[i] = 1;
        }
      }
    }
    const map = { w, h, dark };
    this._inkMaps.set(page, map);
    return map;
  }
  _inked(page, x0, y0, x1, y1) {
    const m = this._ink(page);
    if (!m) return false;
    const a = Math.max(0, Math.floor(x0 * m.w)), b = Math.min(m.w - 1, Math.ceil(x1 * m.w)), d = Math.min(m.h - 1, Math.ceil(y1 * m.h));
    for (let y = Math.max(0, Math.floor(y0 * m.h)); y <= d; y++) for (let x = a; x <= b; x++) if (m.dark[y * m.w + x]) return true;
    return false;
  }

  // ---- Annotationen ------------------------------------------------------

  anchorFromPoint(clientX, clientY) {
    if (this.continuous) {
      for (const row of this.rows) {
        const r = row.el.getBoundingClientRect();
        if (clientY < r.top || clientY > r.bottom || clientX < r.left || clientX > r.right) continue;
        const lx = clientX - r.left, ly = clientY - r.top;
        // Kopfzellen (Schlüssel + Tonart vor einer Zeile mitten im System) zeigen Seitenbereich vom
        // Systemanfang – ein Klick dort meint den ersten Takt dieser Zeile, nicht Takt 1 des Systems.
        let c = row.cells.find((x) => x.kind === 'measure' && lx >= x.x && lx <= x.x + x.w);
        let fx;
        if (c) fx = (lx - c.x) / c.w;
        else {
          c = row.cells.find((x) => x.kind === 'measure' && x.x >= lx) || row.cells.find((x) => x.kind === 'measure');
          if (!c) return null;
          fx = 0;
        }
        return { mode: 'pdf', page: c.page, x: round4(c.sx0 + fx * (c.sx1 - c.sx0)), y: round4(Math.max(c.sy0, Math.min(c.sy1, cellV(c, ly)))) };
      }
      return null;
    }
    for (const s of this.spreads[this.pager.index]?.slots || []) {
      const r = s.el.getBoundingClientRect(), f = s.frame?.getBoundingClientRect() || r;
      if (clientX >= f.left && clientX <= f.right && clientY >= f.top && clientY <= f.bottom) {
        return { mode: 'pdf', page: s.page, x: round4((clientX - r.left) / r.width), y: round4((clientY - r.top) / r.height) };
      }
    }
    return null;
  }

  locateAnchor(anchor) {
    if (anchor?.mode !== 'pdf') return null;
    if (this.continuous) {
      for (const row of this.rows) {
        const c = row.cells.find((x) => x.kind === 'measure' && x.page === anchor.page
          && anchor.x >= x.sx0 && anchor.x <= x.sx1 && anchor.y >= x.sy0 && anchor.y <= x.sy1)
          || this._besideCell(row, anchor);
        if (!c) continue;
        const { w: pw, h: ph } = this._rowPageSize(c.page, row);
        return {
          layer: row.layer,
          x: c.x + Math.max(0, (anchor.x - c.sx0) / (c.sx1 - c.sx0)) * c.w,
          y: cellY(c, anchor.y),
          scale: this._annotScale(anchor, ph),
          unit: pw / 1000,
        };
      }
      return null;
    }
    const s = this.slots.find((x) => x.page === anchor.page);
    if (!s) return null;
    return { layer: s.layer, x: anchor.x * s.w, y: anchor.y * s.h, scale: this._annotScale(anchor, s.h), unit: s.w / 1000 };
  }

  /** Annotation auf etwas, das im Zeilenmodus wegfällt (alter Kopf, Taktstrich): an den Anfang des Takts dahinter. */
  _besideCell(row, anchor) {
    return this._cut ? row.cells.find((c) => {
      if (c.kind !== 'measure' || c.page !== anchor.page || anchor.y < c.sy0 || anchor.y > c.sy1 || anchor.x >= c.sx0) return false;
      const s = this.layoutData.systems[c.system], m = this.layoutData.measures[c.mi];
      return anchor.x >= Math.min(m.x0, c.mi === this._firstOf(c.system) ? s.x0 : 1);
    }) : undefined;
  }
  _firstOf(system) { return this.layoutData.measures.findIndex((m) => m?.system === system); }

  /**
   * Größe der Annotationen: am Linienabstand der Noten ausgerichtet (Fingersätze sollen so groß
   * wie gedruckte sein), ohne Layout aus der Seitenhöhe geschätzt. 1 = Linienabstand 8 px.
   */
  _annotScale(anchor, pageCssH) {
    const L = this.layoutData;
    if (L) {
      let best = null;
      for (const s of L.systems) {
        if (s.page !== anchor.page) continue;
        const d = anchor.y < s.bandTop ? s.bandTop - anchor.y : anchor.y > s.bandBottom ? anchor.y - s.bandBottom : 0;
        if (!best || d < best.d) best = { d, s };
      }
      if (best) return (best.s.spacing * pageCssH) / 8;
    }
    return pageCssH / 1050;
  }

  annotationLayers() { return this.continuous ? this.rows.map((r) => r.layer) : this.slots.map((s) => s.layer); }

  /** Welche Seite liegt unter dem Punkt (für "hier bin ich") und wo (0..1)? */
  pagePointAt(clientX, clientY) {
    const a = this.anchorFromPoint(clientX, clientY);
    return a ? { page: a.page, x: a.x, y: a.y } : null;
  }

  destroy() {
    this._dead = true;
    this._ro.disconnect();
    this._io?.disconnect();
    clearTimeout(this._resizeTimer); clearTimeout(this._homeT);
    this._queue = [];
    this.pager.destroy();
    for (const e of [...this.cache.values(), ...this.thumbs.values()]) if (!e.busy) e.canvas.width = e.canvas.height = 0;
    this.cache.clear(); this.thumbs.clear();
    this.stage.remove();
    this.doc?.destroy();
    this.doc = null;
  }
}

function round4(v) { return Math.round(v * 10000) / 10000; }
