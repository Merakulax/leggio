/**
 * Leggio – ein Foto aus der Nähe einem Takt der Seite zuordnen („Takt genauer scannen“). Ohne DOM (Node und Browser).
 *
 * Das Foto zeigt eine Notenzeile oder ein Stück davon, vielleicht auch Teile der Zeilen darüber und darunter. Gesucht ist, wo
 * darauf der Takt liegt, der auf der Seite schon einen Kasten hat. Beide Bilder werden dafür auf denselben Linienabstand gebracht
 * und die Notenzeilen gegeneinander geschoben, bis die Druckerschwärze übereinanderliegt. Gelesen wird danach mit homr.
 *
 * Bilder sind { data: Uint8Array (grau), width, height }, Zeilen (`sys`) und Notenzeilen (`staves`) wie aus staffdetect.js.
 */
import { staffAt } from '../omr/staffdetect.js';

const UNIT = 6;            // Pixel je Linienabstand im Vergleichsbild
const OVER = 2.5;          // Linienabstände über und unter jeder Notenzeile, die mitzählen
export const MATCH = { min: 0.45, margin: 0.06 }; // so ähnlich muss die Stelle sein, und um so viel besser als jede andere

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Vergleichsbild einer Zeile: je Notenzeile ein Band, Linienabstand UNIT, ohne die Notenlinien selbst (Mittel je Reihe abgezogen). */
function profile(img, sys, staves, stretch = 1) {
  const list = sys.staffIdx.map((k) => staves[k]), s = list.reduce((a, t) => a + t.spacing, 0) / list.length;
  const step = s / UNIT / stretch, w = Math.max(1, Math.round((sys.x1 - sys.x0) / step)), band = Math.round((4 + 2 * OVER) * UNIT), h = band * list.length, d = new Float32Array(w * h);
  list.forEach((st, k) => {
    for (let x = 0; x < w; x++) {
      const px = sys.x0 + (x + 0.5) * step, top = staffAt(st, px).top - OVER * st.spacing, X = clamp(Math.round(px), 0, img.width - 1);
      for (let y = 0; y < band; y++) {
        const Y = Math.round(top + ((y + 0.5) * st.spacing) / UNIT);
        d[(k * band + y) * w + x] = Y >= 0 && Y < img.height ? 255 - img.data[Y * img.width + X] : 0;
      }
    }
  });
  const soft = new Float32Array(w * h); // etwas verwischen, damit ein, zwei Pixel Versatz nicht zählen
  for (let y = 0; y < h; y++) {
    let mean = 0;
    for (let x = 0; x < w; x++) { let v = 0, n = 0; for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) { v += d[yy * w + xx]; n++; } soft[y * w + x] = v / n; mean += v / n / w; }
    for (let x = 0; x < w; x++) soft[y * w + x] -= mean;
  }
  return { d: soft, w, h, step };
}

