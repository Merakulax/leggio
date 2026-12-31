/**
 * Leggio – Eval-Korpus: künstliche Scan-Störungen auf einer gerasterten Notenseite.
 *
 * Arbeitet nur auf Graubildern (Uint8Array, 0 = schwarz, 255 = weiß), nie auf Float-Arrays ganzer
 * Seiten, und ist deterministisch: gleiche Seite + gleicher Seed = gleiches Bild (eigener PRNG,
 * kein Math.random). Die Reihenfolge folgt dem, was beim echten Scannen passiert:
 *
 *   1. Druck/Kopie: dünne Linien brechen stellenweise (Notenlinien, Hälse, Hilfslinien), optional
 *      „Kopie“-Binarisierung mit schwankender Schwelle (ausgefranste Kanten, Fett/Dünn).
 *   2. Lage auf dem Scanner: Schräglage, leichte Perspektive, Wölbung zum Bund, Verschiebung, Rand.
 *   3. Optik: Gauß-Unschärfe.
 *   4. Papier und Tinte: grauer, ungleichmäßiger Papierton mit Verlauf, nicht ganz schwarze Tinte.
 *   5. Kennlinie: Gamma und Kontrast.
 *   6. Sensor/Staub: Gauß-Rauschen, Salz und Pfeffer, Staubkörner.
 *   (7. JPEG-Kompression macht der Aufrufer beim Einbetten in die PDF.)
 *
 * Alle Längen in den Profilen sind Pixel bei 200 dpi und werden auf die tatsächliche Auflösung
 * umgerechnet, damit ein Profil bei 300 dpi genauso aussieht wie bei 200 dpi.
 */

// ---------------------------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------------------------

/**
 * Benannte Profile. Zahlenpaare [min, max] werden je Seite gleichverteilt gezogen (per Seed),
 * einzelne Zahlen gelten fest.
 *
 * - schraeg: Drehung in Grad (Vorzeichen zufällig)
 * - perspektive: Trapez-Verzerrung in Promille der Seitenbreite (eine Seite schmaler als die andere)
 * - woelbung: Durchbiegung zum Bund hin in px (Zeilen biegen sich am linken Rand)
 * - versatz: Verschiebung in Anteilen der Seitenbreite/-höhe; skala: Größenänderung
 * - rand: Grauwert außerhalb des Blatts (Scannerdeckel/Buchrand); null = weiß
 * - brechen: Anteil der dünnen Striche, der weggebrochen wird; brechenLaenge: Lückenlänge in px
 * - binaer: Wahrscheinlichkeit einer „Kopie“-Binarisierung; binaerSchwelle: 128 = neutral,
 *   größer = fetter, kleiner = dünner/brüchiger
 * - unschaerfe: Gauß-Sigma in px
 * - papier: Grundton; papierUngleich: Amplitude der großflächigen Schwankung; verlauf: Helligkeits-
 *   verlauf quer über die Seite; tinte: Grauwert der Tinte; tinteUngleich: Schwankung der Tinte
 * - gamma, kontrast: Kennlinie
 * - rauschen: Sigma des Gauß-Rauschens; salzPfeffer: Anteil gestörter Einzelpixel; staub: Zahl der
 *   Staubkörner je Seite
 * - jpeg: JPEG-Qualität (0–100) beim Einbetten
 */
