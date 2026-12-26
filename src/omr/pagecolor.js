/**
 * Farbe einer Seite neben dem Graubild: Gelesen wird grau, gezeigt wird mit Farbe, damit Eintragungen
 * in der PDF (Fingersätze, Pedal, Markierungen) erkennbar bleiben. Die Helligkeit steht schon im
 * Graubild; hier liegen nur die Farbanteile (Cb, Cr) in halber Auflösung, wie bei JPEG. Das kostet
 * ein halbes Byte je Pixel, und nur bei Seiten, auf denen es Farbe gibt. Läuft ohne DOM.
 */

const COLORED = 30;   // Abstand zwischen stärkstem und schwächstem Kanal: darunter gilt ein Pixel als grau
const MIN_PIXELS = 20; // so viele farbige Pixel braucht eine Seite

/**
 * @param {Uint8ClampedArray|Uint8Array} rgba  deckende Bildpunkte (Canvas mit weißem Grund)
 * @returns {{cb:Uint8ClampedArray, cr:Uint8ClampedArray}|null}  null: Seite ohne Farbe
 */
export function pageColor(rgba, width, height) {
  let colored = 0;
  for (let i = 0; i < rgba.length && colored < MIN_PIXELS; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > COLORED) colored++;
  }
  if (colored < MIN_PIXELS) return null;
  const w = (width + 1) >> 1, h = (height + 1) >> 1;
  const cb = new Uint8ClampedArray(w * h), cr = new Uint8ClampedArray(w * h);
  for (let y = 0, j = 0; y < h; y++) for (let x = 0; x < w; x++, j++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let v = 2 * y; v < Math.min(height, 2 * y + 2); v++) for (let u = 2 * x; u < Math.min(width, 2 * x + 2); u++, n++) {
      const i = 4 * (v * width + u);
      r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
    }
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    cb[j] = 128 + (0.564 * (b - lum)) / n;
    cr[j] = 128 + (0.713 * (r - lum)) / n;
  }
  return { cb, cr };
}

/**
 * Graubild und Farbe → RGBA.
 * @param {{data:Uint8Array, width:number, height:number}} gray
 * @param {{cb:Uint8ClampedArray, cr:Uint8ClampedArray}|null} color  null: nur grau
 * @param {Uint8ClampedArray} out  Ziel, 4 Byte je Pixel
 */
export function paintPage(gray, color, out) {
  const { data, width, height } = gray, w = (width + 1) >> 1;
  for (let y = 0, i = 0, j = 0; y < height; y++) for (let x = 0; x < width; x++, i++, j += 4) {
    const lum = data[i];
    if (color) {
      const k = (y >> 1) * w + (x >> 1), cb = color.cb[k] - 128, cr = color.cr[k] - 128;
      out[j] = lum + 1.403 * cr; out[j + 1] = lum - 0.344 * cb - 0.714 * cr; out[j + 2] = lum + 1.773 * cb;
    } else out[j] = out[j + 1] = out[j + 2] = lum;
    out[j + 3] = 255;
  }
  return out;
}
