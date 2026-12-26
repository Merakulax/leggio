/**
 * Leggio – vorgeschlagene Fingersätze auf dem Blatt: wo die Ziffern hinpassen, welche Ziffern schon dastehen, zeichnen.
 *
 * Wie im Druck steht die rechte Hand über den Noten, die linke darunter, bei Akkorden übereinander. Eine Ziffer rückt so
 * weit von ihrer Note weg, bis sie nichts Gedrucktes und keine andere Ziffer mehr berührt.
 * Beide Ansichten beschreiben mit noteSpace(mi) einen Takt; gerechnet wird in dessen Einheiten, gezeichnet über locateAnchor.
 */
import { pitchToY } from '../omr/staffdetect.js';
import { beatPlaces } from './chordband.js';

const TALL = 1.4, WIDE = 1.2; // Platz für eine Ziffer in Linienabständen, wie .annot-finger
const LIFT = 0.18;             // so weit über der Mitte ihrer Zeile sitzen die Ziffern der Schrift
const FAR = 6;                 // weiter weg gehört eine Ziffer erkennbar zu keiner Note mehr

/**
 * Lage eines Anschlags im Takt.
 * @param {object} space  noteSpace(mi)  @param {object} m  Takt aus extractNotes  @param {object[]} notes  gedruckte Noten des Anschlags
 * @returns {{x:number, top:number, bottom:number, from:number, to:number}|null}  Mitte der Köpfe, höchster und tiefster Kopf, ihre Notenzeile
 */
export function strokeSpot(space, m, notes) {
  const ys = [], edges = [];
  for (const n of notes) {
    const st = space.staves[n.staff];
    if (st) { ys.push(pitchToY(st, n.step, n.octave, n.clef || m.clefs[n.staff])); edges.push(st.top, st.bottom); }
  }
  if (!ys.length) return null;
  const beat = notes[0].onset;
  let x;
  if (space.x) x = space.x(beat, m.lenBeats);
  else {
    const { of, first } = beatPlaces(m), from = space.start + space.sp * 1.4;
    x = from + ((of(beat) - first) / (1 - first)) * (space.x1 - from);
  }
  return { x, top: Math.min(...ys), bottom: Math.max(...ys), from: Math.min(...edges), to: Math.max(...edges) };
}

/**
 * Ziffern an einen Anschlag setzen, die erste am nächsten an den Noten.
 * @param {object} space @param {{x:number, top:number, bottom:number}} spot @param {boolean} below  linke Hand
 * @param {number} count @param {Array<{x:number, y:number}>} taken  Mitten schon gesetzter Ziffern; die neuen kommen dazu
 * @returns {Array<{x:number, y:number}>}
 */
export function placeDigits(space, spot, below, count, taken) {
  const { sp } = space, dir = below ? 1 : -1, out = [];
  const start = (below ? spot.bottom : spot.top) + (dir * (0.7 + TALL / 2) + LIFT) * sp;
  const free = (y) => !space.hit(spot.x - (WIDE / 2) * sp, y - (TALL / 2 + LIFT) * sp, spot.x + (WIDE / 2) * sp, y + (TALL / 2 - LIFT) * sp)
    && !taken.some((t) => Math.abs(t.x - spot.x) < WIDE * sp && Math.abs(t.y - y) < TALL * sp);
  for (let y = start; out.length < count; y += (dir * sp) / 4) {
    if (Math.abs(y - start) > (FAR + out.length * TALL) * sp) return []; // lieber keine Ziffer als eine auf den Noten
    if (!free(y)) continue;
    out.push({ x: spot.x, y });
    y += dir * (TALL - 0.25) * sp;
  }
  taken.push(...out);
  return out;
}

/**
 * Welche Ziffern gehören zu welchem Anschlag? Die nächste Note entscheidet, waagerecht strenger als senkrecht.
 * @param {number} sp @param {Array<{x:number, y:number, value:number}>} digits
 * @param {Array<{x:number, top:number, bottom:number, from?:number, to?:number, below:boolean}>} spots
 * @returns {Array<object|null>}  je Ziffer ihr Anschlag aus spots
 */
export function matchDigits(sp, digits, spots) {
  return digits.map((d) => {
    let best = null, least = Infinity;
    for (const s of spots) {
      const dx = Math.abs(d.x - s.x) / sp, above = (s.top - d.y) / sp, under = (d.y - s.bottom) / sp, dy = Math.max(above, under, 0);
      if (dx > 1.7 || dy > 12) continue;
      // Ziffern stehen außen an der Zeile: Zwischen den Händen zählt mehr, welche Zeile näher ist, als welche Note
      const off = Math.max(Math.min(s.top, s.from ?? s.top) - d.y, d.y - Math.max(s.bottom, s.to ?? s.bottom), 0) / sp;
      const cost = off + 0.3 * dy + 8 * dx + ((s.below ? above : under) > 0 ? 2 : 0); // Ziffern der rechten Hand stehen selten unter den Noten
      if (cost < least) { least = cost; best = s; }
    }
    return best;
  });
}

export class FingerGhosts {
  constructor() { this.shown = []; }

  /** @param {object} view @param {Array<{anchor:object, value:number, sure:boolean}>} list */
  show(view, list) {
    this.clear();
    for (const g of list) {
      const loc = view.locateAnchor(g.anchor);
      if (!loc) continue;
      const el = document.createElement('div');
      el.className = `finger-hint${g.sure ? '' : ' unsure'}`;
      el.textContent = g.value;
      el.style.left = `${loc.x}px`; el.style.top = `${loc.y}px`;
      el.style.setProperty('--annot-scale', String(loc.scale || 1));
      loc.layer.append(el);
      this.shown.push({ ...g, el });
    }
  }
  clear() { for (const g of this.shown) g.el.remove(); this.shown = []; }

  /** Vorschlag unter einem Punkt; mit dem Finger genügt es, nah dran zu sein. */
  at(x, y, reach) {
    let best = null, least = reach;
    for (const g of this.shown) {
      const r = g.el.getBoundingClientRect(), d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      if (r.width && d <= least) { least = d; best = g; }
    }
    return best;
  }
  /** Vorschläge, die ganz im Kasten box liegen (Client-Pixel). */
  inside(box) { return this.shown.filter((g) => { const r = g.el.getBoundingClientRect(); return r.width && r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1; }); }
}
