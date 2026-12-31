/**
 * Leggio – Farben für „Fallende Tasten“. Je Hand eine Farbe; daraus entsteht alles andere: die Töne für weiße und schwarze Tasten,
 * der matte Balken, sein Rand, die Schrift und das Licht. So passt auch eine selbst gewählte Farbe zu allem.
 */

/** Vorschläge: rechte Hand, linke Hand. Der Name steht in der Oberfläche */
export const PALETTES = {
  glut: ['#e0843f', '#3cbba0'],
  gold: ['#e8b33c', '#9364f0'],
  mohn: ['#ea5a45', '#4d74f2'],
  rose: ['#ee7fae', '#7a9a3c'],
  mond: ['#ece1cc', '#7d92bd'],
};
/** Weitere Notenzeilen, etwa Gesang */
const MORE = ['#d9c46a', '#c77fd6'];

export const isColor = (c) => /^#[0-9a-f]{6}$/i.test(c);
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const rgb = (c, a = 1) => `rgba(${c.map((v) => Math.round(v)).join()},${a})`;

/** @returns {[number, number, number]}  Farbton in Grad, Sättigung und Helligkeit 0..1 */
export function toHsl(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2;
  const h = !d ? 0 : hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
}
export function fromHsl(h, s, l) {
  const a = s * Math.min(l, 1 - l), f = (n) => { const k = (n + (((h % 360) + 360) % 360) / 30) % 12; return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
  return [f(0), f(8), f(4)];
}

/**
 * Licht je Kanal zu einer Farbe wie auf Film: Heller heißt heißer und endet bei `max`, nie bei Weiß.
 * @param {{light:number[], max:number[]}} tone  @param {number} i  Stärke
 */
export const film = (tone, i) => tone.light.map((c, j) => tone.max[j] * (1 - Math.exp(-c * i * 250 / tone.max[j])));

/** Ein Ton: `black` für schwarze Tasten, dort tiefer, etwas verschoben und als Balken fast nur Rand */
function toneOf(hex, black, turn) {
  const [h0, s0, l0] = toHsl(hex), h = black ? h0 + turn : h0, s = Math.min(1, s0), dim = clamp((l0 - 0.25) / 0.4, 0.55, 1);
  const pure = fromHsl(h, s, 0.5 + 0.35 * (1 - s)).map((v) => v / 255), power = black ? 2.1 : 2.4;
  return {
    light: pure.map((v) => Math.max(0.06, power * v ** 1.6)), max: fromHsl(h, Math.min(1, s * 1.05), black ? 0.63 : 0.71),
    body: black ? fromHsl(h, s * 0.62, 0.115) : fromHsl(h, s * 0.62, 0.37 * dim + 0.03), rim: black ? fromHsl(h, s * 0.72, 0.46) : fromHsl(h, s * 0.8, 0.63 * dim),
    ink: rgb(fromHsl(h, Math.min(1, s * 1.1), black ? 0.74 : 0.79)),
    flat: black ? fromHsl(h, s * 0.85, clamp(l0 - 0.16, 0.3, 0.5)) : fromHsl(h, s * 0.95, clamp(l0 + 0.06, 0.45, 0.86)),
  };
}
/** Der erste Vorschlag ist von Hand abgestimmt: rechts Kupferglut, links die grüne Flamme von Kupfersalz */
const FINE = [
  { white: { light: [2.6, 0.95, 0.16], max: [250, 192, 96], body: [150, 84, 48], rim: [222, 144, 88], ink: '#ffc68c', flat: [236, 152, 82] }, black: { light: [2.4, 0.52, 0.07], max: [250, 158, 66], body: [48, 19, 12], rim: [202, 82, 42], ink: '#ff9f74', flat: [186, 78, 38] } },
  { white: { light: [0.2, 1.32, 0.92], max: [126, 238, 200], body: [40, 106, 92], rim: [96, 190, 162], ink: '#9fe9cf', flat: [86, 200, 166] }, black: { light: [0.08, 0.9, 0.96], max: [104, 212, 218], body: [8, 35, 38], rim: [40, 142, 148], ink: '#8fdcdc', flat: [30, 122, 130] } },
];
const cache = new Map(PALETTES.glut.map((hex, i) => [`${hex}|${i === 1}`, FINE[i]]));
/** @returns {{white:object, black:object}}  dieselben Objekte für dieselbe Farbe, damit das Bild sein vorgemaltes Licht daran merken kann */
export function handTones(hex, left = false) {
  const key = `${hex}|${left}`;
  if (!cache.has(key)) {
    if (cache.size > 40) for (const old of [...cache.keys()].slice(FINE.length, 20)) cache.delete(old); // beim Ziehen im Farbwähler kommen viele
    const turn = left || toHsl(hex)[0] > 270 ? 16 : -12;
    cache.set(key, { white: toneOf(hex, false, turn), black: toneOf(hex, true, turn) });
  }
  return cache.get(key);
}
/** Die beiden gewählten Farben. @param {{colors:string, right:string, left:string}} look */
export const pairOf = (look) => PALETTES[look.colors] || [look.right, look.left];
/** Farbe der n-ten Notenzeile: rechts, links, dann weitere */
export const lineColor = (look, i) => (i < 2 ? pairOf(look)[i] : MORE[i % MORE.length]);

/** Sind sich zwei Farben zu ähnlich, um die Hände zu unterscheiden? Auch für Augen, die Rot und Grün nicht trennen */
export function tooClose(a, b) {
  const lab = (hex, weak) => {
    let [r, g, u] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    if (weak) [r, g, u] = [0.367 * r + 0.861 * g - 0.228 * u, 0.28 * r + 0.673 * g + 0.047 * u, -0.012 * r + 0.043 * g + 0.969 * u].map((v) => clamp(v)); // Deuteranopie nach Machado 2009
    const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * u), m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * u), s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * u); // OKLab
    return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  };
  return [false, true].some((weak) => { const p = lab(a, weak), q = lab(b, weak); return Math.hypot(...p.map((v, i) => v - q[i])) < 0.1; });
}
