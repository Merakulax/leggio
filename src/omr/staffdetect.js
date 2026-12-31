/**
 * Leggio – Notenlinien, Systeme und Taktstriche in einem Seitenbild finden.
 *
 * Klassische Bildverarbeitung ohne KI, schnell und deterministisch. Sie liefert das Gerüst, auf das
 * das Overlay die erkannten Noten legt (Takt → Kasten, Tonhöhe → Höhe auf den Linien), und eine
 * billige Pixelprüfung pro Note, bevor überhaupt ein Sprachmodell gefragt wird.
 *
 * Eingabe ist ein Graustufenbild (0 = schwarz, 255 = weiß). Alle Koordinaten in Pixeln dieses
 * Bildes; `normalizePage` rechnet auf Seitenanteile 0..1 um.
 *
 * Für Scans ausgelegt: Notenlinien werden in schmalen Streifen gesucht und von links nach rechts
 * verfolgt, dürfen also schief oder gewellt sein (bis etwa 4°). Senkrechte Striche werden entlang der
 * örtlichen Neigung geprüft. Jede Notenzeile trägt ihren Verlauf in `curve`; `staffAt(zeile, x)` gibt
 * die Linienhöhen an einer Stelle.
 *
 * Die Schwellen stehen in DETECT und sind mit tools/takterkennung.mjs auf den Trainingsstücken des
 * Eval-Korpus eingestellt (Messwerte und Vorgehen: docs/TAKTERKENNUNG.md).
 *
 * Grenzen (ehrlich): handgezogene Linien, sehr lückenhafte Notenlinien und Taktstriche, die im Druck
 * unterbrochen sind, können weiter falsche oder fehlende Takte ergeben. Läuft ohne DOM in Node und
 * im Browser.
 */

/**
 * RGBA (Canvas-ImageData) → Graustufen.
 * @param {Uint8ClampedArray|Uint8Array} rgba
 */
export function toGray(rgba, width, height) {
  const g = new Uint8Array(width * height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) {
    const a = rgba[i + 3] / 255;
    const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    g[j] = Math.round(lum * a + 255 * (1 - a)); // transparent = weiß
  }
  return g;
}

const INKED = 40; // Abstand zwischen stärkstem und schwächstem Kanal: darüber ist es Farbe und kein grauer Druck
const MOSTLY = 0.4; // Ist mehr als dieser Anteil der dunklen Pixel farbig, sind die Noten selbst farbig gedruckt oder vergilbt
/**
 * Das Graubild zum Lesen ohne farbige Eintragungen (Fingersätze, Bögen, Pedal): Buntes wird weiß.
 * @returns {Uint8Array} neues Bild; `gray` bleibt, wie es ist. Bei farbigem Notendruck `gray` selbst
 */
export function withoutColor(rgba, gray) {
  const g = Uint8Array.from(gray);
  let dark = 0, gone = 0;
  for (let i = 0, j = 0; j < g.length; i += 4, j++) {
    const seen = gray[j] < 200;
    if (seen) dark++;
    if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) <= INKED) continue;
    g[j] = 255;
    if (seen) gone++;
  }
  return gone > MOSTLY * dark ? gray : g;
}

const DARK = 150; // Pixelprüfung der Notenköpfe

/** Schwellen der Seitenanalyse. Längen in Linienabständen, Anteile 0..1. */
export const DETECT = {
  dark: 200, // heller als bei den Köpfen: dünne Linien werden beim Verkleinern grau
  // Notenzeilen
  stripWidth: 4, stripStep: 2, // Streifen für die Linienverfolgung
  lineMin: 0.5, // mittlere Schwärzung der fünf Linien, ab der ein Streifen für eine Zeile spricht
  betweenWeight: 0.5, // Abzug für Schwärzung zwischen den Linien (Text, Balken, Bilder)
  staffScore: 0.25, staffMean: 0.62, // Mindestgüte einer verfolgten Zeile (Summe bzw. Mittel)
  staffMinLen: 14, staffRelLen: 0.3, // Mindestlänge, auch relativ zu den übrigen Zeilen der Seite
  extentCover: 0.45, extentGap: 3, // linkes/rechtes Ende: Deckung im Fenster, überbrückbare Lücke
  // Systeme
  braceDark: 0.75, throughDark: 0.85, throughCount: 2, staffGapMax: 30,
  // Taktstriche: Punktzahl aus Merkmalen, siehe barlineScore
  barMin: 0.72, barMaxWidth: 1.6, barMerge: 1.3,
  scoreMin: 0.5, wThrough: 0.5, headFree: 0.5, wHead: 1.1, wOver: 1, wNear: 0.3,
  throughShare: 0.5, throughNeed: 0.75, notThroughExtra: 0.15,
  // Takte
  headerMax: 13, tailMin: 6, measureMin: 4,
};

