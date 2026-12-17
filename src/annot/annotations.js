// Fingersatz- und Textannotationen.
//
// Die Ansicht (PdfView/XmlView) liefert zwei Funktionen:
//   view.anchorFromPoint(clientX, clientY) → anchor | null
//   view.locateAnchor(anchor)              → { layer: HTMLElement, x, y, scale } | null  (Pixel im Layer)
//   view.annotationLayers()                → HTMLElement[]  (alle aktuell sichtbaren Layer)
// und ruft nach jedem Neuzeichnen manager.render() auf (bzw. die App tut es).

const KIND_TITLE = {
  finger: 'Fingersatz', text: 'Notiz', dynamic: 'Dynamik', pedal: 'Pedal', breath: 'Atemzeichen',
  circle: 'Markierung', accidental: 'Vorzeichen-Erinnerung', hand: 'Hand', count: 'Zählhilfe',
};

let idCounter = 0;
const newId = () => `a${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export class AnnotationManager {
  /**
   * @param {object} opts
   * @param {() => object} opts.getView
   * @param {(doc) => void} opts.onChange   Speichern (Autosave)
   */
  constructor({ getView, onChange }) {
    this.getView = getView;
    this.onChange = onChange || (() => {});
    this.doc = null;
    this.mode = 'none';            // 'none' | 'finger' | 'text'
    this.digit = '1';
    this.stamp = { kind: 'text', value: '' }; // was ein Klick im Notiz-Modus setzt
    this.selectedId = null;
    this.elements = new Map();     // id → element
    this._drag = null;
    this._onKey = this._onKey.bind(this);
    window.addEventListener('keydown', this._onKey);
  }

  setDoc(doc) {
    this.doc = doc;
    this.selectedId = null;
    this.render();
  }

  get items() { return this.doc ? this.doc.items : []; }

  setMode(mode) {
    this.mode = mode;
    document.body.dataset.annotMode = mode;
    if (mode === 'none') this.select(null);
  }

  setDigit(d) {
    this.digit = String(d);
    const it = this._selected();
    if (it && it.kind === 'finger') { it.value = this.digit; this._changed(); this.render(); }
  }

  /** Klick auf die Noten im Annotationsmodus. Gibt true zurück, wenn verarbeitet. */
  handleScoreClick(ev) {
    if (this.mode === 'none' || !this.doc) return false;
    if (ev.target.closest('.annot')) return true;
    const view = this.getView();
    const anchor = view?.anchorFromPoint(ev.clientX, ev.clientY);
    if (!anchor) return true;
    this.select(null);
    const item = this.mode === 'finger'
      ? { id: newId(), kind: 'finger', value: this.digit, anchor }
      : { id: newId(), kind: this.stamp.kind || 'text', value: this.stamp.value || '', anchor };
    this.doc.items.push(item);
    this._changed();
    this.render();
    if (item.kind === 'text' && !item.value) { this.select(item.id); this.edit(item.id, true); }
    else if (item.kind === 'count') { this.select(item.id); this.edit(item.id, false); }
    else this._flash(item.id);
    return true;
  }

  add(item) { this.doc.items.push({ id: newId(), ...item }); this._changed(); this.render(); }

  remove(id) {
    if (!this.doc) return;
    const i = this.doc.items.findIndex((x) => x.id === id);
    if (i >= 0) { this.doc.items.splice(i, 1); this._changed(); }
    if (this.selectedId === id) this.selectedId = null;
    this.render();
  }

  select(id) {
    this.selectedId = id;
    for (const [eid, el] of this.elements) el.classList.toggle('selected', eid === id);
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
    if (item.kind === 'circle') return; // nichts zu schreiben
    el.contentEditable = 'plaintext-only';
    if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
    el.classList.add('editing');
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const finish = (commit) => {
      el.removeEventListener('blur', onBlur);
      el.removeEventListener('keydown', onKey);
      el.contentEditable = 'false';
      el.classList.remove('editing');
      const text = el.textContent.trim();
      if (commit && text) { item.value = text; this._changed(); }
      if (!item.value && item.kind !== 'circle') this.remove(id); else { this.select(null); this.render(); }
    };
    const onBlur = () => finish(true);
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); if (!isNew) el.textContent = item.value; finish(!isNew ? false : true); }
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
        if (!el.classList.contains('editing')) el.textContent = item.value || '';
        el.dataset.kind = item.kind;
        el.style.left = `${loc.x}px`;
        el.style.top = `${loc.y}px`;
        el.style.setProperty('--annot-scale', String(loc.scale || 1));
        el.classList.toggle('selected', item.id === this.selectedId);
        seen.add(item.id);
      }
    }
    for (const [id, el] of this.elements) {
      if (!seen.has(id)) { el.remove(); if (!this.items.some((x) => x.id === id)) this.elements.delete(id); }
    }
  }

  clearAll() {
    if (!this.doc) return;
    this.doc.items = [];
    this._changed();
    this.render();
  }

  _createEl(item) {
    const el = document.createElement('div');
    el.className = `annot annot-${item.kind}`;
    el.dataset.id = item.id;
    el.title = (KIND_TITLE[item.kind] || 'Notiz') + ' – ziehen zum Verschieben, Doppelklick zum Bearbeiten, Rechtsklick/Entf zum Löschen';
    el.addEventListener('pointerdown', (e) => this._pointerDown(e, item.id));
    el.addEventListener('dblclick', (e) => { e.stopPropagation(); this.edit(item.id); });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); this.remove(item.id); });
    el.addEventListener('click', (e) => e.stopPropagation());
    return el;
  }

  _pointerDown(e, id) {
    if (e.button !== 0) return;
    const el = this.elements.get(id);
    if (!el || el.classList.contains('editing') && el.isContentEditable) return;
    e.stopPropagation();
    e.preventDefault();
    this.select(id);
    const rect = el.getBoundingClientRect();
    const startLeft = parseFloat(el.style.left), startTop = parseFloat(el.style.top);
    this._drag = { id, el, x0: e.clientX, y0: e.clientY, startLeft, startTop, moved: false,
      cx: rect.left + rect.width / 2 - e.clientX, cy: rect.top + rect.height / 2 - e.clientY };
    el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const d = this._drag; if (!d) return;
      const dx = ev.clientX - d.x0, dy = ev.clientY - d.y0;
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      d.moved = true;
      d.el.classList.add('dragging');
      d.el.style.left = `${d.startLeft + dx}px`;
      d.el.style.top = `${d.startTop + dy}px`;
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
      if (anchor && item) { item.anchor = anchor; this._changed(); }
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
    if (e.target.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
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
      if (sel && sel.kind === 'finger') { sel.value = e.key; this._changed(); this.render(); }
      this.digit = e.key;
      this.onDigit?.(e.key);
    }
  }

  _changed() { this.onChange(this.doc); }
}
