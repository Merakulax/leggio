/**
 * Leggio – Akkordnamen auf dem Blatt: über, zwischen oder unter den Notenzeilen, als Name, Band oder Strich.
 *
 * Beide Ansichten nennen mit chordLines() ihre Zeilen und was dort schon gedruckt ist; hier wird entschieden, wo die
 * Namen stehen: je Zeile alle auf einer Höhe, damit sie sich wie eine Textzeile lesen. Die Zeile rückt so weit von den
 * Notenlinien weg, bis möglichst nichts mehr im Weg ist. Nur ein Name, der dort noch auf Noten läge, weicht allein aus.
 *
 * @typedef {object} Line  eine Zeile auf dem Blatt, alles in px innerhalb von `el`
 * @property {HTMLElement} el @property {HTMLElement} before  Ebene einfügen in el, vor before
 * @property {number[]} pages  Seiten, aus denen die Zeile stammt @property {boolean} ready  hit() weiß schon, was gedruckt ist
 * @property {number} sp  Abstand zweier Notenlinien
 * @property {number} top @property {number} bottom  äußere Notenlinien @property {number[]|null} gap  zwischen den Händen
 * @property {number[]} room  so weit darf ein Name nach oben und unten @property {boolean[]} near  dort beginnt oben, unten eine Nachbarzeile
 * @property {number} left @property {number} right
 * @property {{mi:number, x0:number, x1:number, from?:number, at?:(beat:number)=>number}[]} bars  from = Ende eines Kopfes im Takt
 * @property {(x0:number, y0:number, x1:number, y1:number)=>boolean} hit
 * @property {(x0:number, y0:number, x1:number, y1:number)=>number} [ink]  wie viel davon schwarz ist, 0 bis 1
 */
import { chordName, pitchClass } from '../score/chords.js';
import { sameChord } from '../score/harmony.js';
import { tr } from '../i18n.js';

export const PLACES = ['over', 'between', 'under'];
export const LOOKS = ['name', 'band', 'tick'];

/**
 * Gemeinsame Höhe (Oberkante) für alle Namen einer Zeile.
 * @param {Line} line
 * @param {{x:number, w:number, x1:number}[]} names  von links nach rechts; x1 = Ende des Bands
 * @param {number} h  Höhe eines Namens mit seinem Band
 * @param {string} place
 * @param {number} [band]  Höhe des Bands, ganz unten
 */
export function laneFor(line, names, h, place, band = 0) {
  const { sp, top, bottom, gap, room } = line, step = sp / 3;
  const tries = [];
  if (place === 'between' && gap) {
    const mid = (gap[0] + gap[1] - h) / 2;
    for (let d = 0; tries.length < 40 && d <= (gap[1] - gap[0] - h) / 2 + sp; d += step) { tries.push(mid - d); if (d) tries.push(mid + d); }
  } else if (place === 'over') for (let y = top - sp - h; y >= room[0] + (room[0] ? sp : 0) && tries.length < 40; y -= step) tries.push(y);
  else for (let y = bottom + sp; y + h <= room[1] - (place === 'under' ? sp / 2 : 0) && tries.length < 40; y += step) tries.push(y);
  if (!tries.length) return place === 'over' ? top - sp - h : bottom + sp;
  // Etwas Abstand ist besser als ein Name auf Noten; ein Band darf eher etwas kreuzen als ein Name
  let lane = tries[0], best = Infinity;
  tries.forEach((y, i) => {
    let cost = i * 0.06;
    for (const n of names) {
      if (cost >= best) return;
      if (line.hit(n.x - sp / 4, y, n.x + n.w + sp / 4, y + h)) cost += 1;
      else if (band && line.hit(n.x + n.w, y + h - band, n.x1, y + h)) cost += 0.4;
    }
    if (cost < best) { best = cost; lane = y; }
  });
  return lane;
}

/**
 * Wer auf der gemeinsamen Höhe noch auf Gedrucktem läge, weicht aus: ein Stück nach rechts, sonst nach oben oder unten.
 * Die Bänder bleiben auf ihrer Höhe. Findet sich nichts Freies, dann dorthin, wo am wenigsten steht: lieber auf eine
 * Pedalklammer als auf Noten.
 * @param {Line} line
 * @param {{x:number, w:number, x1:number}[]} names  wie in laneFor, nur die mit Platz
 * @param {number} lane @param {number} h  Höhe eines Namens ohne Band
 * @param {string} place
 * @returns {{x:number, y:number}[]}
 */
