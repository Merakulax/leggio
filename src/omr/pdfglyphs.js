/**
 * Leggio – Notenzeichen direkt aus der PDF lesen, ohne Bilderkennung.
 *
 * Eine PDF aus einem Notensatzprogramm enthält Köpfe, Vorzeichen und Schlüssel als Zeichen einer Notenschrift
 * mit genauer Lage. pdf.js liefert sie als Zeichenbefehle; hier werden daraus Zeichen in Pixeln des
 * Analysebilds. Scans enthalten nur ein Bild und ergeben eine leere Liste.
 */

const SMUFL = new Map([
  [0xe0a4, 'head'], [0xe0a3, 'half'], [0xe0a2, 'whole'],
  [0xe260, 'flat'], [0xe261, 'natural'], [0xe262, 'sharp'], [0xe263, 'dsharp'], [0xe264, 'dflat'],
  [0xe050, 'G'], [0xe052, 'G-8'], [0xe053, 'G+8'], [0xe07a, 'G'],
  [0xe062, 'F'], [0xe064, 'F-8'], [0xe065, 'F+8'], [0xe07c, 'F'], [0xe05c, 'C'], [0xe07b, 'C'],
]);
/** Belegung von Sonata, die Opus (Sibelius), Maestro (Finale) und Petrucci übernommen haben: als Unicode und als Mac-Zeichencode. */
const SONATA = new Map([
  [0x153, 'head'], [0xcf, 'head'], [0x2d9, 'half'], [0xfa, 'half'], [0x77, 'whole'],
  [0x62, 'flat'], [0x6e, 'natural'], [0x23, 'sharp'], [0x2039, 'dsharp'], [0xdc, 'dsharp'], [0x222b, 'dflat'], [0xba, 'dflat'],
  [0x26, 'G'], [0x56, 'G-8'], [0x3f, 'F'], [0x42, 'C'],
]);
const SONATA_FONT = /^(opus|maestro|petrucci|sonata|engraver)(std)?([-,].*)?$/i;
const ALTER = { dflat: -2, flat: -1, natural: 0, sharp: 1, dsharp: 2 };
const LINE = { G: 2, F: 4, C: 3 };

/** Zeichen einordnen: { type:'head'|'accidental'|'clef', … } oder null. */
export function classifyGlyph(fontName, code) {
  const name = String(fontName || '').replace(/^[A-Z]{6}\+/, '');
  let k = SMUFL.get(code);
  if (!k && code >= 0xf000 && code <= 0xf0ff && SONATA_FONT.test(name)) code -= 0xf000; // Symbolschrift unter Windows
  if (!k && SONATA_FONT.test(name)) k = SONATA.get(code);
  if (!k) return null;
  if (k === 'head' || k === 'half' || k === 'whole') return { type: 'head', shape: k };
  if (k in ALTER) return { type: 'accidental', alter: ALTER[k] };
  return { type: 'clef', sign: k[0], line: LINE[k[0]], octaveChange: k.endsWith('-8') ? -1 : k.endsWith('+8') ? 1 : 0 };
}

const mul = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

/**
 * Textbefehle einer Seite nachvollziehen.
 * @param {{fnArray:number[], argsArray:Array}} list  page.getOperatorList()
 * @param {object} OPS  pdfjs.OPS
 * @param {number[]} viewport  Umrechnung PDF → Pixel (viewport.transform)
 * @param {(id:string)=>string} fontName
 * @returns {Array<{type:string, x:number, y:number, w:number, size:number}>} x = linker Rand, y = Bezugshöhe des Zeichens
 */
export function glyphsFromOperators(list, OPS, viewport, fontName) {
  const out = [];
  let ctm = viewport, tm = [1, 0, 0, 1, 0, 0], line = tm;
  let g = { font: '', size: 0, charSpace: 0, wordSpace: 0, scale: 1, rise: 0, leading: 0, visible: true };
  const stack = [];
  const names = new Map();
  const nameOf = (id) => { if (!names.has(id)) names.set(id, fontName(id)); return names.get(id); };
  const move = (x, y) => { line = mul(line, [1, 0, 0, 1, x, y]); tm = line; };
  const show = (items) => {
    for (const it of items || []) {
      if (typeof it === 'number') { tm = mul(tm, [1, 0, 0, 1, (-it / 1000) * g.size * g.scale, 0]); continue; }
      if (!it) continue;
      const w = ((it.width || 0) / 1000) * g.size;
      const kind = g.visible ? classifyGlyph(g.font, String(it.unicode || '').codePointAt(0) ?? 0) : null;
      if (kind) {
        const m = mul(ctm, mul(tm, [g.scale, 0, 0, 1, 0, g.rise]));
        const right = m[0] * w + m[4];
        out.push({ ...kind, x: Math.min(m[4], right), y: m[5], w: Math.abs(right - m[4]), size: Math.abs(g.size) * Math.hypot(m[2], m[3]) });
      }
      tm = mul(tm, [1, 0, 0, 1, (w + g.charSpace + (it.isSpace ? g.wordSpace : 0)) * g.scale, 0]);
    }
  };
  list.fnArray.forEach((fn, i) => {
    const a = list.argsArray[i] || [];
    switch (fn) {
      case OPS.save: stack.push([ctm, { ...g }]); break;
      case OPS.restore: if (stack.length) [ctm, g] = stack.pop(); break;
      case OPS.transform: ctm = mul(ctm, a); break;
      case OPS.paintFormXObjectBegin: stack.push([ctm, { ...g }]); if (a[0]) ctm = mul(ctm, a[0]); break;
      case OPS.paintFormXObjectEnd: if (stack.length) [ctm, g] = stack.pop(); break;
      case OPS.beginText: tm = line = [1, 0, 0, 1, 0, 0]; break;
      case OPS.setFont: g.font = nameOf(a[0]); g.size = a[1]; break;
      case OPS.setTextMatrix: { const m = a.length === 6 ? a : a[0]; tm = line = Array.from({ length: 6 }, (_, k) => m[k]); break; }
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: g.leading = a[1]; move(a[0], a[1]); break;
      case OPS.setLeading: g.leading = -a[0]; break;
      case OPS.nextLine: move(0, g.leading); break;
      case OPS.setCharSpacing: g.charSpace = a[0]; break;
      case OPS.setWordSpacing: g.wordSpace = a[0]; break;
      case OPS.setHScale: g.scale = a[0] / 100; break;
      case OPS.setTextRise: g.rise = a[0]; break;
      case OPS.setTextRenderingMode: g.visible = a[0] !== 3 && a[0] !== 7; break;
      case OPS.showText: show(a[0]); break;
      default: break;
    }
  });
  return out;
}

/** Notenzeichen einer Seite, [] bei Scans oder unbekannter Notenschrift. */
export async function readPageGlyphs(page, viewport, OPS) {
  const list = await page.getOperatorList();
  const fontName = (id) => {
    try { return (id.startsWith('g_') ? page.commonObjs : page.objs).get(id)?.name || ''; } catch { return ''; }
  };
  return glyphsFromOperators(list, OPS, viewport.transform, fontName);
}
