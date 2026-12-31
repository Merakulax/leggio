/**
 * Leggio – Stellen zwischen Druck und eigenem Notensatz umrechnen (rein rechnend, auch in Node).
 *
 * Bei Stücken mit PDF bleiben Eintragungen immer an der Stelle im Druck gespeichert ({ page, x, y } in Seitenanteilen). In der
 * Ansicht „Gesetzt“ stehen dieselben Takte woanders. Waagerecht verbindet beide der Schlag im Takt, senkrecht der Abstand zu den
 * Notenzeilen: Nah an einer Zeile gilt er genau, nur die Mitte zwischen zwei Zeilen wird gedehnt. Beide Richtungen passen
 * zueinander, sonst würde eine Notiz beim Setzen springen.
 */
import { beatX } from './layout.js';

const RIGID = 0.4; // Anteil des kleineren Zwischenraums, der an jeder Zeile ungedehnt bleibt

/**
 * Höhe von einem Stapel Notenzeilen in einen anderen übertragen.
 * @param {{top:number, bottom:number}[]} from  @param {{top:number, bottom:number}[]} to  gleich viele Zeilen, von oben
 */
export function mapStaffY(from, to, y) {
  const pts = [], sp = (s) => (s.bottom - s.top) / 4;
  from.forEach((a, i) => {
    const b = to[i], a2 = from[i + 1], b2 = to[i + 1];
    pts.push([a.top, b.top], [a.bottom, b.bottom]);
    if (!a2) return;
    const near = RIGID * Math.max(0, Math.min((a2.top - a.bottom) / sp(a), (b2.top - b.bottom) / sp(b)));
    if (near > 0) pts.push([a.bottom + near * sp(a), b.bottom + near * sp(b)], [a2.top - near * sp(a2), b2.top - near * sp(b2)]);
  });
  if (y <= pts[0][0]) return pts[0][1] + ((y - pts[0][0]) / sp(from[0])) * sp(to[0]);
  const last = pts.at(-1);
  if (y >= last[0]) return last[1] + ((y - last[0]) / sp(from.at(-1))) * sp(to.at(-1));
  const i = pts.findIndex(([v]) => v >= y), [a0, b0] = pts[i - 1], [a1, b1] = pts[i];
  return a1 > a0 ? b0 + ((y - a0) / (a1 - a0)) * (b1 - b0) : b0;
}

/** Zeilen, die es auf beiden Seiten gibt (`i` = die wievielte im System). Im Notensatz können welche ausgeblendet sein. */
function pair(a, b) {
  const both = a.map((s) => [s, b.find((o) => o.i === s.i)]).filter(([, o]) => o);
  if (both.length) return [both.map(([s]) => s), both.map(([, o]) => o)];
  return [[{ top: a[0].top, bottom: a.at(-1).bottom }], [{ top: b[0].top, bottom: b.at(-1).bottom }]];
}
const stavesOf = (s) => (s.staves?.length ? s.staves : [s]).map(({ top, bottom }, i) => ({ top, bottom, i }));

/** Umkehrung von beatX: Schlag an der Stelle x. Der Schlag läuft im Takt gleichmäßig mit x, je Abschnitt. */
export function xToBeat(layout, mi, x, beats) {
  let lo = 0, hi = beats;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (beatX(layout, mi, mid, beats) < x) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

/**
 * Wo im Stück liegt diese Stelle im Druck?
 * @param {import('./layout.js').MeasureLayout} layout  @param {(mi:number)=>number} beats  Länge eines Takts
 * @returns {{mi:number, beat:number, left:number, staves:object[], y:number, sp:number}|null}
 *   left = so viele Linienabstände vor der Musik (im Kopf der Zeile); null = über oder unter allen Noten, etwa im Titel
 */
export function fromPrint(layout, { page, x, y }, beats) {
  const k = layout.systems.findIndex((s) => s.page === page && y >= s.bandTop && y <= s.bandBottom);
  if (k < 0) return null;
  const s = layout.systems[k];
  let hit = null;
  layout.measures.forEach((m, mi) => {
    if (m?.system !== k) return;
    const d = x < m.x0 ? m.x0 - x : x > m.x1 ? x - m.x1 : 0;
    if (!hit || d < hit.d) hit = { mi, d };
  });
  if (!hit) return null;
  const { mi } = hit, start = beatX(layout, mi, 0, beats(mi));
  return { mi, beat: xToBeat(layout, mi, x, beats(mi)), left: Math.max(0, (start - x) / (s.spacingX || s.spacing)), staves: stavesOf(s), y, sp: s.spacing };
}

/**
 * Und zurück: die Stelle im Druck zu einem Punkt im Notensatz.
 * @param {{mi:number, beat:number, left?:number, staves:{top:number, bottom:number, i:number}[], y:number}} at  staves und y im Notensatz
 * @returns {{mode:'pdf', page:number, x:number, y:number}|null}  null = dieser Takt ist im Druck nicht gefunden
 */
export function toPrint(layout, at, beats) {
  const m = layout.measures[at.mi], s = m && layout.systems[m.system];
  if (!s) return null;
  const [from, to] = pair(at.staves, stavesOf(s)), y = mapStaffY(from, to, at.y), edge = 2e-4;
  const x = beatX(layout, at.mi, at.beat, beats(at.mi)) - (at.left || 0) * (s.spacingX || s.spacing);
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  return { mode: 'pdf', page: s.page, x: r4(Math.max(0, Math.min(1, x))), y: r4(Math.max(s.bandTop + edge, Math.min(s.bandBottom - edge, y))) };
}

/** Höhe einer Stelle aus fromPrint in den Zeilen des Notensatzes. */
export function staffY(at, staves) {
  const [from, to] = pair(at.staves, staves);
  return mapStaffY(from, to, at.y);
}
