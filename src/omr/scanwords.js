/**
 * Leggio – Wörter in einem Scan finden: Welche schwarzen Flecken neben den Notenzeilen könnten Schrift sein?
 *
 * Eine Texterkennung über die ganze Seite liest in Noten viel Unsinn und braucht lange. Darum bekommt sie nur, was wie
 * eine Textzeile aussieht: kleine, getrennte Flecken nebeneinander, außerhalb der Notenlinien. Alles andere bleibt weiß.
 * Läuft ohne DOM; gelesen wird in src/view/scantext.js.
 */

const DARK = 150;
/** Maße in Linienabständen */
const PRINT = { tall: 3.2, wide: 5, marks: 3 }, HAND = { tall: 5, wide: 9, marks: 2 }; // von Hand wird größer geschrieben und mehr verbunden
const SPECK = 0.12, GAP = 1.3, WORD_GAP = 4.5, LINE = { wide: 1.6, tall: 0.75 };

/** Zusammenhängende dunkle Flecken als Kästen, ohne die Notenzeilen und alles, was an ihnen hängt. */
function blobs({ data, width, height }, s, letter) {
  const seen = new Uint8Array(width * height), stack = new Int32Array(width * height), out = [], big = letter.tall * s, wide = letter.wide * s;
  for (let start = 0; start < data.length; start++) {
    if (seen[start] || data[start] >= DARK) continue;
    let n = 0, count = 0, x0 = width, x1 = 0, y0 = height, y1 = 0;
    stack[n++] = start; seen[start] = 1;
    while (n) {
      const i = stack[--n], x = i % width, y = (i / width) | 0;
      count++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const u = x + dx, v = y + dy, k = v * width + u;
        if (u < 0 || v < 0 || u >= width || v >= height || seen[k] || data[k] >= DARK) continue;
        seen[k] = 1; stack[n++] = k;
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (h > big || w > wide || count < (SPECK * s) ** 2) continue;
    out.push({ x0, x1: x1 + 1, y0, y1: y1 + 1, w, h, count, seed: start });
  }
  return out;
}

/** Wörter einer Wendung zusammenlegen, auch weit gesperrte („poco   a   poco“), samt einzelner Buchstaben dazwischen. */
function joinWords(good, lines, s) {
  good.sort((a, b) => a.x0 - b.x0);
  for (let i = 0; i < good.length; i++) for (let j = i + 1; j < good.length; j++) {
    const a = good[i], b = good[j], over = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0), ha = a.y1 - a.y0, hb = b.y1 - b.y0;
    if (b.x0 < a.x1 || b.x0 - a.x1 > WORD_GAP * s || over < 0.6 * Math.min(ha, hb) || Math.max(ha, hb) > 1.9 * Math.min(ha, hb)) continue;
    const y0 = Math.min(a.y0, b.y0), y1 = Math.max(a.y1, b.y1);
    const between = lines.filter((l) => !good.includes(l) && l.x0 >= a.x1 && l.x1 <= b.x0 && l.y0 > y0 - 0.2 * s && l.y1 < y1 + 0.2 * s);
    a.parts.push(...between.flatMap((l) => l.parts), ...b.parts);
    Object.assign(a, { x1: b.x1, y0, y1 });
    good.splice(j, 1);
    j = i; // von vorn: Das längere Stück reicht jetzt weiter
  }
}

/**
 * Stellen, die nach einer Zeile Text aussehen.
 * @param {{data:Uint8Array, width:number, height:number}} img  Graubild
 * @param {number} s  Linienabstand
 * @param {Array} staves  Notenzeilen (staffdetect.js), deren Inneres nicht zählt
 * @param {{hand?:boolean}} [opt]  Handschrift: steht für sich in einem eigenen Bild, darum auch auf den Linien
 * @returns {Array<{x0:number, x1:number, y0:number, y1:number, parts:object[]}>}
 */
export function textSpots(img, s, staves, { hand = false } = {}) {
  const letter = hand ? HAND : PRINT;
  const inside = (b) => !hand && staves.some((q) => b.y1 > q.top - 0.2 * s && b.y0 < q.bottom + 0.2 * s && b.x1 > (q.x0 ?? 0) && b.x0 < (q.x1 ?? img.width));
  const all = blobs(img, s, letter).filter((b) => !inside(b)).sort((a, b) => a.x0 - b.x0);
  const letters = all.filter((b) => b.h > 0.5 * s), lines = [];
  for (const b of letters) {
    // Buchstaben einer Zeile überlappen sich in der Höhe und stehen dicht beieinander
    const near = lines.filter((l) => { const e = l.parts.at(-1); return b.x0 - l.x1 < GAP * s && b.x0 - l.x1 > -1.2 * s && Math.min(l.y1, b.y1) - Math.max(l.y0, b.y0) > 0.45 * Math.min(b.h, e.h); }).sort((p, q) => q.x1 - p.x1)[0];
    if (near) { near.parts.push(b); near.x1 = Math.max(near.x1, b.x1); near.y0 = Math.min(near.y0, b.y0); near.y1 = Math.max(near.y1, b.y1); }
    else lines.push({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1, parts: [b] });
  }
  const good = lines.filter((l) => l.x1 - l.x0 > LINE.wide * s && l.y1 - l.y0 > LINE.tall * s && l.y1 - l.y0 < 1.3 * letter.tall * s && l.parts.length + all.filter((b) => b.h <= 0.5 * s && b.x0 > l.x0 && b.x1 < l.x1 + 0.8 * s && b.y0 > l.y0 && b.y1 < l.y1 + 0.3 * s).length >= letter.marks);
  joinWords(good, lines, s);
  // i-Punkte und Punkte hinter Abkürzungen
  for (const b of all) if (b.h <= 0.5 * s) {
    const l = good.find((q) => b.x0 > q.x0 - 0.5 * s && b.x1 < q.x1 + 0.8 * s && b.y0 > q.y0 - 0.6 * s && b.y1 < q.y1 + 0.3 * s);
    if (l) { l.parts.push(b); l.x1 = Math.max(l.x1, b.x1); }
  }
  return good;
}

/**
 * Die gefundenen Zeilen untereinander auf ein weißes Blatt, nur ihre eigenen Buchstaben.
 * @returns {{data:Uint8Array, width:number, height:number, rows:Array<{y0:number, y1:number, x:number, y:number}>, pad:number}}  x, y: wo die Zeile auf der Seite beginnt
 */
export function textSheet(img, spots, s) {
  const pad = Math.round(1.2 * s), rows = [];
  let y = pad;
  for (const spot of spots) { const h = Math.round(spot.y1 - spot.y0); rows.push({ y0: y, y1: y + h, spot }); y += h + Math.round(1.6 * s); }
  const width = Math.max(1, ...spots.map((p) => p.x1 - p.x0)) + 2 * pad, height = y + pad, data = new Uint8Array(width * height).fill(255);
  for (const { y0, spot } of rows) for (const b of spot.parts) for (let v = Math.max(spot.y0, b.y0 - 1); v < Math.min(spot.y1, b.y1 + 1); v++) for (let u = Math.max(spot.x0, b.x0 - 1); u < Math.min(spot.x1, b.x1 + 1); u++) {
    data[(v - spot.y0 + y0) * width + u - spot.x0 + pad] = img.data[v * img.width + u];
  }
  return { data, width, height, rows: rows.map(({ y0: a, y1: b, spot: { x0, y0 } }) => ({ y0: a, y1: b, x: x0, y: y0 })), pad };
}
