// MusicXML-Ansicht (OpenSheetMusicDisplay): endlos gesetzte Partitur, in Bildschirm-"Seiten" aus
// ganzen Systemen zerlegt. Takt-Zoom (N Takte pro System), Taktmarkierung, Anker für Annotationen.

const OSMD_URL = new URL('../../vendor/osmd/opensheetmusicdisplay.min.js', import.meta.url).href;
const UNIT = 10;     // OSMD: 1 Einheit = 10 px bei Zoom 1
const PAD_TOP = 60;     // Abstand oben (Platz für die Werkzeugleiste)
const PAD_BOTTOM = 58;  // Abstand unten (Statusleiste)

let osmdPromise = null;
export function loadOsmd() {
  if (window.opensheetmusicdisplay) return Promise.resolve(window.opensheetmusicdisplay);
  if (!osmdPromise) {
    osmdPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = OSMD_URL;
      s.onload = () => (window.opensheetmusicdisplay ? resolve(window.opensheetmusicdisplay) : reject(new Error('OSMD nicht gefunden')));
      s.onerror = () => reject(new Error('OSMD konnte nicht geladen werden'));
      document.head.appendChild(s);
    });
  }
  return osmdPromise;
}

export class XmlView {
  /**
   * @param {HTMLElement} host
   * @param {object} opts { onRendered(), onPageChange(page), onLayout(pageMap) }
   */
  constructor(host, opts = {}) {
    this.mode = 'xml';
    this.host = host;
    this.opts = opts;
    this.osmd = null;
    this.zoom = 1;               // Nutzerfaktor
    this.measuresPerSystem = 0;  // 0 = automatisch
    this.effectiveZoom = 1;
    this.page = 1;
    this.pages = [];             // [{ top, bottom, firstMeasureIndex, systems: [i] }] (px)
    this.systems = [];           // [{ top, bottom, measures: [mi] }] (px)
    this.measures = [];          // mi → { x, w, top, bottom, sys, beats: [{beat, x}], totalBeats }
    this.highlight = null;

    this.viewport = document.createElement('div');
    this.viewport.className = 'xml-viewport';
    this.content = document.createElement('div');
    this.content.className = 'xml-content';
    this.osmdHost = document.createElement('div');
    this.osmdHost.className = 'xml-osmd';
    this.hlLayer = document.createElement('div');
    this.hlLayer.className = 'hl-layer';
    this.annotLayer = document.createElement('div');
    this.annotLayer.className = 'annot-layer';
    this.content.append(this.osmdHost, this.hlLayer, this.annotLayer);
    this.viewport.appendChild(this.content);
    host.appendChild(this.viewport);

    this.hlBox = document.createElement('div');
    this.hlBox.className = 'hl-measure';
    this.hlLine = document.createElement('div');
    this.hlLine.className = 'hl-beat';
    this.hlLayer.append(this.hlBox, this.hlLine);

    this._ro = new ResizeObserver(() => this._onResize());
    this._ro.observe(host);
    this._lastW = host.clientWidth; this._lastH = host.clientHeight;
  }

  /** @param {string|Blob} source  MusicXML-Text oder MXL-Blob */
  async load(source, title) {
    const lib = await loadOsmd();
    this.osmd = new lib.OpenSheetMusicDisplay(this.osmdHost, {
      autoResize: false,
      backend: 'svg',
      drawTitle: true,
      drawSubtitle: true,
      drawComposer: true,
      drawCredits: false,
      drawPartNames: false,
      drawPartAbbreviations: false,
      drawMeasureNumbers: true,
      pageFormat: 'Endless',
      followCursor: false,
      disableCursor: true,
      newSystemFromXML: false,
      newPageFromXML: false,
      stretchLastSystemLine: false,
      autoGenerateMultipleRestMeasuresFromRestMeasures: false,
    });
    await this.osmd.load(source, title);
    this.render();
  }

  get pageCount() { return this.pages.length; }
  get isDouble() { return false; }
  pagesFor(page) { return [Math.max(1, Math.min(this.pageCount || 1, page))]; }
  visiblePages() { return [this.page]; }

  setTaktZoom({ zoom, measuresPerSystem } = {}) {
    if (zoom != null) this.zoom = zoom;
    if (measuresPerSystem != null) this.measuresPerSystem = measuresPerSystem;
    if (this.osmd) this.render();
  }

