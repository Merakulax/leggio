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
 * Grenzen (ehrlich): gedacht für gesetzte oder sauber gescannte Noten. Schief gescannte Seiten
 * (> ~1°), handgezogene Linien (Real-Book-Stil hat meist gerade Linien, das geht), sehr dichte
 * Partituren mit vielen Hilfslinien oder Taktstrichen, die von Hälsen kaum zu unterscheiden sind,
 * können falsche oder fehlende Taktstriche ergeben. Läuft ohne DOM in Node und im Browser.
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

const DARK = 150;

/**
 * Hauptfunktion: Notenzeilen (je 5 Linien) und daraus Systeme mit Takten.
 * @param {{data:Uint8Array, width:number, height:number}} img  Graustufen
 * @returns {{width:number, height:number, staves:Array, systems:Array}}
 */
export function analyzePage(img) {
  const staves = findStaves(img);
  for (const st of staves) {
    Object.assign(st, staffExtent(img, st));
  }
  const usable = staves.filter((s) => s.x1 - s.x0 > 8 * s.spacing);
  const systems = groupSystems(img, usable);
  for (const sys of systems) {
    sys.barlines = findBarlines(img, sys, usable);
    sys.measures = measuresFromBarlines(sys, usable);
  }
  return { width: img.width, height: img.height, staves: usable, systems };
}

/** Zeilenprojektion → Linienkandidaten → Gruppen aus 5 gleichabständigen Linien. */
export function findStaves({ data, width, height }) {
  const rowDark = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let c = 0;
    const o = y * width;
    for (let x = 0; x < width; x++) if (data[o + x] < DARK) c++;
    rowDark[y] = c / width;
  }
  let max = 0;
  for (const v of rowDark) if (v > max) max = v;
  const thr = Math.max(0.15, max * 0.45);
  // zusammenhängende dunkle Zeilen zu Linien zusammenfassen
  const lines = [];
  for (let y = 0; y < height; y++) {
    if (rowDark[y] < thr) continue;
    let y2 = y;
    let w = 0, sum = 0;
    while (y2 < height && rowDark[y2] >= thr) { w += rowDark[y2]; sum += rowDark[y2] * y2; y2++; }
    lines.push({ y: sum / w, top: y, bottom: y2 - 1, thick: y2 - y });
    y = y2;
  }
  const staves = [];
  let i = 0;
  while (i + 4 < lines.length) {
    const g = lines.slice(i, i + 5);
    const gaps = [];
    for (let k = 1; k < 5; k++) gaps.push(g[k].y - g[k - 1].y);
    const mean = gaps.reduce((a, b) => a + b) / 4;
    const ok = mean > 3 && gaps.every((d) => Math.abs(d - mean) <= Math.max(1.5, mean * 0.2));
    if (ok) {
      staves.push({
        lines: g.map((l) => l.y), spacing: mean, top: g[0].y, bottom: g[4].y,
        lineThickness: g.reduce((a, l) => a + l.thick, 0) / 5,
      });
      i += 5;
    } else {
      i++;
    }
  }
  return staves;
}

function isDark(data, width, x, y) { return data[y * width + x] < DARK; }

/** Waagerechte Ausdehnung einer Notenzeile: wo mindestens 4 der 5 Linien durchgehend dunkel sind. */
function staffExtent({ data, width, height }, st) {
  const ys = st.lines.map((y) => Math.round(y));
  const cover = new Uint8Array(width);
  for (let x = 0; x < width; x++) {
    let c = 0;
    for (const y of ys) {
      if ((y > 0 && isDark(data, width, x, y - 1)) || isDark(data, width, x, y) || (y + 1 < height && isDark(data, width, x, y + 1))) c++;
    }
    cover[x] = c >= 4 ? 1 : 0;
  }
  // längster Lauf (kleine Lücken bis 2 Pixel überbrücken)
  let best = [0, -1], start = -1, gap = 0;
  for (let x = 0; x <= width; x++) {
    if (x < width && cover[x]) { if (start < 0) start = x; gap = 0; continue; }
    if (start >= 0 && x < width && gap < 2) { gap++; continue; }
    if (start >= 0) {
      const end = x - gap - 1;
      if (end - start > best[1] - best[0]) best = [start, end];
      start = -1; gap = 0;
    }
  }
  return { x0: best[0], x1: best[1] };
}

/** Anteil dunkler Pixel in einer Spalte zwischen y0 und y1. */
function columnDark(data, width, x, y0, y1) {
  let c = 0, n = 0;
  for (let y = Math.max(0, Math.round(y0)); y <= Math.round(y1); y++, n++) if (data[y * width + x] < DARK) c++;
  return n ? c / n : 0;
}

/**
 * Notenzeilen zu Systemen gruppieren: Zeilen gehören zusammen, wenn eine senkrechte Linie
 * (Akkoladenstrich/Systemanfang) am linken Rand sie verbindet.
 */
