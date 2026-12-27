/**
 * Leggio – Licht für „Fallende Tasten“: Schein um Balken, Lichtpunkte und Funken auf einem Canvas.
 * Weichzeichnen ist teuer. Deshalb wird jeder Schein einmal je Farbe gemalt und danach nur noch als Bild aufgelegt.
 */
const PAD = 26, CORE = 16, SIDE = PAD * 2 + CORE; // Schein ringsum, dehnbare Mitte
const halos = new Map(), dots = new Map();

const sheet = (w, h = w) => Object.assign(document.createElement('canvas'), { width: w, height: h });

/** Weicher Rahmen in einer Farbe; Ecken bleiben, Kanten werden gedehnt */
function halo(color) {
  let c = halos.get(color);
  if (c) return c;
  c = sheet(SIDE);
  const g = c.getContext('2d');
  g.shadowColor = color; g.shadowBlur = PAD * 0.9; g.fillStyle = color;
  for (let i = 0; i < 2; i++) { g.beginPath(); g.roundRect(PAD, PAD, CORE, CORE, 5); g.fill(); }
  halos.set(color, c);
  return c;
}
function dot(color) {
  let c = dots.get(color);
  if (c) return c;
  c = sheet(64);
  const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, color); r.addColorStop(0.25, `${color}99`); r.addColorStop(0.6, `${color}22`); r.addColorStop(1, `${color}00`);
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  dots.set(color, c);
  return c;
}

/** Schein um ein Rechteck. @param {string} color  #rrggbb */
export function glowRect(g, color, x, y, w, h, alpha) {
  if (h <= 0 || alpha <= 0) return;
  const img = halo(color), xs = [x - PAD, x, x + w, x + w + PAD], ys = [y - PAD, y, y + h, y + h + PAD], from = [0, PAD, PAD + CORE, SIDE];
  g.globalAlpha = Math.min(1, alpha);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) g.drawImage(img, from[i], from[j], from[i + 1] - from[i], from[j + 1] - from[j], xs[i], ys[j], xs[i + 1] - xs[i], ys[j + 1] - ys[j]);
  g.globalAlpha = 1;
}
/** Lichtfleck, `w` breit und `h` hoch, um (x, y) */
export function glowDot(g, color, x, y, w, h, alpha) {
  if (alpha <= 0) return;
  g.globalAlpha = Math.min(1, alpha);
  g.drawImage(dot(color), x - w / 2, y - h / 2, w, h);
  g.globalAlpha = 1;
}

/** Funken: steigen auf, werden langsamer, treiben zur Seite und verglühen. */
export class Embers {
  constructor(most = 260) { this.most = most; this.list = []; }
  clear() { this.list = []; }
  /** @param {number} force  1 = Anschlag, kleiner = glimmt nach */
  add(x, y, wide, color, count, force = 1) {
    for (let i = 0; i < count && this.list.length < this.most; i++) {
      const life = 420 + Math.random() * 780;
      this.list.push({ x: x + (Math.random() - 0.5) * wide, y, vx: (Math.random() - 0.5) * 150 * force, vy: -(60 + Math.random() * 260 * force), size: 3 + Math.random() * 6, color, life, left: life, turn: Math.random() * 7 });
    }
  }
  draw(g, ms) {
    const dt = Math.min(50, ms) / 1000;
    this.list = this.list.filter((p) => {
      p.left -= ms;
      if (p.left <= 0) return false;
      p.vx = p.vx * (1 - 1.8 * dt) + Math.sin(p.turn + p.left / 160) * 60 * dt; p.vy *= 1 - 1.5 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const k = p.left / p.life, s = p.size * (0.5 + k);
      glowDot(g, p.color, p.x, p.y, s * 3, s * 3, k);
      glowDot(g, '#ffffff', p.x, p.y, s, s, k);
      return true;
    });
  }
}
