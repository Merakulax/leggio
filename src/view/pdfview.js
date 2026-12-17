// PDF-Ansicht (pdf.js).
//
// Zwei Darstellungen:
//  • Seiten: eine oder mehrere Seiten nebeneinander (auf breiten Bildschirmen bis zu drei), eingepasst
//    auf Höhe oder Breite, vorgerenderte Nachbarseiten, Blätter-Animation. Ist bekannt, wo die Takte
//    stehen (Takt-Layout), scrollt die Ansicht beim Spielen mit, wenn die Seite höher als der
//    Bildschirm ist (Breite einpassen, Zoom).
//  • Zeilen: die Takte werden aus den Seiten ausgeschnitten und neu umbrochen – so viele pro Zeile,
//    wie in die Bildschirmbreite passen. Zeilen, die mitten im System beginnen, bekommen Schlüssel
//    und Tonart vorangestellt. Die Ansicht scrollt beim Spielen mit. Braucht das Takt-Layout.
//
// Annotationen bleiben in Seitenkoordinaten (Seite, x, y in 0..1) gespeichert und werden in beiden
// Darstellungen an die richtige Stelle gerechnet.

import { flowRows, measureRect } from '../score/layout.js';

const PDFJS_URL = new URL('../../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const WORKER_URL = new URL('../../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(PDFJS_URL).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = WORKER_URL;
      return lib;
    });
  }
  return pdfjsPromise;
}

const CACHE_LIMIT = 12;
const MAX_EDGE = 4096;          // größte Kante eines Seiten-Bildpuffers (px)
const MAX_PIXELS = 4096 * 4096;
const GAP = 16;        // Abstand zwischen zwei Seiten (px)
const PAD = 8;         // Rand um die Seiten (px)
const ROW_GAP = 10;    // Abstand zwischen zwei Zeilen (px)
const MAX_SPREAD = 3;  // höchstens so viele Seiten nebeneinander (Seiten: auto)
const USER_SCROLL_HOLD_MS = 2500; // nach eigenem Scrollen so lange nicht automatisch mitscrollen

export class PdfView {
  /**
   * @param {HTMLElement} host
   * @param {object} opts { onRendered(), onPageChange(page) }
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
    this.slots = [];           // Seitenmodus: angezeigte Seiten { page, el, layer, hl, dbg, w, h }
    this.rows = [];            // Zeilenmodus: { el, layer, hl, dbg, cells, width, height, firstMeasureIndex, drawn }
    this.layoutData = null;    // Takt-Layout (Seitenanteile), siehe src/score/layout.js
    this.debug = false;
    this.labelFor = (mi) => String(mi + 1);
    this.highlight = null;
    this._queue = [];
    this._rendering = false;
    this._epoch = 0;
    this._userScrollAt = 0;
    this._autoScrolling = 0;
    this._visibleKey = '';

    this.stage = document.createElement('div');
    this.stage.className = 'pdf-stage';
    host.appendChild(this.stage);
    this._ro = new ResizeObserver(() => this._onResize());
    this._ro.observe(host);
    this._lastSize = { w: host.clientWidth, h: host.clientHeight };
    const userScroll = () => { this._userScrollAt = performance.now(); };
    this.stage.addEventListener('wheel', userScroll, { passive: true });
    this.stage.addEventListener('touchmove', userScroll, { passive: true });
    this.stage.addEventListener('pointerdown', (e) => { if (e.target === this.stage) userScroll(); });
    this.stage.addEventListener('scroll', () => this._onScroll(), { passive: true });
  }

  async load(bytes) {
    const lib = await loadPdfjs();
    // pdf.js übernimmt den Puffer (transfer) → Kopie übergeben
    const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
    this.doc = await lib.getDocument({ data, isEvalSupported: false }).promise;
    this.pageSizes = [];
    for (let i = 1; i <= this.doc.numPages; i++) {
      const p = await this.doc.getPage(i);
      const vp = p.getViewport({ scale: 1 });
      this.pageSizes.push({ w: vp.width, h: vp.height });
    }
    this.page = 1;
    this.layout();
  }

  get pageCount() { return this.doc ? this.doc.numPages : 0; }

  /** true im Zeilenmodus (fortlaufend, kein Blättern im eigentlichen Sinn). */
  get continuous() { return this.fit === 'rows' && !!this.layoutData; }

