// MusicXML-Ansicht (OpenSheetMusicDisplay): endlos gesetzte Partitur, in Bildschirm-"Seiten" aus
// ganzen Systemen zerlegt. Takt-Zoom (N Takte pro System), Taktmarkierung, Anker für Annotationen.
//
// OSMD setzt alles in ein einziges, sehr hohes SVG. Daraus werden je Bildschirmseite eigene SVGs
// (die Gruppen werden umgehängt, nicht kopiert) und nebeneinander in den Pager gelegt: So wischt man
// wie in der PDF-Ansicht, und der Browser muss nie die ganze Partitur auf einmal zeichnen.
// Alle Koordinaten (measures, systems, pages) bleiben Pixel im gesamten Satz („Inhalt“).

import { Pager } from './pager.js';
import { hardMark } from './hardmark.js';
import { pale, veils } from './voiceveil.js';
import { tr } from '../i18n.js';
import { readChord } from '../score/chords.js';
import { fromPrint, staffY, toPrint } from '../score/printanchor.js';

const OSMD_URL = new URL('../../vendor/osmd/opensheetmusicdisplay.min.js', import.meta.url).href;
const UNIT = 10;     // OSMD: 1 Einheit = 10 px bei Zoom 1
const PAD_TOP = 20;     // Rand über und unter den Noten (px)
const PAD_BOTTOM = 36;
const NOTE_GAP = 0.7;   // Abstand der Markierung zu den Noten (Einheiten)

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

/** OSMD schreibt sonst „Cmaj6“ und „C(9)“ */
export function nameChords(rules) {
  rules.addChordName('6', 'majorsixth', [], [], []);
  rules.addChordName('add9', 'major', ['9'], [], []);
  rules.addChordName('madd9', 'minor', ['9'], [], []);
}

export class XmlView {
  /**
   * @param {HTMLElement} host
   * @param {object} opts { onRendered(), onPageChange(page), onUserTurn(fromPages, toPages), onLayout(pageMap) }
   */
  constructor(host, opts = {}) {
    this.mode = 'xml';
    this.host = host;
    this.opts = opts;
    this.osmd = null;
    this.zoom = 1;               // Nutzerfaktor
    this.measuresPerSystem = 0;  // 0 = automatisch
    this.barNumbers = true;      // im Kurs aus: Anfänger hielten sie für Fingersätze
    this.effectiveZoom = 1;
    this.page = 1;
    this.pages = [];             // [{ top, bottom, firstMeasureIndex, systems: [i] }] (px)
    this.systems = [];           // [{ top, bottom, measures: [mi] }] (px)
    this.measures = [];          // mi → { x, w, top, bottom, sys, beats: [{beat, x}], totalBeats }
    this.highlight = null;
    this.offBars = [];           // Takte, deren Länge nicht aufgeht: [{ mi, mark }]
    this.hidden = [];            // weggelassene Notenzeilen („Stimme/Zeile“, siehe score/voices.js)
    this.range = null;           // Übebereich [von, bis] (Taktindizes): der Rest tritt zurück
    this.labelFor = (mi) => String(mi + 1);
    /** Stück mit PDF: Eintragungen bleiben im Druck verankert. () => { layout, beats(mi), ratio(page) = Höhe / Breite } oder null */
    this.print = null;

    this.viewport = document.createElement('div');
    this.viewport.className = 'xml-viewport';
    this.osmdHost = document.createElement('div'); // hier setzt OSMD, unsichtbar
    this.osmdHost.className = 'xml-osmd';
    this.viewport.appendChild(this.osmdHost);
    host.appendChild(this.viewport);
    this.pager = new Pager(this.viewport, {
      onChange: (i) => { this.page = i + 1; this.opts.onPageChange?.(this.page); },
      onUserSettle: (from, to) => this.opts.onUserTurn?.([from + 1], [to + 1]),
    });
    this.sheets = [];            // je Seite { pane, el, svg, hl, annot }
    this._nodes = [];            // oberste SVG-Gruppen von OSMD: { node, y }

    this.hlBox = document.createElement('div');
    this.hlBox.className = 'hl-measure';
    this.hlLine = document.createElement('div');
    this.hlLine.className = 'hl-beat';

    this._ro = new ResizeObserver(() => this._onResize());
    this._ro.observe(host);
    this._lastW = host.clientWidth; this._lastH = host.clientHeight;
  }

