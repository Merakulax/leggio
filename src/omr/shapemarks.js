/**
 * Leggio – Zeichen einer PDF-Seite deuten, die weder Name noch Code verrät: an der Form (glyphshape.js) und am Umfeld.
 *
 * Eine Form allein beweist nichts: Das „o“ eines Liedtexts sieht aus wie eine halbe Note, ein „b“ wie ein Be. Darum zählt
 * die Form erst in einer Schrift, die sich als Notenschrift ausgewiesen hat – durch bekannte Codes oder durch Köpfe, die auf
 * Linien und Zwischenräumen sitzen. Den Maßstab liefern die fünf Notenlinien der Seite; ohne sie wird nichts gedeutet.
 * Bei PDFs ohne Notenschrift (abcm2ps, Browser) sind die Zeichen gefüllte Pfade; auch die gehen hier hindurch. Ohne DOM.
 */

import { boundsOf, flatten, hung, MIN_SCORE, rankShapes } from './glyphshape.js';
import { PATH_ARGS } from './fontoutline.js';
import { drawnLines } from './lilypond.js';

const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];

/**
 * Notenzeilen einer Seite aus ihren langen waagerechten Linien: je fünf in gleichem Abstand.
 * @returns {null|{s:number, staves:Array<{x0:number, x1:number, top:number, s:number}>}}  s = üblicher Linienabstand
 */
