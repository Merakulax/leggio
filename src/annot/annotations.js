// Fingersätze, Notizen und Stift-Striche.
//
// Die Ansicht (PdfView/XmlView) liefert zwei Funktionen:
//   view.anchorFromPoint(clientX, clientY) → anchor | null
//   view.locateAnchor(anchor)              → { layer: HTMLElement, x, y, scale, unit } | null  (Pixel im Layer)
// und ruft nach jedem Neuzeichnen manager.render() auf (bzw. die App tut es). Alle Seiten haben ihre
// eigenen Layer, beim Wischen muss deshalb nichts neu berechnet werden.
//
// Jede Änderung läuft über _add/_change/_drop: dort entstehen Rückgängig-Verlauf und onChange.

import { History } from './history.js';
import { onLang, tr, marked } from '../i18n.js';
import { encodePoints, inkDistance, inkHit, inkPath } from './ink.js';

const KIND_TITLE = marked({
  finger: 'Fingersatz', text: 'Notiz', dynamic: 'Dynamik', pedal: 'Pedal', breath: 'Atemzeichen',
  circle: 'Markierung', accidental: 'Vorzeichen-Erinnerung', hand: 'Hand', count: 'Zählhilfe', ink: 'Strich',
});
const titleOf = (item) => tr`${tr(KIND_TITLE[item.kind] || 'Notiz')}: ziehen zum Verschieben, Doppelklick zum Bearbeiten, Rechtsklick oder Entf zum Löschen`;