export function dodge(line, names, lane, h, place) {
  const { sp, top, bottom, gap, room, near } = line, step = sp / 3, pad = sp / 6;
  // Über und unter den Buchstaben ist im Kasten eines Namens etwas Luft
  const box = (x, y, w) => [x - pad, y + h * 0.1, x + w + pad, y + h * 0.88];
  const free = (x, y, w) => !line.hit(...box(x, y, w));
  // Näher an der Nachbarzeile gehörte der Name scheinbar zu ihr
  let [low, high] = place === 'between' && gap ? gap : place === 'over' ? [room[0], top] : [bottom, room[1]];
  if (place === 'over' && near[0]) low = Math.min(lane - h / 2, (low + high - h) / 2);
  else if ((place === 'under' || !gap) && near[1]) high = Math.max(lane + h * 1.5, (low + high + h) / 2);
  const out = names.map((n) => ({ x: n.x, y: lane }));
  names.forEach((n, i) => {
    if (free(n.x, lane, n.w)) return;
    const before = out[i - 1] ? out[i - 1].x + names[i - 1].w + step : -Infinity, after = names[i + 1]?.x ?? Infinity;
    const clear = (x, y) => (x >= before || Math.abs(y - out[i - 1].y) >= h) && x + n.w + step <= after;
    const tries = [];
    for (let dx = 0; dx <= 2 * sp; dx += step) for (let dy = 0; dy <= 8 * sp; dy += step) for (const y of dy ? [lane - dy, lane + dy] : [lane]) {
      if (y + h * 0.1 >= low && y + h * 0.88 <= high) tries.push({ x: n.x + dx, y, far: dx + dy });
    }
    const open = tries.sort((a, b) => a.far - b.far).filter((t) => t.x === n.x || clear(t.x, t.y));
    let best = open.find((t) => free(t.x, t.y, n.w));
    if (!best && line.ink) {
      const cost = (t) => line.ink(...box(t.x, t.y, n.w)) + (0.01 * t.far) / sp;
      best = open.reduce((a, t) => { const c = cost(t); return a && a.c <= c ? a : { ...t, c }; }, null);
    }
    if (best) out[i] = { x: best.x, y: best.y };
  });
  return out;
}

/** Welche Namen haben Platz? Ragt ein kurzer Akkord mit langem Namen in einen, der selbst Platz hätte, geht der andere vor. */
export function fitting(names, space) {
  let end = -Infinity;
  return names.map((n, i) => {
    const next = names[i + 1], pushes = next && n.x + n.w + space > next.x && next.w <= next.x1 - next.x;
    const ok = end + space <= n.x && !pushes;
    if (ok) end = n.x + n.w;
    return ok;
  });
}

/**
 * Wo im Takt ein Schlag steht, als Anteil: nach den Notenplätzen der MusicXML, sonst gleichmäßig verteilt.
 * @returns {{of:(beat:number)=>number, first:number}}  first = Platz der ersten Note
 */
export function beatPlaces(m) {
  const spots = new Map();
  if (m.widthTenths > 0) for (const n of m.notes) if (!n.grace && n.defaultX !== null) spots.set(n.onset, Math.min(spots.get(n.onset) ?? Infinity, n.defaultX / m.widthTenths));
  const list = [...spots].sort((a, b) => a[0] - b[0]);
  const good = list.length > 1 && list[0][0] < 1e-6 && list.every(([, f], i) => f >= 0 && f < 1 && (!i || f > list[i - 1][1]));
  const points = good ? [...list, [m.lenBeats, 1]] : [[0, 0.035], [m.lenBeats, 1]];
  return {
    first: points[0][1],
    of(beat) {
      const i = Math.max(0, points.findLastIndex(([b]) => b <= beat + 1e-6)), [b0, f0] = points[i], [b1, f1] = points[i + 1] || points[i];
      return f0 + (b1 > b0 ? (beat - b0) / (b1 - b0) : 0) * (f1 - f0);
    },
  };
}

/** Farbwinkel eines Akkords: je Grundton einer; im Quintenzirkel benachbarte Akkorde, die oft aufeinander folgen, liegen weit auseinander. */
export const hueOf = (chord) => (pitchClass(chord.root) * 30 + 260) % 360;
const isMinor = (chord) => /^(m(?!aj)|dim)/.test(chord.text);

const el = (tag, cls) => { const e = document.createElement(tag); e.className = cls; return e; };