  /** @param {string|Blob} source  MusicXML-Text oder MXL-Blob */
  async load(source, title) {
    const lib = await loadOsmd();
    this.osmdHost.replaceChildren(); // beim zweiten Laden läge sonst der alte Satz davor
    this.osmd = new lib.OpenSheetMusicDisplay(this.osmdHost, {
      autoResize: false,
      backend: 'svg',
      drawTitle: true,
      drawSubtitle: true,
      drawComposer: true,
      drawCredits: false,
      drawPartNames: false,
      drawPartAbbreviations: false,
      drawMeasureNumbers: this.barNumbers,
      pageFormat: 'Endless',
      followCursor: false,
      disableCursor: true,
      newSystemFromXML: false,
      newPageFromXML: false,
      stretchLastSystemLine: false,
      autoGenerateMultipleRestMeasuresFromRestMeasures: false,
    });
    const { EngravingRules: rules } = this.osmd;
    nameChords(rules);
    if (typeof source === 'string' && source.includes('<software>Leggio piano.js<')) {
      // Lied aus Text und Akkorden: unter einem Ton stehen ganze Satzteile, die ragten sonst in den nächsten Takt
      rules.LyricOverlapAllowedIntoNextMeasure = 0;
      rules.MaximumLyricsElongationFactor = 6;
      rules.ChordSymbolYOffset = 0.9; // Luft für die antippbaren Akkordnamen zwischen „Strophe 1“ und den Noten
    }
    // OSMD fragt danach erst beim Setzen der letzten Zeile, dann stehen die übrigen schon
    Object.defineProperty(rules, 'LastSystemMaxScalingFactor', { get: () => lastLineStretch(this.osmd.GraphicSheet?.MeasureList || []) });
    await this.osmd.load(source, title);
    this.render();
  }

  get pageCount() { return this.pages.length; }
  get isDouble() { return false; }
  pagesFor(page) { return [Math.max(1, Math.min(this.pageCount || 1, page))]; }
  visiblePages() { return [this.page]; }

  /** true, solange gerade gewischt wird: automatisches Blättern soll dann warten. */
  get busy() { return this.pager.busy; }

  previewZoom(f, x, y, dx = 0, dy = 0) {
    const el = this.sheets[this.page - 1]?.el;
    if (!el) return;
    if (!this._pinch) {
      const r = el.getBoundingClientRect();
      this._pinch = { el, base: el.style.transform };
      el.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
    }
    el.style.transform = `translate3d(${dx}px,${dy}px,0) ${this._pinch.base} scale(${this._clampZoom(this.zoom * f) / this.zoom})`;
  }

  commitZoom(f) {
    const p = this._pinch;
    this._pinch = null;
    if (p) { p.el.style.transform = p.base; p.el.style.transformOrigin = ''; }
    const z = this._clampZoom(this.zoom * f);
    // erst den Finger loslassen lassen, dann neu setzen (das dauert bei langen Stücken)
    if (z !== this.zoom) this.setTaktZoom({ zoom: z });
    return this.zoom;
  }