function groupSystems(img, staves) {
  const { data, width } = img;
  const systems = [];
  let cur = null;
  for (let i = 0; i < staves.length; i++) {
    const st = staves[i];
    const prev = cur ? staves[cur.staffIdx[cur.staffIdx.length - 1]] : null;
    let connected = false;
    if (prev && Math.abs(prev.x0 - st.x0) < 3 * st.spacing) {
      const x0 = Math.min(prev.x0, st.x0);
      for (let x = Math.max(0, x0 - Math.round(st.spacing)); x <= x0 + Math.round(st.spacing * 0.6) && !connected; x++) {
        if (columnDark(data, width, x, prev.bottom, st.top) > 0.9) connected = true;
      }
    }
    if (connected) {
      cur.staffIdx.push(i);
      cur.bottom = st.bottom;
      cur.x0 = Math.min(cur.x0, st.x0); cur.x1 = Math.max(cur.x1, st.x1);
    } else {
      cur = { staffIdx: [i], top: st.top, bottom: st.bottom, x0: st.x0, x1: st.x1, spacing: st.spacing };
      systems.push(cur);
    }
  }
  return systems;
}

/**
 * Taktstriche: Spalten, die in *jeder* Zeile des Systems über die volle Höhe dunkel sind und
 * links/rechts davon keinen Notenkopf haben (sonst wäre es ein Hals).
 *
 * Klaviersysteme: Taktstriche laufen meist auch durch den Zwischenraum zwischen den Zeilen
 * (`through`). Hälse tun das nicht – zwei übereinanderliegende Hälse (oben und unten je über alle
 * fünf Linien, Köpfe unter den Zeilen) sehen sonst wie ein Taktstrich aus. Zeichnet eine Ausgabe
 * ihre Taktstriche durchgehend (mindestens zwei im System), werden nicht durchgehende verworfen.
 */
function findBarlines(img, sys, staves) {
  const { data, width } = img;
  const sts = sys.staffIdx.map((k) => staves[k]);
  const s = sys.spacing;
  const cand = [];
  for (let x = Math.max(0, sys.x0 - 2); x <= Math.min(width - 1, sys.x1 + 2); x++) {
    let ok = true;
    for (const st of sts) {
      if (columnDark(data, width, x, st.top, st.bottom) < 0.95) { ok = false; break; }
    }
    if (ok) cand.push(x);
  }
  // benachbarte Spalten zusammenfassen
  const groups = [];
  for (const x of cand) {
    const g = groups[groups.length - 1];
    if (g && x - g.x1 <= 2) g.x1 = x; else groups.push({ x0: x, x1: x });
  }
  const bars = [];
  for (const g of groups) {
    const w = g.x1 - g.x0 + 1;
    if (w > s * 1.2) continue; // zu breit: Balken o.ä.
    const cx = (g.x0 + g.x1) / 2;
    const through = sts.length > 1 && throughGap(data, width, g, sts);
    // Hals-Test: Notenkopf-artige Schwärzung direkt neben der Linie, oberhalb/unterhalb der Mitte
    let headLike = false;
    for (const st of sts) {
      for (const side of [-1, 1]) {
        const xa = Math.round(cx + side * (w / 2 + s * 0.15)), xb = Math.round(cx + side * (w / 2 + s * 0.9));
        const lo = Math.min(xa, xb), hi = Math.max(xa, xb);
        for (const [ya, yb] of [[st.top, st.top + 1.5 * s], [st.bottom - 1.5 * s, st.bottom]]) {
          if (blockDarkExcludingLines(data, width, lo, hi, ya, yb, st) > 0.45) headLike = true;
        }
        // Köpfe auf Hilfslinien über/unter der Zeile (Hals reicht dann über alle fünf Linien).
        // Nur für nicht durchgehende Striche: ein echter Taktstrich läuft durch den Zwischenraum.
        if (!through && !headLike) headLike = headOutside(data, width, lo, hi, st);
      }
    }
    if (!headLike) bars.push({ x: cx, x0: g.x0, x1: g.x1, through });
  }
  // Doppelstriche / Wiederholungszeichen zu einem Taktstrich zusammenfassen
  let merged = [];
  for (const b of bars) {
    const m = merged[merged.length - 1];
    if (m && b.x0 - m.x1 < s * 1.1) { m.x1 = b.x1; m.x = (m.x0 + m.x1) / 2; m.double = true; m.through = m.through || b.through; } else merged.push({ ...b });
  }
  if (sts.length > 1 && merged.filter((b) => b.through).length >= 2) merged = merged.filter((b) => b.through || b.double);
  return merged;
}

/** Läuft die Spaltengruppe (±1 px) durch mindestens einen Zwischenraum zwischen zwei Zeilen? */
function throughGap(data, width, g, sts) {
  for (let k = 0; k + 1 < sts.length; k++) {
    const ya = sts[k].bottom + 2, yb = sts[k + 1].top - 2;
    if (yb - ya < 3) continue;
    for (let x = Math.max(0, g.x0 - 1); x <= Math.min(width - 1, g.x1 + 1); x++) {
      if (columnDark(data, width, x, ya, yb) > 0.9) return true;
    }
  }
  return false;
}

