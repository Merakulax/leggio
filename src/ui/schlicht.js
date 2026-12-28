/** Leggio – „Fallende Tasten“, schlicht: ruhige Flächen, kein Licht, nichts bewegt sich außer den Noten. */
import { rgb } from './fallfarben.js';
import { barBox, BLACK_DEEP, clamp, elsewhere, keyPath, names, text, wrongKeys } from './fallteile.js';

export function createPlain() {
  return { clear() {}, paint(g, s) {
    const { w, h, top, tall, left, right } = s, breath = s.calm ? 0.7 : 0.5 - 0.5 * Math.cos(s.still / 1500 * Math.PI * 2);
    g.fillStyle = '#1b1a1c'; g.fillRect(0, 0, w, h);
    // Bahnen: schwarze Tasten etwas dunkler, jede Oktave eine Linie
    for (const k of s.keys) if (k.black) { g.fillStyle = '#161517'; g.fillRect(k.x, 0, k.w, top); }
    for (const k of s.keys) if (k.pitch % 12 === 0) { g.fillStyle = '#343136'; g.fillRect(Math.round(k.x), 0, 1, top); }
    for (const b of s.bars) { g.fillStyle = '#343136'; g.fillRect(left, Math.round(b.y), right - left, 1); text(g, b.label, right - 10, b.y - 10, 12, '#a39c97', 500, 'right'); }

    for (const n of s.notes) {
      if (n.y <= 0 || n.y - n.h >= top || (n.hit && !n.held)) continue;
      const { x, wide } = barBox(n, s), y = n.y - n.h, deep = Math.min(n.y, top) - y, r = Math.min(4, wide / 4);
      g.globalAlpha = !n.mine ? 0.28 : s.waiting && !n.wanted && !n.held ? 0.5 : 1;
      g.fillStyle = n.miss ? '#575256' : rgb(n.tone.flat);
      g.beginPath(); g.roundRect(x, y, wide, deep, n.y > top ? [r, r, 0, 0] : r); g.fill();
      if (n.wanted) { g.globalAlpha = 0.5 + 0.5 * breath; g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
      g.globalAlpha = 1;
    }

    g.fillStyle = '#1b1a1c'; g.fillRect(left, top, right - left, tall);
    const fill = (k, color, a = 1) => { g.globalAlpha = a; keyPath(g, k, s); g.fillStyle = color; g.fill(); g.globalAlpha = 1; };
    for (const black of [false, true]) {
      for (const k of s.keys) if (k.black === black) {
        g.fillStyle = black ? '#1b1a1c' : '#f1ede6'; g.beginPath(); g.roundRect(k.x + (black ? 0 : 0.5), top, k.w - (black ? 0 : 1), black ? tall * BLACK_DEEP : tall, [0, 0, 3, 3]); g.fill();
        if (s.down.has(k.pitch)) fill(k, black ? '#5a5558' : '#cfc8bd');
      }
      for (const n of s.notes) if (n.black === black && n.mine) {
        if (n.held) fill(n, rgb(n.tone.flat));
        else if (n.wanted) fill(n, rgb(n.tone.flat), 0.35 + 0.5 * breath);
        else if (n.next && !s.waiting) fill(n, rgb(n.tone.flat), 0.45 * clamp(1 - (top - n.y) / 190));
      }
    }
    for (const n of s.notes) if (n.wanted) { keyPath(g, n, s); g.strokeStyle = rgb(n.tone.flat); g.lineWidth = s.real ? 4 : 2.5; g.stroke(); }
    g.fillStyle = '#8d8681'; g.fillRect(left, top - 1, right - left, 2);
    wrongKeys(g, s); names(g, s); elsewhere(g, s);
  } };
}