export const PROFILE = deepFreeze({
  sauber: {
    beschreibung: 'gerastert, keine Störungen, JPEG 92',
    schraeg: 0, perspektive: 0, woelbung: 0, versatz: 0, skala: 1, rand: null,
    brechen: 0, brechenLaenge: 0, binaer: 0, binaerSchwelle: 128,
    unschaerfe: 0, papier: 255, papierUngleich: 0, verlauf: 0, tinte: 0, tinteUngleich: 0,
    gamma: 1, kontrast: 1, rauschen: 0, salzPfeffer: 0, staub: 0, jpeg: 92,
  },
  leicht: {
    beschreibung: 'guter Flachbettscan: kaum schief, leicht grau, wenig Rauschen',
    schraeg: [0.3, 0.6], perspektive: 0, woelbung: 0, versatz: [0, 0.008], skala: [0.995, 1.005], rand: null,
    brechen: 0, brechenLaenge: 0, binaer: 0, binaerSchwelle: 128,
    unschaerfe: [0.35, 0.55], papier: [238, 248], papierUngleich: [3, 7], verlauf: [0, 6], tinte: [18, 32], tinteUngleich: [0, 6],
    gamma: [0.95, 1.05], kontrast: 1, rauschen: [2, 4], salzPfeffer: [0, 0.0001], staub: [0, 8], jpeg: [80, 88],
  },
  mittel: {
    beschreibung: 'typischer Bibliotheksscan: sichtbar schief, grau-fleckiges Papier, Rauschen, einzelne Linienbrüche',
    schraeg: [0.6, 1.2], perspektive: [0.2, 0.8], woelbung: [0, 3], versatz: [0.004, 0.018], skala: [0.985, 1.015], rand: null,
    brechen: [0.04, 0.08], brechenLaenge: [3, 6], binaer: 0, binaerSchwelle: 128,
    unschaerfe: [0.55, 0.8], papier: [222, 238], papierUngleich: [8, 16], verlauf: [6, 16], tinte: [32, 52], tinteUngleich: [6, 14],
    gamma: [0.88, 1.12], kontrast: [0.9, 1], rauschen: [5, 8], salzPfeffer: [0.0003, 0.0008], staub: [20, 60], jpeg: [62, 74],
  },
  stark: {
    beschreibung: 'alter Kopie-Scan: deutlich schief und verzogen, dunkles fleckiges Papier, brüchige Linien, starkes Rauschen – für Menschen noch lesbar',
    schraeg: [1.2, 2.0], perspektive: [0.6, 1.4], woelbung: [2, 7], versatz: [0.01, 0.028], skala: [0.975, 1.025], rand: 70,
    brechen: [0.08, 0.14], brechenLaenge: [4, 8], binaer: 0.5, binaerSchwelle: [145, 175],
    unschaerfe: [0.8, 1.05], papier: [202, 222], papierUngleich: [14, 24], verlauf: [12, 24], tinte: [45, 72], tinteUngleich: [10, 22],
    gamma: [0.82, 1.2], kontrast: [0.82, 0.95], rauschen: [8, 12], salzPfeffer: [0.001, 0.002], staub: [60, 140], jpeg: [46, 58],
  },
});