/** Name mit hochgestelltem Zusatz als DOM: E♭ + maj7 hoch. */
export function nameNode(chord, german) {
  const box = document.createElement('span'), text = chordName(chord, { german });
  const m = /^([A-H][♯♭𝄪𝄫]?)(m(?!aj))?([^/]*)(.*)$/u.exec(text);
  if (!m) { box.textContent = text; return box; }
  box.append(m[1] + (m[2] || ''));
  if (m[3]) { const s = document.createElement('sup'); s.textContent = m[3]; box.append(s); }
  if (m[4]) box.append(m[4]);
  return box;
}

export class ChordBand {
  constructor() { this.list = []; this.layers = []; this.selected = -1; }

  /**
   * @param {object} view  PdfView oder XmlView
   * @param {object} d { list, measures (extractNotes), place, look, german, tint, labelFor(mi) }
   */
  show(view, d) {
    Object.assign(this, d, { view });
    this.places = new Map();
    // Zeilen aus ausgeschnittenen Takten sind knapp bemessen: Platz schaffen (zeichnet neu und ruft dann wieder hierher)
    if (view.setChordRoom?.(d.place)) return;
    this.draw();
  }

  /** Alles neu, oder nur die Zeilen einer Seite (deren Bild gerade fertig wurde). */
  draw(page = null) {
    const mine = (l) => page === null || l.pages.includes(page);
    for (const l of this.layers.filter(mine)) l.el.remove();
    this.layers = this.layers.filter((l) => !mine(l));
    if (!this.view || !this.list.length) return;
    const lines = this.view.chordLines(), work = [];
    const lineOf = new Map(lines.flatMap((l, i) => l.bars.map((b) => [b.mi, i])));
    lines.forEach((line, i) => { if (mine(line)) work.push(this._names(line, i, lineOf)); });
    // Erst alles einhängen, dann alle Breiten auf einmal lesen
    for (const w of work) w.line.el.insertBefore(w.layer, w.line.before);
    for (const w of work) { w.h = w.items[0]?.btn.offsetHeight || 0; for (const it of w.items) it.w = it.btn.offsetWidth; }
    // Wo es eng ist, schmaler schreiben und noch einmal messen
    const slim = work.flatMap((w) => w.items.filter((it, i) => it.x + it.w + w.line.sp / 3 > (w.items[i + 1]?.x ?? Infinity)));
    for (const it of slim) it.btn.classList.add('slim');
    for (const it of slim) it.w = it.btn.offsetWidth;
    for (const w of work) this._place(w);
    this.mark();
  }
  /** Seiten, auf denen noch geraten wurde, weil ihr Bild fehlte. */
  pageDrawn(page) { if (this.layers.some((l) => l.pages.includes(page) && !l.ready)) this.draw(page); }

  _x(bar, beat, line) {
    if (bar.at) return bar.at(beat);
    const m = this.measures[bar.mi];
    if (!this.places.has(bar.mi)) this.places.set(bar.mi, beatPlaces(m));
    const { of, first } = this.places.get(bar.mi);
    if (bar !== line.bars[0] && bar.from === undefined) return bar.x0 + of(beat) * (bar.x1 - bar.x0);
    // Am Zeilenanfang stehen Schlüssel und Vorzeichen im Takt, mal mitgezählt, mal nicht: ab ihrem Ende rechnen
    const from = Math.max(bar === line.bars[0] ? line.left : bar.x0, bar.from ?? bar.x0) + line.sp * 1.4;
    return from + ((of(beat) - first) / (1 - first)) * (bar.x1 - from);
  }

