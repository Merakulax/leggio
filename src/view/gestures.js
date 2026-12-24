// Finger und Stift auf der Notenfläche.
//
//  • Ein Finger: Wischen und Scrollen macht der Browser selbst (touch-action, siehe Pager).
//    Fingersatz und Notiz: kurz tippen setzt, liegen lassen zeigt eine Lupe, mit der man genau zielt.
//  • Auswählen: nur hier greift man vorhandene Annotationen (annots.grab).
//  • Zwei Finger: Zoom mit Verschieben, als Vorschau per Transform; scharf gezeichnet wird am Ende.
//  • Stift: schreibt immer. Beim Ansehen beginnt mit der ersten Bewegung ein Strich, ein Antippen
//    blättert wie ein Finger. Antippen mit dem Stift kommt in jedem Werkzeug von hier (onTap), nicht als
//    click: Android liefert nach dem unterdrückten touchstart keinen, Windows schon.
//    Sobald ein Stift gesehen wurde, schreiben Finger nicht mehr mit: sie wischen, und die aufliegende
//    Hand hinterlässt keine Spuren.
//
// Der Browser fragt beim Wischen erst nach, ob die Seite die Geste selbst will (touchstart ist hier nicht
// passiv). Das geht nur schnell, solange der Hauptthread frei ist – darum zeichnen Worker die Seiten.

import { Loupe } from './loupe.js';

const PEN_GUARD_MS = 500;   // so lange nach dem Stift gelten Berührungen als Handballen
const PEN_SLOP = 5;         // Stift beim Ansehen: ab so viel Bewegung wird geschrieben (px)
const TAP_SLOP = 12;        // Stift in den übrigen Werkzeugen: bis hierhin ist es ein Antippen (px)
const PINCH_GRACE_MS = 220; // zweiter Finger so kurz nach dem ersten: Zoom, nicht Strich
const HOLD_MS = 180;        // Finger so lange still beim Setzen: Lupe statt Wischen
const HOLD_SLOP = 9;        // … und dabei höchstens so weit bewegt (px)
const SWIPE_MIN = 90;       // Zwei-Finger-Wischen im Schreibmodus (px)

export class Gestures {
  /**
   * @param {HTMLElement} stage
   * @param {object} o
   * @param {() => object|null} o.getView
   * @param {() => string} o.getMode           'none' | 'finger' | 'text' | 'ink' | 'erase' | 'select' | 'position'
   * @param {() => boolean} o.penOnly          Finger schreiben nicht (Stift ist bekannt)
   * @param {() => object} o.getStyle          { tool, color, size }
   * @param {import('../annot/inklayer.js').InkLayer} o.ink
   * @param {import('../annot/annotations.js').AnnotationManager} o.annots
   * @param {() => void} o.onPen               Stift berührt die Noten
   * @param {() => void} o.onInkStart          Strich beginnt beim Ansehen
   * @param {(e: PointerEvent) => void} o.onTap  Stift tippt (außer beim Schreiben und Radieren)
   * @param {(zoom:number) => void} o.onZoom
   * @param {(dir:number) => void} o.onSwipe   zwei Finger wischen im Schreibmodus
   */
  constructor(stage, o) {
    this.stage = stage;
    this.o = o;
    this.stroke = null;  // { id, type, erase, t0, live, x0, y0 }
    this.pinch = null;
    this.place = null;   // Finger setzt etwas: { id, x, y, live, timer }
    this.loupe = new Loupe();
    this._penAt = -Infinity;
    const on = (t, f, opt) => stage.addEventListener(t, f.bind(this), opt);
    on('pointerdown', this._down, { capture: true });
    on('pointermove', this._move);
    on('pointerup', this._up);
    on('pointercancel', this._cancel);
    on('touchstart', this._touchStart, { passive: false });
    on('touchmove', this._touchMove, { passive: false });
    on('touchend', this._touchEnd);
    on('touchcancel', this._touchEnd);
  }

  /** true, solange geschrieben oder gezoomt wird: dann nicht automatisch blättern. */
  get busy() { return !!this.stroke?.live || !!this.pinch || !!this.place?.live || this.o.annots.dragging; }

