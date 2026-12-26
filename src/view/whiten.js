/**
 * Graues oder vergilbtes Papier in Scans aufhellen: Die Seite wird durch die Farbe ihres Papiers geteilt,
 * danach ist das Papier weiß, und das Blatt in der Spielansicht gibt ihm seinen Ton (styles.css, --grain).
 * Schatten am Falz verschwinden mit, weil die Papierfarbe in groben Feldern gemessen wird. Nur für die
 * Anzeige; gelesen wird aus der PDF selbst. Läuft im Worker und ohne DOM.
 */

const SIDE = 160;          // so klein wird die Seite zum Messen (längere Kante)
const FIELD = 10;          // Feld der Papierkarte in Messpunkten
const NEAR = 34;           // so weit darf Papier von der Papierfarbe der Seite abweichen (0..255)
const DARKEST = 120;       // dunkler ist es kein Papier, sondern ein Bild oder ein dunkler Einband
const WHITE = 251;         // ab hier ist nichts zu tun

/**
 * @param {Uint8ClampedArray} rgba  kleine Fassung der Seite, deckend
 * @returns {{w:number, h:number, rgba:Uint8ClampedArray}|null}  Papierfarbe je Feld; null: Seite bleibt, wie sie ist
 */
export function paperMap(rgba, width, height) {
  const lum = (i) => 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  // häufigste Helligkeit = Papier
  const count = new Uint32Array(256);
  for (let i = 0; i < rgba.length; i += 4) count[Math.round(lum(i))]++;
  let paper = 0, best = 0;
  for (let v = DARKEST; v < 256; v++) {
    let n = 0;
    for (let k = Math.max(0, v - 4); k <= Math.min(255, v + 4); k++) n += count[k];
    if (n >= best) { best = n; paper = v; }
  }
  /** Mittlere Farbe der Punkte, die zum Papier gehören */
  const mean = (x0, y0, x1, y1) => {
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = 4 * (y * width + x);
      if (Math.abs(lum(i) - paper) > NEAR) continue;
      r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
    }
    return { n, color: n ? [r / n, g / n, b / n] : null };
  };
  const all = mean(0, 0, width, height);
  if (all.n < 0.5 * width * height) return null; // kein Notenblatt: Foto, farbiger Einband
  if (Math.min(...all.color) >= WHITE) return null;
  const w = Math.max(1, Math.round(width / FIELD)), h = Math.max(1, Math.round(height / FIELD)), out = new Uint8ClampedArray(4 * w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x0 = Math.floor((i * width) / w), x1 = Math.floor(((i + 1) * width) / w), y0 = Math.floor((j * height) / h), y1 = Math.floor(((j + 1) * height) / h);
    const m = mean(x0, y0, x1, y1);
    out.set(m.n > 0.25 * (x1 - x0) * (y1 - y0) ? m.color : all.color, 4 * (j * w + i));
    out[4 * (j * w + i) + 3] = 255;
  }
  return { w, h, rgba: out };
}

/** Papier einer fertig gezeichneten Seite weiß machen. */
export function whiten(canvas) {
  const k = Math.min(1, SIDE / Math.max(canvas.width, canvas.height)), w = Math.max(1, Math.round(canvas.width * k)), h = Math.max(1, Math.round(canvas.height * k));
  const small = new OffscreenCanvas(w, h), sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(canvas, 0, 0, w, h);
  const map = paperMap(sctx.getImageData(0, 0, w, h).data, w, h);
  if (!map) return;
  // „color-dodge“ mit der umgekehrten Papierfarbe rechnet Seite ÷ Papier, je Farbkanal. Vier Prozent mehr
  // schlucken das Rauschen im Papier
  const inverse = map.rgba.map((v, i) => (i % 4 === 3 ? 255 : 255 - v * 0.96));
  const field = new OffscreenCanvas(map.w, map.h);
  field.getContext('2d').putImageData(new ImageData(inverse, map.w, map.h), 0, 0);
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'color-dodge';
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(field, 0, 0, canvas.width, canvas.height);
  ctx.restore();
}
