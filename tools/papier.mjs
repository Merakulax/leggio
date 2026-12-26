/**
 * Zeichnet die beiden Kacheln für Blatt und Untergrund in der Spielansicht: node tools/papier.mjs
 *   icons/papier.png  Papierkorn: ein brauner Ton mit wechselnder Deckkraft, liegt über dem Notenbild (styles.css, --grain)
 *   icons/holz.png    dunkles Holz, auf dem das Blatt liegt (--desk)
 * Beide setzen sich nach allen Seiten nahtlos fort. Gleicher Aufruf, gleiches Bild.
 */
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

function random(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Weiches Rauschen (-1..1) mit nx × ny Stützstellen auf der Kachel, am Rand umlaufend. x, y in 0..1 */
function noise(nx, ny, seed) {
  const rnd = random(seed), grid = Float32Array.from({ length: nx * ny }, () => rnd() * 2 - 1), ease = (t) => t * t * (3 - 2 * t);
  const wrap = (i, n) => ((i % n) + n) % n;
  return (x, y) => {
    const u = x * nx, v = y * ny, i = Math.floor(u), j = Math.floor(v), a = ease(u - i), b = ease(v - j);
    const at = (p, q) => grid[wrap(j + q, ny) * nx + wrap(i + p, nx)];
    return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b;
  };
}

/** PNG mit Palette. palette: [[r, g, b, a]], pixels: Index je Bildpunkt */
function png(size, palette, pixels) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13), raw = Buffer.alloc(size * (size + 1));
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 3, 0, 0, 0], 8);
  for (let y = 0; y < size; y++) raw.set(pixels.subarray(y * size, (y + 1) * size), y * (size + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('PLTE', Buffer.from(palette.flatMap((c) => c.slice(0, 3)))),
    chunk('tRNS', Buffer.from(palette.map((c) => c[3]))), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const LEVELS = 32;
/** f(x, y) → 0..1, auf LEVELS Stufen gerundet */
function tile(size, f) {
  const px = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) px[y * size + x] = Math.round(Math.max(0, Math.min(1, f(x / size, y / size))) * (LEVELS - 1));
  return px;
}

function paper(size = 512) {
  // Höhenbild aus Wolken und Fasern, schräg beleuchtet: so entsteht das Korn von Büttenpapier
  const cloud = noise(5, 5, 1), pulp = noise(64, 64, 2), grit = noise(170, 170, 3), H = new Float32Array(size * size), rnd = random(4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) H[y * size + x] = 1.5 * pulp(x / size, y / size) + 0.55 * grit(x / size, y / size);
  for (let n = 0; n < 420; n++) { // kurze, leicht gebogene Fasern
    let x = rnd() * size, y = rnd() * size, dir = rnd() * 2 * Math.PI;
    const bend = (rnd() - 0.5) * 0.09, up = 0.5 + rnd() * 0.6;
    for (let k = 14 + rnd() * 34; k > 0; k--, dir += bend) { x += Math.cos(dir); y += Math.sin(dir); H[(Math.floor(y + size) % size) * size + (Math.floor(x + size) % size)] += up; }
  }
  const at = (x, y) => H[((y + size) % size) * size + ((x + size) % size)];
  const px = tile(size, (u, v) => {
    const x = Math.round(u * size), y = Math.round(v * size);
    return 0.45 + 0.21 * (at(x + 1, y + 1) - at(x - 1, y - 1)) + 0.1 * cloud(u, v);
  });
  return png(size, Array.from({ length: LEVELS }, (_, i) => [196, 126, 20, Math.round(4 + (27 * i) / (LEVELS - 1))]), px);
}

function wood(size = 512) {
  // Maserung läuft waagerecht: Rauschen, das in x-Richtung weit gestreckt ist, dazu feine Poren
  const warp = noise(3, 5, 11), ring = noise(2, 26, 12), vein = noise(4, 110, 13), pore = noise(26, 256, 14);
  const px = tile(size, (u, v) => {
    const w = v + 0.02 * warp(u, v);
    return 0.45 + 0.26 * ring(u, w) + 0.2 * vein(u, w) + 0.14 * pore(u, v);
  });
  const dark = [22, 16, 12], bright = [58, 42, 31];
  return png(size, Array.from({ length: LEVELS }, (_, i) => [...dark.map((d, k) => Math.round(d + ((bright[k] - d) * i) / (LEVELS - 1))), 255]), px);
}

for (const [name, data] of [['papier', paper()], ['holz', wood()]]) {
  writeFileSync(new URL(`../icons/${name}.png`, import.meta.url), data);
  console.log(`icons/${name}.png ${Math.round(data.length / 1024)} KB`);
}