/**
 * Hauptfunktion: Notenzeilen (je 5 Linien) und daraus Systeme mit Takten.
 * @param {{data:Uint8Array, width:number, height:number}} img  Graustufen
 * @param {Partial<typeof DETECT>} [opts]  abweichende Schwellen (nur zum Messen)
 * @returns {{width:number, height:number, staves:Array, systems:Array}}
 */
export function analyzePage(img, opts) {
  const p = opts ? { ...DETECT, ...opts } : DETECT;
  const { staves, systems } = findCandidates(img, p);
  for (const sys of systems) {
    decideMeasures(sys, p);
    delete sys.candidates;
  }
  return { width: img.width, height: img.height, staves, systems };
}

/**
 * Erster, teurer Schritt: Notenzeilen, Systeme und Taktstrich-Kandidaten mit Merkmalen. Getrennt von
 * `decideMeasures`, damit tools/takterkennung.mjs Schwellen durchprobieren kann, ohne neu zu suchen.
 */
export function findCandidates(img, p = DETECT) {
  const bin = binarize(img, p.dark);
  const spacing = estimateSpacing(bin);
  if (!spacing) return { staves: [], systems: [] };
  const staves = findStaves(bin, spacing, p);
  const systems = groupSystems(bin, staves, p);
  for (const sys of systems) sys.candidates = barlineCandidates(bin, sys, sys.staffIdx.map((k) => staves[k]), p);
  return { staves, systems };
}

/** Zweiter Schritt: aus den Kandidaten eines Systems Taktstriche und Takte machen (sys.barlines, sys.measures). */
export function decideMeasures(sys, p = DETECT) {
  sys.barlines = chooseBarlines(sys, p);
  sys.measures = measuresFromBarlines(sys, p);
}

function binarize({ data, width, height }, dark) {
  const b = new Uint8Array(width * height);
  for (let i = 0; i < b.length; i++) b[i] = data[i] < dark ? 1 : 0;
  return { b, width, height };
}

/** Linienabstand der Seite: häufigste Summe aus schwarzem und folgendem weißem Lauf in Spalten. */
function estimateSpacing({ b, width, height }) {
  const MIN = 6, MAX = 80;
  const hist = new Float32Array(MAX);
  for (let x = 3; x < width; x += 7) {
    let y = 0;
    while (y < height && !b[y * width + x]) y++;
    while (y < height) {
      const y0 = y;
      while (y < height && b[y * width + x]) y++;
      const black = y - y0;
      while (y < height && !b[y * width + x]) y++;
      const sum = y - y0;
      if (y < height && sum >= MIN && sum < MAX && black < sum * 0.45) hist[sum]++;
    }
  }
  let best = 0, max = 0;
  for (let i = MIN; i < MAX - 1; i++) {
    const v = hist[i - 1] * 0.6 + hist[i] + hist[i + 1] * 0.6;
    if (v > max) { max = v; best = i; }
  }
  if (max < 50) return 0;
  const n = hist[best - 1] + hist[best] + hist[best + 1];
  return (hist[best - 1] * (best - 1) + hist[best] * best + hist[best + 1] * (best + 1)) / n;
}

/**
 * Notenzeilen verfolgen. Je Streifen k und Höhe y sagt `node[k][y]`, wie gut dort eine oberste Linie
 * mit vier weiteren im Abstand s passt. Der beste zusammenhängende Weg (dynamische Programmierung,
 * je Streifen höchstens ±2 px) ist eine Notenzeile; ihr Bereich wird gesperrt, dann der nächste.
 */
