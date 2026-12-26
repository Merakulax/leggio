/**
 * Wellenlinie unter einem Takt, an dem es beim Üben hakt, für beide Ansichten. Farbe und Welle stehen in styles.css (.hard-mark).
 * @param {number} x Pixel im Blatt oder in der Zeile @param {number} y @param {number} w
 * @param {number} space  Abstand zweier Notenlinien in Pixeln, danach richtet sich die Größe der Welle
 */
export function hardMark(x, y, w, space) {
  const el = document.createElement('div');
  el.className = 'hard-mark';
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${Math.max(4, 0.7 * space)}px` });
  return el;
}
