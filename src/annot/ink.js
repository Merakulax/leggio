// Stift-Striche: Geometrie ohne DOM (testbar in Node).
//
// Ein Strich ist eine Annotation wie jede andere:
//   { id, kind: 'ink', value: '', anchor, tool: 'pen'|'marker', color: 'red'|…, size, points: [x, y, p, …] }
// `points` sind ganze Zahlen relativ zum Anker: x und y in Zehntel-Einheiten, p = Druck 0..100.
// Eine Einheit ist 1/1000 der Seitenbreite (PDF) bzw. 1/10 Linienabstand (MusicXML); wie viele Pixel das
// sind, sagt die Ansicht (locateAnchor().unit). So passt der Strich bei jedem Zoom und in jeder Ansicht.

export const INK_COLORS = ['red', 'blue', 'green', 'ink'];
export const INK_SIZES = { pen: [1.6, 2.8, 4.6], marker: [14, 22, 32] };

/** Punkte weglassen, die weniger als `tol` von der Linie abweichen (Ramer-Douglas-Peucker). */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = pts[a], B = pts[b];
    let far = -1, dMax = tol;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(pts[i].x, pts[i].y, A.x, A.y, B.x, B.y);
      if (d > dMax) { dMax = d; far = i; }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Bildschirmpunkte [{x, y, p}] → gespeicherte Form, relativ zu (x0, y0). `unit` = Pixel je Einheit. */
export function encodePoints(pts, x0, y0, unit) {
  const out = [];
  for (const q of simplify(pts, 0.35)) {
    out.push(Math.round(((q.x - x0) / unit) * 10), Math.round(((q.y - y0) / unit) * 10), Math.round(Math.max(0, Math.min(1, q.p ?? 0.5)) * 100));
  }
  return out;
}

/** Gespeicherte Form → [{x, y, p}] in Einheiten. Unbrauchbare Daten (Import) ergeben eine leere Liste. */
export function decodePoints(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (let i = 0; i + 2 < arr.length; i += 3) {
    const x = arr[i] / 10, y = arr[i + 1] / 10, p = arr[i + 2] / 100;
    if (Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y, p: Number.isFinite(p) ? p : 0.5 });
  }
  return out;
}

/** Halbe Strichbreite bei Druck p (0.5 = normal, so malen auch Finger und Maus). */
export const penRadius = (size, p) => (size / 2) * (0.5 + Math.max(0, Math.min(1, p)));

const f2 = (v) => String(Math.round(v * 100) / 100);

/** SVG-Pfad eines Strichs in Einheiten. Stift: gefüllter Umriss, Breite nach Druck. Marker: Mittellinie. */
export function inkPath(item) {
  const pts = decodePoints(item.points);
  if (!pts.length) return '';
  if (item.tool === 'marker') {
    if (pts.length === 1) return `M${f2(pts[0].x)} ${f2(pts[0].y)}h0.01`;
    let d = `M${f2(pts[0].x)} ${f2(pts[0].y)}`;
    for (let i = 1; i < pts.length - 1; i++) d += `Q${f2(pts[i].x)} ${f2(pts[i].y)} ${f2((pts[i].x + pts[i + 1].x) / 2)} ${f2((pts[i].y + pts[i + 1].y) / 2)}`;
    return `${d}L${f2(pts.at(-1).x)} ${f2(pts.at(-1).y)}`;
  }
  const size = Number(item.size) > 0 ? Number(item.size) : INK_SIZES.pen[1];
  const n = pts.length;
  // alle Teilpfade laufen im Uhrzeigersinn: überlappende Flächen heben sich beim Füllen nicht auf
  const dot = (q) => { const r = f2(penRadius(size, q.p)); return `M${f2(q.x - penRadius(size, q.p))} ${f2(q.y)}a${r} ${r} 0 1 1 ${f2(2 * penRadius(size, q.p))} 0a${r} ${r} 0 1 1 ${f2(-2 * penRadius(size, q.p))} 0z`; };
  if (n === 1) return dot(pts[0]);
  const dir = (a, b) => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
  const left = [], right = [];
  let extra = '';
  for (let i = 0; i < n; i++) {
    const a = dir(pts[Math.max(0, i - 1)], pts[Math.max(1, i)]), b = dir(pts[Math.min(n - 2, i)], pts[Math.min(n - 1, i + 1)]);
    const sharp = a.x * b.x + a.y * b.y < 0.2;
    const m = sharp ? b : dir({ x: 0, y: 0 }, { x: a.x + b.x, y: a.y + b.y });
    const r = penRadius(size, pts[i].p);
    if (sharp && i > 0 && i < n - 1) {
      extra += dot(pts[i]); // Spitzkehre: Ecke rund ausfüllen
      left.push({ x: pts[i].x + a.y * r, y: pts[i].y - a.x * r }); right.push({ x: pts[i].x - a.y * r, y: pts[i].y + a.x * r });
    }
    left.push({ x: pts[i].x + m.y * r, y: pts[i].y - m.x * r });
    right.push({ x: pts[i].x - m.y * r, y: pts[i].y + m.x * r });
  }
  const run = (l) => {
    let d = '';
    for (let i = 1; i < l.length - 1; i++) d += `Q${f2(l[i].x)} ${f2(l[i].y)} ${f2((l[i].x + l[i + 1].x) / 2)} ${f2((l[i].y + l[i + 1].y) / 2)}`;
    return `${d}L${f2(l.at(-1).x)} ${f2(l.at(-1).y)}`;
  };
  right.reverse();
  const r1 = f2(penRadius(size, pts[n - 1].p)), r0 = f2(penRadius(size, pts[0].p));
  return `M${f2(left[0].x)} ${f2(left[0].y)}${run(left)}A${r1} ${r1} 0 0 1 ${f2(right[0].x)} ${f2(right[0].y)}${run(right)}A${r0} ${r0} 0 0 1 ${f2(left[0].x)} ${f2(left[0].y)}z${extra}`;
}

/** Trifft der Radierer (Kreis um x, y mit Radius r, alles in Einheiten relativ zum Anker) den Strich? */
export function inkHit(item, x, y, r) {
  return inkDistance(item, x, y) <= r;
}

/** Abstand eines Punkts zum Rand des Strichs (0 = darauf), in Einheiten relativ zum Anker. */
export function inkDistance(item, x, y) {
  const pts = decodePoints(item.points);
  let d = pts.length === 1 ? Math.hypot(pts[0].x - x, pts[0].y - y) : Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, distToSegment(x, y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y));
  return Math.max(0, d - (Number(item.size) || 2) / 2);
}