function findStaves(bin, s, p) {
  const { b, width: W, height: H } = bin;
  const step = Math.max(4, Math.round(s * p.stripStep)), sw = Math.round(s * p.stripWidth);
  const K = Math.floor((W - sw) / step) + 1;
  const yMin = Math.ceil(s * 0.5) + 1, yMax = H - Math.ceil(4.5 * s) - 2;
  if (K < 1 || yMax <= yMin) return [];

  // Anteil schwarzer Pixel je Streifen und Bildzeile
  const prof = Array.from({ length: K }, () => new Float32Array(H));
  const sum = new Int32Array(W + 1);
  for (let y = 0; y < H; y++) {
    for (let x = 0, o = y * W; x < W; x++) sum[x + 1] = sum[x] + b[o + x];
    for (let k = 0; k < K; k++) prof[k][y] = (sum[k * step + sw] - sum[k * step]) / sw;
  }
  // dasselbe mit ±1 px Toleranz (Linie leicht schräg im Streifen)
  const soft = prof.map((r) => r.map((v, y) => Math.max(v, y ? r[y - 1] : 0, y + 1 < H ? r[y + 1] : 0)));

  const on = [0, 1, 2, 3, 4].map((i) => Math.round(i * s));
  const between = [-0.5, 0.5, 1.5, 2.5, 3.5, 4.5].map((i) => Math.round(i * s));
  const node = prof.map((r, k) => {
    const q = soft[k], c = new Float32Array(H).fill(-1);
    for (let y = yMin; y < yMax; y++) {
      let a = 0, m = 0;
      for (const o of on) a += q[y + o];
      if (a < 1.2) continue;
      for (const o of between) m += r[y + o];
      c[y] = a / 5 - (p.betweenWeight * m) / 6 - p.lineMin;
    }
    return c;
  });

  const START = 9;
  const acc = node.map(() => new Float32Array(H)), from = node.map(() => new Int8Array(H));
  const staves = [];
  for (let round = 0; round < 40; round++) {
    let best = 0, bk = -1, by = -1;
    for (let k = 0; k < K; k++) {
      const c = node[k], d = acc[k], f = from[k], e = k ? acc[k - 1] : null;
      for (let y = yMin; y < yMax; y++) {
        let m = 0, g = START;
        if (e) {
          for (let j = -2; j <= 2; j++) {
            if (e[y + j] <= m) continue;
            const v = e[y + j] - 0.02 * Math.abs(j);
            if (v > m) { m = v; g = j; }
          }
        }
        const v = m + c[y];
        d[y] = v > 0 ? v : 0; f[y] = g;
        if (v > best) { best = v; bk = k; by = y; }
      }
    }
    if (best < (p.staffMinLen / p.stripStep) * p.staffScore) break;
    const path = [];
    for (let k = bk, y = by; k >= 0; k--) {
      path.unshift([k, y]);
      const g = from[k][y];
      if (g === START) break;
      y += g;
    }
    const block = Math.round(4.6 * s);
    let mean = 0;
    for (const [k, y] of path) {
      node[k].fill(-1, Math.max(0, y - block), Math.min(H, y + block + 1));
      for (const o of on) mean += soft[k][y + o] / (5 * path.length);
    }
    if (path.length * step < p.staffMinLen * s || mean < p.staffMean) continue;
    const st = traceStaff(prof, path, s, step, sw, H);
    const ext = staffExtent(bin, st, p);
    if (!ext || ext.x1 - ext.x0 <= p.staffMinLen * s) continue;
    staves.push(finishStaff(bin, { ...st, ...ext }));
  }
  // kurze Zufallstreffer (Bögen, Gabeln zwischen den Zeilen) aussortieren
  const len = staves.map((q) => q.x1 - q.x0).sort((a, c) => a - c);
  const ref = len[Math.floor(len.length * 0.6)] || 0;
  return staves.filter((q) => q.x1 - q.x0 >= p.staffRelLen * ref).sort((a, c) => a.top - c.top);
}

/** Weg → genauer Linienabstand für die ganze Zeile und geglättete Höhe der obersten Linie je Streifen. */
function traceStaff(prof, path, s, step, sw, H) {
  let spacing = s, max = -1;
  for (let f = 0.94; f <= 1.0601; f += 0.005) {
    let v = 0;
    for (const [k, y] of path) {
      let m = 0;
      for (let j = -2; j <= 2; j++) {
        let a = 0;
        for (let i = 0; i < 5; i++) a += prof[k][Math.round(y + j + i * f * s)] || 0;
        if (a > m) m = a;
      }
      v += m;
    }
    if (v > max) { max = v; spacing = f * s; }
  }
  const raw = path.map(([k, y]) => { // Schwerpunkt der fünf Linien
    let n = 0, t = 0;
    for (let i = 0; i < 5; i++) {
      const c = y + i * spacing;
      for (let yy = Math.max(0, Math.round(c - 2.5)); yy <= Math.min(H - 1, Math.round(c + 2.5)); yy++) {
        const w = prof[k][yy] ** 2;
        n += w; t += w * (yy - i * spacing);
      }
    }
    return n ? t / n : y;
  });
  const med = raw.map((_, i) => { const w = raw.slice(Math.max(0, i - 2), i + 3).sort((a, c) => a - c); return w[w.length >> 1]; });
  const y = med.map((_, i) => { const w = med.slice(Math.max(0, i - 1), i + 2); return w.reduce((a, c) => a + c) / w.length; });
  return { spacing, curve: { x: path.map(([k]) => k * step + sw / 2), y } };
}