function deepFreeze(o) {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

// ---------------------------------------------------------------------------------------------
// Zufall (deterministisch)
// ---------------------------------------------------------------------------------------------

/** 32-Bit-Hash mehrerer Zahlen/Texte (FNV-1a + Mischung), für Seeds je Seite und Schritt. */
export function hashSeed(...parts) {
  let h = 0x811c9dc5;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    h ^= 0x2f; h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

/** mulberry32: kleiner, schneller PRNG mit 32-Bit-Zustand. Liefert Zahlen in [0, 1). */
export function makeRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  next.int = (n) => Math.floor(next() * n);
  next.sign = () => (next() < 0.5 ? -1 : 1);
  next.gauss = () => { // Box-Muller
    let u = 0; while (u === 0) u = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  return next;
}

// ---------------------------------------------------------------------------------------------
// Parameter je Seite ziehen
// ---------------------------------------------------------------------------------------------

/** Profilname oder -objekt → vollständiges Profil (fehlende Werte wie „sauber“). */
export function resolveProfile(profil) {
  if (typeof profil === 'string') {
    const p = PROFILE[profil];
    if (!p) throw new Error(`Unbekanntes Störprofil „${profil}“ (bekannt: ${Object.keys(PROFILE).join(', ')})`);
    return { name: profil, ...p };
  }
  if (!profil || typeof profil !== 'object') throw new Error('Störprofil fehlt');
  return { name: profil.name || 'eigen', ...PROFILE.sauber, ...profil };
}

const pick = (v, rng) => (Array.isArray(v) ? rng.range(v[0], v[1]) : v);

/**
 * Konkrete Störwerte einer Seite (für die Metadaten des Korpus zurückgegeben).
 * Längen sind hier schon auf die Auflösung `dpi` umgerechnet.
 */
export function sampleParams(profil, { seed = 1, page = 1, dpi = 200 } = {}) {
  const p = resolveProfile(profil);
  const rng = makeRng(hashSeed('parameter', seed, page, p.name));
  const k = dpi / 200;
  const s = {
    profil: p.name,
    schraeg: pick(p.schraeg, rng) * rng.sign() + 0, // + 0: aus -0 wird 0
    perspektive: pick(p.perspektive, rng) * rng.sign() + 0,
    perspektiveAchse: rng() < 0.5 ? 'x' : 'y',
    woelbung: pick(p.woelbung, rng) * k,
    versatzX: pick(p.versatz, rng) * rng.sign() + 0,
    versatzY: pick(p.versatz, rng) * rng.sign() + 0,
    skala: pick(p.skala, rng),
    rand: p.rand,
    brechen: pick(p.brechen, rng),
    brechenLaenge: pick(p.brechenLaenge, rng) * k,
    binaer: rng() < (p.binaer || 0),
    binaerSchwelle: pick(p.binaerSchwelle, rng),
    unschaerfe: pick(p.unschaerfe, rng) * k,
    papier: pick(p.papier, rng),
    papierUngleich: pick(p.papierUngleich, rng),
    verlauf: pick(p.verlauf, rng),
    verlaufWinkel: rng.range(0, 2 * Math.PI),
    tinte: pick(p.tinte, rng),
    tinteUngleich: pick(p.tinteUngleich, rng),
    gamma: pick(p.gamma, rng),
    kontrast: pick(p.kontrast, rng),
    rauschen: pick(p.rauschen, rng),
    salzPfeffer: pick(p.salzPfeffer, rng),
    staub: Math.round(pick(p.staub, rng)),
    jpeg: Math.round(pick(p.jpeg, rng)),
    dpi,
  };
  return s;
}

// ---------------------------------------------------------------------------------------------
// Bausteine
// ---------------------------------------------------------------------------------------------

/**
 * Glattes Zufallsfeld (Value-Noise) als Funktion: grobes Gitter mit Zellgröße `cell` px, bilinear
 * mit Smoothstep interpoliert, Werte in [0, 1]. Das Gitter ist klein; ausgewertet wird zeilenweise.
 */
export function valueNoise(width, height, cell, rng) {
  const gw = Math.ceil(width / cell) + 2, gh = Math.ceil(height / cell) + 2;
  const g = new Float32Array(gw * gh); // nur das grobe Gitter, nie die ganze Seite
  for (let i = 0; i < g.length; i++) g[i] = rng();
  const sm = (t) => t * t * (3 - 2 * t);
  return {
    /** Wert an einer Stelle */
    at(x, y) {
      const fx = x / cell, ix = Math.floor(fx), tx = sm(fx - ix);
      const fy = y / cell, iy = Math.floor(fy), ty = sm(fy - iy);
      const r0 = iy * gw, r1 = (iy + 1) * gw;
      const a = g[r0 + ix] + (g[r0 + ix + 1] - g[r0 + ix]) * tx;
      const b = g[r1 + ix] + (g[r1 + ix + 1] - g[r1 + ix]) * tx;
      return a + (b - a) * ty;
    },
    /** Schwelle, über der etwa der Anteil `q` aller Werte liegt (aus 4096 Stichproben) */
    quantileAbove(q, rng) {
      const n = 4096, v = new Float32Array(n);
      for (let i = 0; i < n; i++) v[i] = this.at(rng() * width, rng() * height);
      v.sort();
      return v[Math.min(n - 1, Math.max(0, Math.round((1 - q) * n)))];
    },
    /** eine Zeile des Felds in `out` (Float32Array der Breite width) schreiben */
    row(y, out) {
      const fy = y / cell, iy = Math.floor(fy), ty = sm(fy - iy);
      const r0 = iy * gw, r1 = (iy + 1) * gw;
      for (let x = 0; x < width; x++) {
        const fx = x / cell, ix = Math.floor(fx), tx = sm(fx - ix);
        const a = g[r0 + ix] + (g[r0 + ix + 1] - g[r0 + ix]) * tx;
        const b = g[r1 + ix] + (g[r1 + ix + 1] - g[r1 + ix]) * tx;
        out[x] = a + (b - a) * ty;
      }
    },
  };
}

/**
 * Dünne Striche brechen: Tintenpixel, deren senkrechter oder waagrechter Lauf höchstens `dicke` px
 * lang ist (Notenlinien, Hälse, Hilfslinien, Taktstriche), werden dort weiß, wo ein glattes
 * Zufallsfeld über der Schwelle liegt. Dicke Formen (Notenköpfe, Balken, Schlüssel) bleiben ganz.
 */
export function breakThinLines(img, width, height, { anteil, laenge, dicke }, rng) {
  if (!(anteil > 0)) return img;
  const INK = 150;
  const run = new Uint8Array(width * height); // min(senkrechter, waagrechter Lauf), gekappt auf 255
  // waagrechte Läufe
  for (let y = 0; y < height; y++) {
    const o = y * width;
    let x = 0;
    while (x < width) {
      if (img[o + x] >= INK) { x++; continue; }
      let e = x; while (e < width && img[o + e] < INK) e++;
      const len = Math.min(255, e - x);
      for (let i = x; i < e; i++) run[o + i] = len;
      x = e;
    }
  }
  // senkrechte Läufe (Minimum mit dem waagrechten)
  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < height) {
      if (img[y * width + x] >= INK) { y++; continue; }
      let e = y; while (e < height && img[e * width + x] < INK) e++;
      const len = Math.min(255, e - y);
      for (let i = y; i < e; i++) { const p = i * width + x; if (len < run[p]) run[p] = len; }
      y = e;
    }
  }
  const field = valueNoise(width, height, Math.max(2, laenge), rng);
  const row = new Float32Array(width);
  const cut = field.quantileAbove(anteil, rng); // etwa `anteil` der dünnen Strichpixel bricht
  for (let y = 0; y < height; y++) {
    field.row(y, row);
    const o = y * width;
    for (let x = 0; x < width; x++) {
      const p = o + x;
      if (run[p] && run[p] <= dicke && row[x] > cut) {
        // Rand des Bruchs weich: halb gebrochen = grau
        const t = Math.min(1, (row[x] - cut) / 0.04);
        img[p] = img[p] + ((255 - img[p]) * t) | 0;
      }
    }
  }
  return img;
}