let idCounter = 0;
// Zufallsanteil: zwei Geräte dürfen im selben Moment Einträge anlegen, ohne dass sich die ids treffen
const newId = () => `a${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const SVG = 'http://www.w3.org/2000/svg';
const TOUCH_LIFT = 38; // beim Ziehen mit dem Finger so weit darüber anzeigen, damit man etwas sieht (px)
const GRAB = { mouse: 8, pen: 12, touch: 26 }; // „Auswählen“: so nah an der Annotation genügt (px)
const SIZE_MIN = 0.6, SIZE_MAX = 2.5;

export class AnnotationManager {
  /**
   * @param {object} opts
   * @param {() => object} opts.getView
   * @param {(doc) => void} opts.onChange   Speichern (Autosave)
   * @param {() => void} [opts.onHistory]   Rückgängig/Wiederholen hat sich geändert (Knöpfe)
   * @param {(size:number) => void} [opts.onSize]  A− / A+ gedrückt (für die nächste Sitzung merken)
   */
  constructor({ getView, onChange, onHistory, onSize }) {
    this.getView = getView;
    this.onChange = onChange || (() => {});
    this.onHistory = onHistory || (() => {});
    this.onSize = onSize || (() => {});
    this.history = new History();
    this.doc = null;
    this.blocked = () => false;    // liegt etwas über den Noten? Dann gehört die Tastatur ihm
    this.mode = 'none';            // 'none' | 'finger' | 'text' | 'ink' | 'erase' | 'select'
    this.digit = '1';
    this.size = 1;                 // Größe neuer Fingersätze und Notizen (A− / A+)
    this.stamp = { kind: 'text', value: '' }; // was ein Klick im Notiz-Modus setzt
    this.selectedId = null;
    this.elements = new Map();     // id → element
    this._drag = null;
    this._editEnd = -Infinity;     // wann zuletzt ein Textfeld geschlossen wurde
    this._buildBar();
    onLang(() => this._relabel());
    this._onKey = this._onKey.bind(this);
    window.addEventListener('keydown', this._onKey);
  }

  setDoc(doc) {
    this.doc = doc;
    this.selectedId = null;
    this.history.clear();
    for (const el of this.elements.values()) el.remove();
    this.elements.clear();
    this.onHistory();
    this.render();
  }

  get items() { return this.doc ? this.doc.items : []; }

  setMode(mode) {
    if (mode !== this.mode) this.select(null);
    this.mode = mode;
  }

  setDigit(d) {
    this.digit = String(d);
    const it = this._selected();
    if (it && it.kind === 'finger') { this._change(it, { value: this.digit }); this.render(); }
  }

  /** Klick auf die Noten im Annotationsmodus. Gibt true zurück, wenn verarbeitet. */
  handleScoreClick(ev) {
    if ((this.mode !== 'finger' && this.mode !== 'text') || !this.doc) return false;
    // Die Maus trifft genau und darf Vorhandenes direkt anfassen. Finger und Stift setzen immer neu,
    // zum Ändern gibt es „Auswählen“.
    const mouse = (ev.pointerType || 'mouse') === 'mouse';
    if (ev.target.closest(mouse ? '.annot' : '.annot.editing')) return true;
    // Ein offenes Textfeld nur schließen (beim Stift tut der Browser das nicht von selbst)
    const open = document.activeElement?.closest('.annot.editing');
    if (open) { open.blur(); return true; }
    // Dieser Klick hat gerade ein Textfeld geschlossen: nicht gleich die nächste Notiz setzen
    if (performance.now() - this._editEnd < 400) return true;
    const view = this.getView();
    const anchor = view?.anchorFromPoint(ev.clientX, ev.clientY);
    if (!anchor) { view?.noPlace?.(); return true; }
    this.select(null);
    const under = this.mode === 'finger' && this._digitAt(ev.clientX, ev.clientY);
    if (under) { // Ziffer genau auf Ziffer: ersetzen, übereinander wären beide unlesbar
      if (under.value !== this.digit) { this._change(under, { value: this.digit }); this.render(); }
      this._flash(under.id);
      return true;
    }
    const size = this.size !== 1 ? { size: this.size } : {}; // zuletzt gewählte Größe gilt weiter
    const item = this.mode === 'finger'
      ? { id: newId(), kind: 'finger', value: this.digit, anchor, ...size }
      : { id: newId(), kind: this.stamp.kind || 'text', value: this.stamp.value || '', anchor, ...size };
    // Notiz anlegen und Text eintippen ist ein Schritt; endet beim Schließen des Textfelds
    if (item.kind === 'text' && !item.value) this.history.begin();
    this._add(item);
    this.render();
    if (item.kind === 'text' && !item.value) { this.select(item.id); this.edit(item.id, true); }
    else if (item.kind === 'count') { this.select(item.id); this.edit(item.id, false); }
    else this._flash(item.id);
    return true;
  }

  _digitAt(x, y) {
    return this.items.find((it) => {
      if (it.kind !== 'finger') return false;
      const r = this.elements.get(it.id)?.getBoundingClientRect();
      return r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });
  }

  /** Vorschau für die Lupe: was ein Tippen an dieser Stelle setzen würde; null bei leerem Text. */
  ghost(x, y) {
    const view = this.getView();
    const anchor = view?.anchorFromPoint(x, y), loc = anchor && view.locateAnchor(anchor);
    const [kind, value] = this.mode === 'finger' ? ['finger', this.digit] : [this.stamp.kind || 'text', this.stamp.value || ''];
    if (!loc || (!value && kind !== 'circle')) return null;
    const el = document.createElement('div');
    el.className = `annot annot-${kind}`;
    el.textContent = value;
    el.style.setProperty('--annot-scale', String((loc.scale || 1) * this.size));
    return el;
  }

  add(item) { this._add({ id: newId(), ...item }); this.render(); }

  /** Mehreres auf einmal eintragen, ein Schritt im Verlauf. Ein einzelner Eintrag bleibt ausgewählt: Die nächste Ziffer ändert ihn. */
  take(items) {
    if (!this.doc || !items.length) return;
    const fresh = items.map((it) => ({ id: newId(), ...it }));
    this.history.begin();
    for (const it of fresh) this._add(it);
    this.history.end();
    this.onHistory();
    this.render();
    this.select(fresh.length === 1 ? fresh[0].id : null, true);
    for (const it of fresh) this._flash(it.id);
  }

  remove(id) {
    const it = this.items.find((x) => x.id === id);
    if (it) this._drop(it);
    if (this.selectedId === id) this.selectedId = null;
    this.render();
  }

  // ---- Änderungen (einziger Weg, doc.items zu ändern) ----

  _add(item) { this.doc.items.push(item); this.history.record(null, item); this._changed(); }

  _change(item, patch) {
    const before = { ...item };
    Object.assign(item, patch);
    this.history.record(before, item);
    this._changed();
  }

  /** Genauere Stellen im Druck für Eintragungen, die für das Auge bleiben, wo sie sind: kein Schritt im Verlauf. */
  reanchor(moves) {
    if (!moves.length) return;
    for (const [item, anchor] of moves) item.anchor = anchor;
    this._changed();
  }

  _drop(item) {
    const i = this.doc.items.indexOf(item);
    if (i < 0) return;
    this.doc.items.splice(i, 1);
    this.history.record(item, null);
    this._changed();
  }

  undo() { this._step('undo'); }
  redo() { this._step('redo'); }
  _step(what) {
    if (!this.doc || !this.history[what](this.doc.items)) return;
    this.select(null);
    this._changed();
    this.render();
  }

  // ---- Stift ----

  /**
   * Fertigen Strich übernehmen.
   * @param {Array<{x:number,y:number,p:number}>} pts  Punkte in Client-Koordinaten
   * @param {{tool:string,color:string,size:number}} style
   */
  addInk(pts, style) {
    const view = this.getView();
    if (!this.doc || !view) return false;
    let anchor = null;
    for (const q of pts) if ((anchor = view.anchorFromPoint(q.x, q.y))) break;
    const loc = anchor && view.locateAnchor(anchor);
    if (!loc) return false;
    const r = loc.layer.getBoundingClientRect();
    this._add({ id: newId(), kind: 'ink', value: '', anchor, tool: style.tool, color: style.color, size: style.size,
      points: encodePoints(pts, r.left + loc.x, r.top + loc.y, loc.unit) });
    this.render();
    return true;
  }

  beginErase() { this.history.begin(); }
  endErase() { this.history.end(); this.onHistory(); }
  /** Die Berührung war doch kein Radieren (zweiter Finger kam dazu): Entferntes zurückholen. */
  cancelErase() {
    const hit = this.history.group?.length > 0;
    this.endErase();
    if (hit) { this.undo(); this.history.undone.pop(); this.onHistory(); }
  }

  /** Alles entfernen, was der Radierer (Kreis, Client-Pixel) berührt. */
  eraseAt(x, y, radius) {
    const view = this.getView();
    if (!this.doc || !view) return;
    const rects = new Map();
    let any = false;
    for (const it of [...this.doc.items]) {
      const el = this.elements.get(it.id);
      if (!el?.isConnected) continue;
      let hit;
      if (it.kind === 'ink') {
        const loc = view.locateAnchor(it.anchor);
        if (!loc) continue;
        if (!rects.has(loc.layer)) rects.set(loc.layer, loc.layer.getBoundingClientRect());
        const r = rects.get(loc.layer);
        if (x < r.left - radius || x > r.right + radius) continue; // andere Seite
        hit = inkHit(it, (x - r.left - loc.x) / loc.unit, (y - r.top - loc.y) / loc.unit, radius / loc.unit);
      } else {
        const r = el.getBoundingClientRect();
        hit = x > r.left - radius && x < r.right + radius && y > r.top - radius && y < r.bottom + radius;
      }
      if (hit) { this._drop(it); any = true; }
    }
    if (any) this.render();
  }

  // ---- Auswahl ----

  get dragging() { return !!this._drag; }

  /** Werkzeug „Auswählen“: die nächstgelegene Annotation anfassen. false, wenn dort keine ist. */
  grab(e) {
    if (e.target.closest('.annot.editing')) return false;
    const it = this._nearest(e.clientX, e.clientY, GRAB[e.pointerType] || GRAB.mouse);
    if (it) this._pointerDown(e, it.id);
    return !!it;
  }

  _nearest(x, y, reach) {
    const view = this.getView();
    let best = null, bestD = reach;
    for (const it of view ? this.items : []) {
      const el = this.elements.get(it.id);
      if (!el?.isConnected) continue;
      let d;
      if (it.kind === 'ink') {
        const loc = view.locateAnchor(it.anchor);
        if (!loc) continue;
        const r = loc.layer.getBoundingClientRect();
        d = inkDistance(it, (x - r.left - loc.x) / loc.unit, (y - r.top - loc.y) / loc.unit) * loc.unit;
      } else {
        const r = el.getBoundingClientRect();
        d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      }
      // Ziffern und Text zuerst: ein Marker darunter soll sie nicht verdecken
      if (it.kind === 'ink') d += 3;
      if (d < bestD) { bestD = d; best = it; }
    }
    return best;
  }

  /** @param {boolean} [quiet]  ohne die Leiste darüber, sie läge auf den nächsten Vorschlägen */
  select(id, quiet = false) {
    this.selectedId = id;
    this._quiet = quiet;
    for (const [eid, el] of this.elements) el.classList.toggle('selected', eid === id);
    this._placeBar();
  }

  /** Kleine Leiste über der ausgewählten Annotation: löschen, bearbeiten, Größe. */
  _buildBar() {
    const bar = document.createElement('div');
    bar.className = 'annot-bar';
    bar.hidden = true;
    const btn = (text, title, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = text; b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); if (this._selected()) fn(this._selected()); });
      bar.appendChild(b);
      return b;
    };
    this._barSize = [btn('A−', tr('kleiner'), (it) => this._resize(it, 1 / 1.2)), btn('A+', tr('größer'), (it) => this._resize(it, 1.2))];
    this._barEdit = btn(tr('Bearbeiten'), tr('Text ändern'), (it) => this.edit(it.id));
    btn(tr('Löschen'), tr('Annotation löschen (Entf)'), (it) => this.remove(it.id)).classList.add('danger');
    document.body.appendChild(bar);
    this.bar = bar;
  }

  _relabel() {
    this.bar.remove();
    this._buildBar();
    for (const it of this.items) { const el = this.elements.get(it.id); if (el?.title) el.title = titleOf(it); }
    this._placeBar();
  }

  _resize(item, f) {
    const size = Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, (item.size || 1) * f)) * 100) / 100;
    this._change(item, { size });
    this.size = size;
    this.onSize(size);
    this.render();
  }

  _placeBar() {
    const it = this._selected();
    const el = it && this.elements.get(it.id);
    const r = el?.isConnected && !this._quiet && !this._drag?.moved && !el.classList.contains('editing') ? (el.querySelector('path') || el).getBoundingClientRect() : null;
    if (!r || r.right < 0 || r.left > innerWidth || r.bottom < 0 || r.top > innerHeight) { this.bar.hidden = true; return; }
    this.bar.hidden = false;
    this._barEdit.hidden = !['text', 'count', 'dynamic', 'hand', 'pedal'].includes(it.kind);
    for (const b of this._barSize) b.hidden = it.kind === 'ink';
    const w = this.bar.offsetWidth, h = this.bar.offsetHeight;
    const above = r.top - h - 12;
    this.bar.style.left = `${Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2))}px`;
    this.bar.style.top = `${above > 6 ? above : Math.min(innerHeight - h - 6, r.bottom + 12)}px`;
  }

  edit(id, isNew = false) {
    const item = this.items.find((x) => x.id === id);
    const el = this.elements.get(id);
    if (!item || !el) return;
    if (item.kind === 'finger') {
      // Bearbeiten = nächste Ziffer, oder Eingabe per Taste 1-5 (siehe _onKey)
      el.classList.add('editing');
      this.select(id);
      this._fingerEdit = id;
      return;
    }
    if (item.kind === 'circle' || item.kind === 'ink') return; // nichts zu schreiben
    el.contentEditable = 'plaintext-only';
    if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
    el.classList.add('editing');
    this._placeBar(); // ausblenden
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const finish = (commit) => {
      el.removeEventListener('blur', onBlur);
      el.removeEventListener('keydown', onKey);
      el.contentEditable = 'false';
      el.classList.remove('editing');
      this._editEnd = performance.now();
      const text = el.textContent.trim();
      const it = this.items.find((x) => x.id === id); // inzwischen evtl. ersetzt oder gelöscht
      if (!it) { this.history.end(); this.onHistory(); this.render(); return; }
      if (commit && text && text !== it.value) this._change(it, { value: text });
      if (!it.value) this.remove(id); else { this.select(null); this.render(); }
      if (isNew) { this.history.end(); this.onHistory(); }
    };
    const onBlur = () => finish(true);
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); } // neue Notiz: verwerfen, sonst alter Text
    };
    el.addEventListener('blur', onBlur);
    el.addEventListener('keydown', onKey);
  }

  /** Alle Annotationen neu positionieren (nach Seitenwechsel/Zoom). Billig: nur DOM-Elemente verschieben. */
  render() {
    const view = this.getView();
    const seen = new Set();
    if (view && this.doc) {
      for (const item of this.doc.items) {
        const loc = view.locateAnchor(item.anchor);
        if (!loc) continue;
        let el = this.elements.get(item.id);
        if (!el) { el = this._createEl(item); this.elements.set(item.id, el); }
        if (el.parentNode !== loc.layer) loc.layer.appendChild(el);
        el.dataset.kind = item.kind;
        if (item.kind === 'ink') this._drawInk(el, item, loc.unit);
        else if (!el.classList.contains('editing') && el.textContent !== (item.value || '')) el.textContent = item.value || '';
        // nicht verschieben, was gerade gezogen wird
        if (this._drag?.id !== item.id) { el.style.left = `${loc.x}px`; el.style.top = `${loc.y}px`; }
        el.style.setProperty('--annot-scale', String((loc.scale || 1) * (item.kind === 'ink' ? 1 : Number(item.size) || 1)));
        el.classList.toggle('selected', item.id === this.selectedId);
        seen.add(item.id);
      }
    }
    for (const [id, el] of this.elements) {
      if (!seen.has(id)) { el.remove(); this.elements.delete(id); }
    }
    this._placeBar();
  }

  /** Strich als SVG. Der Pfad steht in Einheiten und wird nur skaliert: beim Zoomen nichts neu rechnen. */
  _drawInk(el, item, unit) {
    if (el._points !== item.points) {
      el._points = item.points;
      const svg = document.createElementNS(SVG, 'svg');
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', inkPath(item));
      if (item.tool === 'marker') path.setAttribute('stroke-width', String(Number(item.size) || 22));
      svg.appendChild(path);
      el.replaceChildren(svg);
      el.dataset.tool = item.tool === 'marker' ? 'marker' : 'pen';
      el.dataset.color = String(item.color || 'red');
    }
    el.style.transform = `scale(${unit})`;
  }

  clearAll() {
    if (!this.doc) return;
    this.history.begin();
    for (const it of [...this.doc.items]) this._drop(it);
    this.history.end();
    this.onHistory();
    this.render();
  }

  _createEl(item) {
    const el = document.createElement('div');
    el.className = `annot annot-${item.kind}`;
    el.dataset.id = item.id;
    if (item.kind === 'ink') return el; // Striche fasst man nur mit „Auswählen“ an (grab)
    el.title = titleOf(item);
    el.addEventListener('pointerdown', (e) => this._pointerDown(e, item.id));
    el.addEventListener('dblclick', (e) => { if (this._inert(e)) return; e.stopPropagation(); this.edit(item.id); });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      // Langer Druck mit dem Finger meldet sich auch als „contextmenu“ – da darf nichts verschwinden
      if (this._lastPointer === 'mouse') this.remove(item.id);
    });
    el.addEventListener('click', (e) => { if (!this._inert(e)) e.stopPropagation(); });
    return el;
  }

  /** Außer bei „Auswählen“ sind Annotationen für Finger und Stift Luft: man will wischen oder Neues setzen. */
  _inert(e) { return this.mode !== 'select' && (e.pointerType || this._lastPointer) !== 'mouse'; }

  _pointerDown(e, id) {
    this._lastPointer = e.pointerType;
    if (e.button !== 0 || this._inert(e)) return;
    const el = this.elements.get(id);
    if (!el || el.classList.contains('editing') && el.isContentEditable) return;
    e.stopPropagation();
    e.preventDefault();
    this.select(id);
    const startLeft = parseFloat(el.style.left), startTop = parseFloat(el.style.top);
    this._drag = { id, el, lift: e.pointerType === 'touch' ? TOUCH_LIFT : 0, slop: e.pointerType === 'mouse' ? 3 : 8, x0: e.clientX, y0: e.clientY, startLeft, startTop, moved: false };
    el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const d = this._drag; if (!d) return;
      const dx = ev.clientX - d.x0, dy = ev.clientY - d.y0;
      if (!d.moved && Math.hypot(dx, dy) < d.slop) return;
      if (!d.moved) { d.moved = true; this._placeBar(); }
      d.el.classList.add('dragging');
      d.el.style.left = `${d.startLeft + dx}px`;
      d.el.style.top = `${d.startTop + dy - d.lift}px`;
    };
    const up = (ev) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      const d = this._drag; this._drag = null;
      if (!d) return;
      d.el.classList.remove('dragging');
      if (!d.moved) return;
      // Ankerpunkt = Position des Element-Ankers (left/top) in Client-Koordinaten
      const layerRect = d.el.parentNode.getBoundingClientRect();
      const ax = layerRect.left + parseFloat(d.el.style.left);
      const ay = layerRect.top + parseFloat(d.el.style.top);
      const anchor = this.getView()?.anchorFromPoint(ax, ay);
      const item = this.items.find((x) => x.id === d.id);
      if (anchor && item && ev.type !== 'pointercancel') this._change(item, { anchor });
      this.render();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  _flash(id) {
    const el = this.elements.get(id);
    if (!el) return;
    el.classList.add('placed');
    setTimeout(() => el.classList.remove('placed'), 500);
  }

  _selected() { return this.items.find((x) => x.id === this.selectedId) || null; }

  _onKey(e) {
    if (this.blocked()) return;
    if (e.target.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) this.redo(); else this.undo();
      return;
    }
    const sel = this._selected();
    if (sel && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault(); e.stopImmediatePropagation();
      this.remove(sel.id);
    } else if (sel && e.key === 'Escape') {
      this.select(null);
      this._fingerEdit = null;
      for (const el of this.elements.values()) el.classList.remove('editing');
    } else if (/^[1-5]$/.test(e.key) && (this.mode === 'finger' || (sel && sel.kind === 'finger'))) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (sel && sel.kind === 'finger') { this._change(sel, { value: e.key }); this.render(); }
      this.digit = e.key;
      this.onDigit?.(e.key);
    }
  }

  _changed() { this.onChange(this.doc); if (!this.history.group) this.onHistory(); }
}