  /** Wie viele Seiten nebeneinander stehen (Seitenmodus). */
  get spreadCount() {
    if (this.continuous) return 1;
    const n = this.pageCount;
    if (this.spread === 'double') return Math.min(2, Math.max(1, n));
    if (this.spread === 'single' || n < 2) return 1;
    if (this.fit === 'width') return 1;
    const { w, h } = this._avail();
    const ps = this.pageSizes[0] || { w: 595, h: 842 };
    // so viele auf Höhe eingepasste Seiten, wie in die Breite passen (breite Bildschirme: drei)
    const pageW = (ps.w / ps.h) * h;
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
    return this.slots.map((s) => s.page);
  }

  setLayout({ fit, spread, zoom } = {}) {
    const onlyZoom = zoom && !fit && !spread;
    if (fit) this.fit = fit;
    if (zoom) this.zoom = Math.max(this.fit === 'rows' ? 0.5 : 1, Math.min(4, zoom));
    if (spread) this.spread = spread;
    if (!this.doc) return;
    if (this.continuous) {
      const keep = this._firstVisibleMeasure();
      this.layout();
      if (keep != null) this._scrollToMeasure(keep, { smooth: false, at: 0.04 });
      return;
    }
    if (!onlyZoom) { this.layout(); return; }
    // Beim Zoomen die Stelle in der Mitte des Fensters festhalten, statt nach oben zu springen
    const st = this.stage;
    const fx = st.scrollWidth > st.clientWidth ? (st.scrollLeft + st.clientWidth / 2) / st.scrollWidth : 0.5;
    const fy = st.scrollHeight > st.clientHeight ? (st.scrollTop + st.clientHeight / 2) / st.scrollHeight : 0;
    this.layout();
    st.scrollLeft = fx * st.scrollWidth - st.clientWidth / 2;
    st.scrollTop = fy * st.scrollHeight - (fy ? st.clientHeight / 2 : 0);
  }

  /** Takt-Layout setzen (oder entfernen). Baut den Zeilenmodus neu und zeichnet Markierung/Rahmen. */
  setMeasureLayout(layout) {
    this.layoutData = layout || null;
    if (!this.doc) return;
    if (this.fit === 'rows') { this.layout(); return; }
    this._drawOverlays();
  }

  /** Taktrahmen + Nummern einblenden (Fehlersuche). */
  setDebug(on) {
    this.debug = !!on;
    this._drawOverlays();
  }

  /** Bild-↓ bei Zoom: erst innerhalb des Blatts scrollen. Gibt true zurück, wenn gescrollt wurde. */
  scrollStep(dir) {
    const st = this.stage;
    const max = st.scrollHeight - st.clientHeight;
    if (max <= 4) return false;
    if (dir > 0 && st.scrollTop >= max - 4) return false;
    if (dir < 0 && st.scrollTop <= 4) return false;
    st.scrollBy({ top: dir * st.clientHeight * 0.85, behavior: 'smooth' });
    return true;
  }

  canNext() {
    if (this.continuous) return this.stage.scrollTop < this.stage.scrollHeight - this.stage.clientHeight - 4;
    const v = this.pagesFor(this.page); return v[v.length - 1] < this.pageCount;
  }
  canPrev() {
    if (this.continuous) return this.stage.scrollTop > 4;
    return this.pagesFor(this.page)[0] > 1;
  }
  next() {
    if (this.continuous) return this.scrollStep(1);
    const v = this.pagesFor(this.page); return this.showPage(v[v.length - 1] + 1);
  }
  prev() {
    if (this.continuous) return this.scrollStep(-1);
    const v = this.pagesFor(this.page); return this.showPage(v[0] - 1);
  }

  /** Zeigt das Blatt mit der Seite `page`. Gibt true zurück, wenn sich etwas geändert hat. */
  showPage(page, { animate = true } = {}) {
    if (!this.doc) return false;
    if (page < 1 || page > this.pageCount) return false;
    if (this.continuous) {
      const r = this.rows.find((row) => row.cells.some((c) => c.page >= page));
      if (!r) return false;
      if (this.visiblePages().includes(page)) return false;
      this._scrollRowTo(r, 0.02, true);
      return true;
    }
    const target = this.pagesFor(page);
    const current = this.slots.map((s) => s.page);
    if (target.join() === current.join()) return false;
    const dir = target[0] > (current[0] || 0) ? 1 : -1;
    this.page = target[0];
    this._build(target, animate ? dir : 0);
    this.opts.onPageChange?.(this.page);
    return true;
  }