/** Höhe der obersten Linie an der Stelle x (zwischen den Stützstellen linear, außerhalb fortgesetzt). */
function topAt({ curve: { x: xs, y: ys } }, x) {
  const n = xs.length;
  if (n === 1) return ys[0];
  const i = Math.floor((x - xs[0]) / (xs[1] - xs[0]));
  if (i < 0) { const j = Math.min(n - 1, 4); return ys[0] + ((x - xs[0]) * (ys[j] - ys[0])) / (xs[j] - xs[0]); }
  if (i >= n - 1) { const j = Math.max(0, n - 5); return ys[n - 1] + ((x - xs[n - 1]) * (ys[n - 1] - ys[j])) / (xs[n - 1] - xs[j]); }
  const t = (x - xs[i]) / (xs[i + 1] - xs[i]);
  return ys[i] * (1 - t) + ys[i + 1] * t;
}

/** Steigung der Notenzeile um x (dy/dx). */
function slopeAt(st, x) {
  const d = 4 * st.spacing;
  return (topAt(st, x + d) - topAt(st, x - d)) / (2 * d);
}

/**
 * Notenzeile mit den Linienhöhen an der Stelle x. Auf schiefen Scans liegen linkes und rechtes Ende
 * einer Zeile leicht mehrere Tonstufen auseinander; wer Tonhöhen ↔ Pixel rechnet, nimmt deshalb diese
 * Fassung. Zeilen ohne `curve` bleiben, wie sie sind.
 */
export function staffAt(st, x) {
  if (!st?.curve) return st;
  const top = topAt(st, x);
  return { ...st, top, bottom: top + 4 * st.spacing, lines: [0, 1, 2, 3, 4].map((i) => top + i * st.spacing) };
}

/** Um wie viele Pixel liegt die Notenzeile an der Stelle `to` tiefer als bei `from`? */
export function staffDrift(st, from, to) {
  return st?.curve ? topAt(st, to) - topAt(st, from) : 0;
}

/** Felder für die Verbraucher: Linienhöhen in der Mitte der Zeile, Liniendicke. */
function finishStaff({ b, width: W, height: H }, st) {
  const out = staffAt(st, (st.x0 + st.x1) / 2);
  const thick = [];
  for (let x = st.x0; x <= st.x1; x += 5) {
    for (let i = 0; i < 5; i++) {
      const y = Math.round(topAt(st, x) + i * st.spacing);
      if (y < 1 || y >= H - 1 || !b[y * W + x]) continue;
      let y0 = y, y1 = y;
      while (y0 > 0 && b[(y0 - 1) * W + x]) y0--;
      while (y1 < H - 1 && b[(y1 + 1) * W + x]) y1++;
      thick.push(y1 - y0 + 1);
    }
  }
  thick.sort((a, c) => a - c);
  out.lineThickness = thick.length ? thick[thick.length >> 1] : 1;
  return out;
}

/** Waagerechte Ausdehnung: von der Mitte nach außen, solange mindestens 4 der 5 Linien da sind. */
function staffExtent({ b, width: W, height: H }, st, p) {
  const s = st.spacing;
  const cov = new Int32Array(W + 1);
  for (let x = 0; x < W; x++) {
    const top = topAt(st, x);
    let lines = 0, filled = 0;
    for (let i = 0; i < 5; i++) {
      const o = Math.round(top + i * s) * W + x;
      if (o > W && o < W * (H - 1) && (b[o] || b[o - W] || b[o + W])) lines++;
      if (i < 4) { const m = Math.round(top + (i + 0.5) * s); if (m > 0 && m < H && b[m * W + x]) filled++; }
    }
    // ganz schwarze Spalten (Scanrand) sind keine Notenlinien
    cov[x + 1] = cov[x] + (lines >= 4 && filled < 4 ? 1 : 0);
  }
  const w = Math.round(1.5 * s), lim = Math.round(p.extentGap * s);
  const good = (x) => x >= 0 && x + w <= W && (cov[x + w] - cov[x]) / w >= p.extentCover;
  const xs = st.curve.x, mid = Math.round((xs[0] + xs[xs.length - 1]) / 2);
  let start = -1;
  for (let d = 0; d < W / 8 && start < 0; d++) start = good(mid + d) ? mid + d : good(mid - d) ? mid - d : -1;
  if (start < 0) return null;
  let x0 = start, x1 = start;
  for (let x = start, gap = 0; x >= 0 && gap <= lim; x--) { if (good(x)) { x0 = x; gap = 0; } else gap++; }
  for (let x = start, gap = 0; x < W && gap <= lim; x++) { if (good(x)) { x1 = x + w; gap = 0; } else gap++; }
  while (x0 < x1 && cov[x0 + 1] === cov[x0]) x0++;
  while (x1 > x0 && cov[x1] === cov[x1 - 1]) x1--;
  return { x0, x1: x1 - 1 };
}