  _names(line, index, lineOf) {
    const layer = el('div', `chord-layer ${this.look}${this.tint ? ' tint' : ''}`);
    layer.style.fontSize = `${Math.max(11, Math.min(34, line.sp * 2)).toFixed(1)}px`;
    const items = [], first = line.bars[0].mi, last = line.bars.at(-1).mi;
    this.list.forEach((f, i) => {
      if (f.from.measureIndex > last || f.to.measureIndex < first || (f.to.measureIndex === first && f.to.beat < 1e-6 && f.from.measureIndex < first)) return;
      const starts = lineOf.get(f.from.measureIndex) === index;
      if (!starts && this.look === 'name') return; // der Name steht in der Zeile davor
      const bar = line.bars.find((b) => b.mi === f.from.measureIndex), end = line.bars.find((b) => b.mi === f.to.measureIndex);
      const x = starts && bar ? this._x(bar, f.from.beat, line) : line.left;
      const len = end && this.measures[end.mi].lenBeats, x1 = !end ? line.right : f.to.beat >= len - 1e-6 ? end.x1 : f.to.beat < 1e-6 ? end.x0 : this._x(end, f.to.beat, line);
      const btn = el('button', `chord${f.sure ? '' : ' unsure'}${starts ? '' : ' goes-on'}`);
      btn.type = 'button'; btn.tabIndex = starts ? 0 : -1; btn.dataset.chord = i;
      btn.setAttribute('aria-label', tr`${chordName(f.chord, { german: this.german })}, Takt ${this.labelFor(f.from.measureIndex)}`);
      if (this.tint) { btn.style.setProperty('--hue', hueOf(f.chord)); btn.classList.toggle('minor', isMinor(f.chord)); }
      btn.append(nameNode(f.chord, this.german));
      layer.append(btn);
      items.push({ i, btn, x, x1: Math.max(x + 4, x1), starts });
    });
    return { line, layer, items };
  }

  _place({ line, layer, items, h }) {
    const tick = this.look === 'tick', band = this.look === 'band' ? Math.max(3, line.sp * 0.45) : 0;
    const names = items.map((it) => ({ x: it.x, w: tick ? line.sp : it.w, x1: it.x1 })), fits = fitting(names, line.sp / 3);
    const shown = names.filter((_, k) => fits[k]), y = laneFor(line, shown, h + band, this.place, band);
    const spots = dodge(line, shown, y, h, this.place), low = y + h; // low: Oberkante der Bänder
    items.forEach((it, k) => {
      // Kein Platz: nur ein Strich; Zeigen oder Antippen nennt den Namen
      it.btn.classList.toggle('tight', !fits[k]);
      const at = fits[k] ? spots.shift() : { x: it.x, y };
      Object.assign(it.btn.style, { left: `${at.x.toFixed(1)}px`, top: `${at.y.toFixed(1)}px` });
      if (band) {
        const b = el('i', 'chord-band'), gap = line.sp * 0.6;
        // Steht der ausgewichene Name auf der Höhe seines Bands, beginnt das Band erst hinter ihm
        const from = at.y !== y && at.y < low + band && at.y + h > low ? at.x + it.w + line.sp / 3 : it.x, len = it.x1 - gap - from;
        Object.assign(b.style, { left: `${from.toFixed(1)}px`, top: `${low.toFixed(1)}px`, width: `${Math.max(from > it.x ? 0 : 4, len).toFixed(1)}px` });
        b.hidden = from > it.x && len < line.sp;
        if (this.tint) { b.style.setProperty('--hue', it.btn.style.getPropertyValue('--hue')); b.classList.toggle('minor', it.btn.classList.contains('minor')); }
        layer.append(b); it.band = b;
      }
      const s = el('i', 'chord-span');
      Object.assign(s.style, { left: `${(it.x - line.sp * 0.5).toFixed(1)}px`, width: `${(it.x1 - it.x).toFixed(1)}px`, top: `${(line.top - line.sp).toFixed(1)}px`, height: `${(line.bottom - line.top + 2 * line.sp).toFixed(1)}px` });
      layer.prepend(s); it.span = s;
    });
    this.layers.push({ el: layer, pages: line.pages, ready: line.ready, items });
  }

  select(i) { this.selected = i; this.mark(); }
  /** Gewählten Akkord und seine Geschwister zeigen. */
  mark() {
    const on = this.list[this.selected]?.chord;
    for (const l of this.layers) for (const it of l.items) {
      const me = it.i === this.selected, same = !!on && sameChord(on, this.list[it.i].chord);
      it.btn.classList.toggle('on', me); it.band?.classList.toggle('on', me);
      it.btn.setAttribute('aria-pressed', String(me));
      it.span.className = `chord-span${me ? ' on' : same ? ' also' : ''}`;
    }
  }

  /** Kasten des gewählten Namens und seiner Zeile in Bildschirmkoordinaten, für die Griffkarte. */
  anchor() {
    const l = this.layers.find((x) => x.items.some((it) => it.i === this.selected && it.starts)), it = l?.items.find((x) => x.i === this.selected);
    return it ? { name: it.btn.getBoundingClientRect(), notes: it.span.getBoundingClientRect() } : null;
  }

  clear() { this.view?.setChordRoom?.(null); for (const l of this.layers) l.el.remove(); this.layers = []; this.list = []; this.selected = -1; this.view = null; }
}
