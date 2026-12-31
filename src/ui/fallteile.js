/** Leggio – was beide Bilder von „Fallende Tasten“ gemeinsam haben: Schrift, Tastenform, Namen, Wegweiser, falsche Taste. */
import { rgb } from './fallfarben.js';

export const FONT = '"Instrument Sans", "Segoe UI", sans-serif';
export const BLACK_DEEP = 0.63; // so weit reicht eine schwarze Taste
export const EDGE = 56;         // in echter Breite bleibt außen eine Spur frei für Noten neben dem Bild
const CHALK = '#f3eee4';
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

export function text(g, str, x, y, size, color, weight = 600, align = 'center') {
  g.font = `${weight} ${size}px ${FONT}`; g.textAlign = align; g.textBaseline = 'middle'; g.fillStyle = color; g.fillText(str, x, y);
}
/** Umriss der sichtbaren Taste; bei weißen fehlt, was unter den schwarzen liegt */
export function keyPath(g, k, { keys, top, tall }) {
  const deep = tall * BLACK_DEEP, x0 = k.x + 0.6, x1 = k.x + k.w - 0.6;
  g.beginPath();
  if (k.black) { g.roundRect(k.x, top, k.w, deep, [0, 0, 2.5, 2.5]); return; }
  let l = x0, r = x1;
  for (const b of keys) if (b.black) { if (b.x < k.x && b.x + b.w > k.x) l = b.x + b.w + 1; else if (b.x < k.x + k.w && b.x + b.w > k.x + k.w) r = b.x - 1; }
  g.moveTo(l, top); g.lineTo(r, top); g.lineTo(r, top + deep + 1); g.lineTo(x1, top + deep + 1); g.lineTo(x1, top + tall); g.lineTo(x0, top + tall); g.lineTo(x0, top + deep + 1); g.lineTo(l, top + deep + 1); g.closePath();
}
/** Balken: etwas schmaler als die Taste, in echter Breite deutlich, und dort nie in der Randspur */
export function barBox(n, s) {
  let wide = s.real ? n.w * (n.black ? 0.62 : 0.58) : n.black ? n.w - 2 : n.w * 0.77;
  wide = Math.max(4, wide);
  let x = n.x + n.w / 2 - wide / 2, end = x + wide;
  if (s.real) { x = Math.max(x, EDGE); end = Math.min(end, s.w - EDGE); if (end - x < 30) { if (x > s.w / 2) x = end - 30; else end = x + 30; } }
  return { x, wide: end - x };
}

/** C zur Orientierung, dann nur die Namen der Tasten, die jetzt dran sind */
export function names(g, s) {
  const { top, tall, real } = s, foot = top + tall;
  for (const k of s.keys) if (k.pitch % 12 === 0) {
    if (real && k.pitch === 60) { g.fillStyle = 'rgba(20,14,10,.75)'; g.beginPath(); g.arc(k.x + k.w / 2, top + 14, 5, 0, 7); g.fill(); }
    if (s.fitting) text(g, k.pitch === 60 ? s.middle : 'C', k.x + k.w / 2, top - 18, 16, '#f0ebdf', 700);
    else if (k.w >= 14) text(g, 'C', k.x + k.w / 2, foot - (real ? 12 : 16), real ? 14 : 10.5, 'rgba(20,14,10,.62)');
  }
  for (const n of s.notes) {
    if (!n.wanted && !(n.next && !s.waiting)) continue;
    const size = real ? 20 : n.wanted ? 15 : 13, x = clamp(n.x + n.w / 2, 16, s.w - 16), y = n.black ? top + tall * BLACK_DEEP + (real ? 14 : 13) : foot - (real ? 18 : 18);
    g.globalAlpha = n.wanted ? 1 : clamp(1.4 - (top - n.y) / 260);
    g.font = `700 ${size}px ${FONT}`;
    const wide = g.measureText(n.name).width + (real ? 16 : 9);
    g.fillStyle = n.wanted ? n.tone.ink : '#140e0c'; g.beginPath(); g.roundRect(x - wide / 2, y - size * 0.72, wide, size * 1.44, 3); g.fill();
    text(g, n.name, x, y + 0.5, size, n.wanted ? '#140e0c' : n.tone.ink, 700);
    g.globalAlpha = 1;
  }
}

