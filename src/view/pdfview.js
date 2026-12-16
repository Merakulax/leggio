// PDF-Ansicht (pdf.js): Einzel- oder Doppelseite, Einpassen auf Höhe/Breite,
// vorgerenderte Nachbarseiten (Canvas-Cache), Blätter-Animation per CSS-Transform.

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
    this.fit = 'height';
    this.zoom = 1;             // Faktor auf die eingepasste Größe; > 1 = scrollbar
    this.spread = 'auto';
    this.cache = new Map();    // key → { canvas, promise, used }
    this.slots = [];           // aktuell angezeigte Seiten: { page, el, layer, hl, w, h }
    this._queue = [];
    this._rendering = false;
    this._epoch = 0;

    this.stage = document.createElement('div');
    this.stage.className = 'pdf-stage';
    host.appendChild(this.stage);
    this._ro = new ResizeObserver(() => this._onResize());
    this._ro.observe(host);
    this._lastSize = { w: host.clientWidth, h: host.clientHeight };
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

  /** true, wenn zwei Seiten nebeneinander gezeigt werden. */
  get isDouble() {
    if (this.spread === 'double') return this.pageCount > 1;
    if (this.spread === 'single' || this.pageCount < 2) return false;
    const { w, h } = this._avail();
    const ps = this.pageSizes[0] || { w: 595, h: 842 };
    // Doppelseite, wenn zwei auf Höhe eingepasste Seiten in die Breite passen
    return w >= (2 * ps.w / ps.h) * h * 0.92 + GAP;
  }

  /** Seiten, die zu einem Blatt (Einzel/Doppel) gehören. */
  pagesFor(page) {
    page = Math.max(1, Math.min(this.pageCount || 1, page));
    if (!this.isDouble) return [page];
    const first = page % 2 === 1 ? page : page - 1;
    return first + 1 <= this.pageCount ? [first, first + 1] : [first];
  }

  visiblePages() { return this.slots.map((s) => s.page); }

  setLayout({ fit, spread, zoom } = {}) {
    const onlyZoom = zoom && !fit && !spread;
    if (fit) this.fit = fit;
    if (zoom) this.zoom = Math.max(1, Math.min(4, zoom));
    if (spread) this.spread = spread;
    if (!this.doc) return;
    if (!onlyZoom) { this.layout(); return; }
    // Beim Zoomen die Stelle in der Mitte des Fensters festhalten, statt nach oben zu springen
    const st = this.stage;
    const fx = st.scrollWidth > st.clientWidth ? (st.scrollLeft + st.clientWidth / 2) / st.scrollWidth : 0.5;
    const fy = st.scrollHeight > st.clientHeight ? (st.scrollTop + st.clientHeight / 2) / st.scrollHeight : 0;
    this.layout();
    st.scrollLeft = fx * st.scrollWidth - st.clientWidth / 2;
    st.scrollTop = fy * st.scrollHeight - (fy ? st.clientHeight / 2 : 0);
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

  canNext() { const v = this.pagesFor(this.page); return v[v.length - 1] < this.pageCount; }
  canPrev() { return this.pagesFor(this.page)[0] > 1; }
  next() { const v = this.pagesFor(this.page); return this.showPage(v[v.length - 1] + 1); }
  prev() { const v = this.pagesFor(this.page); return this.showPage(v[0] - 1); }

  /** Zeigt das Blatt mit der Seite `page`. Gibt true zurück, wenn sich etwas geändert hat. */
  showPage(page, { animate = true } = {}) {
    if (!this.doc) return false;
    if (page < 1 || page > this.pageCount) return false;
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
    if (this.fit === 'width') scale = colW / ps.w;
    scale *= this.zoom || 1;
    return { w: Math.floor(ps.w * scale), h: Math.floor(ps.h * scale) };
  }

  _build(pages, dir) {
    this._epoch++;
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
      const layer = document.createElement('div'); layer.className = 'annot-layer';
      el.append(hl, layer);
      spread.appendChild(el);
      const slot = { page: p, el, layer, hl, w: size.w, h: size.h, epoch: this._epoch };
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
    // Ein Canvas kann nur an einer Stelle hängen; bei Wiederverwendung (z.B. Animation) klonen wir nicht,
    // sondern verschieben – die alte Seite wird ohnehin gerade entfernt.
    const prev = slot.el.querySelector('canvas');
    canvas.className = 'pdf-canvas';
    if (prev === canvas) return;
    if (prev) prev.replaceWith(canvas); else slot.el.prepend(canvas);
  }

  _enqueue(page, w, h, urgent = false) {
    const key = this._key(page, w, h);
    let entry = this.cache.get(key);
    if (entry) return entry;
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
    // Sofort CSS-Größen anpassen (Bitmap wird skaliert), scharf neu rendern nach kurzer Pause
    const pages = this.pagesFor(this.page);
    if (pages.join() === this.slots.map((s) => s.page).join()) {
      for (const s of this.slots) {
        const size = this._cssSize(s.page, pages.length);
        s.el.style.width = `${size.w}px`; s.el.style.height = `${size.h}px`;
      }
      this.opts.onRendered?.();
    }
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._queue = [];
      this.layout();
    }, 180);
  }

  // ---- Annotationen ------------------------------------------------------

  anchorFromPoint(clientX, clientY) {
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
    const s = this.slots.find((x) => x.page === anchor.page);
    if (!s) return null;
    const w = parseFloat(s.el.style.width), h = parseFloat(s.el.style.height);
    return { layer: s.layer, x: anchor.x * w, y: anchor.y * h, scale: h / 950 };
  }

  annotationLayers() { return this.slots.map((s) => s.layer); }

  /** Welche Seite liegt unter dem Punkt (für "hier bin ich") und wo (0..1)? */
  pagePointAt(clientX, clientY) {
    const a = this.anchorFromPoint(clientX, clientY);
    return a ? { page: a.page, x: a.x, y: a.y } : null;
  }

  /** Markierung im PDF: nur eine dezente Leiste am Rand der aktuellen Seite (Taktpositionen sind unbekannt). */
  setHighlight(info) {
    for (const s of this.slots) {
      const on = !!info && info.page === s.page;
      s.el.classList.toggle('is-current', on);
    }
  }

  destroy() {
    this._ro.disconnect();
    this._queue = [];
    this.cache.clear();
    this.stage.remove();
    this.doc?.destroy?.();
  }
}

function round4(v) { return Math.round(v * 10000) / 10000; }