  _clampZoom(z) { return Math.round(Math.max(0.4, Math.min(3, z)) * 100) / 100; }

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
    this.osmd.Sheet.Instruments.forEach((part, pi) => part.Staves.forEach((s, k) => { s.Visible = !this.hidden.includes(`${pi}/${k + 1}`); }));
    this.osmdHost.style.width = `${width}px`;
    this.width = width;
    this.osmd.render();
    this._collectNodes();
    this._measureLayout();
    this._buildSheets(keepMeasure);
  }

  /** Oberste Gruppen des OSMD-SVG einsammeln: Notensysteme, Klammern, Taktnummern, Titel. */
  _collectNodes() {
    const svg = this.osmdHost.querySelector('svg');
    this._nodes = [];
    if (!svg) return;
    const vb = svg.viewBox.baseVal;
    this._svgH = parseFloat(svg.getAttribute('height')) || svg.getBoundingClientRect().height;
    this._k = vb?.height ? this._svgH / vb.height : 1; // SVG-Einheit → Pixel
    this._vbW = vb?.width || this.width / this._k;
    this._nodes = [...svg.children].map((node) => { const b = node.getBBox(); return { node, y: (b.y + b.height / 2) * this._k }; });
  }

  /** Je Bildschirmseite ein eigenes SVG mit den Gruppen, die dort hingehören. */
  _buildSheets(keepMeasure) {
    const NS = 'http://www.w3.org/2000/svg';
    const layer = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };
    this.sheets = this.pages.map((p) => {
      const pane = document.createElement('section');
      pane.className = 'pane';
      const el = layer('xml-content');
      el.style.width = `${this.width}px`;
      el.style.transform = `translateY(${PAD_TOP - p.top}px)`;
      const h = Math.max(1, p.bottom - p.top);
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'xml-sheet');
      svg.setAttribute('width', this.width);
      svg.setAttribute('height', h);
      svg.setAttribute('viewBox', `0 ${p.top / this._k} ${this._vbW} ${h / this._k}`);
      svg.style.top = `${p.top}px`;
      const hl = layer('hl-layer'), annot = layer('annot-layer');
      el.append(svg, hl, annot);
      pane.appendChild(el);
      return { pane, el, svg, hl, annot };
    });
    for (const { node, y } of this._nodes) {
      let best = 0, bestD = Infinity;
      this.pages.forEach((p, i) => { const d = y < p.top ? p.top - y : y > p.bottom ? y - p.bottom : 0; if (d < bestD) { bestD = d; best = i; } });
      this.sheets[best]?.svg.appendChild(node);
    }
    this._drawRange();
    this._drawVoices();
    this._drawOffBars();
    this.page = this.pages.length ? this.pageOfMeasure(keepMeasure) || 1 : 1;
    this.pager.setPanes(this.sheets.map((s) => s.pane), this.page - 1);
    this._drawHard(); // misst die Noten, dafür müssen die Seiten hängen
    this.opts.onRendered?.();
    this.opts.onPageChange?.(this.page);
    this.opts.onLayout?.(this.pageMap());
  }

  _measureLayout() {
    const z = this.effectiveZoom * UNIT;
    const gs = this.osmd.GraphicSheet;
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
      const lower = sl[sl.length > 2 ? sl.length >> 1 : 1];
      const gap = lower ? [(sl[0].PositionAndShape.AbsolutePosition.y + 4) * z, lower.PositionAndShape.AbsolutePosition.y * z] : null;
      const all = this.osmd.Sheet.Staves;
      const staves = sl.map((l) => { const y0 = l.PositionAndShape.AbsolutePosition.y * z; return { top: y0, bottom: y0 + 4 * z, spacing: z, i: all.indexOf(l.ParentStaff) }; });
      this.systems.push({ top, bottom, staffTop, staffBottom, staves, gap, measures: [] });
      sysIndex.set(sys, i);
    });
    gs.MeasureList.forEach((staves, mi) => {
      const list = (staves || []).filter((m) => m?.isVisible()); // ausgeblendete Zeilen stehen weiter in der Liste, ohne Platz im Blatt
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

  showPage(page, { animate = true } = {}) { return this.pager.goTo(page - 1, { animate }); }

  _onResize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (w === this._lastW && h === this._lastH) return;
    const widthChanged = Math.abs(w - this._lastW) > 2;
    // Bildschirmtastatur beim Notizschreiben: nicht neu setzen, sonst verliert das Textfeld den Fokus
    if (!widthChanged && document.activeElement?.isContentEditable) return;
    this._lastW = w; this._lastH = h;
    if (!this.osmd) return;
    this.pager.realign();
    clearTimeout(this._rt);
    this._rt = setTimeout(() => {
      if (widthChanged) { this.render(); return; }
      const keep = this.pages[this.page - 1]?.firstMeasureIndex ?? 0;
      this._measureLayout();
      this._buildSheets(keep);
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

  /** Client-Punkt → Inhaltskoordinaten (px); null, solange nichts gesetzt ist */
  _toContent(clientX, clientY) {
    const el = this.sheets[this.page - 1]?.el;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  }

  /** Takt unter einem Punkt (auf der aktuellen Seite), mit Schlag. */
  measureAt(clientX, clientY) {
    const at = this._toContent(clientX, clientY);
    const page = this.pages[this.page - 1];
    if (!at || !page) return null;
    const { x, y } = at;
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
    if (this.print) return this._toPrint(hit.m, hit.x, hit.y);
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

  /** Punkt im Satz → Stelle im Druck, oder null, wenn der Takt dort nicht gefunden ist. */
  _toPrint(m, x, y) {
    const { layout, beats } = this.print() || {};
    if (!layout) return null;
    return toPrint(layout, { mi: m.index, beat: Math.min(1, this.xToBeat(m, x) / (m.totalBeats || 4)) * beats(m.index), left: Math.max(0, (this.beatX(m, 0) - x) / (UNIT * this.effectiveZoom)), staves: this.systems[m.sys].staves, y }, beats);
  }

  /** Stelle im Druck → { m, x, y, unit } im Satz, oder null (Titel, Rand, Takt ohne Kasten). */
  _fromPrint(anchor) {
    const { layout, beats, ratio } = this.print?.() || {}, at = layout && fromPrint(layout, anchor, beats), m = at && this.measures[at.mi];
    if (!m) return null;
    const u = UNIT * this.effectiveZoom, x = this.beatX(m, (at.beat / beats(at.mi)) * (m.totalBeats || 4)) - at.left * u;
    return { m, x, y: staffY(at, this.systems[m.sys].staves), unit: u / (at.sp * ratio(anchor.page) * 1000) };
  }

  /** Stelle im Satz zu einem Anker im Druck, und zurück: für Anker, deren Umrechnung sich gleich ändert. */
  placeOf(anchor) { return anchor?.mode === 'pdf' ? this._fromPrint(anchor) : null; }
  anchorAt({ m, x, y }) { return this._toPrint(m, x, y); }

  locateAnchor(anchor) {
    if (anchor?.mode === 'pdf' && this.print) {
      const at = this._fromPrint(anchor), sheet = at && this.sheets[this.pageOfMeasure(at.m.index) - 1];
      return sheet ? { layer: sheet.annot, x: at.x, y: at.y, scale: this.effectiveZoom * UNIT / 8, unit: at.unit } : null;
    }
    if (anchor?.mode !== 'xml') return null;
    const m = this.measures[anchor.measureIndex];
    if (!m) return null;
    const sheet = this.sheets[this.pageOfMeasure(anchor.measureIndex) - 1];
    if (!sheet) return null;
    const u = this.effectiveZoom * UNIT;
    const y0 = anchor.ref === 'bottom' ? m.bottom : m.top;
    return { layer: sheet.annot, x: this.beatX(m, anchor.beat || 0) + (anchor.dx || 0) * u, y: y0 + (anchor.dy || 0) * u, scale: this.effectiveZoom, unit: this.effectiveZoom };
  }

  /** Hier ließ sich nichts eintragen. */
  noPlace() { if (this.print) this.opts.onNoPlace?.(); }

  annotationLayers() { return this.sheets.map((s) => s.annot); }

  /** Markierung der aktuellen Stelle (billig: nur zwei absolut positionierte Divs). */
  setHighlight(info) {
    const m = info && info.measureIndex != null ? this.measures[info.measureIndex] : null;
    const layer = m ? this.sheets[this.pageOfMeasure(info.measureIndex) - 1]?.hl : null;
    if (this._hlOn && this._hlOn !== layer) this._hlOn.classList.remove('on');
    this._hlOn = layer;
    if (!layer) return;
    if (this.hlBox.parentNode !== layer) layer.append(this.hlBox, this.hlLine);
    const [y, yEnd] = this._reach(m.sys);
    const h = yEnd - y;
    const key = `${m.x}|${y}|${m.w}|${h}`;
    const row = `${this.pageOfMeasure(info.measureIndex)}|${y}`;
    if (this._hlKey !== key) { // nur beim Taktwechsel: Breite und Höhe lösen ein Layout aus
      this._hlKey = key;
      this.hlBox.style.transform = `translate(${m.x - 2}px, ${y}px)`;
      this.hlBox.style.width = `${m.w + 4}px`;
      this.hlBox.style.height = this.hlLine.style.height = `${h}px`;
    }
    this.hlLine.hidden = info.beat == null;
    if (info.beat != null) {
      const x = this.beatX(m, info.beat);
      // Gleiten nur vorwärts in derselben Zeile, sonst liefe die Linie quer über das Blatt
      this.hlLine.style.transition = this._hlRow !== row || x < this._hlX ? 'none' : '';
      this.hlLine.style.transform = `translate(${x.toFixed(1)}px, ${y}px)`;
      this._hlRow = row; this._hlX = x;
    }
    layer.classList.add('on');
    layer.classList.toggle('uncertain', !!info.uncertain);
  }

  /** Oben und unten der Markierung, gleich für die ganze Zeile: Ihre Kante bleibt frei von Köpfen, Hälsen und Balken. */
  _reach(si) {
    const s = this.systems[si];
    if (s.reach) return s.reach;
    const u = this.effectiveZoom * UNIT, k = this._k;
    let top = s.staffTop - 1.5 * u, bottom = s.staffBottom + 1.5 * u;
    const sheet = this.sheets[this.pages.findIndex((p) => p.systems.includes(si))];
    sheet.notes ||= [...sheet.svg.querySelectorAll('.vf-notehead, .vf-stem, .vf-beam')].map((n) => { const b = n.getBBox(); return [b.y * k, (b.y + b.height) * k]; }).filter(([a, b]) => b > a);
    const before = this.systems[si - 1], after = this.systems[si + 1];
    const from = before ? (before.staffBottom + s.staffTop) / 2 : -Infinity, to = after ? (s.staffBottom + after.staffTop) / 2 : Infinity;
    for (const [a, b] of sheet.notes) {
      const y = (a + b) / 2;
      if (y < from || y > to) continue;
      top = Math.min(top, a - NOTE_GAP * u);
      bottom = Math.max(bottom, b + NOTE_GAP * u);
    }
    return (s.reach = [top, bottom]);
  }

  /** Übebereich zeigen, wie in pdfview.js: was davor und danach kommt, liegt unter einem Schleier. */
  setRange(range, force = false) {
    if (!force && String(range) === String(this.range)) return;
    this.range = range || null;
    this._drawRange();
  }

  /** Notenzeilen weglassen und neu setzen. Die Noten selbst bleiben, wie sie sind. @param {string[]} lines */
  setHidden(lines) {
    if (String(lines) === String(this.hidden)) return;
    this.hidden = lines;
    this.render();
  }

  /** Stimmen hervorheben, wie in pdfview.js. */
  setFront(front) {
    if (JSON.stringify(front) === JSON.stringify(this.front)) return;
    this.front = front;
    this._drawVoices();
  }

  _drawVoices() {
    for (const el of this.viewport.querySelectorAll('.voice-layer')) el.remove();
    if (!this.front) return;
    const u = this.effectiveZoom * UNIT;
    this.pages.forEach((p, i) => {
      this.sheets[i].el.insertBefore(veils(p.systems.flatMap((si) => {
        const s = this.systems[si];
        return pale(s.staves, this.front, Math.min(s.top, s.staffTop - 2 * u), s.bottom, u).map(([a, b]) => [0, a, this.width, b - a]);
      })), this.sheets[i].hl);
    });
  }

  /** Schwere Stellen, wie in pdfview.js. */
  setHard(places) {
    if (JSON.stringify(places) === JSON.stringify(this.hard)) return;
    this.hard = places;
    this._drawHard();
  }

  _drawHard() {
    for (const el of this.viewport.querySelectorAll('.hard-mark')) el.remove();
    const u = this.effectiveZoom * UNIT;
    for (const p of this.hard || []) {
      for (let mi = p.from; mi <= p.to; mi++) {
        const m = this.measures[mi], sheet = m && this.sheets[this.pageOfMeasure(mi) - 1];
        if (sheet) sheet.el.insertBefore(hardMark(m.x, Math.max(m.bottom + 1.3 * u, this._reach(m.sys)[1] - 0.55 * u), m.w, u), sheet.hl);
      }
    }
  }

  _drawRange() {
    for (const el of this.viewport.querySelectorAll('.range-layer')) el.remove();
    if (!this.range) return;
    const [a, b] = this.range;
    const pad = 1.5 * UNIT * this.effectiveZoom;
    this.pages.forEach((p, i) => {
      const layer = document.createElement('div');
      layer.className = 'range-layer';
      this.sheets[i].el.insertBefore(layer, this.sheets[i].hl);
      const box = (cls, x, y, w, h, text) => {
        const d = document.createElement('div');
        d.className = cls;
        Object.assign(d.style, { left: `${x}px`, top: `${y}px`, height: `${h}px` });
        if (w != null) d.style.width = `${Math.max(0, w)}px`;
        if (text) { const t = document.createElement('span'); t.textContent = text; d.append(t); }
        layer.append(d);
      };
      p.systems.forEach((si, k) => {
        const sys = this.systems[si];
        const y = k ? (this.systems[p.systems[k - 1]].bottom + sys.top) / 2 : sys.staffTop - pad;
        const h = (k + 1 < p.systems.length ? (sys.bottom + this.systems[p.systems[k + 1]].top) / 2 : p.bottom + PAD_BOTTOM) - y;
        const inside = sys.measures.filter((mi) => mi >= a && mi <= b);
        if (!inside.length) { box('range-veil', 0, y, this.width, h); return; }
        const m0 = this.measures[inside[0]], m1 = this.measures[inside[inside.length - 1]];
        const my = m0.top - pad, mh = m0.bottom - m0.top + 2 * pad;
        if (inside[0] === a) { box('range-veil', 0, y, m0.x, h); box('range-mark from', m0.x - 3, my, null, mh, tr`ab ${this.labelFor(a)}`); }
        if (inside[inside.length - 1] === b) { box('range-veil', m1.x + m1.w, y, this.width - m1.x - m1.w, h); box('range-mark to', m1.x + m1.w, my, null, mh, tr`bis ${this.labelFor(b)}`); }
      });
    });
  }

  /** Takte markieren, deren Länge nicht zur Taktart passt. @param {{mi:number, mark:string}[]} list */
  setOffBars(list) {
    this.offBars = list;
    this._drawOffBars();
  }

  _drawOffBars() {
    for (const el of this.viewport.querySelectorAll('.off-layer')) el.remove();
    for (const { mi, mark } of this.offBars) {
      const m = this.measures[mi], sheet = m && this.sheets[this.pageOfMeasure(mi) - 1];
      if (!sheet) continue;
      let layer = sheet.el.querySelector('.off-layer');
      if (!layer) { layer = document.createElement('div'); layer.className = 'off-layer'; sheet.el.insertBefore(layer, sheet.hl); }
      const d = document.createElement('div'), t = document.createElement('span');
      d.className = 'off-bar';
      Object.assign(d.style, { left: `${m.x}px`, top: `${m.top}px`, width: `${m.w}px`, height: `${m.bottom - m.top}px` });
      t.textContent = mark;
      d.append(t);
      layer.append(d);
    }
  }

  /** Gedruckte Akkordnamen ausblenden, solange die antippbaren (chordband.js) sie ersetzen. Unlesbares und N.C. bleiben stehen. */
  replaceChords(on) {
    for (const sheet of this.sheets) {
      for (const n of sheet.svg.querySelectorAll('.osmd-chord-symbol')) n.classList.toggle('replaced', on && !!readChord(n.textContent)?.root);
      sheet.boxes = null; // wo jetzt Platz ist
    }
  }

  /** Zeilen für die Akkordnamen, wie in pdfview.js. @returns {import('./chordband.js').Line[]} */
  chordLines() {
    return this.pages.flatMap((p, i) => {
      const sheet = this.sheets[i];
      return p.systems.map((si, k) => {
        const s = this.systems[si], ms = s.measures.map((mi) => this.measures[mi]);
        if (!ms.length) return null;
        return {
          el: sheet.el, before: sheet.hl, page: i + 1, sp: UNIT * this.effectiveZoom, top: s.staffTop, bottom: s.staffBottom, gap: s.gap,
          room: [k ? this.systems[p.systems[k - 1]].staffBottom : p.top - PAD_TOP, k + 1 < p.systems.length ? this.systems[p.systems[k + 1]].staffTop : p.bottom + PAD_BOTTOM],
          left: ms[0].beats[0]?.x ?? ms[0].x, right: ms.at(-1).x + ms.at(-1).w,
          bars: ms.map((m) => ({ mi: m.index, x0: m.x, x1: m.x + m.w, at: (beat) => this.beatX(m, beat) })),
          ready: true,
          hit: (x0, y0, x1, y1) => this._boxes(sheet).some((b) => b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0),
        };
      }).filter(Boolean);
    });
  }
  /** Ein Takt zum Setzen von Ziffern an seine Noten, wie in pdfview.js, hier in Pixeln des Satzes. */
  noteSpace(mi) {
    const m = this.measures[mi], s = m && this.systems[m.sys], sheet = m && this.sheets[this.pageOfMeasure(mi) - 1];
    if (!sheet) return null;
    const u = UNIT * this.effectiveZoom, reach = 2 * u, near = this._boxes(sheet).filter((b) => b.x < m.x + m.w + reach && b.x + b.w > m.x - reach && b.y < s.bottom + 60 * u && b.y + b.h > s.top - 60 * u);
    const r2 = (v) => Math.round((v / u) * 100) / 100, printed = this.print && this.print()?.layout?.measures[mi];
    if (this.print && !printed) return null; // ohne Platz im Druck ließe sich nichts verankern
    return {
      page: this.pageOfMeasure(mi), ready: true, sp: u, x0: m.x, x1: m.x + m.w, start: m.x, staves: s.staves,
      x: (beat) => this.beatX(m, beat),
      hit: (x0, y0, x1, y1) => near.some((b) => b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0),
      ...(printed ? { anchor: (x, y) => this._toPrint(m, x, y), point: (a) => this._fromPrint(a) || { x: -1e6, y: 0 } } : {
      anchor: (x, y, beat) => ({ mode: 'xml', measureIndex: mi, beat, dx: r2(x - this.beatX(m, beat)), dy: r2(y - (y > m.bottom ? m.bottom : m.top)), ...(y > m.bottom ? { ref: 'bottom' } : {}) }),
      point: (a) => ({ x: this.beatX(m, a.beat || 0) + (a.dx || 0) * u, y: (a.ref === 'bottom' ? m.bottom : m.top) + (a.dy || 0) * u }),
      }),
    };
  }

  /** Rahmen um alles Gezeichnete einer Seite, einmal je Satz gemessen. */
  _boxes(sheet) {
    const k = this._k;
    sheet.boxes ||= [...sheet.svg.querySelectorAll('path, rect, text')].filter((n) => !n.closest('.replaced')).map((n) => { const b = n.getBBox(); return { x: b.x * k, y: b.y * k, w: b.width * k, h: b.height * k }; }).filter((b) => b.w + b.h > 0);
    return sheet.boxes;
  }

  destroy() {
    this._ro.disconnect();
    clearTimeout(this._rt);
    this.pager.destroy();
    try { this.osmd?.clear(); } catch { /* egal */ }
    this.viewport.remove();
  }
}

/**
 * Wie weit die letzte Zeile gedehnt wird: Ihre Takte werden im Schnitt so breit wie die in den Zeilen darüber, und ihre Noten
 * stehen nie enger als dort. Fehlt dann nur noch wenig bis zum Rand, füllt sie die ganze Zeile (weiter lässt OSMD sie nicht).
 * @param {object[][]} bars  MeasureList von OSMD
 */
function lastLineStretch(bars) {
  const top = bars.map((staves) => staves?.find((m) => m?.isVisible())).filter(Boolean);
  const last = top.at(-1)?.ParentMusicSystem;
  const above = top.filter((m) => m.ParentMusicSystem !== last), line = top.filter((m) => m.ParentMusicSystem === last);
  if (!above.length) return 1.4; // nur eine Zeile: Vorgabe von OSMD
  const sum = (list, f) => list.reduce((n, m) => n + f(m), 0);
  const mean = (list, f) => sum(list, f) / list.length;
  const fixed = (m) => m.beginInstructionsWidth + m.endInstructionsWidth;
  const byWidth = (mean(above, (m) => m.PositionAndShape.Size.width) - mean(line, fixed)) / mean(line, (m) => m.minimumStaffEntriesWidth);
  const stretch = Math.max(1, byWidth, mean(above, (m) => m.staffEntriesScaleFactor));
  const full = sum(above.filter((m) => m.ParentMusicSystem === above[0].ParentMusicSystem), (m) => m.PositionAndShape.Size.width);
  return sum(line, (m) => fixed(m) + m.minimumStaffEntriesWidth * stretch) > 0.9 * full ? Infinity : stretch;
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