/** Separierbare Gauß-Unschärfe mit ganzzahligem Kern (Summe 4096), Ergebnis wieder uint8. */
export function gaussBlur(img, width, height, sigma) {
  if (!(sigma > 0.15)) return img;
  const r = Math.max(1, Math.ceil(sigma * 2.6));
  const w = new Int32Array(2 * r + 1);
  let sum = 0;
  const f = [];
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); f.push(v); sum += v; }
  let isum = 0;
  for (let i = 0; i < f.length; i++) { w[i] = Math.round((f[i] / sum) * 4096); isum += w[i]; }
  w[r] += 4096 - isum;
  const tmp = new Uint8Array(width * height);
  // waagrecht
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) {
        let xx = x + k; if (xx < 0) xx = 0; else if (xx >= width) xx = width - 1;
        acc += img[o + xx] * w[k + r];
      }
      tmp[o + x] = (acc + 2048) >> 12;
    }
  }
  // senkrecht
  const out = img; // in place zurückschreiben
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) {
        let yy = y + k; if (yy < 0) yy = 0; else if (yy >= height) yy = height - 1;
        acc += tmp[yy * width + x] * w[k + r];
      }
      out[y * width + x] = (acc + 2048) >> 12;
    }
  }
  return out;
}

/**
 * „Kopie“: leicht weichzeichnen und mit räumlich schwankender Schwelle binarisieren.
 * Schwelle > 128 macht Striche fetter, < 128 dünner (und bricht sehr dünne Linien).
 */