  /** Setzt die Partitur neu (teuer: nur bei Laden, Größe, Zoom). */
  render() {
    if (!this.osmd) return;
    const keepMeasure = this.pages[this.page - 1]?.firstMeasureIndex ?? 0;
    const rules = this.osmd.EngravingRules;
    const n = this.measuresPerSystem | 0;
    rules.RenderXMeasuresPerLineAkaSystem = n > 0 ? n : 0;
    const width = Math.max(200, this.host.clientWidth - 16);
    let zoom = this.zoom;
    if (n > 0) {
      // Takt-Zoom: Notengröße so wählen, dass ~N Takte lesbar die volle Breite füllen
      const perMeasure = width / n;
      zoom = this.zoom * clamp(perMeasure / 260, 0.6, 2.6);
    } else {
      zoom = this.zoom * clamp(width / 1100, 0.75, 1.6);
    }
    this.effectiveZoom = zoom;
    this.osmd.Zoom = zoom;
    this.osmdHost.style.width = `${width}px`;
    this.content.style.width = `${width}px`;
    this.osmd.render();
    this._measureLayout();
    const p = this.pageOfMeasure(keepMeasure);
    this.page = 0;
    this._show(p || 1, 0);
    this.opts.onLayout?.(this.pageMap());
  }

  _measureLayout() {
    const z = this.effectiveZoom * UNIT;
    const gs = this.osmd.GraphicSheet;
    const svg = this.osmdHost.querySelector('svg');
    const totalH = svg ? svg.getBoundingClientRect().height : 0;
    this.measures = [];
    this.systems = [];
    const sysIndex = new Map();
    const musicSystems = gs.MusicPages.flatMap((p) => p.MusicSystems);
    musicSystems.forEach((sys, i) => {
      const box = sys.PositionAndShape;
      const y = box.AbsolutePosition.y;
      const top = (y + box.BorderMarginTop) * z;
      const bottom = (y + box.BorderMarginBottom) * z;
      const sl = sys.StaffLines;
      const staffTop = sl.length ? (sl[0].PositionAndShape.AbsolutePosition.y) * z : top;
      const staffBottom = sl.length ? (sl[sl.length - 1].PositionAndShape.AbsolutePosition.y + 4) * z : bottom;
      this.systems.push({ top, bottom, staffTop, staffBottom, measures: [] });
      sysIndex.set(sys, i);
    });
    gs.MeasureList.forEach((staves, mi) => {
      const list = (staves || []).filter(Boolean);
      if (!list.length) return;
      const first = list[0];
      const sys = first.ParentMusicSystem;
      const si = sysIndex.get(sys);
      if (si == null) return;
      const pos = first.PositionAndShape.AbsolutePosition;
      const x = pos.x * z;
      const w = first.PositionAndShape.Size.width * z;
      const top = list[0].PositionAndShape.AbsolutePosition.y * z;
      const last = list[list.length - 1];
      const bottom = (last.PositionAndShape.AbsolutePosition.y + 4) * z;
      const src = first.parentSourceMeasure;
      const idx = src?.measureListIndex ?? mi;
      const totalBeats = src?.Duration ? src.Duration.RealValue * 4 : 4;
      const beatMap = new Map();
      for (const gm of list) {
        for (const se of gm.staffEntries || []) {
          const beat = se.relInMeasureTimestamp ? se.relInMeasureTimestamp.RealValue * 4 : 0;
          const ex = (gm.PositionAndShape.AbsolutePosition.x + se.PositionAndShape.RelativePosition.x) * z;
          const k = Math.round(beat * 1000);
          if (!beatMap.has(k) || beatMap.get(k).x > ex) beatMap.set(k, { beat, x: ex });
        }
      }
      const beats = [...beatMap.values()].sort((a, b) => a.beat - b.beat);
      this.measures[idx] = { index: idx, x, w, top, bottom, sys: si, beats, totalBeats };
      this.systems[si].measures.push(idx);
    });
    // Systeme ohne erkannte Grenzen: auf Notenlinien zurückfallen
    for (const s of this.systems) {
      if (!(s.bottom > s.top)) { s.top = s.staffTop - 30; s.bottom = s.staffBottom + 30; }
    }
    // Bildschirmseiten aus ganzen Systemen bilden
    const avail = Math.max(120, this.host.clientHeight - PAD_TOP - PAD_BOTTOM);
    this.pages = [];
    let cur = null;
    this.systems.forEach((s, i) => {
      const sTop = i === 0 ? 0 : Math.min(s.top, s.staffTop - 20); // erstes System inkl. Titel
      const sBottom = Math.max(s.bottom, s.staffBottom + 20);
      if (!cur || (sBottom - cur.top > avail && cur.systems.length)) {
        cur = { top: sTop, bottom: sBottom, systems: [], firstMeasureIndex: Math.min(...s.measures, Infinity) };
        this.pages.push(cur);
      }
      cur.systems.push(i);
      cur.bottom = Math.max(cur.bottom, sBottom);
    });
    for (const p of this.pages) {
      if (!Number.isFinite(p.firstMeasureIndex)) p.firstMeasureIndex = 0;
    }
    // Seitengrenzen nicht überlappen lassen
    for (let i = 1; i < this.pages.length; i++) {
      const prev = this.pages[i - 1], p = this.pages[i];
      if (prev.bottom > p.top) {
        const mid = (prev.bottom + p.top) / 2;
        prev.bottom = Math.max(mid, this.systems[prev.systems.at(-1)].staffBottom + 4);
        p.top = Math.min(mid, this.systems[p.systems[0]].staffTop - 4);
      }
    }
    this.totalHeight = totalH;
  }

