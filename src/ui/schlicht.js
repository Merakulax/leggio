/** Leggio – „Fallende Tasten“, schlicht: ruhige Flächen, kein Licht, nichts bewegt sich außer den Noten. */
import { FELT } from './fallbuehne.js';
import { rgb } from './fallfarben.js';
import { barBox, BLACK_DEEP, clamp, elsewhere, keyPath, names, text, wrongKeys } from './fallteile.js';

export function createPlain() {
  const bar = (g, s, n, x, y, wide, deep) => {
    g.globalAlpha = n.mine ? 1 : 0.28;
    g.fillStyle = n.miss ? '#575256' : rgb(n.tone.flat);
    g.beginPath(); g.roundRect(x, y, wide, deep, Math.min(4, wide / 4)); g.fill();
  };
  return {
    veil: false, dim: 0.5, clear() {}, bar,
    room(g, { w, h, top, keys }) {
      g.fillStyle = '#1b1a1c'; g.fillRect(0, 0, w, h);
      // Bahnen: schwarze Tasten etwas dunkler, jede Oktave eine Linie
      g.fillStyle = '#161517'; for (const k of keys) if (k.black) g.fillRect(k.x, 0, k.w, top);
      g.fillStyle = '#343136'; for (const k of keys) if (k.pitch % 12 === 0) g.fillRect(Math.round(k.x), 0, 1, top);
    },
    barline(g, { left, right }, y, label) {
      g.fillStyle = '#343136'; g.fillRect(left, Math.round(y), right - left, 1);
      text(g, label, right - 10, y - 10, 12, '#a39c97', 500, 'right');
    },
    board(g, { keys, left, right, tall }) {
      g.fillStyle = '#1b1a1c'; g.fillRect(left, FELT, right - left, tall);
      for (const black of [false, true]) for (const k of keys) if (k.black === black) { g.fillStyle = black ? '#1b1a1c' : '#f1ede6'; g.beginPath(); g.roundRect(k.x + (black ? 0 : 0.5), FELT, k.w - (black ? 0 : 1), black ? tall * BLACK_DEEP : tall, [0, 0, 3, 3]); g.fill(); }
      g.fillStyle = '#8d8681'; g.fillRect(left, FELT - 1, right - left, 2);
    },
    live: (s) => ({ haze: null, lit: null, air(g) {
      const { w, top } = s, breath = s.calm ? 0.7 : 0.5 - 0.5 * Math.cos(s.still / 1500 * Math.PI * 2);
      if (s.waiting) {
        g.save(); g.beginPath(); g.rect(0, 0, w, top); g.clip();
        for (const n of s.notes) if (n.wanted || n.held) {
          const { x, wide } = barBox(n, s);
          bar(g, s, n, x, n.y - n.h, wide, n.h);
          if (n.wanted) { g.globalAlpha = 0.5 + 0.5 * breath; g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
        }
        g.restore();
      }
      const fill = (k, color, a = 1) => { g.globalAlpha = a; keyPath(g, k, s); g.fillStyle = color; g.fill(); g.globalAlpha = 1; };
      for (const k of s.keys) if (s.down.has(k.pitch)) fill(k, k.black ? '#5a5558' : '#cfc8bd');
      for (const n of s.notes) if (n.mine) {
        if (n.held) fill(n, rgb(n.tone.flat));
        else if (n.wanted) { fill(n, rgb(n.tone.flat), 0.35 + 0.5 * breath); g.strokeStyle = rgb(n.tone.flat); g.lineWidth = s.real ? 4 : 2.5; g.stroke(); }
        else if (n.next && !s.waiting) fill(n, rgb(n.tone.flat), 0.45 * clamp(1 - (top - n.y) / 190));
      }
      wrongKeys(g, s); names(g, s); elsewhere(g, s);
    } }),
  };
}