  /** Neu aufbauen (nach Laden, Größenänderung, Layoutwechsel). */
  layout() {
    if (!this.doc) return;
    if (this.continuous) { this._buildRows(); return; }
    this._build(this.pagesFor(this.page), 0);
  }

  _avail() {
    return { w: Math.max(100, this.host.clientWidth - 2 * PAD), h: Math.max(100, this.host.clientHeight - 2 * PAD) };
  }

  /** CSS-Größe einer Seite im aktuellen Layout. */
  _cssSize(page, count) {
    const ps = this.pageSizes[page - 1];
    const { w, h } = this._avail();
    const colW = (w - (count - 1) * GAP) / count;
    let scale = this.fit === 'width' ? colW / ps.w : Math.min(h / ps.h, colW / ps.w);
    scale *= this.zoom || 1;
    return { w: Math.floor(ps.w * scale), h: Math.floor(ps.h * scale) };
  }

  _build(pages, dir) {
    this._epoch++;
    this._teardownRows();
    const spread = document.createElement('div');
    spread.className = 'pdf-spread' + (this.fit === 'width' ? ' fit-width' : '') + (this.zoom > 1 ? ' zoomed' : '');
    const slots = pages.map((p) => {
      const size = this._cssSize(p, pages.length);
      const el = document.createElement('div');
      el.className = 'pdf-page';
      el.dataset.page = String(p);
      el.style.width = `${size.w}px`;
      el.style.height = `${size.h}px`;
      const hl = document.createElement('div'); hl.className = 'hl-layer';
      const dbg = document.createElement('div'); dbg.className = 'dbg-layer';
      const layer = document.createElement('div'); layer.className = 'annot-layer';
      el.append(hl, dbg, layer);
      spread.appendChild(el);
      const slot = { page: p, el, layer, hl, dbg, w: size.w, h: size.h, epoch: this._epoch };
      this._attachCanvas(slot);
      return slot;
    });

    const old = this.stage.querySelector('.pdf-spread:not(.leaving)');
    this.slots = slots;
    this.stage.appendChild(spread);
    this.stage.scrollTop = 0;
    this.stage.scrollLeft = 0;
    if (old) {
      if (dir !== 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        old.classList.add('leaving');
        spread.classList.add('entering');
        spread.style.transform = `translate3d(${dir * 6}%,0,0)`;
        spread.style.opacity = '0';
        old.style.transform = 'translate3d(0,0,0)';
        // Zwei Frames abwarten, damit der Startzustand übernommen wird
        requestAnimationFrame(() => requestAnimationFrame(() => {
          spread.style.transform = 'translate3d(0,0,0)';
          spread.style.opacity = '1';
          old.style.transform = `translate3d(${-dir * 6}%,0,0)`;
          old.style.opacity = '0';
        }));
        const cleanup = () => { old.remove(); spread.classList.remove('entering'); };
        setTimeout(cleanup, 260);
      } else {
        old.remove();
      }
    }
    for (const leftover of this.stage.querySelectorAll('.pdf-spread.leaving')) {
      if (leftover !== old) leftover.remove();
    }
    this._drawOverlays();
    this.opts.onRendered?.();
    this._prefetch(pages);
  }

  _key(page, w, h) { return `${page}|${w}x${h}|${devicePixelRatio}`; }

  _attachCanvas(slot) {
    const key = this._key(slot.page, slot.w, slot.h);
    let entry = this.cache.get(key);
    if (!entry) {
      // Platzhalter: eine vorhandene Version derselben Seite in anderer Größe skaliert anzeigen
      const stale = [...this.cache.entries()].find(([k, e]) => k.startsWith(`${slot.page}|`) && e.done);
      if (stale) this._placeCanvas(slot, stale[1].canvas.cloneNode(false), stale[1].canvas);
      entry = this._enqueue(slot.page, slot.w, slot.h, true);
    }
    entry.used = performance.now();
    const place = () => {
      if (slot.epoch !== this._epoch) return; // Blatt wurde inzwischen ersetzt
      this._placeCanvas(slot, entry.canvas);
    };
    if (entry.done) place(); else entry.promise.then(place, () => {});
  }