/** In echter Breite passt nur ein Ausschnitt ins Bild: Was daneben liegt, zeigt am Rand, wohin die Hand muss. Der nächste Griff steht in Worten da */
export function elsewhere(g, s) {
  const rows = new Map();
  for (const a of s.away) { const key = `${a.left}|${Math.round(a.y)}`; if (!rows.has(key)) rows.set(key, []); rows.get(key).push(a); }
  for (const list of rows.values()) list.forEach((a, i) => {
    const say = a.next ? a.say : a.name, size = a.next ? 17 : 15, y = clamp(a.y, 40, s.top - 10) - 15 - (list.length - 1 - i) * 33;
    if (a.y < 0) return;
    g.font = `700 ${size}px ${FONT}`;
    const wide = Math.max(EDGE - 8, g.measureText(say).width + 27), x = a.left ? 0 : s.w - wide, tip = a.left ? 6 : s.w - 6, back = a.left ? 7 : -7;
    g.fillStyle = a.wanted ? a.tone.ink : rgb(a.tone.body); g.beginPath(); g.roundRect(x, y - 15, wide, 30, a.left ? [0, 4, 4, 0] : [4, 0, 0, 4]); g.fill();
    if (a.black || a.next) { g.strokeStyle = rgb(a.tone.rim); g.lineWidth = 1.5; g.stroke(); }
    const ink = a.wanted ? '#140e0c' : a.black ? a.tone.ink : '#fbf3ea';
    g.fillStyle = ink; g.beginPath(); g.moveTo(tip, y); g.lineTo(tip + back, y - 5); g.lineTo(tip + back, y + 5); g.fill();
    text(g, say, a.left ? 18 : s.w - 18, y + 0.5, size, ink, 700, a.left ? 'left' : 'right');
  });
}

/** Falsche Taste: Kreide statt Farbe. Das Mikrofon hört auch Nachhall, dann (`heard`) nur zeigen, was es hörte, ohne zu tadeln */
export function wrongKeys(g, s) {
  for (const k of s.wrong) {
    const a = Math.min(clamp(k.age / 90), clamp((k.life - k.age) / 180)), deep = k.black ? s.tall * BLACK_DEEP : s.tall;
    if (a <= 0) continue;
    g.save(); g.globalAlpha = a;
    keyPath(g, k, s);
    if (k.heard) { g.fillStyle = 'rgba(150,140,126,.6)'; g.fill(); g.restore(); continue; }
    g.fillStyle = '#1a1514'; g.fill();
    g.save(); g.clip(); g.strokeStyle = CHALK; g.lineWidth = s.real ? 4 : 2; g.beginPath();
    for (let y = -k.w; y < deep; y += s.real ? 16 : 7) { g.moveTo(k.x, s.top + y + k.w); g.lineTo(k.x + k.w, s.top + y); }
    g.stroke(); g.restore();
    keyPath(g, k, s); g.strokeStyle = CHALK; g.lineWidth = 1.5; g.stroke();
    const size = 15; g.font = `700 ${size}px ${FONT}`;
    const wide = g.measureText(k.name).width + 38, shake = s.calm ? 0 : Math.sin(k.age * 0.05) * 4 * Math.exp(-k.age / 140), tip = k.x + k.w / 2, x = clamp(tip, wide / 2 + 4, s.w - wide / 2 - 4) + shake, y = s.top - 32, cross = x - wide / 2 + 15;
    g.fillStyle = CHALK; g.beginPath(); g.roundRect(x - wide / 2, y - 14, wide, 28, 4); g.fill();
    g.beginPath(); g.moveTo(tip - 6, y + 13); g.lineTo(tip, y + 24); g.lineTo(tip + 6, y + 13); g.fill();
    g.strokeStyle = '#a3132b'; g.lineWidth = 3; g.lineCap = 'round'; g.beginPath(); g.moveTo(cross - 4.5, y - 4.5); g.lineTo(cross + 4.5, y + 4.5); g.moveTo(cross + 4.5, y - 4.5); g.lineTo(cross - 4.5, y + 4.5); g.stroke();
    text(g, k.name, cross + 11, y + 0.5, size, '#1a1210', 700, 'left');
    g.restore();
  }
}
