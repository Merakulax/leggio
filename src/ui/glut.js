/**
 * Leggio – „Fallende Tasten“, Glut und Rauch: Die Noten fallen matt und ohne Licht, erst die Taste zündet sie, und dieses Feuer ist
 * die einzige Lampe über der Klaviatur. Schein, Funken und Rauch lassen sich einzeln abschalten.
 *
 * Alles Weiche ist vorgemalt (je Farbe einmal, mit Rauschen gegen Streifen) und wird je Bild nur noch aufgelegt.
 */
import { film, rgb } from './fallfarben.js';
import { barBox, BLACK_DEEP, clamp, elsewhere, keyPath, names, text, wrongKeys } from './fallteile.js';

const FELT = 7;              // Filzstreifen über den Tasten
const HAZE = 380;            // so hoch steht der Schein über den Tasten
const SPARKS = 420, PUFFS = 40;
const rand = Math.random;

const sheet = (w, h, k = 1) => { const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.ceil(w * k)), height: Math.max(1, Math.ceil(h * k)) }), g = c.getContext('2d'); g.scale(k, k); return [c, g]; };
const pixels = (w, h, f) => {
  const [c, g] = sheet(w, h), d = g.createImageData(w, h);
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) { const q = f(x, y); d.data[o] = q[0]; d.data[o + 1] = q[1]; d.data[o + 2] = q[2]; d.data[o + 3] = q[3] ?? 255; }
  g.putImageData(d, 0, 0);
  return c;
};
const dither = (c) => { const n = rand() - 0.5; return c.map((v) => v + n); };
const glow = (tone, size, power, k) => pixels(size, size, (x, y) => { const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2); return dither(film(tone, d >= 1 ? 0 : power * (1 - d) ** 2 / (1 + k * d * d))); });

// Wolkiges Rauschen, für den Rauch in Schlieren gezogen
const grid = Array.from({ length: 1024 }, rand), at = (x, y) => grid[(y & 31) * 32 + (x & 31)];
const cloud1 = (x, y) => { const i = Math.floor(x), j = Math.floor(y); let u = x - i, v = y - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v; };
const cloud = (x, y) => cloud1(x, y) * 0.5 + cloud1(x * 2.1, y * 2.1) * 0.27 + cloud1(x * 4.3, y * 4.3) * 0.15 + cloud1(x * 8.7, y * 8.7) * 0.08;
let wisps = null; // Form der drei Rauchwolken, für alle Farben dieselbe
const wisp = (i) => (wisps ||= [0, 7.3, 15.1].map((off) => { const a = new Float32Array(128 * 128); for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) { const u = x / 128, v = y / 128, d = Math.hypot(u - 0.5, v - 0.5) * 2; if (d >= 1) continue; const wx = cloud(u * 3 + off, v * 3) * 2.4, r = 1 - Math.abs(cloud(u * 3 + wx + off, v * 2.2 + wx) * 2 - 1) * 2.6; a[y * 128 + x] = clamp(r) ** 1.6 * (1 - d) ** 1.3 * 0.62; } return a; }))[i];

/** Vorgemaltes Licht je Ton; erst gemalt, wenn es gebraucht wird */
const fires = new WeakMap();
function fireOf(tone) {
  let f = fires.get(tone);
  if (f) return f;
  const made = {}, lazy = (name, make) => ({ get: () => (made[name] ||= make()), enumerable: true });
  const pale = { max: tone.max, light: tone.light.map((c) => c * 0.8 + 0.1) };
  f = Object.defineProperties({}, {
    core: lazy('core', () => glow(tone, 128, 2.6, 7)), haze: lazy('haze', () => glow(tone, 256, 0.62, 5)), lamp: lazy('lamp', () => glow(tone, 256, 2.2, 7)),
    puffs: lazy('puffs', () => [0, 1, 2].map((i) => pixels(128, 128, (x, y) => dither(film(pale, wisp(i)[y * 128 + x]))))),
    ember: lazy('ember', () => pixels(48, 128, (x, y) => dither(film(tone, (y / 128) ** 2.6 * (0.8 + 0.4 * cloud(x / 9, y / 16)))))),
    sparks: lazy('sparks', () => [[2.2, 1], [1.3, 0.95], [0.9, 0.65], [0.7, 0.3]].map(([i, a]) => rgb(film(tone, i), a))),
  });
  fires.set(tone, f);
  return f;
}