/**
 * Anteil schwarzer Pixel entlang einer Senkrechten durch (x, yRef) zwischen y0 und y1.
 * @param {number} lean  Neigung dx/dy (schiefer Scan)
 * @param {number} tol   seitliche Toleranz in Pixeln
 */
function lineDark({ b, width: W, height: H }, x, yRef, y0, y1, lean, tol = 1) {
  const ya = Math.max(0, Math.round(y0)), yb = Math.min(H - 1, Math.round(y1));
  let c = 0;
  for (let y = ya; y <= yb; y++) {
    const xx = Math.round(x + lean * (y - yRef));
    if (xx < tol || xx >= W - tol) continue;
    const o = y * W + xx;
    if (b[o] || (tol && (b[o - 1] || b[o + 1]))) c++;
  }
  return yb >= ya ? c / (yb - ya + 1) : 0;
}

/** Schwärzung eines Rechtecks; `skip(y)` lässt Bildzeilen (Notenlinien) aus. */
function blockDark({ b, width: W, height: H }, xa, xb, ya, yb, skip) {
  let c = 0, n = 0;
  for (let y = Math.max(0, Math.round(ya)); y <= Math.min(H - 1, Math.round(yb)); y++) {
    if (skip(y)) continue;
    for (let x = Math.max(0, xa); x <= Math.min(W - 1, xb); x++, n++) c += b[y * W + x];
  }
  return n ? c / n : 0;
}

/**
 * Notenzeilen zu Systemen gruppieren: Nachbarn gehören zusammen, wenn sie am linken Rand ein Strich
 * verbindet oder wenn mehrere Taktstriche durch den Zwischenraum laufen (Rand abgeschnitten oder
 * im Scan unterbrochen).
 */
function groupSystems(bin, staves, p) {
  const connected = (a, st) => {
    const s = a.spacing;
    const overlap = Math.min(a.x1, st.x1) - Math.max(a.x0, st.x0);
    if (overlap <= 0.6 * Math.max(a.x1 - a.x0, st.x1 - st.x0) || st.top - a.bottom >= p.staffGapMax * s) return false;
    const gapDark = (x, lean) => {
      const ya = topAt(a, x) + 4 * s, yb = topAt(st, x);
      return Math.max(...[-0.012, 0, 0.012].map((d) => lineDark(bin, x, (ya + yb) / 2, ya + 1, yb - 1, lean + d)));
    };
    const left = Math.min(a.x0, st.x0), inner = Math.max(a.x0, st.x0);
    const lean = -slopeAt(a, inner + 4 * s);
    for (let x = Math.max(1, Math.round(left - s)); x <= inner + s; x++) if (gapDark(x, lean) >= p.braceDark) return true;
    let count = 0, last = -Infinity;
    for (let x = Math.round(inner + 2 * s); x <= Math.min(a.x1, st.x1) + 2; x++) {
      if (x - last <= 2 * s || gapDark(x, -slopeAt(a, x)) <= p.throughDark) continue;
      last = x;
      if (++count >= p.throughCount) return true;
    }
    return false;
  };
  const systems = [];
  staves.forEach((st, i) => {
    const cur = systems[systems.length - 1];
    if (cur && connected(staves[i - 1], st)) cur.staffIdx.push(i); else systems.push({ staffIdx: [i] });
  });
  for (const sys of systems) {
    const sts = sys.staffIdx.map((k) => staves[k]);
    Object.assign(sys, {
      top: sts[0].top, bottom: sts[sts.length - 1].bottom, spacing: sts[0].spacing,
      x0: Math.min(...sts.map((q) => q.x0)), x1: Math.max(...sts.map((q) => q.x1)),
    });
  }
  return systems;
}

/**
 * Mögliche Taktstriche: Spalten, die in *jeder* Zeile des Systems (fast) über die volle Höhe schwarz
 * sind. Dazu die Merkmale, die Taktstriche von Hälsen unterscheiden:
 *   dark  Schwärzung in der schwächsten Zeile
 *   gap   Schwärzung im Zwischenraum zweier Zeilen (Klavier: Taktstriche laufen meist durch)
 *   head  notenkopfartiger Fleck direkt daneben
 *   over  Strich ragt über die oberste oder unter die unterste Linie hinaus
 *   near  Schwärzung daneben insgesamt
 */
