/**
 * Leggio – Zuschnitt der Seiten: welcher Teil einer Seite zu sehen ist (rein rechnend, auch in Node).
 *
 * Gespeichert wird nur der Rahmen, je Seite [links, oben, rechts, unten] in Seitenanteilen. PDF, Takte und Eintragungen bleiben,
 * wie sie sind, darum lässt er sich jederzeit ändern oder wieder wegnehmen.
 *
 * @typedef {[number, number, number, number]} Box
 * @typedef {Object<number, Box>} Crop  Seite (ab 1) → Rahmen; fehlt eine Seite, ist sie ganz zu sehen
 */

export const WHOLE = Object.freeze([0, 0, 1, 1]);
export const MIN_W = 0.2, MIN_H = 0.08; // kleiner wird ein Rahmen nicht, sonst wäre er nicht mehr zu greifen
const MAX_PAGES = 2000;

const r4 = (v) => Math.round(v * 1e4) / 1e4;
const whole = (b) => b[0] <= 0.002 && b[1] <= 0.002 && b[2] >= 0.998 && b[3] >= 0.998;

/** Geprüfter Zuschnitt ohne ganze Seiten; null = nichts zugeschnitten (oder unbrauchbar). @returns {Crop|null} */
export function normalizeCrop(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [k, b] of Object.entries(raw).slice(0, MAX_PAGES)) {
    if (!/^[1-9]\d{0,3}$/.test(k) || !Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) continue;
    const box = b.map((v) => r4(Math.max(0, Math.min(1, v))));
    if (box[2] - box[0] < MIN_W - 1e-6 || box[3] - box[1] < MIN_H - 1e-6 || whole(box)) continue;
    out[k] = box;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Rahmen aus den gefundenen Notenzeilen vorschlagen. Links bleibt Platz für Klammer und Taktnummern. Beginnen die Noten erst
 * weit unten, steht darüber wohl eine Überschrift: Dann bleibt die Seite oben ganz. Seiten ohne Noten schlägt er nicht vor.
 * @param {import('./layout.js').MeasureLayout|null} layout  @returns {Crop}
 */
export function suggestCrop(layout) {
  const out = {};
  for (const s of layout?.systems || []) {
    const sx = s.spacingX || s.spacing, b = [s.x0 - 5 * sx, s.top - 7 * s.spacing, s.x1 + 2.5 * sx, s.bottom + 7 * s.spacing];
    b[1] = Math.min(b[1], s.bandTop - 0.5 * s.spacing); b[3] = Math.max(b[3], s.bandBottom + 0.5 * s.spacing);
    const o = out[s.page];
    out[s.page] = o ? [Math.min(o[0], b[0]), Math.min(o[1], b[1]), Math.max(o[2], b[2]), Math.max(o[3], b[3])] : b;
  }
  const first = {};
  for (const s of layout?.systems || []) first[s.page] = Math.min(first[s.page] ?? 1, s.top);
  for (const [p, b] of Object.entries(out)) if (first[p] > 0.2) b[1] = 0;
  return normalizeCrop(out) || {};
}

/** Layout für die Anzeige: Kein Zeilenband reicht über den Rahmen hinaus. Notenlinien schneidet er nie an. */
export function cropLayout(layout, crop) {
  if (!layout || !crop) return layout;
  const fit = (s, top, bottom) => {
    const b = crop[s.page];
    return b ? [Math.min(s.top - s.spacing, Math.max(top, b[1])), Math.max(s.bottom + s.spacing, Math.min(bottom, b[3]))] : [top, bottom];
  };
  const systems = layout.systems.map((s) => { const [bandTop, bandBottom] = fit(s, s.bandTop, s.bandBottom); return { ...s, bandTop, bandBottom }; });
  const cut = layout.cut?.bands ? { ...layout.cut, bands: layout.cut.bands.map((b, k) => { if (!b) return b; const [top, bottom] = fit(layout.systems[k], b.top, b.bottom); return { ...b, top, bottom }; }) } : layout.cut;
  // Alles andere bleibt mit dem Original verbunden: Wo die Schläge stehen, wird oft erst später gefunden
  return Object.assign(Object.create(layout), { systems }, cut && { cut });
}

/** Eine Ecke (0 = links oben, im Uhrzeigersinn) an eine neue Stelle ziehen. @returns {Box} */
export function dragCorner([x0, y0, x1, y1], corner, x, y) {
  const left = corner === 0 || corner === 3, top = corner < 2;
  return [
    left ? Math.max(0, Math.min(x1 - MIN_W, x)) : x0, top ? Math.max(0, Math.min(y1 - MIN_H, y)) : y0,
    left ? x1 : Math.min(1, Math.max(x0 + MIN_W, x)), top ? y1 : Math.min(1, Math.max(y0 + MIN_H, y)),
  ];
}