/** Ähnlichkeit (−1 bis 1) von b gegen a, wenn b um `off` Spalten nach rechts rückt. */
function likeness(a, b, off, skip) {
  const x0 = Math.max(0, off), x1 = Math.min(a.w, b.w + off);
  let ab = 0, aa = 0, bb = 0;
  for (let y = 0; y < a.h; y += skip) for (let x = x0, i = y * a.w + x0, j = y * b.w + x0 - off; x < x1; x += skip, i += skip, j += skip) { ab += a.d[i] * b.d[j]; aa += a.d[i] ** 2; bb += b.d[j] ** 2; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

/**
 * Wo auf dem Foto liegt diese Zeile der Seite?
 * @param {{img:object, sys:object, staves:object[]}} page
 * @param {{img:object, staves:object[]}} photo  Notenzeilen von oben nach unten
 * @param {{x0:number, x1:number}} box  der gesuchte Takt; er muss ganz auf dem Foto sein
 * @returns {{sys:object, at:(x:number)=>number, score:number}|{problem:'other'|'cut'|'lines'}}
 *   at: x auf der Seite → x auf dem Foto; problem: andere Stelle, Takt abgeschnitten, keine passenden Notenlinien
 */
export function locate(page, photo, box) {
  // Angeschnittene Zeilen darüber und darunter bringen die Zuordnung der Notenzeilen durcheinander: alle Nachbarn durchprobieren
  const n = page.sys.staffIdx.length, fits = photo.staves.slice(n - 1).map((_, i) => {
    const staffIdx = Array.from({ length: n }, (_, k) => i + k), list = staffIdx.map((k) => photo.staves[k]);
    return { staffIdx, x0: Math.min(...list.map((t) => t.x0)), x1: Math.max(...list.map((t) => t.x1)), top: list[0].top, bottom: list[n - 1].bottom };
  });
  if (!fits.length) return { problem: 'lines' };
  const found = [];
  for (const sys of fits) {
    let best = null;
    const whole = profile(photo.img, sys, photo.staves);
    // Fotos aus der Nähe sind in der Breite leicht gestaucht oder gedehnt
    for (let stretch = 0.88; stretch <= 1.121; stretch += 0.02) {
      const a = profile(page.img, page.sys, page.staves, stretch), least = Math.min(a.w, whole.w, 14 * UNIT) * 0.8;
      for (let off = -whole.w; off < a.w; off += 2) {
        if (Math.min(a.w, whole.w + off) - Math.max(0, off) < least) continue;
        const score = likeness(a, whole, off, 3);
        if (!best || score > best.score) best = { score, off, stretch, a };
      }
    }
    if (!best) continue;
    for (let off = best.off - 3; off <= best.off + 3; off++) { const score = likeness(best.a, whole, off, 1); if (score > (best.fine ?? -1)) { best.fine = score; best.offFine = off; } }
    const { a, offFine } = best;
    found.push({ sys, score: best.fine, at: (x) => sys.x0 + ((x - page.sys.x0) / a.step - offFine) * whole.step });
  }
  found.sort((p, q) => q.score - p.score);
  const [top, next] = found;
  if (!top || top.score < MATCH.min || (next && top.score - next.score < MATCH.margin)) return { problem: 'other', scores: found.map((f) => f.score) };
  const s = photo.staves[top.sys.staffIdx[0]].spacing;
  if (top.at(box.x0) < top.sys.x0 - 1.5 * s || top.at(box.x1) > top.sys.x1 + 1.5 * s) return { problem: 'cut' };
  return top;
}

/** Ausschnitt [x0, x1) × [y0, y1) in anderer Größe an die Stelle atX, atY legen. */
function cut(img, x0, x1, y0, y1, scale, into, atX, atY) {
  const w = Math.round((x1 - x0) * scale), h = Math.round((y1 - y0) * scale);
  for (let y = 0; y < Math.min(h, into.height - atY); y++) for (let x = 0; x < w; x++) {
    const sx = x0 + (x + 0.5) / scale - 0.5, sy = y0 + (y + 0.5) / scale - 0.5, fx = Math.floor(sx), fy = Math.floor(sy), X = atX + x;
    if (X < 0 || X >= into.width || fy < 0 || fy >= img.height - 1 || fx < 0 || fx >= img.width - 1) continue;
    const i = fy * img.width + fx, a = sx - fx, b = sy - fy, v = (img.data[i] * (1 - a) + img.data[i + 1] * a) * (1 - b) + (img.data[i + img.width] * (1 - a) + img.data[i + img.width + 1] * a) * b;
    into.data[(y + atY) * into.width + X] = v;
  }
}

/** So groß stehen die Noten in den Bildern für homr, in Pixeln je Linienabstand: wie auf einer gewöhnlichen Seite. */
const READ = 16, AROUND = 6, EDGE = 4;
/** Auf einem kleineren Blatt findet homr oft keine Notenzeilen, selbst wenn sie groß und klar daraufstehen (gemessen: 600 × 450). */
const SHEET = [1800, 1200];

/**
 * Das Bild zum Lesen: die ganze Zeile vom Foto. Fehlt darauf der Zeilenanfang, kommt er mit Schlüssel und Vorzeichen von der Seite.
 * @param {object} o
 * @param {{img, sys, staves}} o.page
 * @param {{img, staves}} o.photo
 * @param {{sys, at}} o.place  aus locate
 * @param {{x0:number, x1:number}[]} o.boxes  Takte dieser Zeile auf der Seite, von links
 * @param {number} o.index  der gesuchte darin
 * @param {number} o.headerX1  Ende des Zeilenkopfs auf der Seite (vor der ersten Note)
 * @param {(i:number) => boolean} [o.sameAsStart]  Gelten vor diesem Takt noch Schlüssel und Vorzeichen des Zeilenanfangs? Sonst kommt
 *   alles davor von der Seite, damit der Wechsel zu sehen ist
 * @param {boolean} [o.alone]  nur diesen Takt mit Zeilenkopf statt der ganzen Zeile
 * @returns {{img:object, first:number, count:number, start:boolean}} first: Takt der Zeile, mit dem das Bild beginnt, count: wie viele
 *   darauf sind, start: Schlüssel und Vorzeichen am Zeilenanfang stammen vom Foto
 */
export function readingStrip({ page, photo, place, boxes, index, headerX1, sameAsStart = () => true, alone = false }) {
  const { sys, at } = place, s = photo.staves[sys.staffIdx[0]].spacing, k = READ / s;
  const inPhoto = boxes.map((b) => at(b.x0) >= sys.x0 - 1.5 * s && at(b.x1) <= sys.x1 + 1.5 * s);
  let a = index, z = index;
  if (!alone) { while (a > 0 && inPhoto[a - 1]) a--; while (z < boxes.length - 1 && inPhoto[z + 1]) z++; }
  const start = a === 0 && at(page.sys.x0) >= sys.x0 - 1.5 * s; // der Zeilenanfang ist selbst auf dem Foto
  const lead = !start && a > 0 && !sameAsStart(a), from = lead ? boxes[a].x0 + 0.4 * page.staves[page.sys.staffIdx[0]].spacing : headerX1;
  // Mit fremdem Zeilenkopf erst hinter dem Taktstrich beginnen, sonst zählt homr einen leeren Takt davor
  const y0 = sys.top - AROUND * s, y1 = sys.bottom + AROUND * s, x0 = start ? sys.x0 - 1.5 * s : at(a ? boxes[a].x0 : headerX1) + (a ? 0.4 * s : 0), x1 = Math.min(photo.img.width, at(boxes[z].x1) + 0.6 * s);
  const ps = page.staves[page.sys.staffIdx[0]].spacing, pk = READ / ps, head = start ? 0 : Math.round((from - page.sys.x0 + 1.5 * ps) * pk), edge = EDGE * READ, tall = Math.round((y1 - y0) * k);
  const img = { width: Math.max(SHEET[0], Math.round((x1 - x0) * k) + head + 2 * edge), height: Math.max(SHEET[1], tall + 2 * edge), data: null };
  img.data = new Uint8Array(img.width * img.height).fill(255);
  if (head) cut(page.img, page.sys.x0 - 1.5 * ps, from, page.sys.top - AROUND * ps, page.sys.top - AROUND * ps + tall / pk, pk, img, edge, edge);
  cut(photo.img, x0, x1, y0, y1, k, img, edge + head, edge);
  return { img, first: lead ? 0 : a, count: z - (lead ? 0 : a) + 1, start };
}