function barlineCandidates(bin, sys, sts, p) {
  const s = sys.spacing, first = sts[0], last = sts[sts.length - 1];
  const cols = [];
  for (let x = Math.max(2, sys.x0 - 2); x <= Math.min(bin.width - 3, sys.x1 + 3); x++) {
    const slope = slopeAt(first, x);
    const yRef = (topAt(first, x) + topAt(last, x) + 4 * last.spacing) / 2;
    let best = null;
    // gedrehte Seite: Striche stehen senkrecht zur Zeile; gewölbte Seite: sie bleiben senkrecht im Bild
    for (const lean of [-slope, -slope - 0.01, -slope + 0.01, 0]) {
      let dark = 1, gap = 0;
      for (const st of sts) {
        const y = topAt(st, x);
        dark = Math.min(dark, lineDark(bin, x, yRef, y, y + 4 * st.spacing, lean));
        if (dark < p.barMin) break;
      }
      if (dark < p.barMin) continue;
      for (let k = 0; k + 1 < sts.length; k++) {
        gap = Math.max(gap, lineDark(bin, x, yRef, topAt(sts[k], x) + 4 * sts[k].spacing + 2, topAt(sts[k + 1], x) - 2, lean));
      }
      const v = dark + 0.3 * gap;
      if (!best || v > best.v) best = { x, lean, yRef, dark, gap, v };
    }
    if (best) cols.push(best);
  }
  // benachbarte Spalten zu einem Strich zusammenfassen
  const groups = [];
  for (const c of cols) {
    const g = groups[groups.length - 1];
    if (g && c.x - g[g.length - 1].x <= 1) g.push(c); else groups.push([c]);
  }
  const out = [];
  for (const g of groups) {
    // die Toleranz von ±1 px macht jeden Strich zwei Spalten breiter
    const x0 = g[0].x + 1, x1 = Math.max(x0, g[g.length - 1].x - 1);
    const width = Math.max(1, g[g.length - 1].x - g[0].x - 1);
    if (width > 1.8 * s) continue; // Balken, Scanrand
    const max = Math.max(...g.map((c) => c.v));
    const top = g.filter((c) => c.v >= max - 0.02);
    const c = top[top.length >> 1];
    let head = 0, near = 0;
    for (const st of sts) {
      const y0 = topAt(st, c.x), half = Math.max(1, s * 0.12);
      const x = c.x + c.lean * (y0 + 2 * s - c.yRef);
      const onLine = (y) => { // Noten- und Hilfslinien nicht mitzählen
        const n = Math.round((y - y0) / st.spacing);
        return n >= -3 && n <= 7 && Math.abs(y - y0 - n * st.spacing) <= half;
      };
      for (const side of [-1, 1]) {
        const a = Math.round(x + side * (width / 2 + s * 0.25)), b = Math.round(x + side * (width / 2 + s * 0.95));
        const lo = Math.min(a, b), hi = Math.max(a, b);
        near = Math.max(near, blockDark(bin, lo, hi, y0, y0 + 4 * s, onLine));
        for (let y = y0 - 3 * s; y <= y0 + 6 * s; y += s / 3) {
          head = Math.max(head, blockDark(bin, lo, hi, y, y + s, onLine));
        }
      }
    }
    const ya = topAt(first, c.x), yb = topAt(last, c.x) + 4 * s;
    const over = (lineDark(bin, c.x, c.yRef, ya - 1.3 * s, ya - 0.3 * s, c.lean, 0) + lineDark(bin, c.x, c.yRef, yb + 0.3 * s, yb + 1.3 * s, c.lean, 0)) / 2;
    out.push({ x: c.x, x0, x1, width, dark: c.dark, gap: c.gap, head, over, near, through: sts.length > 1 && c.gap >= 0.85 });
  }
  return out;
}

function barlineScore(c, multi, p) {
  return c.dark + (multi ? p.wThrough * (c.gap - 0.5) : 0)
    - p.wHead * Math.max(0, c.head - p.headFree) - p.wOver * c.over - p.wNear * c.near;
}

/**
 * Kandidaten auswählen. Zeichnet eine Ausgabe ihre Taktstriche durchgehend (mindestens zwei im System
 * und die Hälfte aller), müssen nicht durchgehende mehr Punkte haben: Zwei übereinanderliegende Hälse
 * sehen sonst wie ein Taktstrich aus.
 */