  _placeCanvas(slot, canvas, copyFrom) {
    if (copyFrom) {
      canvas.width = copyFrom.width; canvas.height = copyFrom.height;
      canvas.getContext('2d').drawImage(copyFrom, 0, 0);
    }
    const prev = slot.el.querySelector('canvas');
    canvas.className = 'pdf-canvas';
    if (prev === canvas) return;
    if (prev) prev.replaceWith(canvas); else slot.el.prepend(canvas);
  }

  _enqueue(page, w, h, urgent = false) {
    const key = this._key(page, w, h);
    let entry = this.cache.get(key);
    if (entry) {
      if (urgent && !entry.done) { const i = this._queue.indexOf(entry); if (i > 0) { this._queue.splice(i, 1); this._queue.unshift(entry); } }
      return entry;
    }
    const canvas = document.createElement('canvas');
    entry = { key, page, w, h, canvas, done: false, used: performance.now() };
    entry.promise = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; });
    this.cache.set(key, entry);
    if (urgent) this._queue.unshift(entry); else this._queue.push(entry);
    this._pump();
    return entry;
  }

  async _pump() {
    if (this._rendering) return;
    this._rendering = true;
    try {
      while (this._queue.length) {
        const entry = this._queue.shift();
        if (entry.done || !this.cache.has(entry.key)) continue;
        try {
          await this._renderEntry(entry);
          entry.done = true;
          entry.resolve(entry.canvas);
        } catch (e) {
          this.cache.delete(entry.key);
          entry.reject(e);
          if (e?.name !== 'RenderingCancelledException') console.warn('PDF-Seite konnte nicht gerendert werden', e);
        }
        this._evict();
        // dem Browser zwischen zwei Seiten Luft lassen
        await new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 60 }) : setTimeout(r, 0)));
      }
    } finally {
      this._rendering = false;
    }
  }

  async _renderEntry(entry) {
    const page = await this.doc.getPage(entry.page);
    const base = page.getViewport({ scale: 1 });
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    // Bildpuffer begrenzen (Kante ≤ 4096 px, ≤ 16 Mio. Pixel): sonst bleiben Seiten bei starkem Zoom
    // auf großen/HiDPI-Bildschirmen leer oder der Tab läuft voll. Darüber wird der Puffer gestreckt.
    const scale = Math.min((entry.w / base.width) * dpr, MAX_EDGE / Math.max(base.width, base.height), Math.sqrt(MAX_PIXELS / (base.width * base.height)));
    const viewport = page.getViewport({ scale });
    const c = entry.canvas;
    c.width = Math.round(viewport.width);
    c.height = Math.round(viewport.height);
    c.style.width = '100%';
    c.style.height = '100%';
    await page.render({ canvas: c, viewport, background: 'rgb(255,255,255)' }).promise;
  }

  _prefetch(pages) {
    // Nächstes und vorheriges Blatt in gleicher Größe vorrendern
    const count = pages.length;
    const after = pages[pages.length - 1] + 1;
    const before = pages[0] - count;
    const targets = [];
    for (let i = 0; i < count; i++) targets.push(after + i);
    if (this.zoom <= 1) { // vergrößert: nur das nächste Blatt vorrendern (Speicher)
      for (let i = 0; i < count; i++) targets.push(after + count + i);
      for (let i = 0; i < count; i++) targets.push(before + i);
    }
    for (const p of targets) {
      if (p < 1 || p > this.pageCount) continue;
      const s = this._cssSize(p, count);
      this._enqueue(p, s.w, s.h);
    }
  }

  _evict() {
    const limit = this.zoom > 1 ? 4 : CACHE_LIMIT;
    if (this.cache.size <= limit) return;
    const visible = new Set(this.slots.map((s) => this._key(s.page, s.w, s.h)));
    for (const [k, n] of this._pinned || []) if (n > 0) visible.add(k); // Zeilen warten noch auf diese Seiten
    const entries = [...this.cache.values()].filter((e) => e.done && !visible.has(e.key)).sort((a, b) => a.used - b.used);
    while (this.cache.size > limit && entries.length) {
      const e = entries.shift();
      this.cache.delete(e.key);
      e.canvas.width = e.canvas.height = 0; // Speicher freigeben
    }
  }

  _onResize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (w === this._lastSize.w && h === this._lastSize.h) return;
    this._lastSize = { w, h };
    if (!this.doc) return;
    if (this.continuous) {
      clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(() => {
        const keep = this._firstVisibleMeasure();
        this._queue = [];
        this.layout();
        if (keep != null) this._scrollToMeasure(keep, { smooth: false, at: 0.04 });
      }, 180);
      return;
    }
    // Sofort CSS-Größen anpassen (Bitmap wird skaliert), scharf neu rendern nach kurzer Pause
    const pages = this.pagesFor(this.page);
    if (pages.join() === this.slots.map((s) => s.page).join()) {
      for (const s of this.slots) {
        const size = this._cssSize(s.page, pages.length);
        s.el.style.width = `${size.w}px`; s.el.style.height = `${size.h}px`;
        s.w = size.w; s.h = size.h;
      }
      this._drawOverlays();
      this.opts.onRendered?.();
    }
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._queue = [];
      this.layout();
      this.opts.onPageChange?.(this.page); // Seitenzahl nebeneinander kann sich geändert haben
    }, 180);
  }

  _onScroll() {
    if (!this.continuous) return;
    if (this._scrollRaf) return;
    this._scrollRaf = requestAnimationFrame(() => {
      this._scrollRaf = 0;
      const key = this.visiblePages().join();
      if (key !== this._visibleKey) {
        this._visibleKey = key;
        this.page = this.visiblePages()[0] || 1;
        this.opts.onPageChange?.(this.page);
      }
    });
  }

  // ---- Zeilenmodus ------------------------------------------------------

  /** CSS-Größe einer Seite im Zeilenmodus: Notengröße wie „Auf Höhe“, mal Zoom. */
  _rowPageSize(page) {
    const ps = this.pageSizes[page - 1] || this.pageSizes[0];
    const ps1 = this.pageSizes[0];
    const { h } = this._avail();
    const scale = (h / ps1.h) * (this.zoom || 1);
    return { w: Math.round(ps.w * scale), h: Math.round(ps.h * scale) };
  }

  _teardownRows() {
    this._io?.disconnect(); this._io = null;
    this.rows = [];
    this._pinned = new Map(); // Seitenbild-Schlüssel → Zahl der Zeilen, die noch darauf warten
    const old = this.stage.querySelector('.pdf-rows');
    if (old) old.remove();
  }

  _buildRows() {
    this._epoch++;
    for (const el of this.stage.querySelectorAll('.pdf-spread')) el.remove();
    this._teardownRows();
    this.slots = [];
    const avail = this._avail();
    const rows = flowRows(this.layoutData, (p) => this._rowPageSize(p), avail.w);
    const box = document.createElement('div');
    box.className = 'pdf-rows';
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
      box.appendChild(el);
      return { ...r, index: i, el, hl, dbg, layer, drawn: false };
    });
    this.stage.appendChild(box);
    this.stage.scrollTop = 0;
    this.stage.scrollLeft = 0;
    // Zeilen erst zeichnen, wenn sie in die Nähe des sichtbaren Bereichs kommen
    this._io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) this._drawRow(this.rows[+e.target.dataset.row]);
    }, { root: this.stage, rootMargin: '120% 0px' });
    for (const r of this.rows) this._io.observe(r.el);
    this._visibleKey = '';
    this._drawOverlays();
    this.opts.onRendered?.();
    this._onScroll();
  }

  _drawRow(row) {
    if (!row || row.drawn) return;
    row.drawn = true;
    const epoch = this._epoch;
    const pages = [...new Set(row.cells.map((c) => c.page))];
    const entries = pages.map((p) => { const s = this._rowPageSize(p); return [p, this._enqueue(p, s.w, s.h, true)]; });
    // Seitenbilder festhalten, bis diese Zeile gezeichnet ist (Referenzzähler: mehrere Zeilen teilen Seiten)
    const pins = this._pinned || (this._pinned = new Map());
    for (const [, e] of entries) pins.set(e.key, (pins.get(e.key) || 0) + 1);
    const unpin = () => {
      for (const [, e] of entries) {
        const n = (pins.get(e.key) || 0) - 1;
        if (n > 0) pins.set(e.key, n); else pins.delete(e.key);
      }
    };
    Promise.all(entries.map(([, e]) => e.promise)).then(() => {
      if (epoch !== this._epoch) return;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const c = document.createElement('canvas');
      c.className = 'pdf-canvas';
      c.width = Math.round(row.width * dpr); c.height = Math.round(row.height * dpr);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      const map = new Map(entries);
      let missing = false;
      for (const cell of row.cells) {
        const src = map.get(cell.page)?.canvas;
        if (!src || !src.width) { missing = true; continue; }
        const sx = cell.sx0 * src.width, sy = cell.sy0 * src.height;
        const sw = (cell.sx1 - cell.sx0) * src.width, sh = (cell.sy1 - cell.sy0) * src.height;
        ctx.drawImage(src, sx, sy, sw, sh, cell.x * dpr, cell.y * dpr, cell.w * dpr, cell.h * dpr);
      }
      const prev = row.el.querySelector('canvas');
      if (prev) prev.replaceWith(c); else row.el.prepend(c);
      if (missing) row.drawn = false; // beim nächsten Sichtbarwerden erneut versuchen
    }, () => { row.drawn = false; }).finally(unpin);
  }

  _rowsVisiblePages() {
    const st = this.stage;
    const top = st.scrollTop, bottom = top + st.clientHeight;
    const pages = new Set();
    for (const r of this.rows) {
      const y0 = r.el.offsetTop, y1 = y0 + r.height;
      if (y1 < top || y0 > bottom) continue;
      for (const c of r.cells) pages.add(c.page);
    }
    if (!pages.size && this.rows.length) for (const c of this.rows[0].cells) pages.add(c.page);
    return [...pages].sort((a, b) => a - b);
  }

  _firstVisibleMeasure() {
    if (!this.rows.length) return null;
    const top = this.stage.scrollTop;
    const r = this.rows.find((row) => row.el.offsetTop + row.height > top + 4) || this.rows[0];
    return r.firstMeasureIndex;
  }

  _rowOfMeasure(mi) {
    return this.rows.find((r) => r.cells.some((c) => c.kind === 'measure' && c.mi === mi)) || null;
  }

  _scrollRowTo(row, at = 0.08, smooth = true) {
    const top = Math.max(0, row.el.offsetTop - at * this.stage.clientHeight);
    this._autoScrolling = performance.now();
    this.stage.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
  }

  _scrollToMeasure(mi, { smooth = true, at = 0.08 } = {}) {
    const row = this._rowOfMeasure(mi);
    if (row) this._scrollRowTo(row, at, smooth);
  }

  /**
   * Beim Spielen mitscrollen: Takt `mi` (aktuell) und `aheadMi` (ein paar Schläge voraus) sollen
   * sichtbar sein. Scrollt nur, wenn nötig, und nicht direkt nachdem man selbst gescrollt hat.
   */
  followMeasure(mi, aheadMi = mi) {
    if (mi == null || !this.layoutData) return;
    if (performance.now() - this._userScrollAt < USER_SCROLL_HOLD_MS) return;
    const st = this.stage;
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
    // aktuelle Zeile oben (mit etwas Luft), damit möglichst viel Kommendes sichtbar ist
    const top = Math.max(0, cur.top - H * 0.06);
    this._autoScrolling = performance.now();
    st.scrollTo({ top, behavior: 'smooth' });
  }

  /** Zum Takt springen („Hier bin ich“, Taktnummer): Seite zeigen bzw. hinscrollen. */
  revealMeasure(mi) {
    const r = measureRect(this.layoutData, mi);
    if (!r) return false;
    if (this.continuous) { this._scrollToMeasure(mi, { at: 0.08 }); return true; }
    if (!this.slots.some((s) => s.page === r.page)) this.showPage(r.page);
    this._userScrollAt = 0;
    requestAnimationFrame(() => this.followMeasure(mi));
    return true;
  }

  /** Senkrechte Lage (px im Scrollbereich) des Bands, in dem Takt `mi` steht – oder null. */
  _measureBand(mi) {
    if (this.continuous) {
      const row = this._rowOfMeasure(mi);
      return row ? { top: row.el.offsetTop, bottom: row.el.offsetTop + row.height } : null;
    }
    const r = measureRect(this.layoutData, mi);
    if (!r) return null;
    const slot = this.slots.find((s) => s.page === r.page);
    if (!slot) return null;
    const sr = slot.el.getBoundingClientRect(), stR = this.stage.getBoundingClientRect();
    const y0 = sr.top - stR.top + this.stage.scrollTop;
    return { top: y0 + r.bandTop * sr.height, bottom: y0 + r.bandBottom * sr.height };
  }

  // ---- Markierung und Fehlersuche ----------------------------------------

  /**
   * @param {{measureIndex?:number, frac?:number, uncertain?:boolean, page?:number}|null} info
   *   Mit Takt-Layout wird der Takt dezent hinterlegt; ohne nur die Seite am Rand markiert.
   */
  setHighlight(info) {
    this.highlight = info || null;
    this._drawHighlight();
  }

  _drawHighlight() {
    const info = this.highlight;
    const r = info && this.layoutData && info.measureIndex != null ? measureRect(this.layoutData, info.measureIndex) : null;
    if (this.continuous) {
      for (const row of this.rows) {
        const cell = r ? row.cells.find((c) => c.kind === 'measure' && c.mi === info.measureIndex) : null;
        this._placeHl(row.hl, cell ? { left: cell.x, top: cell.y + (r.top - cell.sy0) / (cell.sy1 - cell.sy0) * cell.h, width: cell.w,
          height: (r.bottom - r.top) / (cell.sy1 - cell.sy0) * cell.h, unit: 'px', pad: (r.spacing / (cell.sy1 - cell.sy0)) * cell.h } : null, info);
      }
      return;
    }
    for (const s of this.slots) {
      s.el.classList.toggle('is-current', !!info && !r && info.page === s.page);
      this._placeHl(s.hl, r && r.page === s.page ? { left: r.x0 * s.w, top: r.top * s.h, width: (r.x1 - r.x0) * s.w, height: (r.bottom - r.top) * s.h, unit: 'px', pad: r.spacing * s.h } : null, info);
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
    el.style.transform = `translate(${box.left}px, ${box.top - pad}px)`;
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height + 2 * pad}px`;
    const f = info?.frac;
    const beat = el.firstChild;
    beat.hidden = !(f >= 0 && f <= 1);
    if (!beat.hidden) beat.style.transform = `translateX(${(f * box.width).toFixed(1)}px)`;
    layer.classList.add('on');
    layer.classList.toggle('uncertain', !!info?.uncertain);
  }

  _drawOverlays() {
    this._drawHighlight();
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
        mk(row.dbg, c.kind === 'header' ? 'dbg-box dbg-head' : 'dbg-box', c.x, c.y, c.w, c.h, c.kind === 'measure' ? `${this.labelFor(c.mi)} · S.${c.page}` : 'Kopf');
      }
      return;
    }
    for (const s of this.slots) {
      L.systems.forEach((sys, k) => {
        if (sys.page !== s.page) return;
        mk(s.dbg, 'dbg-band', 0, sys.bandTop * s.h, s.w, (sys.bandBottom - sys.bandTop) * s.h, `System ${k + 1}`);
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
        const fy = Math.max(0, Math.min(1, (ly - c.y) / c.h));
        return { mode: 'pdf', page: c.page, x: round4(c.sx0 + fx * (c.sx1 - c.sx0)), y: round4(c.sy0 + fy * (c.sy1 - c.sy0)) };
      }
      return null;
    }
    for (const s of this.slots) {
      const r = s.el.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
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
          && anchor.x >= x.sx0 && anchor.x <= x.sx1 && anchor.y >= x.sy0 && anchor.y <= x.sy1);
        if (!c) continue;
        const ph = this._rowPageSize(c.page).h;
        return {
          layer: row.layer,
          x: c.x + ((anchor.x - c.sx0) / (c.sx1 - c.sx0)) * c.w,
          y: c.y + ((anchor.y - c.sy0) / (c.sy1 - c.sy0)) * c.h,
          scale: this._annotScale(anchor, ph),
        };
      }
      return null;
    }
    const s = this.slots.find((x) => x.page === anchor.page);
    if (!s) return null;
    const w = parseFloat(s.el.style.width), h = parseFloat(s.el.style.height);
    return { layer: s.layer, x: anchor.x * w, y: anchor.y * h, scale: this._annotScale(anchor, h) };
  }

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
    this._ro.disconnect();
    this._io?.disconnect();
    this._queue = [];
    this.cache.clear();
    this.stage.remove();
    this.doc?.destroy?.();
  }
}

function round4(v) { return Math.round(v * 10000) / 10000; }
