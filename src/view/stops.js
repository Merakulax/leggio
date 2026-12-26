/**
 * Haltepunkte beim Blättern: Oben steht danach immer eine ganze Notenzeile. Läuft ohne DOM.
 * @typedef {{top:number, bottom:number}} Band  Lage einer Zeile im Scrollbereich, von oben nach unten
 */

const SLACK = 4; // so viel darf eine Zeile überstehen und gilt noch als ganz zu sehen

/**
 * Wohin ein Schritt blättert. Vorwärts kommt die erste Zeile nach oben, die noch nicht ganz zu sehen war;
 * rückwärts so viele ganze Zeilen, wie vor die jetzt oberste passen. Eine Zeile, die höher ist als der
 * Bildschirm, wird in sich geblättert.
 * @param {Band[]} bands
 * @param {number} top     jetziger Stand
 * @param {number} height  sichtbare Höhe
 * @param {number} dir     1 oder -1
 * @returns {number|null}  neuer Stand; null = da kommt nichts mehr
 */
export function nextStop(bands, top, height, dir) {
  const end = top + height;
  if (dir > 0) {
    const b = bands.find((x) => x.bottom > end + SLACK);
    if (!b) return null;
    return b.top > top + SLACK ? b.top : Math.min(top + 0.85 * height, Math.max(top + SLACK, b.bottom - height));
  }
  const last = bands.findLastIndex((x) => x.top < top - SLACK);
  if (last < 0) return top > SLACK ? 0 : null;
  const cut = bands[last].bottom > top + SLACK; // oben angeschnitten: die soll wieder ganz dastehen
  const low = cut ? Math.min(bands[last].bottom, top + 0.85 * height) : bands[last].bottom;
  if (low - bands[last].top > height + SLACK) return Math.max(bands[last].top, cut ? top - 0.85 * height : low - height);
  let k = last;
  while (k > 0 && low - bands[k - 1].top <= height + SLACK) k--;
  return k ? bands[k].top : Math.min(bands[0].top, Math.max(0, low - height));
}

/**
 * Wohin beim Mitlaufen: Die gespielte Zeile kommt nach oben. Springt eine Wiederholung bald in eine Zeile
 * darüber zurück und passt alles bis dahin zusammen auf den Bildschirm, bleibt deren Anfang oben stehen.
 * @param {Iterable<Band|null>} path  Zeilen in Spielreihenfolge, die gespielte zuerst; null = nicht auf diesem Blatt
 * @param {number} height  sichtbare Höhe
 * @returns {number|null}  neuer Stand
 */
export function followStop(path, height) {
  let top = null, bottom = 0;
  for (const b of path) {
    if (!b) break;
    if (top === null) { ({ top, bottom } = b); continue; }
    const t = Math.min(top, b.top), u = Math.max(bottom, b.bottom);
    if (u - t > height + SLACK) break;
    top = t; bottom = u;
  }
  return top;
}
