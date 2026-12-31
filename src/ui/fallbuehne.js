/**
 * Leggio – „Fallende Tasten“, die Bühne: verteilt das Bild auf Ebenen, damit das Fallen fast nichts kostet.
 *
 * Die Bahn ist in Kacheln vorgemalt und wird je Bild nur verschoben, das übernimmt der Browser beim Zusammensetzen. Raum und Klaviatur
 * stehen still. Je Bild gemalt wird nur, was sich wirklich ändert: Schein und Rauch in halber Auflösung, das Licht auf den Tasten,
 * und obenauf Funken, gedrückte Tasten und Schrift.
 */
import { barBox } from './fallteile.js';

const TILE = 256;            // Höhe einer Kachel; gemalt wird ein Pixel mehr, sonst scheint zwischen zweien eine Naht durch
export const HAZE = 380;     // so hoch steht der Schein über den Tasten
export const FELT = 7;       // Filzstreifen über den Tasten
const REBASE = 64;           // nach so vielen Kacheln rückt der Nullpunkt nach, damit die Zahlen klein bleiben

export function createStage(root) {
  const layer = (name, tag = 'canvas') => { const el = document.createElement(tag); el.dataset.layer = name; return el; };
  const room = layer('room'), clip = layer('clip', 'div'), strip = layer('strip', 'div'), veil = layer('veil', 'div'), haze = layer('haze'), board = layer('board'), lit = layer('lit'), air = layer('air');
  clip.append(strip);
  root.prepend(room, clip, veil, haze, board, lit, air);
  // Bei jedem Bild neu: Gemalt wird im Hauptspeicher. Die Mischarten fürs Licht kann Firefox auf der Grafikkarte nicht alle und kopierte sonst hin und her
  const live = [haze, lit, air].map((c) => c.getContext('2d', { willReadFrequently: true }));
  const used = [false, false, false];
  let tiles = [], shelf = new Map(), base = 0, turn = 0; // shelf: Kachelnummer → Töne und Taktstriche darin
  let stood = '', stoodKeys = null, stoodBy = null; // für diese Größe, Tasten und diesen Maler sind Raum und Klaviatur schon gemalt
  let scene = null, track = null, painter = null, k = 1, kAir = 1, ppm = 0, stale = true, look = null;

  const size = (c, w, h, q) => { const W = Math.max(1, Math.round(w * q)), H = Math.max(1, Math.round(h * q)); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } c.style.width = `${w}px`; c.style.height = `${h}px`; };
  const place = (el, y) => { el.style.top = `${y}px`; };

  function build() {
    const { w, h, top, tall } = scene;
    stale = false;
    size(room, w, h, k); size(board, w, tall + FELT, k); size(haze, w, HAZE, 0.5); size(lit, w, tall + FELT, 1); size(air, w, h, kAir);
    place(haze, top - HAZE); place(board, top - FELT); place(lit, top - FELT);
    clip.style.height = `${top}px`; veil.hidden = !painter.veil;
    const paint = (c, draw) => { const g = c.getContext('2d'); g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h); g.save(); draw(g); g.restore(); };
    const now = `${w}|${h}|${k}`;
    if (now !== stood || scene.keys !== stoodKeys || painter !== stoodBy) {
      stood = now; stoodKeys = scene.keys; stoodBy = painter;
      paint(room, (g) => painter.room(g, scene));
      paint(board, (g) => painter.board(g, scene, k));
    }
    painter.warm?.(look.notes);
    // Was in welcher Kachel liegt
    shelf = new Map();
    const put = (kind, a, b, x) => { for (let i = Math.floor(a / TILE); i <= Math.floor(b / TILE); i++) { if (!shelf.has(i)) shelf.set(i, { notes: [], bars: [] }); shelf.get(i)[kind].push(x); } };
    for (const n of look.notes) put('notes', n.t * ppm - 2, n.t * ppm + n.h + 2, n);
    for (const b of track.bars) put('bars', b.t * ppm - 4, b.t * ppm + 24, b);
    const need = Math.ceil(top / TILE) + 2;
    while (tiles.length > need) tiles.pop().el.remove();
    while (tiles.length < need) { const el = layer('tile'); strip.append(el); tiles.push({ el, i: null }); }
    for (const t of tiles) { size(t.el, w, TILE + 1, k); t.i = null; }
  }

  function paintTile(tile, i) {
    const g = tile.el.getContext('2d'), { w } = scene, { notes = [], bars = [] } = shelf.get(i) || {}, foot = (i + 1) * TILE; // foot: Bahnhöhe an der Oberkante
    tile.i = i; tile.turn = turn;
    g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, TILE + 1);
    place(tile.el, (base - i - 1) * TILE);
    for (const b of bars) painter.barline(g, scene, foot - b.t * ppm, look.label(b));
    for (const n of notes) { const { x, wide } = barBox(n, scene); g.globalAlpha = 1; painter.bar(g, scene, n, x, foot - n.t * ppm - n.h, wide, n.h, k); }
    g.globalAlpha = 1;
  }

  /** Die Bahn an ihre Stelle schieben. Fehlt eine Kachel, wird sie gemalt; je Bild höchstens eine im Voraus, damit es nicht hakt */
  function move(pos) {
    const at = pos * ppm, low = Math.floor(at / TILE), high = Math.floor((at + scene.top) / TILE);
    if (Math.abs(low - base) > REBASE) { base = low; for (const t of tiles) if (t.i !== null) place(t.el, (base - t.i - 1) * TILE); }
    let ahead = true;
    for (let i = low; i <= high + 1; i++) {
      if (tiles.some((t) => t.i === i)) continue;
      if (i > high && !ahead) break;
      const free = tiles.find((t) => t.i === null || t.i < low || t.i > high + 1);
      if (!free) break;
      paintTile(free, i);
      ahead = false;
    }
    strip.style.transform = `translate3d(0, ${(scene.top + at - base * TILE).toFixed(2)}px, 0)`;
  }

  return {
    air,
    /**
     * Neue Maße, neue Bahn oder neue Farben: beim nächsten Bild neu malen
     * @param {{scene:object, track:object, painter:object, ppm:number, sharp:number, fine:boolean, notes:object[], label:(bar:object) => string}} o
     *   notes: { t, h, x, w, black, tone, mine, miss }, sharp: Bildpunkte je Pixel
     */
    set(o) { ({ scene, track, painter, ppm } = o); look = o; k = o.sharp; kAir = o.fine ? Math.min(1.5, k) : 1; stale = true; },
    /** Ein Balken sieht jetzt anders aus (verpasst) */
    touch(n) { for (const t of tiles) if (t.i !== null && shelf.get(t.i)?.notes.includes(n)) paintTile(t, t.i); },
    get ready() { return !!scene; },
    /** @param {object} s  Szene dieses Bilds  @param {number} pos  Stelle auf der Bahn, ms  @param {(g:CanvasRenderingContext2D) => boolean} more  malt obenauf weiter */
    draw(s, pos, dt, more) {
      if (stale) build();
      turn++;
      move(pos);
      const dim = s.waiting ? painter.dim : 1;
      if (strip._dim !== dim) { strip._dim = dim; strip.style.opacity = dim; }
      const parts = painter.live(s, dt), k3 = [0.5, 1, kAir], els = [haze, lit, air];
      for (const [i, name] of ['haze', 'lit', 'air'].entries()) {
        // Schein und Licht sind weich, sie wechseln sich ab: Das sieht man nicht, und jedes Bild wird leichter
        if (i < 2 && turn % 2 !== i && parts[name]) continue;
        const g = live[i], q = k3[i], draw = parts[name];
        if (!draw && !used[i] && i < 2) continue;
        g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, els[i].width, els[i].height);
        g.setTransform(q, 0, 0, q, 0, 0);
        used[i] = !!draw;
        if (draw) { g.save(); draw(g); g.restore(); }
        if (i === 2) { g.save(); more(g); g.restore(); }
      }
    },
  };
}