export function createEmber() {
  let room = null, grain = null, haze = null, board = null; // Raum, Korn der Balken, Schein und Klaviatur, je Größe einmal
  let sparks = [], smoke = [], after = [], clock = 0;
  const seen = new Map(); // Taste → Alter des Anschlags: jünger als eben heißt neu

  function setUp(s, k) {
    const { w, h } = s;
    if (room?.width !== Math.ceil(w) || room.height !== Math.ceil(h)) room = pixels(Math.ceil(w), Math.ceil(h), (x, y) => { const v = y / h, i = clamp(1 - Math.hypot((x / w - 0.5) * 1.5, v - 0.78)) ** 1.6, n = (rand() + rand() - 1) * 1.6; return [9 + 15 * i + n, 8 + 10.5 * i + n, 9 + 9 * i + n]; });
    grain ||= pixels(192, 192, () => [0, 0, 0, 34 * rand() ** 2]);
    if (haze?.w !== w) { const [c, g] = sheet(w, HAZE, 0.5); haze = { c, g, w }; }
    if (board?.keys !== s.keys || board.k !== k || board.w !== w) board = { ...keysOf(s, k), keys: s.keys, k, w };
  }
  /** Die Klaviatur als Material. Dunkel ist sie Material mal Restlicht, beleuchtet Material mal Feuerschein */
  function keysOf(s, k) {
    const { w, tall } = s, H = tall + FELT, deep = tall * BLACK_DEEP, [mat, m] = sheet(w, H, k);
    const band = (x0, y0, x1, y1, ...stops) => { const g = m.createLinearGradient(x0, y0, x1, y1); for (const [o, c] of stops) g.addColorStop(o, c); return g; };
    m.fillStyle = '#0c0a0a'; m.fillRect(0, 0, w, H);
    m.fillStyle = '#8e2f30'; m.fillRect(s.left, 0, s.right - s.left, FELT - 1.5);
    for (const q of s.keys) if (!q.black) {
      m.fillStyle = band(0, FELT, 0, H, [0, '#b9b0a2'], [0.12, '#ddd4c5'], [0.93, '#eae2d4'], [0.955, '#f6efe3'], [0.965, '#a89f92'], [1, '#8b8378']);
      m.beginPath(); m.roundRect(q.x + 0.6, FELT, q.w - 1.2, tall, [0, 0, 2, 2]); m.fill();
      m.fillStyle = 'rgba(70,55,45,.22)'; m.fillRect(q.x + q.w - 2, FELT, 1.4, tall);
    }
    for (const q of s.keys) if (q.black) {
      const e = Math.max(2, q.w * 0.12), f = Math.max(5, tall * 0.05);
      m.fillStyle = band(q.x + q.w, 0, q.x + q.w + e * 2.2, 0, [0, 'rgba(20,12,8,.6)'], [1, 'rgba(20,12,8,0)']); m.fillRect(q.x + q.w, FELT, e * 2.2, deep + 2);
      m.fillStyle = '#0d0b0b'; m.beginPath(); m.roundRect(q.x - 0.5, FELT, q.w + 1, deep + 1.5, [0, 0, 3, 3]); m.fill();
      m.fillStyle = band(q.x, 0, q.x + q.w, 0, [0, '#6b6460'], [0.13, '#38332f'], [0.2, '#25211f'], [0.8, '#25211f'], [0.88, '#3a3532'], [1, '#151211']); m.beginPath(); m.roundRect(q.x, FELT, q.w, deep, [0, 0, 2.5, 2.5]); m.fill();
      m.fillStyle = '#7a726c'; m.fillRect(q.x + e, FELT + deep - f - 1, q.w - 2 * e, 1); m.fillStyle = '#171413'; m.fillRect(q.x + e, FELT + deep - f, q.w - 2 * e, f - 1);
    }
    const [dark, d] = sheet(w, H, k), [lit, l] = sheet(w, H), [flat, f] = sheet(w, H);
    d.drawImage(mat, 0, 0, w, H); d.globalCompositeOperation = 'multiply';
    d.fillStyle = band(0, 0, 0, H, [0, '#2b2321'], [0.5, '#463b36'], [1, '#6b5c51']); d.fillRect(0, 0, w, H);
    d.fillStyle = band(0, 0, w, 0, [0, '#8c8c8c'], [0.28, '#fff'], [0.72, '#fff'], [1, '#8c8c8c']); d.fillRect(0, 0, w, H);
    f.drawImage(mat, 0, 0, w, H);
    return { dark, flat, lit, l, H };
  }

  const add = (g, img, x, y, w, h, a) => { if (a <= 0.004) return; g.globalAlpha = Math.min(1, a); g.drawImage(img, x - w / 2, y - h / 2, w, h); };
  function spark(x, y, tone, wide, hot, up) {
    if (sparks.length >= SPARKS) return;
    const a = (rand() - 0.5) * (hot ? 1.9 : 1.1), v = (hot ? 130 + 330 * rand() ** 2 : 50 + 170 * rand() ** 1.5) * up;
    sparks.push({ x: x + (rand() - 0.5) * wide, y: y - 2, vx: Math.sin(a) * v * 0.8, vy: -Math.cos(a) * v, tone, t: 0, life: (hot ? 380 : 500) + 1000 * rand() ** 2, big: rand() < 0.16, turn: rand() * 6.3, floor: y + 10 + rand() ** 1.5 * 70 * up });
  }
  /** x und y über den Tasten, y nach oben negativ */
  function puff(x, y, tone, size, a) {
    if (smoke.length >= PUFFS) return;
    smoke.push({ x: x + (rand() - 0.5) * size * 0.8, y: y - rand() * size * 0.5, vx: (rand() - 0.5) * 26, vy: -34 - 34 * rand(), tone, t: 0, life: 1700 + 1500 * rand(), size: size * (0.6 + 0.5 * rand()), turn: rand() * 6.3, spin: (rand() - 0.5) * 0.5, i: Math.floor(rand() * 3), a });
  }

  function paint(g, s, dt) {
    const k = g.getTransform().a, { w, h, top, tall, left, right, fx } = s, U = s.real ? 1.9 : 1, sec = Math.min(dt, 60) / 1000;
    setUp(s, k);
    clock += dt;
    const flicker = (p) => (s.calm ? 0.9 : 0.88 + 0.07 * Math.sin(clock * 0.021 + p * 1.7) + 0.05 * Math.sin(clock * 0.047 + p * 2.9)), breath = s.calm ? 0.7 : 0.5 - 0.5 * Math.cos(s.still / 1500 * Math.PI * 2);

    // Was brennt; ein neuer Anschlag sprüht
    const burning = [];
    for (const n of s.notes) {
      const x = n.x + n.w / 2;
      if (!n.hit) { if (n.mine) seen.delete(n.pitch); continue; }
      const was = seen.get(n.pitch);
      if ((was === undefined || n.age < was) && n.age < 150) {
        if (fx.sparks) for (let i = 0; i < 40 + Math.min(20, s.streak); i++) spark(x, top, n.tone, n.w * 0.7, true, s.real ? 1.25 : 1);
        if (fx.smoke) for (let i = 0; i < 3; i++) puff(x, -12 * U, n.tone, 58 * U, 1);
      }
      seen.set(n.pitch, n.age);
      if (!n.held) continue;
      burning.push({ n, x, i: (0.62 + 0.75 * Math.exp(-n.age / 190)) * flicker(n.pitch) * (1 - 0.5 * clamp(s.still / 600)) });
      if (fx.sparks && rand() < sec * (26 + 60 * Math.exp(-n.age / 260))) spark(x, top, n.tone, n.w * 0.6, false, s.real ? 1.2 : 1);
      if (fx.smoke && rand() < sec * 4) puff(x, -8 * U, n.tone, 44 * U, 0.7);
      const old = after.find((o) => o.n.pitch === n.pitch);
      if (old) { old.t = 0; old.n = n; } else after.push({ n, x, t: 0 });
    }
    after = after.filter((o) => { o.t += dt; if (o.t > dt * 1.5) burning.push({ n: o.n, x: o.x, i: 0.4 * (1 - o.t / 280) ** 2, off: true }); return o.t < 280; });

    // Raum, Oktaven, Takte
    g.drawImage(room, 0, 0, w, h);
    for (const q of s.keys) if (q.pitch % 12 === 0) { g.fillStyle = 'rgba(235,215,195,.05)'; g.fillRect(Math.round(q.x), 0, 1, top); }
    for (const b of s.bars) { g.fillStyle = 'rgba(235,215,195,.1)'; g.fillRect(left, Math.round(b.y), right - left, 1); text(g, b.label, right - 10, b.y - 10, 12, 'rgba(235,215,195,.55)', 500, 'right'); }

    // Schein und Rauch sind weich: in halber Auflösung kosten sie fast nichts
    const z = haze.g; let from = w, to = 0;
    const reach = (x, r) => { from = Math.max(0, Math.min(from, 2 * Math.floor((x - r) / 2))); to = Math.min(w, Math.max(to, 2 * Math.ceil((x + r) / 2))); };
    if (burning.length || smoke.length) {
      z.globalCompositeOperation = 'source-over'; z.globalAlpha = 1; z.fillStyle = '#000'; z.fillRect(0, 0, w, HAZE); z.globalCompositeOperation = 'lighter';
      if (fx.glow) for (const f of burning) { add(z, fireOf(f.n.tone).haze, f.x, HAZE, 600 * U, 440 * U, f.i * 0.62); reach(f.x, 300 * U); }
      smoke = smoke.filter((p) => {
        p.t += dt;
        const q = p.t / p.life;
        if (q >= 1) return false;
        p.x += (p.vx + 12 * Math.sin(p.y * 0.02 + p.turn)) * sec; p.y += p.vy * sec * (1 - q * 0.4); p.turn += p.spin * sec;
        const size = p.size * (1 + 2 * q);
        z.save(); z.translate(p.x, p.y + HAZE); z.rotate(p.turn); add(z, fireOf(p.tone).puffs[p.i], 0, 0, size * 0.8, size * 1.25, p.a * Math.min(1, q * 9) * (1 - q) ** 1.6 * 0.42); z.restore();
        reach(p.x, size * 0.7);
        return true;
      });
    }

    // Balken: matt, ohne eigenes Licht
    const rough = board.rough ||= g.createPattern(grain, 'repeat');
    rough.setTransform(new DOMMatrix([1 / k, 0, 0, 1 / k, 0, 0]));
    for (const n of s.notes) {
      if (n.y <= 0 || n.y - n.h >= top || (n.hit && !n.held)) continue;
      const { x, wide } = barBox(n, s), t = n.tone, y = n.y - n.h, foot = Math.min(n.y, top - 1), deep = foot - y, r = s.real ? 4 : 2.5, line = s.real ? 2 : 1.25, sill = s.real ? 5 : 3;
      if (deep < 1) continue;
      g.globalAlpha = !n.mine ? 0.3 : n.miss ? 0.6 : s.waiting && !n.wanted && !n.held ? 0.42 : 1;
      g.beginPath(); g.roundRect(x, y, wide, deep, n.held ? [r, r, 0, 0] : r);
      g.fillStyle = n.miss ? '#3b3633' : rgb(n.held && !n.black ? t.body.map((v) => v * 0.62) : t.body); g.fill();
      if (!n.black) { g.fillStyle = rough; g.fill(); }
      if (n.miss) { g.globalAlpha = 1; continue; }
      if (n.black && deep > 2 * line) { g.strokeStyle = rgb(t.rim, 0.85); g.lineWidth = line; g.beginPath(); g.roundRect(x + line / 2, y + line / 2, wide - line, deep - line, r); g.stroke(); }
      if (!n.hit) { g.fillStyle = rgb(t.rim); g.fillRect(x, foot - sill, wide, sill); }
      if (n.held || n.wanted) { // glüht zur Taste hin
        const long = (n.held ? 110 : 70) * Math.sqrt(U), part = Math.min(deep, long), v = 128 * part / long;
        g.globalAlpha = n.held ? 1 : 0.35 + 0.4 * breath; g.globalCompositeOperation = 'lighten'; g.drawImage(fireOf(t).ember, 0, 128 - v, 48, v, x, top - part, wide, part); g.globalCompositeOperation = 'source-over';
      }
      if (n.wanted) { g.globalAlpha = 1; g.strokeStyle = t.ink; g.lineWidth = s.real ? 3 : 1.75; g.beginPath(); g.roundRect(x - 2, y - 2, wide + 4, deep + 8, 3); g.stroke(); }
      g.globalAlpha = 1;
    }
    const veil = g.createLinearGradient(0, 0, 0, 64); veil.addColorStop(0, 'rgba(9,8,9,1)'); veil.addColorStop(1, 'rgba(9,8,9,0)');
    g.fillStyle = veil; g.fillRect(0, 0, w, 64); // was von oben kommt, taucht aus dem Dunkel auf
    if (to > from) { g.globalCompositeOperation = 'screen'; g.drawImage(haze.c, from / 2, 0, (to - from) / 2, HAZE / 2, from, top - HAZE, to - from, HAZE); g.globalCompositeOperation = 'source-over'; }

    // Klaviatur im Dunkeln, darauf der Feuerschein
    const { H, l } = board, wanted = s.notes.filter((n) => n.wanted);
    g.drawImage(board.dark, 0, top - FELT, w, H);
    if (fx.glow && (burning.length || wanted.length)) {
      l.globalCompositeOperation = 'source-over'; l.globalAlpha = 1; l.fillStyle = '#000'; l.fillRect(0, 0, w, H); l.globalCompositeOperation = 'screen';
      for (const f of burning) add(l, fireOf(f.n.tone).lamp, f.x, FELT, 540 * U, 340, f.i * 0.75);
      for (const n of wanted) add(l, fireOf(n.tone).lamp, n.x + n.w / 2, FELT, 170 * U, 120, 0.1 + 0.2 * breath);
      l.globalAlpha = 1; l.globalCompositeOperation = 'multiply'; l.drawImage(board.flat, 0, 0, w, H);
      g.globalCompositeOperation = 'lighter'; g.drawImage(board.lit, 0, top - FELT, w, H); g.globalCompositeOperation = 'source-over';
    }
    for (const q of s.keys) if (s.down.has(q.pitch)) { keyPath(g, q, s); g.fillStyle = 'rgba(255,240,220,.2)'; g.fill(); }
    for (const f of burning) heat(g, s, f.n, f.off ? 0.8 : 0.72 + 0.4 * f.i, f.off ? clamp(f.i * 2.5) : 1);
    for (const n of s.notes) {
      if (n.wanted) { heat(g, s, n, 0.28 + 0.5 * breath); keyPath(g, n, s); g.strokeStyle = n.tone.ink; g.lineWidth = s.real ? 3 : 2; g.stroke(); }
      else if (n.next && !s.waiting) { const i = clamp(1 - (top - n.y) / 190); if (i > 0) heat(g, s, n, 0.34, 0.75 * i); }
    }

    // Zündstelle und Funken
    g.globalCompositeOperation = 'lighten';
    if (fx.glow) for (const f of burning) if (!f.off) add(g, fireOf(f.n.tone).core, f.x, top - 2, f.n.w * (f.n.black ? 3.6 : 2.6), 62 * Math.sqrt(U) * (0.7 + 0.5 * f.i), f.i);
    g.globalAlpha = 1; g.lineCap = 'round';
    const heaps = new Map(); // gleiche Farbe und Stärke in einem Zug
    sparks = sparks.filter((p) => {
      p.t += dt;
      const q = p.t / p.life;
      if (q >= 1) return false;
      p.vx = (p.vx + 60 * Math.sin(p.t * 0.006 + p.turn) * sec) * (1 - 1.5 * sec); p.vy = p.vy * (1 - 1.7 * sec) + 70 * sec; p.x += p.vx * sec; p.y += p.vy * sec;
      if (p.y > p.floor && p.vy > 0) { p.y = p.floor; p.vx *= 0.6; p.vy = 0; }
      const age = q < 0.25 ? 0 : q < 0.5 ? 1 : q < 0.78 ? 2 : 3, color = fireOf(p.tone).sparks[age], key = `${color}${p.big}`;
      if (!heaps.has(key)) heaps.set(key, { color, age, big: p.big, tone: p.tone, list: [] });
      heaps.get(key).list.push(p);
      return true;
    });
    for (const { color, age, big, tone, list } of heaps.values()) {
      g.strokeStyle = color; g.lineWidth = (big ? 2.25 : 1.2) * Math.sqrt(U); g.beginPath();
      for (const p of list) { g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 0.022 - 0.1, p.y - p.vy * 0.022); }
      g.stroke();
      if (big && age < 3) for (const p of list) add(g, fireOf(tone).core, p.x, p.y, 20 * U, 20 * U, 0.5 - age * 0.15);
      g.globalAlpha = 1;
    }
    g.globalCompositeOperation = 'source-over';
    wrongKeys(g, s); names(g, s); elsewhere(g, s);
  }

  /** Die Taste glüht durch wie erhitztes Metall: hinten am hellsten, vorn satter */
  function heat(g, s, n, i, alpha = 1) {
    const { top, tall } = s, deep = n.black ? tall * BLACK_DEEP : tall, t = s.real ? 4 : 2.5, shade = g.createLinearGradient(0, top, 0, top + deep);
    for (const [o, v] of n.black ? [[0, 1.5], [0.35, 0.85], [1, 0.5]] : [[0, 1.7], [0.3, 0.9], [0.75, 0.56], [1, 0.46]]) shade.addColorStop(o, rgb(film(n.tone, v * i)));
    g.save(); g.globalAlpha = alpha; keyPath(g, n, s); g.fillStyle = shade; g.fill(); g.clip();
    g.fillStyle = n.black ? 'rgba(0,0,0,.34)' : 'rgba(0,0,0,.26)'; g.fillRect(n.x, top, t, deep); g.fillRect(n.x + n.w - t, top, t, deep);
    if (n.black) { g.fillRect(n.x, top + deep - t * 2.4, n.w, t * 2.4); g.fillStyle = rgb(film(n.tone, 1.3 * i), 0.8); g.fillRect(n.x + t, top + deep - t * 2.4 - 1, n.w - 2 * t, 1); } else { g.fillStyle = 'rgba(0,0,0,.4)'; g.fillRect(n.x, top + tall - 3, n.w, 3); }
    g.restore();
  }

  return { paint, clear() { sparks = []; smoke = []; after = []; seen.clear(); } };
}
