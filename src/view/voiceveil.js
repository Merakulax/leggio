/** Leggio – Schleier über den Notenzeilen, die nicht hervorgehoben sind (für pdfview.js und xmlview.js). */

/**
 * Welche Streifen eines Systems blass werden, die Grenze liegt mitten zwischen zwei Zeilen.
 * @param {{top:number, bottom:number}[]} staves  von oben nach unten
 * @param {{on:number[], of:number}} front
 * @param {number} spacing  Abstand der Notenlinien; mehr als sechs davon über der ersten Zeile stehen Titel und Tempo
 * @returns {[number, number][]}  leer, wenn das System nicht alle Zeilen zeigt: Dann ist unklar, welche welche ist
 */
export function pale(staves, { on, of }, top, bottom, spacing) {
  if (staves?.length !== of) return [];
  const edge = [Math.max(top, staves[0].top - 6 * spacing), ...staves.slice(1).map((s, i) => (staves[i].bottom + s.top) / 2), bottom], out = [];
  staves.forEach((_, i) => {
    if (on.includes(i)) return;
    if (out.at(-1)?.[1] === edge[i]) out.at(-1)[1] = edge[i + 1]; else out.push([edge[i], edge[i + 1]]);
  });
  return out;
}

/** @param {[number, number, number, number][]} boxes  x, y, Breite, Höhe in Pixeln */
export function veils(boxes) {
  const layer = document.createElement('div');
  layer.className = 'voice-layer';
  for (const [x, y, w, h] of boxes) {
    const d = document.createElement('div');
    d.className = 'range-veil';
    Object.assign(d.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${Math.max(0, h)}px` });
    layer.append(d);
  }
  return layer;
}