export function staffRows(marks) {
  const flat = [];
  for (const g of marks) {
    const w = Math.abs(g.x1 - g.x);
    if (g.type === 'line' ? !g.dashed && Math.abs(g.y1 - g.y) < 0.002 * w : g.type === 'beam' && g.h < 0.02 * w && Math.abs(g.y1 - g.y) < 0.002 * w) flat.push([g.y, Math.min(g.x, g.x1), Math.max(g.x, g.x1)]);
  }
  if (flat.length < 5) return null;
  const longest = Math.max(...flat.map((l) => l[2] - l[1])), rows = [];
  for (const l of flat.sort((a, b) => a[0] - b[0])) {
    const r = rows.at(-1);
    if (r && l[0] - r.y < longest / 4000) r.parts.push(l); else rows.push({ y: l[0], parts: [l] });
  }
  for (const r of rows) { // Manche Programme ziehen die Linien Takt für Takt
    r.x0 = Math.min(...r.parts.map((p) => p[1])); r.x1 = Math.max(...r.parts.map((p) => p[2])); r.w = 0;
    let end = -Infinity;
    for (const [, a, b] of r.parts.sort((p, q) => p[1] - q[1])) { r.w += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
  }
  const long = rows.filter((r) => r.w > 0.08 * longest && r.w > 0.5 * (r.x1 - r.x0)), staves = [];
  for (let i = 0; i + 4 < long.length;) {
    const at = (y, tol) => long.find((r) => Math.abs(r.y - y) < tol && Math.abs(r.x0 - long[i].x0) < 0.05 * longest);
    let hit = null;
    for (let j = i + 1; j < Math.min(long.length, i + 4) && !hit; j++) {
      const d = long[j].y - long[i].y, five = d > longest / 600 && d < longest / 8 ? [0, 1, 2, 3, 4].map((k) => at(long[i].y + k * d, 0.08 * d)) : [];
      if (five.length && five.every(Boolean)) hit = five;
    }
    if (!hit) { i++; continue; }
    staves.push({ x0: hit[0].x0, x1: hit[0].x1, top: hit[0].y, s: (hit[4].y - hit[0].y) / 4 });
    i = long.indexOf(hit[4]) + 1;
  }
  if (!staves.length) return null;
  const near = (st) => staves.filter((o) => Math.abs(o.s - st.s) < 0.04 * st.s);
  const main = staves.reduce((a, b) => (near(b).length > near(a).length || (near(b).length === near(a).length && b.s < a.s) ? b : a));
  return { s: median(near(main).map((o) => o.s)), staves };
}

/** Hängt ein Rechteck unter einer Notenlinie (ganze Pause) oder liegt es darauf (halbe)? null, wenn beides nicht. */
export function restOnStaff(rows, x, top, bottom) {
  const st = rows.staves.filter((o) => x > o.x0 - o.s && x < o.x1 + o.s).sort((a, b) => Math.abs(a.top + 2 * a.s - top) - Math.abs(b.top + 2 * b.s - top))[0];
  if (!st) return null;
  const off = (y) => { const k = (y - st.top) / st.s; return Math.abs(k - Math.round(k)); };
  const hangs = off(top), lies = off(bottom);
  return Math.min(hangs, lies) > 0.2 ? null : hangs < lies ? 'rest:whole' : 'rest:half';
}

const NOTE = /^(head|half|whole)$/, SIGN = /^([GFC]([-+]8)?|flat|natural|sharp|dsharp|dflat|rest:.*|flag:.*|time:.*)$/;
const isPrivate = (code) => code >= 0xe000 && code < 0xf8ff && !(code >= 0xf000 && code <= 0xf0ff);

/**
 * Umfeld der Zeichen: Wo ein Kopf, ein Vorzeichen, ein Fähnchen … stehen muss.
 * fits(kind, spot) = true, false oder null (die Lage sagt über diese Art nichts); spot: { x, y } Bezugspunkt, { x0, x1, y0, y1 } Rahmen in Pixeln.
 */
function surroundings(rows, marks, headSpots, restSpots) {
  const { s, staves } = rows, cell = 2 * s, ends = new Map(), ledgers = new Map(), heads = new Map(), rests = new Map();
  const put = (map, x, v) => { const k = Math.floor(x / cell); if (map.has(k)) map.get(k).push(v); else map.set(k, [v]); };
  const near = (map, x, test) => { const k = Math.floor(x / cell); for (let i = k - 2; i <= k + 2; i++) if (map.get(i)?.some(test)) return true; return false; };
  for (const g of marks) {
    const w = Math.abs(g.x1 - g.x), h = g.type === 'beam' ? g.h : Math.abs(g.y1 - g.y);
    if (g.type !== 'line' && g.type !== 'beam') continue;
    if (w < 0.35 * s && h > 1.2 * s) { const x = (g.x + g.x1) / 2, top = g.type === 'beam' ? g.y - h / 2 : Math.min(g.y, g.y1); put(ends, x, { x, top, bottom: top + h }); } else if (h < 0.3 * s && w > 0.9 * s && w < 6 * s) put(ledgers, (g.x + g.x1) / 2, { x0: Math.min(g.x, g.x1), x1: Math.max(g.x, g.x1), y: (g.y + g.y1) / 2 });
  }
  for (const h of headSpots) put(heads, h.x, h);
  for (const r of restSpots) put(rests, r.x, r);
  const staffAt = (x, y, over = 7) => {
    let best = null, d = Infinity;
    for (const st of staves) { const off = Math.abs(y - st.top - 2 * st.s); if (x > st.x0 - 1.5 * st.s && x < st.x1 + 1.5 * st.s && off < d && off < (2 + over) * st.s) { d = off; best = st; } }
    return best;
  };
  const step = (st, y) => (y - st.top) / st.s, whole = (v, tol) => Math.abs(v - Math.round(v)) < tol;
  const stem = (p) => near(ends, (p.x0 + p.x1) / 2, (l) => (Math.abs(l.x - p.x0) < 0.25 * s || Math.abs(l.x - p.x1) < 0.25 * s) && l.top < p.y1 + 0.3 * s && l.bottom > p.y0 - 0.3 * s);
  const fits = (kind, p) => {
    const mid = (p.x0 + p.x1) / 2;
    if (NOTE.test(kind)) {
      const st = staffAt(mid, p.y);
      if (!st || !whole(2 * step(st, p.y), 0.2)) return false;
      const k = step(st, p.y); // Außerhalb der Zeile trägt ein Kopf Hilfslinien
      return (k > -0.8 && k < 4.8) || near(ledgers, mid, (l) => l.x0 < mid && l.x1 > mid && Math.abs(l.y - p.y) < 0.75 * s);
    }
    if (/^(flat|natural|sharp|dsharp|dflat)$/.test(kind)) {
      if (near(heads, mid, (h) => h.x > mid && h.x < p.x1 + 3.2 * s && Math.abs(h.y - p.y) < 0.25 * s)) return true;
      const st = staffAt(mid, p.y, 1.2); // Vorzeichnung: am Anfang der Zeile, auf Linie oder Zwischenraum
      return !!st && mid < st.x0 + 12 * s && whole(2 * step(st, p.y), 0.15);
    }
    if (kind.startsWith('flag:')) return near(ends, p.x, (l) => Math.abs(l.x - p.x) < 0.4 * s && (Math.abs(l.top - p.y) < 1.3 * s || Math.abs(l.bottom - p.y) < 1.3 * s));
    const st = staffAt(mid, p.y);
    if (!st) return false;
    const k = step(st, p.y);
    if (/^[GFC]([-+]8)?$/.test(kind)) return k > (kind[0] === 'G' ? 2.7 : -0.3) && k < (kind[0] === 'F' ? 2.3 : 4.3) && whole(k, 0.3);
    if (kind.startsWith('rest:')) { // einstimmig in der Mitte der Zeile; dicht vor einem Kopf auf gleicher Höhe steht eher ein Vorzeichen
      if (near(heads, mid, (h) => h.x > p.x1 && h.x < p.x1 + 0.9 * s && Math.abs(h.y - p.y) < 0.25 * s)) return false;
      if (/whole|half/.test(kind)) { const e = step(st, kind === 'rest:whole' ? p.y0 : p.y1); return Math.abs(e - (kind === 'rest:whole' ? 1 : 2)) < 0.3 || (whole(e, 0.3) ? null : false); }
      // Der Bezugspunkt der übrigen Pausen ist je nach Schrift ein anderer; zweistimmig stehen sie um ganze Zwischenräume verschoben
      return Math.abs(step(st, (p.y0 + p.y1) / 2) - 2) < 0.7 || (k > -3.5 && k < 7.5 && (whole(k, 0.1) || null));
    }
    if (/^time:\d$/.test(kind)) { // Zähler und Nenner füllen je eine Hälfte der Zeile; in Handschriften ragen sie darüber hinaus
      const c = step(st, (p.y0 + p.y1) / 2), h = (p.y1 - p.y0) / st.s, over = h > 2.4 ? h / 2 : 0.4;
      return (c > 1 - over && c < 1.4) || (c > 2.6 && c < 3 + over);
    }
    if (kind.startsWith('time:')) return Math.abs(k - 2) < 0.2;
    if (kind === 'dot') return (Math.abs(Math.abs(k - 2) - 0.5) < 0.12 && near(ends, mid, (l) => Math.abs(l.x - mid) < 2 * s && l.top < st.top + 0.3 * s && l.bottom > st.top + 3.7 * s)) // am Wiederholungsstrich
      || near(heads, mid, (h) => mid > h.x && mid < h.x + 3 * s && Math.abs(h.y - p.y) < 0.7 * s) || near(heads, mid, (h) => Math.abs(mid - h.x) < 0.5 * s && Math.abs(h.y - p.y) < 6 * s)
      || (Math.abs(Math.abs(k - 2) - 0.5) < 0.12 && near(rests, mid, (r) => mid > r.x && mid < r.x + 2.5 * s && Math.abs(r.y - p.y) < 1.5 * s));
    return null;
  };
  /** Strich mitten durch einen Rahmen: aus einem C wird ein durchgestrichenes. */
  const struck = (p) => near(ends, (p.x0 + p.x1) / 2, (l) => Math.abs(l.x - (p.x0 + p.x1) / 2) < 0.4 * s && l.top < p.y0 + 0.2 * s && l.bottom > p.y1 - 0.2 * s && l.bottom - l.top < 4.5 * s);
  const half = (p) => { const st = staffAt((p.x0 + p.x1) / 2, p.y); return st ? 2 * step(st, p.y) : null; }; // Tonstufe ab der obersten Linie
  /** Steht das Zeichen über oder unter einem Kopf? */
  const over = (p) => near(heads, (p.x0 + p.x1) / 2, (h) => Math.abs((p.x0 + p.x1) / 2 - h.x) < 0.7 * s && Math.abs(h.y - p.y) < 7 * s);
  return { fits, stem, struck, half, over, staffAt };
}

/** Bezugspunkt und Rahmen in Pixeln, wenn das Zeichen von der Art r ist. */
const spotOf = (g, r, s) => ({ x: g.ox + (r.box[0] + r.dx) * s, y: g.oy - (r.box[1] + r.dy) * s, x0: g.ox + r.box[0] * s, x1: g.ox + r.box[2] * s, y0: g.oy - r.box[3] * s, y1: g.oy - r.box[1] * s });

/**
 * Den Bezugspunkt eines Pfads kennt nur die Vorlage, und fremde Formen verschieben ihn um einen Bruchteil. Stehen alle gleichen Umrisse
 * um denselben Betrag neben Linien und Zwischenräumen, wird er dorthin gerückt.
 */
function aligned(uses, r, around, s) {
  if (uses.length < 3 || !(NOTE.test(r.kind) || /^([GFC]([-+]8)?|flat|natural|sharp|dsharp|dflat)$/.test(r.kind))) return r;
  const at = uses.map((g) => around.half(spotOf(g, r, s))).filter((v) => v !== null).map((v) => 2 * Math.PI * v);
  const x = at.reduce((sum, a) => sum + Math.cos(a), 0) / at.length, y = at.reduce((sum, a) => sum + Math.sin(a), 0) / at.length;
  return Math.hypot(x, y) > 0.8 ? { ...r, dy: r.dy + Math.atan2(y, x) / (4 * Math.PI) } : r;
}

const FIT = 0.12, MISFIT = 0.14; // so viel wiegt das Umfeld neben der Form
/**
 * Ein Umriss, der an mehreren Stellen steht, bedeutet überall dasselbe: aus Form und Umfeld aller Stellen die beste Art.
 * @returns {null|{r:object, fit:number|null}}  fit = Anteil der Stellen, an denen das Umfeld passt
 */
function decide(uses, ranked, around, s, bonus) {
  let best = null;
  for (const one of ranked.slice(0, 8)) {
    const r = uses[0].font ? one : aligned(uses, one, around, s);
    const said = uses.map((g) => around.fits(r.kind, spotOf(g, r, s))).filter((v) => v !== null), fit = said.length ? said.filter(Boolean).length / said.length : null;
    const score = r.score + (fit === null ? 0 : fit > 0.5 ? bonus * FIT * (2 * fit - 1) : MISFIT * (2 * fit - 1));
    if (!best || score > best.score) best = { r, fit, score };
  }
  if (!best) return null;
  // Die kleine 8 eines oktavierten Schlüssels muss zu sehen sein; dass er besser auf die Linien passt, genügt nicht
  const plain = /^[GF][-+]8$/.test(best.r.kind) && ranked.find((r) => r.kind === best.r.kind[0]);
  if (plain && plain.score > best.r.score - 0.05) best = { ...best, r: plain };
  if (best.r.kind === 'time:common' && !uses[0].font && uses.every((g) => around.struck(spotOf(g, best.r, s)))) best = { ...best, r: { ...best.r, kind: 'time:cut' } };
  // Halbe und ganze Note unterscheidet im Zweifel der Hals
  const other = { half: 'whole', whole: 'half' }[best.r.kind], twin = other && ranked.find((r) => r.kind === other);
  if (twin && twin.score > best.r.score - 0.2) {
    const stems = uses.filter((g) => around.stem(spotOf(g, best.r, s))).length / uses.length;
    if (best.r.kind === 'half' ? stems < 0.2 : stems > 0.8) best = { ...best, r: twin };
  }
  return best;
}

/**
 * Offene Zeichen einer Seite deuten. In `marks` stehen neben fertigen Zeichen solche mit `todo`:
 *  'glyph': { font, name, char, code, m, w, size, was, claim } – Zeichen einer Schrift; was = Deutung nach Code, die gilt, wenn keine
 *           Form passt; claim = der Code ist mehrdeutig, die Deutung nach ihm gilt nur, wenn die Form ihr nicht klar widerspricht
 *  'path':  { data, m, evenOdd, was, part } – gefüllter Pfad; was = Balken oder Bogen, wenn er so aussieht; part = aus einem größeren Pfad
 *           gelöst, was nur auf Seiten ohne Notenschrift zählt
 * @param {(kind:string)=>object} markOf  Kennung → Zeichen (pdfglyphs.js)
 * @param {Map<string,number>} [known]  Schriftname → Zahl der Zeichen, deren Code eine Notenbedeutung hat
 */
export function resolveShapes(marks, markOf, known = new Map()) {
  if (!marks.some((g) => g.todo)) return marks;
  const seen = marks.map((g) => (g.todo ? g.was || g : g)), rows = staffRows(seen);
  if (!rows) return marks.flatMap((g) => (g.todo ? g.was || [] : g));
  const { s } = rows, unit = (m) => [m[0] / s, -m[1] / s, m[2] / s, -m[3] / s, 0, 0];

  // 1. Gleiche Umrisse zusammenfassen: je Schrift, Zeichen und Größe, bei Pfaden je Form
  const groups = new Map(), join = (key, more, g) => { if (groups.has(key)) groups.get(key).uses.push(g); else groups.set(key, { ...more, uses: [g] }); };
  for (const g of marks) if (g.todo === 'glyph' && g.font) {
    const m = unit(g.m), scale = m.slice(0, 4).map((v) => v.toFixed(2)).join();
    Object.assign(g, { ox: g.m[4], oy: g.m[5] });
    join(`${g.name}|${g.char}|${scale}|${g.font.id}`, { name: g.name, char: g.char, code: g.code, ranked: ranksOf(g.font, g.char, m, scale) }, g);
  }
  const paths = [];
  // Auch Schrägstriche und Kreuze sind Köpfe, neben denen Punkte stehen
  const spots = (list, kinds, least) => list.flatMap((c) => (c.ranked[0]?.score >= least && kinds.test(c.ranked[0].kind) ? c.uses.map((g) => { const p = spotOf(g, c.ranked[0], s); return { x: (p.x0 + p.x1) / 2, y: (p.y0 + p.y1) / 2 }; }) : []));
  const looking = (list) => {
    const of = (type) => marks.filter((g) => g.type === type).map((g) => ({ x: g.x + g.w / 2, y: g.y }));
    return surroundings(rows, seen, [...of('head'), ...spots(list, /^(head|half|whole|slash|cross)$/, MIN_SCORE)], [...of('rest'), ...spots(list, /^rest:/, 0.6)]);
  };
  let around = looking([...groups.values()]);

  // 2. Welche Schriften sind Notenschriften?
  const music = musicFonts([...groups.values()], known, around, s);
  const written = music.size > 0 || marks.some((g) => ['head', 'rest', 'clef'].includes(g.type));
  if (!written) { // Die Noten dieser Seite stehen in keiner Schrift: Dann können gefüllte Pfade welche sein
    for (const g of marks) if (g.todo === 'path') for (const one of outlinesOf(g, s)) { paths.push(one); join(one.key, { path: true, ranked: one.ranked }, one); }
    around = looking([...groups.values()].filter((c) => c.path || music.has(c.name)));
  }

  // 3. Jede Gruppe deuten
  const found = new Map(); // Stelle → { r, size }
  for (const c of groups.values()) {
    if (!c.ranked.length) continue;
    const own = c.path || music.has(c.name), best = decide(c.uses, c.ranked, around, s, own ? 1 : 0);
    const least = c.path ? MIN_SCORE : best?.fit === null ? 0.74 : 0.66; // ohne Beleg aus dem Umfeld muss die Form deutlicher sein
    if (!best || !(own ? best.score >= least : isPrivate(c.code) && best.score > 0.8)) continue;
    // Pfade weist keine Schrift aus: Köpfe, Vorzeichen, Fähnchen, Schlüssel müssen auch richtig stehen
    if (c.path && best.fit !== null && best.fit < 0.5) continue;
    if (c.path && /^rest:(whole|half)$/.test(best.r.kind) && best.r.score < 0.8) continue; // ein Rechteck, nicht nur etwas Ähnliches
    if (c.path && !drawable(best.r, c.uses, around, s)) continue;
    c.best = best;
    for (const g of c.uses) found.set(g, best.r);
  }
  // Die Schrifthöhe ist bei Notenschriften vier Zwischenräume. Weicht eine Schrift davon ab, wird umgerechnet
  const em = new Map();
  for (const name of music) {
    const sizes = [...groups.values()].filter((c) => c.name === name && c.best && (NOTE.test(c.best.r.kind) || SIGN.test(c.best.r.kind))).flatMap((c) => c.uses.map((g) => (4 * s * c.best.r.scale) / g.size)), k = sizes.length ? median(sizes) : 1;
    em.set(name, known.get(name) || Math.abs(Math.log(k)) < 0.25 ? 1 : k);
  }
  const mark = (g, r, size) => {
    const p = spotOf(g, r, s);
    if (/^rest:(whole|half)$/.test(r.kind) && !g.font) { const kind = restOnStaff(rows, p.x0, p.y0, p.y1); if (!kind) return null; return { ...markOf(kind), x: p.x0, y: kind === 'rest:whole' ? p.y0 : p.y1, w: r.w * s, size }; }
    return { ...toMark(r, markOf), x: p.x, y: p.y, w: r.w * s, size };
  };
  const metre = written ? new Map() : textMetre(marks, around, s);
  const drawn = new Map();
  // Gezeichnete Zeichen haben keine Schrifthöhe: Als voll gilt die auf der Seite übliche Größe der Art, kleiner sind Stichnoten
  const usual = new Map();
  for (const one of paths) if (found.has(one)) { const { kind, scale } = found.get(one); usual.set(kind, [...(usual.get(kind) || []), scale]); }
  for (const [kind, list] of usual) { const k = median(list); usual.set(kind, k > 0.75 && k < 1.35 ? k : 1); }
  for (const one of paths) if (found.has(one)) { const r = found.get(one), m = mark(one, r, (4 * s * r.scale) / usual.get(r.kind)); if (m) drawn.set(one.from, [...(drawn.get(one.from) || []), m]); }

  const done = marks.flatMap((g) => {
    if (!g.todo) return g;
    if (g.todo === 'path') return drawn.get(g) || (written && g.part ? [] : g.was || []);
    if (metre.has(g)) return metre.get(g);
    const r = found.get(g), named = g.code >= 0xe000 && g.code < 0xf000;
    if (g.claim) return r && r.score > 0.8 && !r.kind.startsWith('other:') && !sameKind(toMark(r, markOf), g.was) && !(claimed(groups, g, markOf) > 0.6) ? mark(g, r, g.size) : g.was;
    // Ein Code aus SMuFL, den Leggio nicht kennt, meint etwas Bestimmtes (Vierteltöne, seltene Schlüssel): Da darf die Form nichts Ähnliches daraus machen
    if (r && !r.kind.startsWith('other:') && (!named || /^sign:(paren|note)$/.test(r.kind))) return mark(g, r, g.size * (em.get(g.name) || 1));
    if (g.was || !g.font || !(music.has(g.name) || (isPrivate(g.code) && !named))) return g.was || [];
    // In einer Notenschrift geht nichts still verloren: unbekannt, wenn es eine Note, Pause oder ein Vorzeichen sein könnte
    const like = r || ranksOf(g.font, g.char, unit(g.m))[0], near = like?.score > 0.55 && (NOTE.test(like.kind) || SIGN.test(like.kind) || like.kind.startsWith('other:'));
    if (!near && !music.has(g.name)) return [];
    return { ...(near ? { type: 'unknown', font: g.name, code: g.code } : { type: 'sign', name: 'shape' }), x: g.m[4], y: g.m[5], w: g.w, size: g.size };
  });
  if (written) return done;
  return drawnLines(done.filter(once()).map((g) => blockRest(g, rows, around, markOf) || g), s);
}

/**
 * In einer Notenschrift ist ein „o“ ein Flageolett. Unter gezeichneten Pfaden ist es meist ein Buchstabe des Liedtexts: Dort zählen nur Arten,
 * die sich nicht mit Text verwechseln lassen, und Zeichen, die zu einem Kopf gehören, wenn sie über oder unter ihm stehen.
 */
function drawable(r, uses, around, s) {
  if (/^(other:|digit:[01]|sign:(harmonic|note|breath|caesura|staccatissimo|pedal|tremolo|bow)|ottava|dynamic:.$)/.test(r.kind) || (r.kind.startsWith('digit:') && r.box[3] - r.box[1] > 1.6)) return false;
  return !/^(strong-accent|accent|sign:tenuto)$/.test(r.kind) || uses.filter((g) => around.over(spotOf(g, r, s))).length > 0.7 * uses.length;
}

/** Ein kurzes Rechteck an der zweiten oder dritten Linie, an dem kein Hals hängt, ist kein Balken, sondern eine ganze oder halbe Pause. */
function blockRest(g, rows, around, markOf) {
  const { s } = rows, w = g.x1 - g.x, top = g.y - g.h / 2, bottom = g.y + g.h / 2;
  if (g.type !== 'beam' || w < 0.8 * s || w > 1.8 * s || g.h < 0.35 * s || g.h > 0.7 * s || Math.abs(g.y1 - g.y) > 0.05 * s) return null;
  const st = around.staffAt(g.x + w / 2, g.y, 0), kind = st && restOnStaff(rows, g.x, top, bottom), line = kind && ((kind === 'rest:whole' ? top - st.s : bottom - 2 * st.s) - st.top) / st.s;
  if (!kind || Math.abs(line) > 0.15 || around.stem({ x0: g.x, x1: g.x1, y0: top, y1: bottom })) return null;
  return { ...markOf(kind), x: g.x, y: kind === 'rest:whole' ? top : bottom, w, size: 4 * s };
}

/** Browser zeichnen Bögen zweimal, gefüllt und als Rand. */
function once() {
  const seen = new Set();
  return (g) => { const key = [g.x, g.y, g.x1, g.y1].map((v) => v?.toFixed(1)).join(); return g.type !== 'curve' || (!seen.has(key) && seen.add(key)); };
}

/** Programme ohne Notenschrift setzen die Taktart in Textziffern: zwei übereinander, jede in einer Hälfte der Zeile. */
function textMetre(marks, around, s) {
  const halves = [[], []], out = new Map();
  for (const g of marks) if (g.todo === 'glyph' && g.code >= 0x30 && g.code <= 0x39) {
    // Eine nicht eingebettete Schrift hat keinen Umriss; Ziffern sind in jeder gut zwei Drittel der Schrifthöhe hoch
    const h = (0.68 * g.size) / s, mid = g.x + g.w / 2, y = g.y - 0.34 * g.size, st = h > 1.4 && h < 2.4 && around.staffAt(mid, y, 0);
    const k = st ? (y - st.top) / st.s : NaN, lower = k > 2 ? 1 : 0;
    if (Math.abs(k - 1 - 2 * lower) < 0.4) halves[lower].push({ g, mid, st, mark: { type: 'time', value: g.code - 0x30, x: g.x, y: st.top + (1 + 2 * lower) * st.s, w: g.w, size: 4 * s } });
  }
  halves.forEach((list, i) => { for (const a of list) if (halves[1 - i].some((b) => b.st === a.st && Math.abs(a.mid - b.mid) < 1.5 * s)) out.set(a.g, a.mark); });
  return out;
}

const sameKind = (a, b) => ['type', 'shape', 'alter', 'sign', 'duration', 'value', 'symbol', 'text', 'name'].every((k) => a[k] === b[k]) || (a.type === 'finger' && b.type === 'time' && a.value === b.value);
/** Wie ähnlich ist der Umriss dem, was der Code behauptet? */
function claimed(groups, g, markOf) {
  for (const c of groups.values()) if (c.uses.includes(g)) return c.ranked.find((r) => sameKind(toMark(r, markOf), g.was))?.score || 0;
  return 0;
}

/** Vorlagen, die einem Zeichen einer Schrift ähneln, gemerkt je Zeichen und Maßstab. m: Matrix Schrift → Zwischenräume, y nach oben. */
function ranksOf(font, char, m, scale = m.slice(0, 4).map((v) => v.toFixed(2)).join()) {
  const key = `${char}|${scale}`, seen = (font.shapes ||= new Map());
  if (!seen.has(key)) seen.set(key, rankShapes(flatten(font.outline(char) || [], m)).filter((r) => r.score > 0.45).map((r) => settled(hung(r, [0, 0]))));
  return seen.get(key);
}
/**
 * Notenschriften setzen den Bezugspunkt eines Zeichens auf den Ursprung, und so gelesen wird es auch nach Codes. Der Ursprung ist
 * genauer als die Form; nur wenn er bei Zeichen mit Tonhöhe nicht zur Vorlage passt, ist die Schrift keine übliche.
 */
function settled(r) {
  const x = r.box[0] + r.dx, y = r.box[1] + r.dy, far = NOTE.test(r.kind) || /^([GFC]([-+]8)?|flat|natural|sharp|dsharp|dflat|dot)$/.test(r.kind) ? 0.45 : 2;
  return { ...r, dx: Math.abs(x) < 0.45 ? -r.box[0] : r.dx, dy: Math.abs(y) < far ? -r.box[1] : r.dy };
}

/**
 * Welche Schriften der Seite sind Notenschriften? Liefert ihre Namen.
 * Die meisten Zeichen müssen aussehen wie Notenzeichen und dort stehen, wo solche stehen.
 */
function musicFonts(groups, known, around, s) {
  const fonts = new Map(), out = new Set();
  for (const c of groups) {
    const f = fonts.get(c.name) || { all: 0, uses: 0, strong: 0, placed: 0, fits: 0, kinds: new Set(), clear: new Set(), other: 0 }, r = c.ranked[0], n = c.uses.length;
    fonts.set(c.name, f);
    f.all += n;
    if (r) f.uses += n; // Stücke ohne jede Ähnlichkeit (Linien, Wellen) sprechen weder dafür noch dagegen
    if (!r || r.score < MIN_SCORE + 0.02 || r.scale < 0.55 || r.scale > 1.45) continue;
    const said = c.uses.map((g) => around.fits(r.kind, spotOf(g, r, s))).filter((v) => v !== null), fits = said.filter(Boolean).length;
    if (r.score > 0.83 && SIGN.test(r.kind) && !/^time:\d|half|whole/.test(r.kind)) f.clear.add(r.kind);
    f.strong += n; f.placed += said.length; f.fits += fits;
    if (fits > 0.6 * n) f.kinds.add(r.kind);
    // Zeichen, die überall stehen können, aber in keiner Textschrift vorkommen (anders als Ziffern, Buchstaben, Klammern)
    else if (!said.length && r.score > 0.8 && /^(arpeggio|accent|strong-accent|fermata|segno|coda|barrepeat|slash|ottava|sign:(trill|turn|mordent|pedal|brace))/.test(r.kind)) f.other += n;
  }
  for (const [name, f] of fonts) {
    if ((known.get(name) || 0) >= 0.5 * f.all) { out.add(name); continue; } // Codes sagen genug
    const real = [...f.kinds].filter((k) => k !== 'dot' && !/^time:\d/.test(k)).length;
    if (f.strong < 0.6 * f.uses) continue;
    if (f.clear.size >= 3 || (f.fits >= 3 && f.fits >= 0.6 * f.placed && real) || (f.fits >= 1 && real >= 2) || (f.other && f.fits + f.other >= 3 && f.fits + f.other > 0.8 * f.uses)) out.add(name);
  }
  // Neben einer sicheren Notenschrift genügt weniger: Punkte, Wiederholungen und Ähnliches stehen oft in einer eigenen
  if (out.size) for (const [name, f] of fonts) if (f.strong >= 0.6 * f.uses && f.fits + f.other >= Math.max(3, 0.4 * f.uses) && f.fits >= 0.6 * f.placed) out.add(name);
  return out;
}

/** Ziffern unter der Höhe einer Taktart sind Fingersatz (aufrecht) oder die Zahl einer N-tole (kursiv). */
function toMark(r, markOf) {
  const digit = /^(time|digit):(\d)$/.exec(r.kind), h = r.box[3] - r.box[1];
  if (!digit) return markOf(r.kind);
  return h > 1.6 ? markOf(`time:${digit[2]}`) : { type: digit[1] === 'digit' ? 'digit' : 'finger', value: Number(digit[2]) };
}

/** Umrisse eines gefüllten Pfads mit ihren ähnlichsten Vorlagen: der ganze Pfad oder, wenn er mehrere Zeichen enthält, seine Teile. */
const pathRanks = new Map(); // Form → Vorlagen; gleiche Umrisse kommen hundertfach vor
function outlinesOf(g, s) {
  if (g.was && g.was.type !== 'curve') return []; // Linien und Balken stehen fest; Pausen aus einem Rechteck erkennt blockRest
  const read = (data) => {
    const rings = flatten(data, [g.m[0] / s, -g.m[1] / s, g.m[2] / s, -g.m[3] / s, 0, 0]);
    if (!rings.length) return null;
    const box = boundsOf(rings), w = box[2] - box[0], h = box[3] - box[1];
    if (w > 9 || h > 9 || h < 0.12 || w < 0.12) return null;
    const key = `${g.evenOdd}|${rings.map((r) => r.map((v, i) => Math.round(50 * (v - box[i % 2]))).join())}`;
    if (!pathRanks.has(key)) {
      if (pathRanks.size > 4000) pathRanks.clear();
      pathRanks.set(key, rankShapes(rings.map((r) => r.map((v, i) => v - box[i % 2])), { evenOdd: g.evenOdd }).filter((r) => r.score > 0.45));
    }
    const ranked = pathRanks.get(key);
    // Der Rahmen in den Vorlagen beginnt bei 0: (ox|oy) ist die linke untere Ecke
    return { from: g, key, ranked, ox: g.m[4] + box[0] * s, oy: g.m[5] - box[1] * s };
  };
  const whole = read(g.data);
  if (whole?.ranked[0]?.score >= MIN_SCORE - 0.1 || g.was) return whole ? [whole] : [];
  const parts = splitPath(g.data);
  return parts.length > 1 ? parts.map(read).filter(Boolean) : whole ? [whole] : [];
}

/** Die geschlossenen Züge eines Pfads, jeder für sich. */
export function subpaths(data) {
  const parts = [];
  for (let i = 0; i < data.length;) {
    const n = PATH_ARGS[data[i]];
    if (n === undefined) return [];
    if (data[i] === 0 || !parts.length) parts.push([]);
    for (let k = 0; k <= n; k++) parts.at(-1).push(data[i + k]);
    i += n + 1;
  }
  return parts;
}

/** Die Zeichen eines Pfads, der mehrere enthält: Ein Zug, der in einem anderen liegt, ist dessen Loch, alles andere steht für sich (auch auf einem Rechteck, das nur Hintergrund ist). */
export function splitPath(data) {
  const parts = subpaths(data).map((d) => { const [ring] = flatten(d); return ring && { d, ring, b: boundsOf([ring]), holes: [] }; }).filter(Boolean);
  const size = (p) => (p.b[2] - p.b[0]) * (p.b[3] - p.b[1]), out = [];
  for (const p of parts.sort((a, b) => size(b) - size(a))) {
    const around = out.find((o) => o.ring.length > 10 && p.b[0] >= o.b[0] && p.b[1] >= o.b[1] && p.b[2] <= o.b[2] && p.b[3] <= o.b[3] && within(p.ring[0], p.ring[1], o.ring));
    if (around) around.holes.push(p.d); else out.push(p);
  }
  // Bassschlüssel und Fermate behalten ihre Punkte: die einen dicht rechts daneben, der andere genau unter der Mitte
  const gone = new Set(), w = (p) => p.b[2] - p.b[0], h = (p) => p.b[3] - p.b[1];
  for (const p of out) if (w(p) < 3 * h(p)) {
    const small = out.filter((q) => w(q) < 0.25 * w(p) && h(q) < 0.45 * h(p) && q.b[1] >= p.b[1] - 0.1 * h(p) && q.b[3] <= p.b[3] + 0.1 * h(p));
    const colon = small.filter((q) => h(q) < 0.25 * h(p) && q.b[0] > p.b[2] - 0.2 * w(p) && q.b[2] < p.b[2] + 0.5 * w(p)), dot = small.filter((q) => w(q) < 0.2 * w(p) && w(p) < 2.6 * h(p) && Math.abs(q.b[0] + q.b[2] - p.b[0] - p.b[2]) < 0.1 * w(p) && Math.min(Math.abs(q.b[1] - p.b[1]), Math.abs(q.b[3] - p.b[3])) < 0.15 * h(p));
    for (const q of colon.length === 2 ? colon : dot.length === 1 ? dot : []) { p.holes.push(q.d); gone.add(q); }
  }
  return out.filter((p) => !gone.has(p)).map((p) => [...p.d, ...p.holes.flat()]);
}
/** Liegt der Punkt im Vieleck? */
function within(x, y, ring) {
  let odd = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) if ((ring[i + 1] > y) !== (ring[j + 1] > y) && x < ring[i] + ((y - ring[i + 1]) / (ring[j + 1] - ring[i + 1])) * (ring[j] - ring[i])) odd = !odd;
  return odd;
}
