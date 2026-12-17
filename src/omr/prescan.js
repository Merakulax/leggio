// Leggio – Vorabscan im Browser: welche Seiten, in welchen Streifen, und wie die Schalter zusammenkommen.
// Reine Funktionen (ohne DOM), damit sie in Node getestet werden können.

/**
 * Welche Seiten schauen wir an? Gleichmäßig verteilt, erste Seite immer dabei.
 * @returns {number[]} 1-basierte Seitennummern
 */
export function pickPages(numPages, max = 4) {
  if (numPages <= max) return Array.from({ length: numPages }, (_, i) => i + 1);
  const out = new Set([1]);
  for (let k = 1; k < max; k++) out.add(1 + Math.round((k * (numPages - 1)) / (max - 1)));
  return [...out].sort((a, b) => a - b);
}

/**
 * Seite in waagerechte Streifen teilen, ohne Systeme zu zerschneiden. Ganze Seiten würde die API auf
 * etwa 1568 px lange Kante verkleinern – dann sind Vorschlagsnoten nur noch wenige Pixel groß.
 * Streifen von höchstens `maxH` Pixeln bleiben in voller Analyse-Auflösung (1800 px breit).
 * @param {number} height Seitenhöhe in Pixeln
 * @param {{top:number,bottom:number,spacing:number}[]} systems aus staffdetect
 * @returns {{y0:number,y1:number}[]}
 */
export function planBands(height, systems = [], maxH = 1100) {
  if (!systems.length) {
    const n = Math.max(1, Math.ceil(height / maxH));
    return Array.from({ length: n }, (_, i) => ({ y0: Math.round((i * height) / n), y1: Math.round(((i + 1) * height) / n) }));
  }
  // Jedes System mit Rand für Fingersatz, Akkordsymbole, Liedtext
  const spans = systems
    .map((s) => ({ y0: Math.max(0, Math.round(s.top - 5 * s.spacing)), y1: Math.min(height, Math.round(s.bottom + 5 * s.spacing)) }))
    .sort((a, b) => a.y0 - b.y0);
  const bands = [];
  let cur = null;
  for (const sp of spans) {
    if (cur && sp.y1 - cur.y0 <= maxH) { cur.y1 = Math.max(cur.y1, sp.y1); continue; }
    if (cur) bands.push(cur);
    cur = { ...sp };
    // Ein einzelnes System, das höher ist als maxH (großes Partitursystem), in Stücke teilen
    while (cur.y1 - cur.y0 > maxH) { bands.push({ y0: cur.y0, y1: cur.y0 + maxH }); cur.y0 += maxH - 40; }
  }
  if (cur) bands.push(cur);
  return bands;
}

/** Höchstens `max` Streifen insgesamt, gleichmäßig über alle ausgewählten Seiten verteilt. */
export function limitBands(perPage, max = 12) {
  const all = perPage.flatMap(({ page, bands }) => bands.map((b) => ({ page, ...b })));
  if (all.length <= max) return all;
  const out = [];
  for (let k = 0; k < max; k++) out.push(all[Math.floor((k * all.length) / max)]);
  return out;
}

/**
 * Wirksame Schalter: Audiveris-Standard ← Vorschlag aus dem Vorabscan ← Änderungen von Hand.
 * @param {Record<string,{audiveris:boolean}>} catalog  Schalter-Katalog vom Server (/api/status)
 * @param {Record<string,boolean>|null} suggested
 * @param {Record<string,boolean>} overrides
 * @returns {Record<string,{value:boolean, source:'standard'|'claude'|'hand'}>}
 */
export function effectiveSwitches(catalog, suggested, overrides = {}) {
  const out = {};
  for (const [k, c] of Object.entries(catalog || {})) {
    if (Object.hasOwn(overrides, k)) out[k] = { value: !!overrides[k], source: 'hand' };
    else if (suggested && Object.hasOwn(suggested, k) && suggested[k] !== c.audiveris) out[k] = { value: !!suggested[k], source: 'claude' };
    else out[k] = { value: suggested && Object.hasOwn(suggested, k) ? !!suggested[k] : !!c.audiveris, source: 'standard' };
  }
  return out;
}