  get _palmTime() { return performance.now() - this._penAt < PEN_GUARD_MS; }

  // ---- Schreiben ----

  _down(e) {
    const mode = this.o.getMode();
    const pen = e.pointerType === 'pen';
    if (pen) { this._penAt = performance.now(); this.o.onPen(); }
    if (this.stroke || this.pinch) return;
    if (mode === 'select') {
      if (e.button === 0 && !(e.pointerType === 'touch' && this._palmTime) && this.o.annots.grab(e)) { e.stopPropagation(); return; }
    } else if ((mode === 'finger' || mode === 'text') && e.pointerType === 'touch') {
      if (!this._palmTime && !e.target.closest('.editing')) this._startPlace(e);
      return;
    }
    // Seitentaste des Stifts oder umgedrehter Stift = Radierer
    const flip = pen && (e.button === 2 || e.button === 5 || (e.buttons & 34) !== 0);
    if (e.button !== 0 && !flip) return;
    const write = mode === 'ink' || mode === 'erase';
    // Fingersatz, Notiz, Auswählen, „Hier bin ich“: der Stift tippt nur
    const tap = pen && !flip && !write && mode !== 'none';
    if (tap && e.target.closest('.editing')) return;
    if (!write && !pen) return;
    if (!pen && (!write || (e.pointerType === 'touch' && (this.o.penOnly() || this._palmTime)))) return;
    const s = this.stroke = { id: e.pointerId, type: e.pointerType, erase: mode === 'erase' || flip, t0: performance.now(), live: false, tap, x0: e.clientX, y0: e.clientY };
    try { this.stage.setPointerCapture(e.pointerId); } catch { /* Zeiger schon wieder weg */ }
    e.stopPropagation();
    if (write || flip) this._begin(s, e);
  }

  _begin(s, e) {
    if (s.erase) {
      s.live = true;
      this.o.annots.beginErase();
      this._erase(e);
      return;
    }
    const view = this.o.getView();
    const a = view?.anchorFromPoint(s.x0, s.y0);
    const loc = a && view.locateAnchor(a);
    if (!loc) { this.stroke = null; return; } // neben dem Blatt
    s.live = true;
    this.o.ink.begin(this.o.getStyle(), loc.unit);
    this.o.ink.add(s.x0, s.y0, pressure(e));
  }

  _move(e) {
    if (e.pointerType === 'pen') this._penAt = performance.now(); // auch beim Schweben über dem Glas
    const p = this.place;
    if (p && e.pointerId === p.id) {
      if (!p.live && Math.hypot(e.clientX - p.x, e.clientY - p.y) > HOLD_SLOP) { this._endPlace(); return; } // wischt
      if (p.live) { p.x = e.clientX; p.y = e.clientY; this.loupe.move(p.x, p.y); }
      return;
    }
    const s = this.stroke;
    if (!s || e.pointerId !== s.id) return;
    if (!s.live) {
      if (s.tap) return;
      if (Math.hypot(e.clientX - s.x0, e.clientY - s.y0) < PEN_SLOP) return;
      this.o.onInkStart();
      this._begin(s, e);
      if (!this.stroke) return;
    }
    // Zwischenpunkte zwischen zwei Bildern; gibt es nur in sicheren Kontexten (https, localhost)
    const list = e.getCoalescedEvents?.() || [];
    for (const ev of list.length ? list : [e]) if (s.erase) this._erase(ev); else this.o.ink.add(ev.clientX, ev.clientY, pressure(ev));
  }

  _erase(e) {
    const r = e.pointerType === 'touch' ? 14 : 9;
    this.o.ink.showRing(e.clientX, e.clientY, r);
    this.o.annots.eraseAt(e.clientX, e.clientY, r);
  }

  // ---- Setzen mit dem Finger ----