export function copyBinarize(img, width, height, { schwelle, k }, rng) {
  gaussBlur(img, width, height, 0.6 * k);
  const field = valueNoise(width, height, Math.round(40 * k), rng);
  const row = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    field.row(y, row);
    const o = y * width;
    for (let x = 0; x < width; x++) {
      const t = schwelle + (row[x] - 0.5) * 36;
      img[o + x] = img[o + x] < t ? 0 : 255;
    }
  }
  return img;
}

/**
 * Lage auf dem Scanner: Projektion (Drehung um die Mitte, Skala, Versatz, Trapez) plus Wölbung,
 * bilinear abgetastet. Außerhalb des Blatts: `rand` (Grauwert) oder weiß.
 */
export function warp(src, width, height, { schraeg, skala, versatzX, versatzY, perspektive, perspektiveAchse, woelbung, rand }) {
  const th = (schraeg * Math.PI) / 180;
  if (!th && skala === 1 && !versatzX && !versatzY && !perspektive && !woelbung) return src;
  const out = new Uint8Array(width * height);
  const cx = width / 2, cy = height / 2;
  const cos = Math.cos(th), sin = Math.sin(th);
  // Ziel → Quelle: erst Trapez rückgängig, dann Drehung/Skala/Versatz invers
  const pe = (perspektive / 1000) / (perspektiveAchse === 'x' ? width : height);
  const tx = versatzX * width, ty = versatzY * height;
  const fill = rand == null ? 255 : rand;
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let x = 0; x < width; x++) {
      // Trapez: eine Kante wird um `perspektive` Promille gestaucht
      let dx = x - cx, dy = y - cy;
      const w = 1 + pe * (perspektiveAchse === 'x' ? dx : dy);
      dx *= w; dy *= w;
      // inverse Drehung + Skala + Versatz
      dx -= tx; dy -= ty;
      let sx = (cos * dx + sin * dy) / skala + cx;
      let sy = (-sin * dx + cos * dy) / skala + cy;
      if (woelbung) {
        // Zeilen biegen sich zum linken Rand (Bund) hin nach unten
        const u = 1 - sx / width;
        sy -= woelbung * u * u * u;
      }
      if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) {
        // knapp außerhalb (unter einem Pixel): Papier, sonst Rand
        out[o + x] = sx > -1 && sy > -1 && sx < width && sy < height ? 255 : fill;
        continue;
      }
      const ix = sx | 0, iy = sy | 0;
      const fx = sx - ix, fy = sy - iy;
      const p = iy * width + ix;
      const a = src[p], b = ix + 1 < width ? src[p + 1] : a;
      const c = iy + 1 < height ? src[p + width] : a, d = ix + 1 < width && iy + 1 < height ? src[p + width + 1] : c;
      const top = a + (b - a) * fx, bot = c + (d - c) * fx;
      out[o + x] = (top + (bot - top) * fy + 0.5) | 0;
    }
  }
  return out;
}

/**
 * Papier, Tinte, Kennlinie, Rauschen: in einem Durchgang je Zeile.
 * Weiß wird zum (fleckigen) Papierton, Schwarz zum Tintenton; dann Gamma/Kontrast und Gauß-Rauschen.
 */