  /** Seitenzuordnung im Format des PageTurners (1-basiert). */
  pageMap() {
    return this.pages.map((p, i) => ({ page: i + 1, firstMeasureIndex: p.firstMeasureIndex }));
  }

  pageOfMeasure(mi) {
    const m = this.measures[mi];
    if (!m) {
      // unbekannter Takt: letzte Seite mit firstMeasureIndex <= mi
      let p = 1;
      this.pages.forEach((pg, i) => { if (pg.firstMeasureIndex <= mi) p = i + 1; });
      return p;
    }
    return this.pages.findIndex((p) => p.systems.includes(m.sys)) + 1 || 1;
  }

  canNext() { return this.page < this.pageCount; }
  canPrev() { return this.page > 1; }
  next() { return this.showPage(this.page + 1); }
  prev() { return this.showPage(this.page - 1); }

  showPage(page, { animate = true } = {}) {
    if (!this.pages.length || page < 1 || page > this.pageCount || page === this.page) return false;
    this._show(page, animate ? (page > this.page ? 1 : -1) : 0);
    return true;
  }

  _show(page, dir) {
    const p = this.pages[page - 1];
    if (!p) return;
    const old = this.page;
    this.page = page;
    const apply = () => {
      const totalH = this.content.offsetHeight || p.bottom;
      this.content.style.transform = `translate3d(0, ${PAD_TOP - p.top}px, 0)`;
      this.content.style.clipPath = `inset(${Math.max(0, p.top)}px 0 ${Math.max(0, totalH - p.bottom)}px 0)`;
      this.opts.onRendered?.();
    };
    if (dir && old && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // kurzer Überblend-Effekt: nur Opacity/Transform (GPU)
      this.viewport.classList.add('turning');
      this.viewport.style.setProperty('--turn-dir', String(dir));
      clearTimeout(this._turnT);
      this._turnT = setTimeout(() => {
        apply();
        this.viewport.classList.remove('turning');
      }, 110);
    } else {
      apply();
    }
    this.opts.onPageChange?.(page);
  }