function chooseBarlines(sys, p) {
  const s = sys.spacing, multi = sys.staffIdx.length > 1;
  const good = sys.candidates.filter((c) => c.width <= p.barMaxWidth * s).map((c) => ({ ...c, score: barlineScore(c, multi, p) })).filter((c) => c.score > p.scoreMin);
  const inner = good.filter((c) => c.x > sys.x0 + 2 * s);
  const through = inner.filter((c) => c.through).length;
  const strict = through >= 2 && through >= p.throughShare * inner.length;
  const bars = [];
  for (const c of good) {
    if (strict && c.gap < p.throughNeed && c.score <= p.scoreMin + p.notThroughExtra) continue;
    const m = bars[bars.length - 1];
    if (m && c.x0 - m.x1 < p.barMerge * s) { // Doppelstrich, Wiederholungszeichen
      m.x1 = c.x1; m.x = (m.x0 + m.x1) / 2; m.width += c.width; m.double = true; m.through = m.through || c.through;
    } else bars.push({ x: c.x, x0: c.x0, x1: c.x1, width: c.width, through: c.through });
  }
  return bars;
}

/**
 * Takte eines Systems: Abschnitte zwischen Taktstrichen; der erste beginnt am Systemanfang.
 * `header` markiert einen schmalen ersten Kasten vor einem dicken oder doppelten Strich: meist nur
 * Schlüssel und Vorzeichen vor einem Wiederholungsbeginn, manchmal ein kurzer Auftakt. Ob er zählt,
 * entscheidet assignMeasures anhand der Taktzahl.
 */
export function measuresFromBarlines(sys, p = DETECT) {
  const s = sys.spacing;
  const heavy = (b) => b.double || b.width >= 0.3 * s;
  const bars = sys.barlines.filter((b) => b.x > sys.x0 + s);
  const last = bars[bars.length - 1];
  // Rest hinter dem letzten Strich: Takt ohne Schlussstrich oder nur Vorzeichen für die nächste Zeile
  const tail = sys.x1 - (last ? last.x : sys.x0);
  const ends = bars.map((b) => ({ x: b.x, bar: b }));
  if (!last || tail > p.tailMin * (heavy(last) ? 2 : 1) * s) ends.push({ x: sys.x1, bar: null });
  const measures = [];
  let x0 = sys.x0;
  for (const { x, bar } of ends) {
    const first = measures.length === 0;
    if (x - x0 < p.measureMin * s) continue;
    const m = { x0, x1: x, first, endThrough: !!bar?.through, endDouble: !!bar?.double };
    if (first && bar && bars.length > 1 && heavy(bar) && x - x0 < p.headerMax * s) m.header = true;
    measures.push(m);
    x0 = x;
  }
  return measures;
}

// ---------------------------------------------------------------------------------------------
// Tonhöhe ↔ Höhe auf der Notenzeile, Pixelprüfung
// ---------------------------------------------------------------------------------------------

const STEP_INDEX = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };

/** Diatonischer Index (C0 = 0, D0 = 1, …, C4 = 28). */
export function diatonic(step, octave) { return octave * 7 + STEP_INDEX[step]; }

/** Diatonischer Index der untersten Linie für einen Schlüssel. */
export function bottomLineDiatonic(clef = { sign: 'G', line: 2 }) {
  const sign = clef.sign || 'G';
  const line = clef.line || (sign === 'F' ? 4 : sign === 'C' ? 3 : 2);
  const octaveShift = (clef.octaveChange || 0) * 7;
  // Referenzton des Schlüssels liegt auf Linie `line` (1 = unten); Linienabstand = 2 diatonische Schritte
  const ref = sign === 'F' ? diatonic('F', 3) : sign === 'C' ? diatonic('C', 4) : sign === 'percussion' ? diatonic('B', 4) - 4 : diatonic('G', 4);
  return ref - (line - 1) * 2 + octaveShift;
}

/**
 * Höhe über der untersten Linie (in Linienabständen) → Pixel. Hilfslinien liegen im Druck oft weiter
 * auseinander als die Linien der Zeile; `staff.ledger` (Standard 1) ist dieser Faktor. Beide Richtungen.
 */
function stretch(u, f) { return u > 4 ? 4 + (u - 4) * f : u < 0 ? u * f : u; }

/** Druckstelle k (halbe Linienabstände unter der obersten Linie) → Pixel unter der obersten Linie. */
export const stepOffset = (k, st) => stretch(k / 2, st.ledger || 1) * st.spacing;

/** Umkehrung: y → Druckstelle, ungerundet. */
export const stepAt = (st, y) => 2 * stretch((y - st.top) / st.spacing, 1 / (st.ledger || 1));