export function paperAndNoise(img, width, height, s, rng) {
  const k = s.dpi / 200;
  const paperField = valueNoise(width, height, Math.round(260 * k), rng);
  const paperFine = valueNoise(width, height, Math.round(45 * k), rng);
  const inkField = valueNoise(width, height, Math.round(120 * k), rng);
  const rowP = new Float32Array(width), rowF = new Float32Array(width), rowI = new Float32Array(width);
  // Kennlinie als Tabelle
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    let t = Math.pow(v / 255, s.gamma) * 255;
    t = 128 + (t - 128) * s.kontrast;
    lut[v] = Math.max(0, Math.min(255, Math.round(t)));
  }
  // Rauschtabelle: 64k Gauß-Werte, Index per schnellem xorshift
  const N = 65536;
  const noise = new Int16Array(N);
  for (let i = 0; i < N; i++) noise[i] = Math.round(rng.gauss() * s.rauschen);
  let xs = (hashSeed('rauschen', rng.int(2 ** 31)) | 1) >>> 0;
  const gx = Math.cos(s.verlaufWinkel), gy = Math.sin(s.verlaufWinkel);
  const isClean = s.papier >= 255 && !s.papierUngleich && !s.verlauf && !s.tinte && !s.tinteUngleich;
  for (let y = 0; y < height; y++) {
    if (!isClean) { paperField.row(y, rowP); paperFine.row(y, rowF); inkField.row(y, rowI); }
    const o = y * width;
    const vy = (y / height - 0.5) * gy;
    for (let x = 0; x < width; x++) {
      let v = img[o + x];
      if (!isClean) {
        const grad = ((x / width - 0.5) * gx + vy) * s.verlauf;
        const paper = s.papier + (rowP[x] - 0.5) * 2 * s.papierUngleich + (rowF[x] - 0.5) * 0.4 * s.papierUngleich - grad;
        const ink = s.tinte + (rowI[x] - 0.5) * 2 * s.tinteUngleich;
        v = ink + ((paper - ink) * v) / 255;
        if (v < 0) v = 0; else if (v > 255) v = 255;
        v = lut[v | 0];
      } else if (s.gamma !== 1 || s.kontrast !== 1) v = lut[v];
      if (s.rauschen > 0) {
        xs ^= xs << 13; xs >>>= 0; xs ^= xs >>> 17; xs ^= xs << 5; xs >>>= 0;
        v += noise[xs & 0xffff];
        if (v < 0) v = 0; else if (v > 255) v = 255;
      }
      img[o + x] = v;
    }
  }
  return img;
}

/** Salz und Pfeffer (Einzelpixel) und Staubkörner (kleine weiche Flecken). */
export function specks(img, width, height, s, rng) {
  const k = s.dpi / 200;
  const n = Math.round(s.salzPfeffer * width * height);
  for (let i = 0; i < n; i++) {
    const p = rng.int(width * height);
    img[p] = rng() < 0.6 ? Math.round(s.tinte + rng() * 40) : 255;
  }
  for (let i = 0; i < s.staub; i++) {
    const cx = rng.range(0, width), cy = rng.range(0, height);
    const r = rng.range(0.5, 1.8) * k;
    const dark = s.tinte + rng() * 60;
    const x0 = Math.max(0, Math.floor(cx - r - 1)), x1 = Math.min(width - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1)), y1 = Math.min(height - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const a = Math.max(0, Math.min(1, r + 0.5 - d));
        if (a > 0) { const p = y * width + x; img[p] = Math.min(img[p], Math.round(img[p] + (dark - img[p]) * a)); }
      }
    }
  }
  return img;
}

// ---------------------------------------------------------------------------------------------
// Gesamtkette
// ---------------------------------------------------------------------------------------------

/**
 * Eine gerasterte Seite stören. `gray` wird nicht verändert.
 * @param {{data:Uint8Array,width:number,height:number}} gray
 * @param {object} s  Werte aus sampleParams()
 * @param {{seed?:number, page?:number}} [o]
 * @returns {{data:Uint8Array,width:number,height:number}}
 */
export function degradeGray(gray, s, { seed = 1, page = 1 } = {}) {
  const { width, height } = gray;
  const k = s.dpi / 200;
  const rng = (step) => makeRng(hashSeed(step, seed, page, s.profil));
  let img = new Uint8Array(gray.data);
  // 1. Druck/Kopie
  if (s.brechen > 0) breakThinLines(img, width, height, { anteil: s.brechen, laenge: s.brechenLaenge, dicke: Math.max(2, Math.round(2.2 * k)) }, rng('brechen'));
  if (s.binaer) copyBinarize(img, width, height, { schwelle: s.binaerSchwelle, k }, rng('binaer'));
  // 2. Lage
  img = warp(img, width, height, s);
  // 3. Optik
  gaussBlur(img, width, height, s.unschaerfe);
  // 4.–6.
  paperAndNoise(img, width, height, s, rng('papier'));
  if (s.salzPfeffer > 0 || s.staub > 0) specks(img, width, height, s, rng('staub'));
  return { data: img, width, height };
}