/** Notenkopf-artiger Fleck (1 Linienabstand hoch) bis 3 Linienabstände über oder unter der Zeile? */
function headOutside(data, width, xa, xb, st) {
  const s = st.spacing;
  const h = s; // Fensterhöhe ≈ Kopfhöhe
  for (const [from, to] of [[st.top - 3 * s, st.top - 0.4 * s], [st.bottom + 0.4 * s, st.bottom + 3 * s]]) {
    for (let y = from; y + h <= to + 0.01; y += s / 4) {
      if (blockDarkExcludingLines(data, width, xa, xb, y, y + h, st) > 0.5) return true;
    }
  }
  return false;
}

/** Schwärzung eines Rechtecks, ohne die Notenlinien selbst mitzuzählen. */
function blockDarkExcludingLines(data, width, xa, xb, ya, yb, st) {
  const lineRows = new Set();
  const half = Math.max(1, Math.ceil(st.lineThickness / 2));
  for (const ly of st.lines) for (let d = -half; d <= half; d++) lineRows.add(Math.round(ly) + d);
  let c = 0, n = 0;
  for (let y = Math.max(0, Math.round(ya)); y <= Math.round(yb); y++) {
    if (lineRows.has(y)) continue;
    for (let x = Math.max(0, xa); x <= Math.min(width - 1, xb); x++, n++) if (data[y * width + x] < DARK) c++;
  }
  return n ? c / n : 0;
}

/** Takte eines Systems: Abschnitte zwischen Taktstrichen; der erste beginnt am Systemanfang. */
function measuresFromBarlines(sys, staves) {
  const s = sys.spacing;
  const xs = sys.barlines.map((b) => b.x).filter((x) => x > sys.x0 + s * 0.8);
  const bounds = [sys.x0, ...xs];
  if (bounds[bounds.length - 1] < sys.x1 - s * 1.5) bounds.push(sys.x1); // fehlender Schlussstrich
  const measures = [];
  const barAt = (x) => sys.barlines.find((b) => b.x === x) || null;
  for (let k = 0; k + 1 < bounds.length; k++) {
    if (bounds[k + 1] - bounds[k] < s * 1.5) continue;
    const b = barAt(bounds[k + 1]); // Strich am rechten Ende (null = Systemende ohne Strich)
    measures.push({ x0: bounds[k], x1: bounds[k + 1], first: measures.length === 0, endThrough: !!b?.through, endDouble: !!b?.double });
  }
  void staves;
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

/** y-Position (Pixel) einer Tonhöhe auf einer Notenzeile. */
export function pitchToY(staff, step, octave, clef) {
  const d = diatonic(step, octave);
  return staff.bottom - (d - bottomLineDiatonic(clef)) * (staff.spacing / 2);
}

/** Umkehrung: y → nächstliegender diatonischer Index und Name. */
export function yToPitch(staff, y, clef) {
  const d = Math.round(bottomLineDiatonic(clef) + (staff.bottom - y) / (staff.spacing / 2));
  const octave = Math.floor(d / 7);
  const step = 'CDEFGAB'[((d % 7) + 7) % 7];
  return { step, octave, diatonic: d };
}

/**
 * Pixelprüfung: Wie gut passt ein Notenkopf an (x, y)? Sucht waagerecht im Fenster ±win nach dem
 * dunkelsten notenkopfgroßen Fleck auf Höhe y (Notenlinien herausgerechnet).
 * @returns {{score:number, x:number}}  score 0..1 (gefüllter Kopf ≈ 0.6–0.9, hohler ≈ 0.3–0.5)
 */
export function noteheadEvidence(img, staff, x, y, win, { hollow = false } = {}) {
  const { data, width, height } = img;
  const s = staff.spacing;
  // hohle Köpfe (Halbe/Ganze): höheres Fenster, damit der Rand oben/unten mitzählt
  const hw = Math.max(2, Math.round(s * 0.55)), hh = Math.max(1, Math.round(s * (hollow ? 0.5 : 0.35)));
  let best = { score: 0, x };
  const xa = Math.max(hw, Math.round(x - win)), xb = Math.min(width - hw - 1, Math.round(x + win));
  const step = Math.max(1, Math.round(s / 6));
  const lineRows = new Set();
  const half = Math.max(1, Math.ceil(staff.lineThickness / 2));
  for (const ly of staff.lines) for (let d = -half; d <= half; d++) lineRows.add(Math.round(ly) + d);
  // Hilfslinien (über/unter der Zeile) ebenfalls herausrechnen
  for (let k = 1; k <= 6; k++) for (let d = -half; d <= half; d++) { lineRows.add(Math.round(staff.top - k * s) + d); lineRows.add(Math.round(staff.bottom + k * s) + d); }
  const yc = Math.round(y);
  for (let cx = xa; cx <= xb; cx += step) {
    let c = 0, n = 0;
    for (let yy = Math.max(0, yc - hh); yy <= Math.min(height - 1, yc + hh); yy++) {
      if (lineRows.has(yy)) continue;
      const o = yy * width;
      for (let xx = cx - hw; xx <= cx + hw; xx++, n++) if (data[o + xx] < DARK) c++;
    }
    const sc = n ? c / n : 0;
    if (sc > best.score) best = { score: sc, x: cx };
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