/** y-Position (Pixel) einer Tonhöhe auf einer Notenzeile. */
export function pitchToY(staff, step, octave, clef) {
  const u = (diatonic(step, octave) - bottomLineDiatonic(clef)) / 2;
  return staff.bottom - stretch(u, staff.ledger || 1) * staff.spacing;
}

/** Umkehrung: y → nächstliegender diatonischer Index und Name. */
export function yToPitch(staff, y, clef) {
  const d = Math.round(bottomLineDiatonic(clef) + 2 * stretch((staff.bottom - y) / staff.spacing, 1 / (staff.ledger || 1)));
  const octave = Math.floor(d / 7);
  const step = 'CDEFGAB'[((d % 7) + 7) % 7];
  return { step, octave, diatonic: d };
}

/**
 * Pixelprüfung: Wie gut passt ein Notenkopf an (x, y)? Sucht waagerecht im Fenster ±win nach dem
 * dunkelsten notenkopfgroßen Fleck auf Höhe y (Notenlinien herausgerechnet). `y` gilt an der Stelle x.
 * @returns {{score:number, x:number}}  score 0..1 (gefüllter Kopf ≈ 0.6–0.9, hohler ≈ 0.3–0.5)
 */
export function noteheadEvidence(img, staff, x, y, win, { hollow = false } = {}) {
  const { data, width, height } = img;
  const s = staff.spacing;
  // hohle Köpfe (Halbe/Ganze): höheres Fenster, damit der Rand oben/unten mitzählt
  const hw = Math.max(2, Math.round(s * 0.55)), hh = Math.max(1, Math.round(s * (hollow ? 0.5 : 0.35)));
  let best = { score: 0, x };
  const all = [];
  const xa = Math.max(hw, Math.round(x - win)), xb = Math.min(width - hw - 1, Math.round(x + win));
  const step = Math.max(1, Math.round(s / 6));
  const half = Math.max(1, Math.ceil(staff.lineThickness / 2));
  const top = staff.curve ? topAt(staff, x) : staff.top;
  const f = staff.ledger || 1;
  for (let cx = xa; cx <= xb; cx += step) {
    // auf schiefen Scans wandert die gesuchte Höhe mit der Notenzeile
    const drift = staffDrift(staff, x, cx), yc = Math.round(y + drift);
    let c = 0, n = 0;
    for (let yy = Math.max(0, yc - hh); yy <= Math.min(height - 1, yc + hh); yy++) {
      // Notenlinien und Hilfslinien (bis sechs über/unter der Zeile) herausrechnen
      const k = Math.round(stretch((yy - top - drift) / s, 1 / f));
      if (k >= -6 && k <= 10 && Math.abs(yy - Math.round(top + drift + stretch(k, f) * s)) <= half) continue;
      const o = yy * width;
      for (let xx = cx - hw; xx <= cx + hw; xx++, n++) if (data[o + xx] < DARK) c++;
    }
    const sc = n ? c / n : 0;
    if (hollow) all.push({ score: sc, x: cx });
    if (sc > best.score) best = { score: sc, x: cx };
  }
  // Ein Kreuz oder Auflöser ist so dunkel wie ein hohler Kopf, steht aber links davon: das rechteste gute Maximum zählt
  for (let i = all.length - 1; i >= 0; i--) {
    const c = all[i].score;
    if (c >= 0.8 * best.score && c >= (all[i - 1]?.score ?? 0) && c >= (all[i + 1]?.score ?? 0)) return all[i];
  }
  return best;
}

/** Pixel → Seitenanteile (0..1), damit die Geometrie unabhängig von der Renderauflösung ist. */
export function normalizePage(page) {
  const W = page.width, H = page.height;
  const nx = (x) => x / W, ny = (y) => y / H;
  return {
    aspect: W / H,
    staves: page.staves.map((s) => ({ lines: s.lines.map(ny), top: ny(s.top), bottom: ny(s.bottom), spacing: s.spacing / H, x0: nx(s.x0), x1: nx(s.x1) })),
    systems: page.systems.map((sys) => ({
      staffIdx: sys.staffIdx, top: ny(sys.top), bottom: ny(sys.bottom), x0: nx(sys.x0), x1: nx(sys.x1),
      barlines: sys.barlines.map((b) => ({ x: nx(b.x), x0: nx(b.x0), x1: nx(b.x1), double: !!b.double })),
      measures: sys.measures.map((m) => ({ x0: nx(m.x0), x1: nx(m.x1), first: m.first })),
    })),
  };
}