  _startPlace(e) {
    this._endPlace();
    const p = this.place = { id: e.pointerId, x: e.clientX, y: e.clientY, live: false, timer: 0 };
    p.timer = setTimeout(() => {
      p.live = true;
      this.loupe.show(p.x, p.y, this.o.annots.ghost(p.x, p.y));
    }, HOLD_MS);
  }

  _endPlace() {
    if (!this.place) return;
    clearTimeout(this.place.timer);
    this.place = null;
    this.loupe.hide();
  }

  _up(e) {
    const p = this.place;
    if (p && e.pointerId === p.id) {
      this._endPlace();
      if (!p.live) return; // kurzes Tippen: erledigt der click
      this._eatClick = true;
      this.o.onTap(e);
      return;
    }
    const s = this.stroke;
    if (!s || e.pointerId !== s.id) return;
    this.stroke = null;
    if (e.pointerType === 'pen') this._penAt = performance.now();
    if (!s.live) { if (!s.tap || Math.hypot(e.clientX - s.x0, e.clientY - s.y0) < TAP_SLOP) this.o.onTap(e); return; }
    if (s.erase) { this.o.ink.hideRing(); this.o.annots.endErase(); return; }
    const pts = this.o.ink.end();
    if (pts.length) this.o.annots.addInk(pts, this.o.getStyle());
  }

  _cancel(e) {
    if (this.place?.id === e.pointerId) this._endPlace();
    if (this.stroke && e.pointerId === this.stroke.id) this._drop();
  }

  _drop() {
    const s = this.stroke;
    this.stroke = null;
    if (!s?.live) return;
    if (s.erase) { this.o.ink.hideRing(); this.o.annots.cancelErase(); } else this.o.ink.end();
  }

  // ---- Zwei Finger ----

  _touchStart(e) {
    const s = this.stroke;
    if (e.touches.length >= 2) {
      e.preventDefault();
      if (this.pinch || this.o.annots.dragging) return;
      this._endPlace();
      if (s && (s.type === 'pen' || performance.now() - s.t0 > PINCH_GRACE_MS)) return; // Hand liegt auf
      if (this._palmTime || !this.o.getView()) return;
      this._drop();
      const c = center(e.touches);
      this.pinch = { ...c, f: 1, dx: 0, dy: 0, raf: 0 };
      return;
    }
    // Der Browser soll nicht scrollen, während geschrieben oder gezogen wird oder der Handballen aufliegt
    if (s || this.o.annots.dragging || this._palmTime) e.preventDefault();
  }

  _touchMove(e) {
    const p = this.pinch;
    if (!p) { if (this.stroke || this.place?.live || this.o.annots.dragging) e.preventDefault(); return; }
    e.preventDefault();
    if (e.touches.length < 2) return;
    const c = center(e.touches);
    p.f = c.d / p.d; p.dx = c.x - p.x; p.dy = c.y - p.y;
    if (!p.raf) p.raf = requestAnimationFrame(() => { p.raf = 0; if (this.pinch === p) this.o.getView()?.previewZoom(p.f, p.x, p.y, p.dx, p.dy); });
  }

  _touchEnd(e) {
    if (this._eatClick) { this._eatClick = false; e.preventDefault(); } // schon über onTap gesetzt
    const p = this.pinch;
    if (!p) return;
    if (e.touches.length >= 2) return;
    this.pinch = null;
    cancelAnimationFrame(p.raf);
    const view = this.o.getView();
    if (!view) return;
    // kaum gespreizt, aber deutlich zur Seite: blättern (im Schreibmodus der Ersatz fürs Wischen)
    const swipe = Math.abs(p.f - 1) < 0.12 && Math.abs(p.dx) > SWIPE_MIN && Math.abs(p.dx) > 2 * Math.abs(p.dy);
    if (swipe) { view.commitZoom(1, p.x, p.y); this.o.onSwipe(p.dx < 0 ? 1 : -1); return; }
    this.o.onZoom(view.commitZoom(Math.abs(p.f - 1) < 0.03 ? 1 : p.f, p.x, p.y, p.dx, p.dy));
  }
}

const pressure = (e) => (e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5);

function center(t) {
  const [a, b] = t;
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, d: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) };
}