  _onResize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (w === this._lastW && h === this._lastH) return;
    const widthChanged = Math.abs(w - this._lastW) > 2;
    this._lastW = w; this._lastH = h;
    if (!this.osmd) return;
    clearTimeout(this._rt);
    this._rt = setTimeout(() => {
      if (widthChanged) this.render();
      else {
        const keep = this.pages[this.page - 1]?.firstMeasureIndex ?? 0;
        this._measureLayout();
        this.page = 0;
        this._show(this.pageOfMeasure(keep), 0);
        this.opts.onLayout?.(this.pageMap());
      }
    }, 200);
  }

  // ---- Geometrie ---------------------------------------------------------

  /** x-Position (px im Inhalt) eines Schlags innerhalb eines Takts. */
  beatX(m, beat) {
    const b = m.beats;
    if (!b.length) return m.x + (m.w * beat) / (m.totalBeats || 4);
    const endX = m.x + m.w - 6 * this.effectiveZoom;
    if (beat <= b[0].beat) return b[0].x;
    for (let i = 0; i < b.length; i++) {
      const a = b[i], c = b[i + 1] || { beat: m.totalBeats, x: endX };
      if (beat <= c.beat) {
        const t = c.beat > a.beat ? (beat - a.beat) / (c.beat - a.beat) : 0;
        return a.x + t * (c.x - a.x);
      }
    }
    return endX;
  }

  xToBeat(m, x) {
    const b = m.beats.length ? m.beats : [{ beat: 0, x: m.x + 10 }];
    const pts = [...b, { beat: m.totalBeats, x: m.x + m.w - 6 * this.effectiveZoom }];
    if (x <= pts[0].x) return pts[0].beat;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], c = pts[i + 1];
      if (x <= c.x) return a.beat + ((x - a.x) / Math.max(1, c.x - a.x)) * (c.beat - a.beat);
    }
    return pts[pts.length - 1].beat;
  }

  /** Client-Punkt → Inhaltskoordinaten (px) */
  _toContent(clientX, clientY) {
    const r = this.content.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  }

  /** Takt unter einem Punkt (auf der aktuellen Seite), mit Schlag. */
  measureAt(clientX, clientY) {
    const { x, y } = this._toContent(clientX, clientY);
    const page = this.pages[this.page - 1];
    if (!page) return null;
    // nächstes System auf der Seite
    let best = null, bestD = Infinity;
    for (const si of page.systems) {
      const s = this.systems[si];
      const d = y < s.staffTop ? s.staffTop - y : y > s.staffBottom ? y - s.staffBottom : 0;
      if (d < bestD) { bestD = d; best = si; }
    }
    if (best == null) return null;
    const ms = this.systems[best].measures.map((i) => this.measures[i]).filter(Boolean);
    if (!ms.length) return null;
    let m = ms.find((mm) => x >= mm.x && x < mm.x + mm.w);
    if (!m) m = x < ms[0].x ? ms[0] : ms[ms.length - 1];
    return { measureIndex: m.index, beat: this.xToBeat(m, x), m, x, y };
  }

  anchorFromPoint(clientX, clientY) {
    const hit = this.measureAt(clientX, clientY);
    if (!hit) return null;
    const u = this.effectiveZoom * UNIT;
    const beat = Math.round(hit.beat * 100) / 100;
    const bx = this.beatX(hit.m, beat);
    const a = {
      mode: 'xml',
      measureIndex: hit.measureIndex,
      beat,
      dx: Math.round(((hit.x - bx) / u) * 100) / 100,
      dy: Math.round(((hit.y - hit.m.top) / u) * 100) / 100,
    };
    // Unterhalb des Systems: relativ zur untersten Notenlinie speichern (übersteht Neusatz besser)
    if (hit.y > hit.m.bottom) { a.dy = Math.round(((hit.y - hit.m.bottom) / u) * 100) / 100; a.ref = 'bottom'; }
    return a;
  }

  locateAnchor(anchor) {
    if (anchor?.mode !== 'xml') return null;
    const m = this.measures[anchor.measureIndex];
    if (!m) return null;
    const page = this.pages[this.page - 1];
    if (!page || !page.systems.includes(m.sys)) return null;
    const u = this.effectiveZoom * UNIT;
    const y0 = anchor.ref === 'bottom' ? m.bottom : m.top;
    return { layer: this.annotLayer, x: this.beatX(m, anchor.beat || 0) + (anchor.dx || 0) * u, y: y0 + (anchor.dy || 0) * u, scale: this.effectiveZoom };
  }

  annotationLayers() { return [this.annotLayer]; }

  /** Markierung der aktuellen Stelle (billig: nur zwei absolut positionierte Divs). */
  setHighlight(info) {
    if (!info || info.measureIndex == null || !this.measures[info.measureIndex]) {
      this.hlLayer.classList.remove('on');
      return;
    }
    const m = this.measures[info.measureIndex];
    const s = this.systems[m.sys];
    const padY = 1.5 * UNIT * this.effectiveZoom;
    this.hlBox.style.transform = `translate3d(${m.x - 2}px, ${m.top - padY}px, 0)`;
    this.hlBox.style.width = `${m.w + 4}px`;
    this.hlBox.style.height = `${m.bottom - m.top + 2 * padY}px`;
    if (info.beat != null) {
      const bx = this.beatX(m, info.beat);
      this.hlLine.style.transform = `translate3d(${bx}px, ${m.top - padY}px, 0)`;
      this.hlLine.style.height = `${m.bottom - m.top + 2 * padY}px`;
      this.hlLine.style.display = '';
    } else this.hlLine.style.display = 'none';
    this.hlLayer.classList.add('on');
    this.hlLayer.classList.toggle('uncertain', !!info.uncertain);
    void s;
  }

  destroy() {
    this._ro.disconnect();
    clearTimeout(this._rt); clearTimeout(this._turnT);
    try { this.osmd?.clear(); } catch { /* egal */ }
    this.viewport.remove();
  }
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
