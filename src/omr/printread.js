/**
 * Leggio – Takte vollständig aus den Zeichen einer exportierten PDF lesen (siehe pdfglyphs.js), ohne KI.
 *
 * Köpfe, Hälse, Balken, Fähnchen, Punkte, Pausen, N-tolen-Ziffern, Haltebögen und 8va-Linien stehen mit genauer Lage
 * in der PDF. Daraus folgt der Notenwert jedes Akkords; die Zählzeit steht nirgends und wird gesucht:
 * Von links nach rechts beginnt jede Spalte dort, wo eine frühere Note endet. Nur eine Zuordnung, bei der der Takt
 * aufgeht und jede Balkengruppe lückenlos ist, wird angenommen; sonst gibt es für den Takt keine Lesung.
 *
 * Läuft ohne DOM (Node und Browser).
 */

import { yToPitch } from './staffdetect.js';
import { clefsOf, keyAlter } from './printcheck.js';
import { hiddenDuplets, hiddenTuplets } from './hiddentuplets.js';
import { barRepeats, bySystem, ottavasOf, slashLayer } from './printlayers.js';

const QUARTERS = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, '64th': 0.0625 };
const NAMES = Object.keys(QUARTERS);
const EPS = 1e-6, eq = (a, b) => Math.abs(a - b) < EPS;
/** Gedruckter Wert mit Punkten, ohne N-tole, in Vierteln. */
const printed = (e) => QUARTERS[e.duration] * (2 - 1 / 2 ** e.dots);
/** So viel darf eine Lesung kosten, die auf einer Annahme beruht (siehe solveOnsets). Darüber passt fast alles irgendwie. */
const SURE = 5;
/** Takt aus Dreiergruppen, etwa 6/8 oder 9/8. */
const compound = (m) => m.timeSig[0] % 3 === 0 && m.timeSig[0] > 3;
const normal = (n) => 2 ** Math.floor(Math.log2(n));
/** So viele Köpfe ohne Hals in Folge sind ein Lauf und kein Zeichen, dem ein Hals fehlt. */
const RUN = 3;
/** So viele klein gestochene Töne hinter dem letzten großen sind eine Kadenz. Ein Nachschlag nach einem Triller hat zwei bis vier. */
const CADENZA = 8;
/** Halb so langer Notenwert, für das Tremolo zwischen zwei Noten und Quartolen. */
const SHORTER = { whole: 'half', half: 'quarter', quarter: 'eighth', eighth: '16th' };
const ACC = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' };
const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** Pausen für eine Lücke ab Zählzeit t, größte Werte zuerst; in einer N-tole mit deren Werten. */
function gapRests(from, to, tuplets) {
  const out = [];
  let t = from;
  const rest = (duration, dots, tuplet) => out.push({ pitch: 'rest', duration, dots, chord: false, grace: false, tuplet, tie: 'none', hidden: true });
  for (let guard = 0; t < to - EPS && guard < 200; guard++) {
    const g = tuplets.find((x) => t >= x.t0 - EPS && t < x.t1 - EPS && !(eq(t, x.t0) && to >= x.t1 - EPS));
    const next = Math.min(to, g ? g.t1 : Math.min(...tuplets.filter((x) => x.t0 > t + EPS && !(to >= x.t1 - EPS)).map((x) => x.t0), Infinity));
    const f = g ? normal(g.n) / g.n : 1, left = next - t;
    const name = NAMES.find((k) => QUARTERS[k] * f <= left + EPS);
    if (!name) return null;
    rest(name, 0, g ? g.n : 0);
    t += QUARTERS[name] * f;
  }
  return out;
}

/** Die zwei Punkte eines Wiederholungszeichens: am Rand des Takts, untereinander um die mittlere Linie. */
export function repeatDots(marks, pm, s) {
  // Hinter Schlüssel, Vorzeichen oder einem Doppelstrich steht eine Wiederholung weiter innen, aber immer vor der ersten Note
  const edge = (g) => Math.min(Math.abs(g.x - pm.box.x0), Math.abs(g.x - pm.box.x1)) < 2.5 * s, first = Math.min(Infinity, ...marks.filter((g) => (g.type === 'head' || g.type === 'rest') && g.x > pm.box.x0).map((g) => g.x));
  const dots = marks.filter((g) => g.type === 'dot' && (edge(g) || (g.x < first && g.x > pm.box.x0))), out = new Set();
  for (const st of pm.staves) for (const a of dots) for (const b of dots) {
    const middle = (st.top + st.bottom) / 2;
    if (Math.abs(a.x - b.x) < 0.1 * s && Math.abs(b.y - a.y - s) < 0.2 * s && Math.abs((a.y + b.y) / 2 - middle) < 0.35 * s) out.add(a).add(b);
  }
  return out;
}

/** Punkte nebeneinander zählen; untereinander stehende und die zweier Stimmen auf derselben Stufe gelten als einer. */
const dotCount = (dots, s) => dots.map((g) => g.x).sort((a, b) => a - b).filter((x, i, xs) => !i || x - xs[i - 1] > 0.4 * s).length;

/** Alles, was in einem Takt gedruckt ist, zu Akkorden mit Notenwert zusammensetzen. */
function chordsOf(marks, pm, s, headSize, headWidth) {
  const x0 = pm.box.x0 - 0.3 * s, x1 = pm.box.x1 - 0.3 * s;
  const mid = (g) => g.x + g.w / 2, inBox = (x) => x > x0 && x < x1;
  const problems = [];
  const heads = marks.filter((g) => g.type === 'head' && inBox(mid(g))).map((g) => {
    const w = ((headWidth[g.shape] || headWidth.head) * s * g.size) / headSize;
    return { x: g.x + w / 2, left: g.x, right: g.x + w, y: g.y, shape: g.shape, small: g.size < 0.8 * headSize, g };
  });
  const barline = (l) => pm.staves.some((st) => Math.min(l.y, l.y1) < st.top + 0.1 * s && Math.max(l.y, l.y1) > st.bottom - 0.1 * s) && (Math.abs(l.x - pm.box.x0) < 0.4 * s || Math.abs(l.x - pm.box.x1) < 0.4 * s);
  const stems = marks.filter((g) => g.type === 'line' && Math.abs(g.x - g.x1) < 0.05 * s && Math.abs(g.y - g.y1) > 1.2 * s && inBox(g.x) && !barline(g))
    .map((g) => ({ x: g.x, top: Math.min(g.y, g.y1), bottom: Math.max(g.y, g.y1), heads: [], g }));
  const bars = marks.filter((g) => g.type === 'beam' && g.x1 > x0 && g.x < pm.box.x1 + 0.5 * s && g.h < 1.2 * s);
  // Tremolostrich: kurz und quer durch die Mitte über einen Hals. Ein Balken, auch ein halber, fängt an seinem Hals an.
  // Die Note behält ihren Wert; dass sie wiederholt wird, steht nicht in der Lesung
  const crosses = (g, t) => { const w = g.x1 - g.x, y = (g.y + g.y1) / 2; return t.x > g.x + 0.25 * w && t.x < g.x1 - 0.25 * w && y > t.top && y < t.bottom; };
  const strokes = bars.filter((g) => g.x1 - g.x < 1.7 * s && stems.some((t) => crosses(g, t))), beams = bars.filter((g) => !strokes.includes(g));
  // Balken gewöhnlicher Noten; auch wenn der Takt mehr dünne Balken von Vorschlägen hat
  const heights = beams.map((b) => b.h), thick = median(beams.length ? heights.filter((h) => h > 0.85 * Math.max(...heights)) : [0]);
  const beamY = (b, x) => b.y + ((b.y1 - b.y) * (x - b.x)) / (b.x1 - b.x || 1);

  // Kopf ↔ Hals: Hals nach oben sitzt rechts am Kopf, nach unten links; im engen Akkord auch auf der falschen Seite
  for (const h of heads) {
    if (h.shape === 'whole') continue;
    const near = stems.filter((t) => h.y > t.top - 0.5 * s && h.y < t.bottom + 0.5 * s && Math.min(Math.abs(t.x - h.left), Math.abs(t.x - h.right)) < 0.3 * s);
    const regular = near.filter((t) => (Math.abs(t.x - h.right) < 0.3 * s ? t.top < h.y - s : t.bottom > h.y + s));
    for (const t of regular.length ? regular : near.slice(0, 1)) t.heads.push(h);
    h.stemless = !near.length;
  }
  // Ein Kopf an zwei Hälsen ist nur dann doppelt gemeint, wenn beide auf ihrer richtigen Seite an ihm enden
  const chords = [];
  for (const t of stems) {
    if (!t.heads.length) continue;
    const ys = t.heads.map((h) => h.y), up = Math.min(...ys) - t.top > t.bottom - Math.max(...ys);
    chords.push({ stem: t, up, heads: [...t.heads], small: t.heads.every((h) => h.small) });
  }
  for (const h of heads) {
    const on = chords.filter((c) => c.heads.includes(h));
    if (on.length < 2) continue;
    const right = on.filter((c) => (c.up ? Math.abs(c.stem.x - h.right) : Math.abs(c.stem.x - h.left)) < 0.3 * s);
    // Zwei Hälse in derselben Richtung übereinander: Reicht einer kaum über den Kopf hinaus, ist es der Hals der Note davor und geht nur vorbei
    const past = (c) => (c.up ? h.y - c.stem.top : c.stem.bottom - h.y), passing = on.filter((c) => c.heads.length > 1 && past(c) < 2 * s && on.some((o) => o !== c && o.up === c.up && Math.abs(o.stem.x - c.stem.x) < 0.2 * s && past(o) > 2.4 * s));
    for (const c of passing) c.heads.splice(c.heads.indexOf(h), 1);
    if (passing.length) continue;
    // Endet einer der beiden an diesem Kopf und der andere an einem weiter hinten, geht der längere nur vorbei: Der Kopf ist nur einmal gedruckt
    const last = (c) => c.stem.heads.every((o) => (c.up ? o.y <= h.y + 0.1 * s : o.y >= h.y - 0.1 * s)), twins = heads.some((o) => o !== h && Math.abs(o.y - h.y) < 0.2 * s && Math.abs(o.x - h.x) < 1.5 * s);
    const longer = twins ? [] : on.filter((c) => !last(c) && on.some((o) => o !== c && o.up === c.up && Math.abs(o.stem.x - c.stem.x) < 0.2 * s && last(o)));
    for (const c of longer) c.heads.splice(c.heads.indexOf(h), 1);
    if (longer.length) continue;
    if (right.length === 1 || right.length === on.length) for (const c of on) { if (!right.includes(c) && c.heads.length > 1) c.heads.splice(c.heads.indexOf(h), 1); }
  }
  // Eine halbe Note hat weder Balken noch Fähnchen
  const quick = (c) => beams.some((g) => c.stem.x > g.x - 0.15 * s && c.stem.x < g.x1 + 0.15 * s && Math.abs(beamY(g, c.stem.x) - (c.up ? c.stem.top : c.stem.bottom)) < 0.6 * s) || marks.some((g) => g.type === 'flag' && Math.abs(g.x - c.stem.x) < 0.3 * s && g.y > c.stem.top - s && g.y < c.stem.bottom + s);
  for (const c of chords) if (quick(c)) for (const h of c.heads.filter((o) => o.shape === 'half')) {
    if (c.heads.length > 1 && chords.some((o) => o !== c && o.heads.includes(h) && !quick(o))) c.heads.splice(c.heads.indexOf(h), 1);
  }
  // Einklang zweier Stimmen: zwei Köpfe auf derselben Stufe, übereinander oder knapp nebeneinander, dazu ein Hals nach oben und einer nach unten.
  // Jeder Hals bekommt einen: der nach oben den, an dessen rechtem Rand er steht
  for (const a of chords) if (a.up) for (const b of chords) {
    if (b.up || Math.abs(a.stem.x - b.stem.x) > 2.6 * s) continue;
    for (const h of a.heads.filter((o) => b.heads.includes(o))) {
      const twin = a.heads.find((o) => o !== h && Math.abs(o.y - h.y) < 0.25 * s && b.heads.includes(o));
      if (!twin) continue;
      const big = (o) => o.right - o.left, tidy = (up, down) => Math.abs(a.stem.x - up.right) + Math.abs(b.stem.x - down.left) - 0.1 * s * Math.sign(big(up) - big(down)) * Math.sign(median(a.heads.map(big)) - median(b.heads.map(big)));
      const fast = h.shape !== twin.shape && quick(a) !== quick(b) ? (quick(a) === (h.shape === 'head') ? [h, twin] : [twin, h]) : null;
      const [up, down] = fast || (tidy(h, twin) <= tidy(twin, h) ? [h, twin] : [twin, h]);
      a.heads.splice(a.heads.indexOf(down), 1); b.heads.splice(b.heads.indexOf(up), 1);
    }
  }
  // Ganze (und Köpfe ohne Hals): untereinander stehende Köpfe derselben Zeile bilden einen Akkord
  const loose = heads.filter((h) => h.shape === 'whole' || h.stemless).sort((a, b) => a.x - b.x || a.y - b.y);
  for (const h of loose) {
    if (h.shape === 'half') h.shape = 'whole'; // hohl und ohne Hals ist eine Ganze, auch wenn die Schrift das Zeichen der Halben nimmt
    if (h.shape !== 'whole') problems.push('stemless');
    const c = chords.find((k) => !k.stem && k.shape === h.shape && !k.heads.some((o) => Math.abs(o.y - h.y) < 0.25 * s) && Math.abs(k.heads[0].x - h.x) < (h.shape === 'whole' ? 2.1 : 1.6) * s && staffNear(pm, k.heads[0].y) === staffNear(pm, h.y));
    if (c) c.heads.push(h); else chords.push({ stem: null, shape: h.shape, up: false, heads: [h], small: h.small });
  }

  // Kleine Note am normalen Balken neben normalen Noten (etwa „l.h.“, von der anderen Hand gespielt): kein Vorschlag, sie zählt mit.
  // Vorschläge haben eigene, dünnere Balken; ihr Hals endet nie am großen Balken, höchstens zufällig mit einem Fähnchen daran.
  const endsAt = (c, b) => c.stem.x > b.x - 0.15 * s && c.stem.x < b.x1 + 0.15 * s && Math.abs(beamY(b, c.stem.x) - (c.up ? c.stem.top : c.stem.bottom)) < 0.6 * s;
  const ownFlag = (c) => marks.some((g) => g.type === 'flag' && Math.abs(g.x - c.stem.x) < 0.3 * s && g.y > c.stem.top - s && g.y < c.stem.bottom + s);
  for (const c of chords) {
    if (c.small && c.stem && !ownFlag(c) && !beams.some((b) => b.h <= 0.85 * thick && endsAt(c, b)) && beams.some((b) => b.h > 0.85 * thick && endsAt(c, b) && chords.some((o) => o.stem && !o.heads.every((h) => h.small) && o.up === c.up && endsAt(o, b)))) c.small = false;
  }

  // Klein gestochene Kadenz hinter dem letzten gewöhnlichen Zeichen: keine Verzierung, jede Note klingt so lang, wie sie gedruckt ist
  const lastBig = Math.max(-Infinity, ...chords.filter((c) => !c.small).flatMap((c) => c.heads.map((h) => h.right)), ...marks.filter((g) => g.type === 'rest' && inBox(mid(g))).map((g) => g.x + g.w));
  const tail = chords.filter((c) => c.small && c.stem), cadenza = tail.length >= CADENZA && lastBig > -Infinity && tail.every((c) => c.heads.every((h) => h.left > lastBig)) ? tail : [];

  // Staccatopunkt: mittig über oder unter einem Kopf oder hinter dem Ende seines Halses. Dem Kopf links davon verlängert er nichts
  const beyondStem = (g) => chords.some((c) => c.stem && Math.min(Math.abs(g.x + g.w / 2 - c.stem.x), ...c.heads.map((h) => Math.abs(g.x + g.w / 2 - h.x))) < 0.35 * s && (c.up ? c.stem.top - g.y : g.y - c.stem.bottom) > 0.2 * s && (c.up ? c.stem.top - g.y : g.y - c.stem.bottom) < 2.5 * s);
  const staccato = (g) => beyondStem(g) || heads.some((h) => Math.abs(g.x + g.w / 2 - h.x) < 0.35 * s && Math.abs(g.y - h.y) > 0.6 * s && Math.abs(g.y - h.y) < 2.5 * s);
  const colon = repeatDots(marks, pm, s);
  const dotted = marks.filter((g) => g.type === 'dot' && !staccato(g) && !colon.has(g));
  for (const c of chords) {
    // Ein hohler Kopf mit zwei Hälsen gehört zwei Stimmen; an dem mit Balken oder neben schwarzen Köpfen zählt er als schwarzer
    const solid = c.heads.filter((h) => !(h.shape === 'half' && chords.some((o) => o !== c && !!o.stem && o.heads.includes(h))));
    const shapes = new Set((solid.length ? solid : c.heads).map((h) => h.shape));
    if (shapes.size > 1) problems.push('mixed-heads');
    c.heads.sort((a, b) => b.y - a.y);
    const width = median(c.heads.map((h) => h.right - h.left));
    c.x = c.stem ? c.stem.x + (c.up ? -width / 2 : width / 2) : Math.min(...c.heads.map((h) => h.x));
    c.beams = c.stem ? beams.filter((b) => (beams.length < 2 || !c.small || b.h < 0.85 * thick || beams.every((o) => o.h === b.h)) && c.stem.x > b.x - 0.15 * s && c.stem.x < b.x1 + 0.15 * s && beamY(b, c.stem.x) > c.stem.top - 0.7 * s && beamY(b, c.stem.x) < c.stem.bottom + 0.7 * s) : [];
    const flag = c.stem ? marks.find((g) => g.type === 'flag' && Math.abs(g.x - c.stem.x) < 0.5 * s && g.y > c.stem.top - 1.5 * s && g.y < c.stem.bottom + 1.5 * s) : null;
    c.flag = flag;
    const level = c.beams.length || flag?.value || 0, shape = solid.length ? solid[0].shape : level ? 'head' : 'half';
    c.duration = shape === 'whole' ? 'whole' : shape === 'half' ? 'half' : ['quarter', 'eighth', '16th', '32nd', '64th'][level] || 'quarter';
    c.hollow = shape === 'half' && level > 0;
    c.struck = !!c.stem && strokes.some((g) => crosses(g, c.stem));
    const right = Math.max(...c.heads.map((h) => h.right));
    const dots = c.small ? [] : dotted.filter((g) => g.x > right - 0.2 * s && g.x < right + 2.2 * s && c.heads.some((h) => Math.abs(g.y - h.y) < 0.75 * s));
    c.dots = dotCount(dots, s);
    c.dotMarks = dots;
  }
  // Punkte eines Nachbarakkords in derselben Spalte nicht mitzählen: jeder Punkt gehört zum nächsten Kopf links davon
  for (const c of chords) if (c.dots) {
    const own = c.dotMarks.filter((g) => !chords.some((o) => o !== c && !o.small && o.heads.some((h) => h.right > Math.max(...c.heads.map((k) => k.right)) + 0.3 * s && g.x > h.right - 0.2 * s && Math.abs(g.y - h.y) < 0.75 * s)));
    const count = (list) => Math.min(2, dotCount(list, s));
    // Zwei Stimmen eine Stufe auseinander teilen sich manchmal einen Punkt: Das entscheidet sich erst, wenn der Takt sonst nicht aufgeht
    if (count(own) < count(c.dotMarks)) c.sharedDots = count(c.dotMarks);
    c.dots = count(own);
    // Ein Punkt steht neben seinem Kopf oder eine halbe Stufe darüber: Steht er so zu einem anderen Akkord der Spalte, ist er dessen Punkt
    const tight = (h, g) => Math.abs(g.y - h.y) < 0.2 * s || (h.y - g.y > 0.3 * s && h.y - g.y < 0.7 * s), beside = (o) => !o.small && Math.abs(o.x - c.x) < 1.6 * s;
    const mine = own.filter((g) => c.heads.some((h) => tight(h, g)) || !chords.some((o) => o !== c && beside(o) && o.heads.some((h) => tight(h, g))));
    if (count(mine) < c.dots) { c.sharedDots = Math.max(c.dots, c.sharedDots || 0); c.dots = count(mine); }
    // Teilen sich zwei Stimmen den Kopf, gehört der Punkt zuerst zum längeren Wert
    if (c.dots && c.heads.every((h) => chords.some((o) => o !== c && o.stem && o.heads.some((k) => sameHead(h, k, s)) && QUARTERS[o.duration] > QUARTERS[c.duration]))) { c.sharedDots = Math.max(c.dots, c.sharedDots || 0); c.dots = 0; }
  }
  // Stehen zwei Stimmen auf derselben Stufe nebeneinander, ist für den Punkt der ersten kein Platz: Der hinter der zweiten kann beiden gelten
  for (const c of chords) if (!c.small && !c.dots && !c.sharedDots) {
    const next = chords.find((o) => o.dots && !o.small && o.x - c.x > 0.7 * s && o.x - c.x < 1.9 * s && o.heads.some((h) => c.heads.some((k) => Math.abs(h.y - k.y) < 0.15 * s)));
    if (next) c.sharedDots = next.dots;
  }
  const rests = marks.filter((g) => g.type === 'rest' && inBox(mid(g))).map((g) => {
    const dotMarks = dotted.filter((d) => d.x > g.x + g.w - 0.2 * s && d.x < g.x + g.w + 1.5 * s && Math.abs(d.y - g.y) < 1.2 * s), dots = dotMarks.length;
    return { rest: true, x: mid(g), y: g.y, staff: staffNear(pm, g.y), duration: g.duration, dots: Math.min(2, dots), dotMarks, g, beams: [], heads: [] };
  });

  // Ein Punkt, der weiter weg steht, weil dazwischen etwas anderes gedruckt ist: Auch er zählt nur, wenn der Takt damit besser aufgeht
  for (const g of dotted) {
    if (!inBox(mid(g)) || chords.some((c) => c.dotMarks.includes(g)) || rests.some((r) => r.dotMarks.includes(g))) continue;
    const c = chords.filter((o) => !o.small && !o.dots && o.heads.some((h) => h.right < g.x && g.x - h.right < 5 * s && Math.abs(h.y - g.y) < 0.75 * s)).sort((a, b) => b.x - a.x)[0];
    if (c) { c.sharedDots = 1; c.farDot = g; }
  }

  // Ein Punkt dicht hinter einem Kopf kann zufällig genau über oder unter dem der Nachbarstimme stehen und sieht dann wie deren Staccato aus
  for (const g of marks) {
    if (g.type !== 'dot' || !inBox(mid(g)) || colon.has(g) || dotted.includes(g)) continue;
    const c = chords.find((o) => !o.small && !o.dots && !o.sharedDots && o.heads.some((h) => g.x > h.right - 0.1 * s && g.x - h.right < 0.9 * s && (Math.abs(g.y - h.y) < 0.15 * s || Math.abs(h.y - g.y - 0.5 * s) < 0.15 * s)));
    if (c) c.sharedDots = 1;
  }

  for (const c of cadenza) c.small = false;

  // Balkengruppen: Akkorde an einem gemeinsamen Balken
  const main = chords.filter((c) => !c.small), groups = [], between = new Set();
  for (const b of beams) {
    const on = main.filter((c) => c.beams.includes(b));
    if (!on.length) continue;
    const hit = groups.filter((g) => g.some((c) => on.includes(c)));
    const merged = [...new Set([...hit.flat(), ...on])];
    for (const g of hit) groups.splice(groups.indexOf(g), 1);
    groups.push(merged);
  }
  for (const g of groups) { g.sort((a, b) => a.x - b.x); for (const c of g) c.group = g; }
  // Tremolo zwischen zwei Noten: Jede trägt den Wert für beide zusammen, klingt also halb so lang. Die Balken hängen an hohlen
  // Köpfen oder schweben zwischen den Hälsen
  const trem = new Set(), pair = (a, b) => { for (const c of [a, b]) c.duration = SHORTER[c.duration]; if (!a.group && !b.group) { a.group = b.group = [a, b]; groups.push(a.group); } };
  for (const g of groups) if (g.some((c) => c.hollow)) {
    if (g.length === 2 && g.every((c) => c.hollow)) { for (const c of g) c.duration = 'half'; pair(...g); } else problems.push('beamed-half');
  }
  for (const b of beams) if (b.x1 - b.x > s && !chords.some((c) => c.beams.includes(b))) {
    const edge = (c, side) => (c.stem ? c.stem.x : side > 0 ? Math.max(...c.heads.map((h) => h.right)) : Math.min(...c.heads.map((h) => h.left)));
    const level = (c, x) => (c.stem ? beamY(b, x) > c.stem.top - 0.7 * s && beamY(b, x) < c.stem.bottom + 0.7 * s : c.heads.some((h) => Math.abs(beamY(b, x) - h.y) < 5 * s));
    const near = (side) => main.filter((c) => { const d = side > 0 ? b.x - edge(c, 1) : edge(c, -1) - b.x1; return d > -0.15 * s && d < 3.5 * s && level(c, side > 0 ? b.x : b.x1); }).sort((p, q) => (side > 0 ? edge(q, 1) - edge(p, 1) : edge(p, -1) - edge(q, -1)))[0];
    const from = near(1), to = near(-1);
    if (!from || !to || from === to || !!from.stem !== !!to.stem) continue;
    if (!trem.has(from) && !trem.has(to) && from.duration === to.duration && SHORTER[from.duration]) { pair(from, to); trem.add(from).add(to); }
    if (trem.has(from) && trem.has(to)) between.add(b);
  }
  // Alles, was hier verstanden wurde; den Rest zeigt printcover.js
  const used = new Set([...colon, ...between, ...marks.filter((g) => g.type === 'dot' && staccato(g))]);
  for (const g of strokes) used.add(g);
  for (const c of chords) for (const g of [...c.heads.map((h) => h.g), c.stem?.g, ...c.beams, c.flag, ...c.dotMarks]) if (g) used.add(g);
  for (const r of rests) used.add(r.g), r.dotMarks.forEach((g) => used.add(g));
  return { chords, main, grace: chords.filter((c) => c.small), cadenza, held: heldBreaks(chords, groups, s), rests, groups, beams, heads, problems, used };
}

/** Derselbe Kopf, auch wenn das Programm ihn für zwei Stimmen zweimal an dieselbe Stelle druckt. */
const sameHead = (a, b, s) => a === b || (Math.abs(a.y - b.y) < 0.15 * s && Math.abs(a.x - b.x) < 0.3 * s);

/**
 * Gehaltene Brechung: Die Töne laufen am Balken nacheinander, und jeder trägt einen zweiten Hals, dessen Wert genau bis zum Ende der
 * Gruppe reicht (Achtel, punktiertes Sechzehntel, Sechzehntel, Zweiunddreißigstel über vier Zweiunddreißigsteln). Der zweite Hals
 * beginnt immer mit seinem Kopf; in die Suche nach den Zählzeiten geht nur der Lauf ein.
 * @returns {Map<object, object>} gehaltener Akkord → Akkord am Balken
 */
function heldBreaks(chords, groups, s) {
  const out = new Map();
  for (const g of groups) {
    const twins = g.map((c) => chords.find((o) => o !== c && !o.small && o.stem && o.up !== c.up && !g.includes(o) && o.heads.length === c.heads.length && o.heads.every((h) => c.heads.some((k) => sameHead(h, k, s)))));
    let left = 0, n = 0;
    for (let i = g.length - 1; i >= 0; i--, n++) {
      left += printed(g[i]);
      if (!twins[i] || !eq(printed(twins[i]), left)) break;
    }
    if (n >= RUN) for (let i = g.length - n; i < g.length; i++) out.set(twins[i], g[i]);
  }
  return out;
}

/**
 * Breite der Köpfe in Notenlinien-Abständen, gemessen an den Hälsen rechts; die Laufweite der Schrift ist größer.
 * Hohle Köpfe sind in manchen Schriften breiter als schwarze: head und half getrennt.
 */
function headWidthOf(sorted, pages) {
  const d = { head: [], half: [] };
  sorted.forEach((systems, pi) => systems.forEach((marks, k) => {
    const s = pages[pi].systems[k].spacing, stems = marks.filter((g) => g.type === 'line' && Math.abs(g.x - g.x1) < 0.05 * s && Math.abs(g.y1 - g.y) > 2 * s);
    for (const h of marks) if (h.type === 'head' && d[h.shape]) for (const t of stems) {
      const w = (t.x - h.x) / s;
      if (w > 0.9 && w < 1.9 && Math.abs(Math.max(t.y, t.y1) - h.y) < 0.4 * s) d[h.shape].push(w);
    }
  }));
  const head = d.head.length ? median(d.head) : 1.3;
  return { head, half: d.half.length > 3 ? median(d.half) : head };
}

const staffNear = (pm, y) => pm.staves.reduce((b, st, i) => (Math.abs(y - (st.top + st.bottom) / 2) < Math.abs(y - (pm.staves[b].top + pm.staves[b].bottom) / 2) ? i : b), 0);

/** Notenlinien genau aus der PDF statt aus dem Bild: Dort liegen sie auf Pixelgrenzen und die Hilfslinien laufen weg. */
function exactStaff(st, marks, s) {
  const ys = marks.filter((g) => g.type === 'line' && g.x1 - g.x > 12 * s && Math.abs(g.y1 - g.y) < 0.1 * s && g.y > st.top - 0.7 * s && g.y < st.bottom + 0.7 * s).map((g) => g.y).sort((a, b) => a - b);
  const lines = ys.filter((y, i) => !i || y - ys[i - 1] > 0.3 * s);
  if (lines.length !== 5) return { top: st.top, bottom: st.bottom, spacing: (st.bottom - st.top) / 4 };
  return { top: lines[0], bottom: lines[4], spacing: (lines[4] - lines[0]) / 4 };
}

/** Zeilen der Köpfe eines Akkords: Zwischen zwei Zeilen entscheiden die Hilfslinien, und ein Akkord bleibt möglichst in einer Zeile. */
function setStaves(pm, chord, flat, s) {
  const can = chord.heads.map((h) => possibleStaves(pm, h, flat, s));
  const common = can[0].filter((k) => can.every((c) => c.includes(k)));
  chord.heads.forEach((h, i) => { h.staff = common.length ? common[0] : can[i][0]; });
  chord.staff0 = chord.heads[0].staff;
}
/** @param {Array} flat  waagerechte Linien des Takts, darunter die Hilfslinien */
function possibleStaves(pm, h, flat, s) {
  const need = pm.staves.map((st) => {
    const out = [];
    for (let y = st.top - s; y > h.y - 0.3 * s; y -= s) out.push(y);
    for (let y = st.bottom + s; y < h.y + 0.3 * s; y += s) out.push(y);
    return out;
  });
  const has = (y) => flat.some((g) => Math.abs(g.y - y) < 0.2 * s && g.x < h.x && g.x1 > h.x);
  const ok = need.map((ys, i) => ({ i, n: ys.length, all: ys.every(has) })).filter((o) => o.all).sort((a, b) => a.n - b.n);
  return ok.length ? ok.map((o) => o.i) : [staffNear(pm, h.y)];
}

/** N-tolen: Ziffer → Klammer oder Balkengruppe → die Noten, für die sie gilt. */
function findTuplets(marks, pm, m, s, compound) {
  const inX = (x) => x > pm.box.x0 && x < pm.box.x1;
  const digits = marks.filter((g) => g.type === 'digit' && inX(g.x)).sort((a, b) => a.x - b.x);
  const numbers = [];
  for (const d of digits) {
    const last = numbers[numbers.length - 1];
    if (last && d.x - last.x1 < 0.6 * s && Math.abs(d.y - last.y) < 0.8 * s) { last.n = last.n * 10 + d.value; last.x1 = d.x + d.w; last.marks.push(d); } else numbers.push({ n: d.value, x0: d.x, x1: d.x + d.w, y: d.y, marks: [d] });
  }
  const lines = marks.filter((g) => g.type === 'line' && !g.dashed && Math.abs(g.x1 - g.x) > 0.8 * s && Math.abs(g.y1 - g.y) < 0.5 * Math.abs(g.x1 - g.x));
  const events = [...m.main, ...m.rests].sort((a, b) => a.x - b.x);
  const out = [], problems = [];
  const fits = (run, n) => { const q = run.reduce((a, e) => a + printed(e), 0) / n; return NAMES.some((k) => eq(QUARTERS[k], q)); };
  for (const num of numbers) {
    if (num.n < (compound ? 2 : 3) || num.n > 32) { num.marks.forEach((g) => m.used.add(g)); continue; } // etwa das Tempo „♩ = 130“
    const x = (num.x0 + num.x1) / 2, y = num.y - 0.5 * s;
    // „3“ an einer punktierten Note mit Tremolostrich kürzt eine Triole ab: Die Note dauert, was die drei zusammen dauern
    const end = (c) => Math.min(Math.abs((c.up ? c.stem.top : c.stem.bottom) - y), ...c.heads.map((h) => Math.abs(h.y - y)));
    const short = num.n % 3 ? null : m.main.filter((c) => c.struck && c.dots === 1 && Math.abs(c.x - x) < 1.6 * s && end(c) < 3 * s).sort((a, b) => end(a) - end(b))[0];
    if (short) { short.dots = 0; num.marks.forEach((g) => m.used.add(g)); continue; }
    const left = lines.filter((l) => l.x1 < num.x0 + 0.3 * s && num.x0 - l.x1 < 1.6 * s && Math.abs(l.y1 - y) < 1.3 * s).sort((a, b) => b.x1 - a.x1)[0];
    const right = lines.filter((l) => l.x > num.x1 - 0.3 * s && l.x - num.x1 < 1.6 * s && Math.abs(l.y - y) < 1.3 * s).sort((a, b) => a.x - b.x)[0];
    let run = null;
    if (left && right) {
      // Unter der Klammer können mehrere Stimmen stehen: die nächste, die aufgeht
      const near = (e) => Math.min(...(e.rest ? [e.y] : [e.stem?.top ?? e.heads[0].y, e.stem?.bottom ?? e.heads[0].y, ...e.heads.map((h) => h.y)]).map((v) => Math.abs(v - y)));
      const past = (r) => (r[r.length - 1].x > right.x1 + 0.3 * s || r[0].x < left.x - 0.3 * s ? 1 : 0); // steht ein Kopf neben der Klammer statt darunter?
      const cands = [0.9, 0.5, 0.1, 1.4].flatMap((tol) => {
        const inside = events.filter((e) => !e.tuplet && e.x > left.x - tol * s && e.x < right.x1 + tol * s);
        return [inside, ...m.groups.map((g) => inside.filter((e) => g.includes(e))), inside.filter((e) => e.up === true || e.rest), inside.filter((e) => e.up === false || e.rest), ...pm.staves.map((_, k) => inside.filter((e) => (e.rest ? e.staff : e.staff0) === k))];
      });
      run = cands.filter((r) => r.length > 1 && fits(r, num.n) && r.every((e, i) => !i || e.x - r[i - 1].x > 0.8 * s)).sort((a, b) => Math.min(...a.map(near)) - Math.min(...b.map(near)) || past(a) - past(b) || b.length - a.length)[0];
    } else {
      let best = Infinity;
      for (const g of m.groups) {
        const xs = g.map((c) => c.stem.x), yb = g.map((c) => c.beams.map((b) => b.y + ((b.y1 - b.y) * (x - b.x)) / (b.x1 - b.x || 1))).flat();
        if (x < xs[0] - s || x > xs[xs.length - 1] + s) continue;
        const dy = Math.min(...yb.map((v) => Math.abs(v - y)), ...g.filter((c) => Math.abs(c.x - x) < 2.5 * s).flatMap((c) => c.heads.map((h) => Math.abs(h.y - y) + s))); // steht sie bei den Köpfen, liegt der Balken weit weg
        if (dy > 4 * s) continue;
        const all = events.filter((e) => g.includes(e) || (e.rest && e.x > g[0].x && e.x < g[g.length - 1].x && g.some((c) => c.staff0 === e.staff)));
        for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
          const r = all.slice(i, j + 1);
          if (r.some((e) => e.tuplet) || !fits(r, num.n)) continue;
          const a = r[0].stem?.x ?? r[0].x, b = r[r.length - 1].stem?.x ?? r[r.length - 1].x, off = Math.abs((a + b) / 2 - x) / s + 0.3 * (dy / s) + (r.length === num.n ? 0 : 0.5);
          if (off < best) { best = off; run = r; }
        }
      }
      if (best > 3.5) run = null;
      // Läuft der Balken über beide Zeilen, steht die Ziffer mitunter jenseits der Köpfe. Genau unter der Mitte so vieler Noten ist sie eindeutig
      if (!run) run = m.groups.filter((g) => g.length === num.n && !g.some((e) => e.tuplet) && fits(g, num.n) && new Set(g.map((c) => c.staff0)).size > 1).filter((g) => {
        const ys = g.flatMap((c) => [c.stem.top, c.stem.bottom, ...c.heads.map((h) => h.y)]);
        return Math.abs((g[0].stem.x + g.at(-1).stem.x) / 2 - x) < 1.5 * s && y > Math.min(...ys) - 4 * s && y < Math.max(...ys) + 4 * s;
      })[0] || null;
    }
    if (!run) { if (num.marks.every((g) => g.maybe)) num.marks.forEach((g) => m.used.add(g)); else problems.push('tuplet'); continue; }
    num.marks.forEach((g) => m.used.add(g));
    if (num.n === 2) { for (const e of run) e.dots++; continue; } // Duole: zwei in der Zeit von drei, jede dauert wie punktiert
    const t = { n: num.n, events: run };
    for (const e of run) e.tuplet = t;
    out.push(t);
  }
  return { tuplets: out, problems };
}

/**
 * Einsätze suchen. Jede Spalte beginnt an einem Ende einer früheren Note (oder zugleich mit der Spalte davor,
 * wenn zwei Stimmen aneinander vorbeigerückt sind; apart(Noten eines Zeitpunkts) sagt, ob das auch weiter sein darf). Kosten: Stimmen, die mitten im Takt anfangen oder abbrechen.
 */
function solveOnsets(events, total, s, open, { together = 0.55, apart = null } = {}) {
  const cols = [];
  for (const e of [...events].sort((a, b) => a.x - b.x)) {
    const c = cols[cols.length - 1];
    if (c && e.x - c.x < together * s) c.events.push(e); else cols.push({ x: e.x, events: [e] });
  }
  if (!cols.length) return null;
  const prevOf = new Map(); // Vorgänger in Balkengruppe oder N-tole
  for (const chain of [...new Set(events.map((e) => e.group).filter(Boolean)), ...new Set(events.map((e) => e.tuplet?.events).filter(Boolean))]) {
    for (let i = 1; i < chain.length; i++) prevOf.set(chain[i], [...(prevOf.get(chain[i]) || []), chain[i - 1]]);
  }
  // Eine Pause unterbricht nur Balken, die in ihrer Zeile liegen
  const rows = (e) => (e.rest ? [e.staff] : e.heads.map((h) => h.staff)), between = (p, e, r) => { const all = [...rows(p), ...rows(e)]; return r.staff >= Math.min(...all) && r.staff <= Math.max(...all); };
  let best = null, nodes = 0;
  const T = new Map();
  const rec = (k, now, cost) => {
    if (nodes++ > 60000 || (best && cost >= best.cost)) return;
    if (k === cols.length) {
      const ends = events.map((e) => T.get(e) + e.q), end = Math.max(...ends);
      if (!eq(end, total) && !(open && end < total)) return;
      if (apart) {
        const at = new Map();
        for (const e of events) { const t = Math.round(T.get(e) * 1e6); if (at.has(t)) at.get(t).push(e); else at.set(t, [e]); }
        if (![...at.values()].every(apart)) return;
      }
      // Übergänge zählen: je Zeitpunkt Enden gegen Anfänge
      const times = new Set([...ends, ...events.map((e) => T.get(e))].map((t) => Math.round(t * 1e6)));
      let c = 0;
      for (const t of times) {
        const at = t / 1e6;
        if (eq(at, 0) || eq(at, end)) continue;
        const stop = ends.filter((q) => eq(q, at)).length, start = events.filter((e) => eq(T.get(e), at)).length;
        c += Math.abs(stop - start) * 1;
        if (!stop) c += 5;
      }
      // Abstand und Dauer sollen zusammenpassen: gleiche Dauern stehen etwa gleich weit auseinander
      if (!best || c < best.cost) best = { cost: c, onsets: new Map(T), end };
      return;
    }
    const col = cols[k];
    const ends = [...new Set([...T].map(([e, t]) => Math.round((t + e.q) * 1e9) / 1e9))].filter((t) => t > now + EPS && t < total - EPS).sort((a, b) => a - b);
    const options = k === 0 ? [0] : ends;
    if (k > 0 && col.x - cols[k - 1].x < (apart ? 3.2 : 1.8) * s) options.push(now);
    const forced = col.events.flatMap((e) => (prevOf.get(e) || []).filter((p) => T.has(p)).map((p) => T.get(p) + p.q));
    for (const t of options) {
      if (forced.some((f) => t < f - EPS)) continue;
      // In einer N-tole folgt Note auf Note ohne Lücke; in einer Balkengruppe nur mit einer Pause dazwischen
      let bad = false;
      for (const e of col.events) for (const p of prevOf.get(e) || []) {
        const from = T.get(p) + p.q;
        if (t > from + EPS && !events.some((r) => r.x > p.x && r.x < e.x && between(p, e, r) && (r.rest || (apart && r.group && r.group !== e.group && r.up !== e.up && eq(T.get(r), from))))) bad = true;
      }
      if (bad || col.events.some((e) => t + e.q > total + EPS)) continue;
      for (const e of col.events) T.set(e, t);
      // Wer jetzt schon beendet ist und übersprungen wurde, kostet beim Abschluss
      rec(k + 1, t, cost);
      for (const e of col.events) T.delete(e);
    }
  };
  rec(0, 0, 0);
  return best;
}

/**
 * Überschneiden sich zwei Stimmen, deren Hälse in dieselbe Richtung zeigen, und fangen oder hören Stimmen dabei mitten im Takt auf?
 * Beides zusammen kommt im Druck kaum vor; meist fehlt eine Angabe zum Rhythmus, etwa die 3 einer Triole.
 */
function crossing(events, sol) {
  if (sol.cost < 2) return false;
  const list = events.filter((e) => !e.rest && e.stem && e.up !== null && e.duration !== 'whole'), at = (e) => sol.onsets.get(e);
  return list.some((a) => list.some((b) => a !== b && a.up === b.up && a.staff0 === b.staff0 && at(a) < at(b) - EPS && at(a) + a.q > at(b) + EPS));
}

/**
 * Kadenzen und andere Takte, die länger sind als die Taktart: Folgt alles lückenlos aufeinander (was untereinandersteht, dauert gleich
 * lang), gilt der Inhalt. Ob das so gemeint ist, zeigt nur der Blick ins Blatt; der Takt bleibt deshalb als offen markiert.
 */
function inRow(events, total, s) {
  const onsets = new Map();
  let now = 0, last = null;
  for (const e of [...events].sort((a, b) => a.x - b.x)) {
    if (last && e.x - last.x > 0.55 * s) { now += last.q; last = null; }
    if (last && !eq(last.q, e.q)) return null;
    last ||= e;
    onsets.set(e, now);
  }
  return last && now + last.q > total + EPS ? { cost: 0, onsets, end: now + last.q } : null;
}

/**
 * Läufe aus bloßen Köpfen, ohne Hals und Balken: In freien Teilen („tempo rubato“) lassen manche Ausgaben die Notenwerte weg.
 * Sie gelten als Sechzehntel, eins nach dem anderen; was sonst im Takt steht, behält seinen gedruckten Wert. Der Takt ist dann
 * so lang wie sein Inhalt. Nur, wenn alles nacheinander klingt: Bei zwei Stimmen bliebe offen, was zusammengehört.
 * @returns {{cost:number, onsets:Map, end:number}|null}
 */
function bareRun(events, s) {
  const cols = [];
  for (const e of [...events].sort((a, b) => a.x - b.x)) {
    const c = cols.at(-1);
    if (c && e.x - c[0].x < 0.55 * s) c.push(e); else cols.push([e]);
  }
  const bare = (e) => !e.rest && !e.stem && e.shape === 'head';
  let row = 0, longest = 0;
  for (const c of cols) { row = c.every(bare) ? row + 1 : 0; longest = Math.max(longest, row); }
  if (longest < RUN) return null;
  const length = (e) => printed(bare(e) ? { ...e, duration: '16th' } : e) * (e.tuplet ? normal(e.tuplet.n) / e.tuplet.n : 1);
  if (cols.some((c) => c.some((e) => !eq(length(e), length(c[0]))))) return null;
  for (const e of events) { e.q = length(e); if (bare(e)) e.duration = '16th'; }
  const onsets = new Map();
  let end = 0;
  for (const c of cols) { for (const e of c) onsets.set(e, end); end += c[0].q; }
  return { cost: 0, onsets, end };
}

/** Akkorde einer Zeile auf Stimmen verteilen und Lücken mit Pausen füllen. */
function voicesOf(events, tuplets, end) {
  const lanes = [];
  // Eine Pause gehört in die Stimme, die mit gleicher Halsrichtung an ihr Ende anschließt
  const upOf = (e) => e.up ?? events.find((o) => o.up !== null && eq(o.t, e.t + e.q))?.up ?? null;
  for (const e of [...events].sort((a, b) => a.t - b.t || !!b.src.held - !!a.src.held || (b.up ? 1 : 0) - (a.up ? 1 : 0))) {
    const free = lanes.filter((l) => l.end <= e.t + EPS);
    const pick = free.find((l) => e.src.group && l.last.src.group === e.src.group) || free.find((l) => eq(l.end, e.t) && l.last.up === upOf(e)) || free.find((l) => eq(l.end, e.t)) || free.find((l) => l.last.up === e.up) || free[0];
    const lane = pick || { end: 0, items: [] };
    if (!pick) lanes.push(lane);
    lane.items.push(e); lane.last = e; lane.end = e.t + e.q;
  }
  return lanes.map((l) => {
    const out = [];
    let t = 0;
    const spans = tuplets.map((x) => ({ n: x.n, t0: x.t0, t1: x.t1 }));
    for (const e of [...l.items, { t: end, tail: true }]) {
      if (e.t > t + EPS) { const r = gapRests(t, e.t, spans); if (!r) return null; out.push(...r); }
      if (e.tail) break;
      out.push(...e.notes);
      t = e.t + e.q;
    }
    return out;
  });
}

/**
 * @param {ReturnType<import('./notes.js').extractNotes>} extracted  für Taktart, Tonart und Schlüssel am Anfang
 * @param {{partial?:boolean[]}} [options]  partial: Die Takte der Partitur stammen selbst aus dem Druck (printengine.js), ihre Länge steht also noch nicht
 *   fest. Je Takt, ob der Druck einen Teiltakt nahelegt; die übrigen dürfen nur kürzer sein, wenn sich zwei benachbarte ergänzen
 * @returns {Array<null|{reading:object|null, cost:number, problems:string[], heads:number, used:Set (verstandene Zeichen), slurs:Array|null}>} slurs: Bindebögen, die in diesem Takt anfangen, [{a, b}] mit {mi, staff, onset, step, octave, grace}; null: nicht sicher; problems: Kennungen wie 'onsets' (Zählzeiten gehen nicht auf); doubt: gelesen, aber zu prüfen ('long': länger als die Taktart, 'crossing': Stimmen überschneiden sich); ink: was gedruckt ist, ohne Zählzeiten (inkOf); run: enthält einen Lauf ohne gedruckte Notenwerte (als Sechzehntel gelesen); free: der Takt ist so lang wie sein Inhalt (end), nicht wie die Taktart (total); je Takt; null = kein Kasten oder keine Zeichen
 */
export function readPrint(extracted, pages, placed, glyphs, { partial = null } = {}) {
  const all = glyphs.flatMap((g) => g || []).filter((g) => g.type === 'head');
  const out = extracted.measures.map(() => null);
  if (all.length < 4 || !glyphs.some((g) => g?.some((m) => m.type === 'line'))) return out;
  const headSize = median(all.map((g) => g.size));
  const sorted = pages.map((p, i) => bySystem(p, onceDrawn(glyphs[i] || [], p.systems[0]?.spacing || 0)));
  const headWidth = headWidthOf(sorted, pages);
  const clefs = pages.map((p, i) => p.systems.map((sys, k) => clefsOf(p, sys, sorted[i][k])));
  const notes = []; // alle gelesenen Noten in Reihenfolge, für Haltebögen
  const beside = new Set(); // Zeichen der Begleitung
  const drafts = new Map(), repeats = barRepeats(placed, sorted);

  for (const at of placed) {
    if (!at.box || at.status === 'staves') continue;
    const m = extracted.measures[at.measureIndex], pi = at.page - 1, sys = pages[pi].systems[at.system];
    const pm = { ...at, staves: at.staves.map((st) => exactStaff(st, sorted[pi][at.system], sys.spacing)) };
    const s = pm.staves[0].spacing, total = (m.timeSig[0] * 4) / m.timeSig[1];
    const slashes = slashLayer(sorted[pi][at.system], pm, s), beat = new Set(slashes.beats.flatMap((b) => b.marks));
    for (const g of [...slashes.apart, ...beat]) beside.add(g);
    const marks = sorted[pi][at.system].filter((g) => !slashes.apart.has(g) && !(beat.has(g) && g.type !== 'line'));
    const c = chordsOf(marks, pm, s, headSize, headWidth), problems = [...c.problems];
    const flat = marks.filter((g) => g.type === 'line' && Math.abs(g.y - g.y1) < 0.05 * s && g.x1 > pm.box.x0 - 2 * s && g.x < pm.box.x1 + 2 * s);
    for (const k of c.chords) setStaves(pm, k, flat, s);
    const t = findTuplets(marks, pm, c, s, compound(m));
    problems.push(...t.problems);
    // Eine einzelne Ganze Pause gilt für den ganzen Takt. Stehen in der Zeile auch Noten, schweigt nur eine zweite Stimme (etwa „nur beim 1. Mal“)
    const wholes = c.rests.filter((r) => r.duration === 'whole'), playing = (r) => c.main.some((k) => k.heads.some((h) => h.staff === r.staff));
    const full = wholes.filter((r) => !playing(r)), silent = total <= 4 ? wholes.filter(playing) : [];
    // Striche in der Zeile stehen für Zeit ohne Töne. Sind sie ohne Hals, zählt jeder einen Schlag; geht das nicht auf, sagen sie nichts über den Rhythmus
    const beats = slashes.beats.map((b) => ({ rest: true, slash: true, x: b.x, y: b.y, staff: b.staff, duration: b.duration, dots: b.dots, beams: [], heads: [] }));
    const later = new Set([...c.held.keys(), ...c.cadenza]), notesAndRests = [...c.main.filter((e) => !later.has(e)), ...c.rests.filter((r) => !full.includes(r) && !silent.includes(r))];
    const fits = (r) => r && r.end > total - EPS;
    const attempt = (events) => {
      for (const e of events) e.q = printed(e) * (e.tuplet ? normal(e.tuplet.n) / e.tuplet.n : 1);
      if (!events.length) return { cost: 0, onsets: new Map(), end: total };
      const open = problems.length === 0 && m.lenBeats < total - EPS, found = solveOnsets(events, total, s, open);
      // Ein Zweiunddreißigstel gegen eine Triole steht nur eine Spur weiter rechts
      if (fits(found)) return found;
      const close = solveOnsets(events, total, s, open, { together: 0.25 });
      return fits(close) && close.cost <= SURE ? close : found;
    };
    let events = [...notesAndRests, ...beats];
    const run = problems.length && problems.every((p) => p === 'stemless') && !beats.length && !silent.length && !full.length ? bareRun(events, s) : null;
    if (run) problems.length = 0;
    let sol = run || attempt(events);
    if (!fits(sol) && !problems.length && events.length) {
      // Ganze Noten, Punkte und Arpeggios schieben Gleichzeitiges weiter auseinander, aber nur, wo zwei Stimmen in einer Zeile stehen oder ein Arpeggio
      const waves = marks.filter((g) => g.type === 'arpeggio'), voice = (e) => (e.duration === 'whole' ? 'whole' : e.up), rows = (e) => e.heads.map((h) => h.staff);
      const reason = (list) => {
        const l = [...list].sort((a, b) => a.x - b.x), x0 = l[0].x, x1 = l.at(-1).x;
        return l.every((e, i) => !i || e.x - l[i - 1].x < 1.7 * s) || waves.some((g) => g.x > x0 && g.x < x1) || l.some((e) => l.some((f) => !e.rest && !f.rest && f.x - e.x > s && voice(e) !== voice(f) && rows(e).some((r) => rows(f).includes(r))));
      };
      const wide = solveOnsets(events, total, s, false, { apart: reason });
      if (fits(wide) && wide.cost <= SURE) sol = wide;
    }
    /** Teiltakt: Alles Gedruckte folgt lückenlos aufeinander, der Takt ist nur kürzer als die Taktart. */
    const shorter = () => { const other = partial && !problems.length && events.length && !(fits(sol) && sol.cost < EPS) ? solveOnsets(events, total, s, true) : null; return other && other.cost <= 2 && !(fits(sol) && other.cost >= sol.cost) ? other : null; };
    const broken = new Set(c.held.values()); // Der Punkt am gemeinsamen Kopf gehört hier sicher dem gehaltenen Ton
    const sharing = run ? [] : c.main.filter((k) => k.sharedDots && !later.has(k) && !broken.has(k));
    if (sharing.length) {
      // Alle, die infrage kommen, oder nur einzelne: Es gilt, womit der Takt am besten aufgeht
      const was = sharing.map((k) => k.dots), set = (mine) => sharing.forEach((k, i) => { k.dots = mine.includes(k) ? k.sharedDots : was[i]; });
      let best = { cost: fits(sol) ? sol.cost : Infinity, mine: [] };
      for (const mine of [sharing, ...(sharing.length > 1 ? sharing.map((k) => [k]) : []), ...(sharing.length === 3 ? sharing.map((k) => sharing.filter((o) => o !== k)) : [])]) {
        set(mine);
        const other = attempt(events);
        if (fits(other) && other.cost < best.cost) best = { cost: other.cost, mine };
      }
      set(best.mine);
      sol = attempt(events);
      for (const k of best.mine) if (k.farDot) c.used.add(k.farDot);
    }
    if (!fits(sol) && beats.length) { const other = attempt(notesAndRests); if (fits(other)) { events = notesAndRests; sol = other; } }
    // Quartole: vier Noten füllen einen Dreiertakt, jede dauert wie punktiert. Eine 4 kann auch ein Fingersatz sein, darum nur, wenn der Takt anders nicht aufgeht
    const fours = run || fits(sol) || problems.length ? [] : t.tuplets.filter((x) => x.n === 4);
    if (fours.length) {
      const set = (on) => { for (const x of fours) for (const e of x.events) { e.tuplet = on ? null : x; e.dots += on ? 1 : -1; } };
      set(true);
      let other = attempt(events);
      if (!(fits(other) && other.cost <= SURE)) {
        // Vier Viertel im 3/4: jede dauert wie ein punktiertes Achtel
        set(false);
        const list = fours.flatMap((x) => x.events), was = list.map((e) => e.duration), shorten = (on) => { list.forEach((e, i) => { e.duration = on ? SHORTER[was[i]] : was[i]; e.dots += on ? 1 : -1; }); for (const x of fours) for (const e of x.events) e.tuplet = on ? null : x; };
        other = null;
        if (list.every((e) => !e.dots && SHORTER[e.duration])) { shorten(true); other = attempt(events); if (!(fits(other) && other.cost <= SURE)) { shorten(false); other = null; } }
      }
      if (other) { sol = other; t.tuplets = t.tuplets.filter((x) => !fours.includes(x)); } else sol = attempt(events);
    }
    if (partial?.[pm.measureIndex] && !run) sol = shorter() || sol;
    // Triolen ohne gedruckte 3: nur, wenn der Takt anders nicht aufgeht oder sich dabei zwei Stimmen überschneiden
    const clash = !run && fits(sol) && crossing(events, sol);
    if (!run && (clash || !fits(sol)) && !(partial?.[pm.measureIndex] && sol && !clash) && !problems.length && total > 0) {
      const list = [...events].sort((a, b) => a.x - b.x), known = sol, mark = (runs, on) => { for (const run of runs) { const x = on ? { n: 3, events: run } : null; for (const e of run) e.tuplet = x; if (on) t.tuplets.push(x); else t.tuplets.pop(); } };
      let best = null;
      if (compound(m)) {
        // Duolen: zwei Noten in der Zeit von drei, jede dauert wie punktiert. Auch hier fehlt oft die Ziffer
        const six = t.tuplets.filter((x) => x.n % 2 === 0), plain = (on) => { for (const x of six) for (const e of x.events) e.tuplet = on ? null : x; };
        plain(true);
        for (const long of hiddenDuplets(list)) {
          for (const e of long) e.dots++;
          const other = attempt(events);
          if (fits(other) && other.cost <= SURE && (!best || other.cost < best.cost)) best = { long, cost: other.cost };
          for (const e of long) e.dots--;
          if (best?.cost < EPS) break;
        }
        if (best) { for (const e of best.long) e.dots++; t.tuplets = t.tuplets.filter((x) => !six.includes(x)); sol = attempt(events); } else plain(false);
      }
      if (!best) for (const runs of hiddenTuplets(list, c.groups, printed)) {
        const twice = new Set(runs.flat()).size < runs.flat().length; // dieselbe Pause in zwei Gruppen
        if (twice) continue;
        mark(runs, true);
        const other = attempt(events);
        if (fits(other) && other.cost <= SURE && (!best || other.cost < best.sol.cost) && !(clash && (other.cost >= known.cost || crossing(events, other)))) best = { runs, sol: other };
        mark(runs, false);
        if (best?.sol.cost < EPS) break;
      }
      if (best?.runs) { mark(best.runs, true); sol = attempt(events); } else if (!best && known) sol = attempt(events);
    }
    if (!run && !sol) sol = shorter();
    const long = !sol && partial && !problems.length ? inRow(events, total, s) : null;
    if (long) sol = { ...long, doubt: 'long' };
    else if (sol && !run && crossing(events, sol)) sol.doubt = 'crossing';
    const known = new Set(c.used);
    // Tonhöhen: Schlüssel, 8va, Vorzeichen im Takt
    const first = Math.min(...[...c.heads, ...c.rests.map((r) => r.g)].map((o) => o.left ?? o.x)), row = marks.filter((g) => g.type === 'accidental' && g.x > pm.box.x0 - 0.5 * s && g.x < pm.box.x1);
    // Die Zeichen der Vorzeichnung gehören zu keiner Note, auch wenn die erste auf gleicher Höhe steht
    const signature = new Set(pm.staves.flatMap((st, k) => {
      const fifths = m.staffFifths?.[k] ?? m.keyFifths ?? 0, clef = clefs[pi][pm.system][k].filter((o) => o.x < first).at(-1) || m.clefs[k];
      const mine = row.filter((g) => g.x < first && g.alter === Math.sign(fifths) && g.y > st.top - 1.3 * s && g.y < st.bottom + 1.3 * s).sort((a, b) => a.x - b.x).slice(0, Math.abs(fifths));
      return fifths && mine.length === Math.abs(fifths) && mine.every((g, i) => yToPitch(st, g.y, clef).step === (fifths > 0 ? 'FCGDAEB' : 'BEADGCF')[i]) ? mine : [];
    }));
    const signs = row.filter((g) => !signature.has(g));
    const ottavas = ottavasOf(marks, pm.staves, s);
    const inForce = new Map();
    const pitchOf = (h) => {
      const list = clefs[pi][pm.system][h.staff].filter((k) => k.x < h.x), clef = list[list.length - 1] || m.clefs[h.staff];
      const ott = ottavas.find((o) => o.staff === h.staff && h.x > o.x0 && h.x < o.x1);
      const p = yToPitch(pm.staves[h.staff], h.y, clef);
      const sign = signs.filter((g) => g.x < h.x && !(list.length && list[list.length - 1].x > g.x) && Math.abs(g.y - h.y) < 0.35 * s && !c.heads.some((o) => o !== h && Math.abs(o.y - h.y) < 0.2 * s && o.x > g.x && o.x < h.x - 0.5 * s)).sort((a, b) => b.x - a.x)[0];
      const key = `${h.staff}|${p.step}${p.octave}`;
      h.key = key; h.step = p.step; h.octave = p.octave + (ott ? ott.value : 0); h.shift = ott ? ott.value : 0; h.signed = !!sign;
      if (sign) { inForce.set(key, sign.alter); c.used.add(sign); }
      h.alter = inForce.get(key) ?? keyAlter(m.staffFifths?.[h.staff] ?? m.keyFifths ?? 0, p.step);
      h.carried = inForce.has(key);
    };
    [...c.heads].sort((a, b) => a.x - b.x).forEach(pitchOf);
    const ink = inkOf(c, pm);
    if (!sol) { out[pm.measureIndex] = { reading: null, cost: Infinity, problems: [...problems, 'onsets'], heads: c.heads.length, used: new Set([...known, ...beat, ...slashes.apart]), slurs: null, ink }; continue; }
    for (const e of events) e.t = sol.onsets.get(e);
    for (const [e, first] of c.held) { first.held = e; e.q = printed(e); e.t = first.t; events.push(e); }
    // Die Kadenz beginnt, wenn der Takt zu Ende gezählt ist, und macht ihn um ihre eigene Länge länger
    let end = sol.end, column = null;
    for (const e of [...c.cadenza].sort((a, b) => a.x - b.x)) {
      e.q = printed(e) * (e.tuplet ? normal(e.tuplet.n) / e.tuplet.n : 1);
      if (column && e.x - column.x < 0.55 * s) { if (!eq(e.q, column.q)) problems.push('onsets'); } else { column = e; column.t = end; end += e.q; }
      e.t = column.t; events.push(e);
    }
    sol = { ...sol, end };
    // Eine 4 oder 8, mit der die Noten so lang sind wie gedruckt, ist keine N-tole, sondern ein Fingersatz oder eine Taktnummer
    for (const x of t.tuplets.filter((o) => normal(o.n) === o.n)) for (const e of x.events) e.tuplet = null;
    t.tuplets = t.tuplets.filter((o) => normal(o.n) !== o.n);
    for (const x of t.tuplets) { x.t0 = x.events[0].t; const l = x.events[x.events.length - 1]; x.t1 = l.t + l.q; }

    if (!clefs[pi][pm.system].every((l) => l.length)) problems.push('clef');

    for (const o of ottavas) if (c.heads.some((h) => h.staff === o.staff && h.x > o.x0 && h.x < o.x1)) c.used.add(o.g);
    for (const g of [...beat, ...slashes.apart]) c.used.add(g);
    drafts.set(pm.measureIndex, { pm, c, ink, t, sol, full, events, total, problems, s, sys, run: !!run });
    for (const e of c.main) for (const h of e.heads) { if (!c.held.has(h.chord)) h.chord = e; h.mi = pm.measureIndex; notes.push(h); }
  }

  // Ganz ohne lesbare Bögen (manche Programme zeichnen sie als unbekannte Form) bleiben die Haltebögen der Partitur
  const drawn = sorted.some((systems) => systems.some((marks) => marks.some((g) => g.type === 'curve' && Math.abs(g.y1 - g.y) < g.x1 - g.x)));
  const bows = sorted.map((systems) => systems.map((marks) => marks.filter((g) => !beside.has(g))));
  const slurs = slursFrom(drafts, bows, ties(drafts, bows), !!partial);
  const tieOf = (h, t, mi) => {
    const o = drawn ? null : extracted.measures[mi].notes.find((x) => !x.rest && !x.grace && x.staff === h.staff && x.step === h.step && x.octave === h.octave && eq(x.onset, t));
    const [out, into] = drawn ? [h.tieOut, h.tieIn] : [o?.tieStart, o?.tieStop || o?.tieFrom];
    return into && out ? 'both' : into ? 'stop' : out ? 'start' : 'none';
  };

  // Ein Takt über einen Zeilenumbruch steht in zwei Teilen, die zusammen einen ganzen ergeben. Ein zu kurzer Takt ohne solchen Anlass ist unvollständig gelesen
  const short = (mi) => { const d = drafts.get(mi); return d && !d.run && d.sol.end < d.total - EPS ? d : null; }, joins = (a, b) => a && b && eq(a.total, b.total) && eq(a.sol.end + b.sol.end, a.total);
  if (partial) for (const [mi, d] of drafts) if (short(mi) && !partial[mi] && !joins(short(mi - 1), d) && !joins(d, short(mi + 1))) d.problems.push('length');
  for (const [mi, d] of drafts) {
    const { pm, c, t, sol, full, events, total, problems, run } = d;
    /** Zeile ohne Zeichen: im Teiltakt so lang wie das, was in den anderen steht */
    const nothing = () => (sol.end < total - EPS && gapRests(0, sol.end, [])) || [{ ...silence(), hidden: true }];
    const staves = pm.staves.map((_, k) => {
      const list = [];
      for (const e of events) {
        const base = { duration: e.duration, dots: e.dots, grace: false, tuplet: e.tuplet ? e.tuplet.n : 0 };
        if (e.rest) { if (e.staff === k) list.push({ t: e.t, q: e.q, up: null, src: e, notes: [{ pitch: 'rest', chord: false, tie: 'none', ...base, ...(e.slash ? { hidden: true } : {}) }] }); continue; }
        const hs = e.heads.filter((h) => h.staff === k);
        if (!hs.length) continue;
        // Vorschläge direkt vor diesem Akkord
        const before = c.grace.filter((g) => g.heads[0].staff === k && g.x < e.x && !events.some((o) => !o.rest && !eq(o.t, e.t) && o.x > g.x && o.x < e.x && o.heads.some((h) => h.staff === k))).sort((a, b) => a.x - b.x);
        const upper = events.filter((o) => !o.rest && eq(o.t, e.t) && o.heads.some((h) => h.staff === k))[0] === e;
        const pre = upper ? before.flatMap((g) => g.heads.map((h, i) => ({ pitch: name(h), duration: g.duration, dots: 0, chord: i > 0, grace: true, tuplet: 0, tie: 'none' }))) : [];
        list.push({ t: e.t, q: e.q, up: e.up, src: e, notes: [...pre, ...hs.map((h, i) => ({ pitch: name(h), ...base, chord: i > 0, tie: e.held ? 'none' : tieOf(h, e.t, mi) }))] });
      }
      if (full.some((r) => r.staff === k) || (!list.length && full.length)) return { staff: k + 1, voices: [[silence()]] };
      if (!list.length || list.every((o) => o.src.slash)) return { staff: k + 1, voices: [nothing()] };
      return { staff: k + 1, voices: voicesOf(list, t.tuplets, sol.end) };
    });
    while (staves.length < extracted.staffCount) staves.push({ staff: staves.length + 1, voices: [nothing()] }); // hier nicht gedruckte Zeilen
    if (staves.some((x) => x.voices.some((v) => !v))) problems.push('gap');
    const written = staves.reduce((a, x) => a + x.voices.reduce((b, v) => b + (v || []).filter((n) => n.pitch !== 'rest').length, 0), 0);
    const want = new Set(c.chords.flatMap((k) => k.heads)).size;
    if (written < want) problems.push('heads');
    out[mi] = { reading: problems.includes('gap') ? null : { staves }, cost: sol.cost, problems, ink: d.ink, used: c.used, slurs: slurs.get(mi) || null, heads: c.heads.length, end: sol.end, total, run, doubt: sol.doubt || null, free: (run || c.cadenza.length > 0 || sol.doubt === 'long') && !eq(sol.end, total), marks: events.filter((e) => !e.rest).flatMap((e) => e.heads.map((h) => ({ staff: h.staff, onset: e.t, step: h.step, octave: h.octave, shift: h.shift, x: h.x, s: d.s }))),
      graces: c.grace.flatMap((g) => g.heads.map((h) => ({ staff: h.staff, step: h.step, octave: h.octave, shift: h.shift, x: h.x, s: d.s }))).sort((a, b) => a.x - b.x),
      rests: events.filter((e) => e.rest).map((e) => ({ staff: e.staff, onset: e.t, x: e.x, s: d.s })) };
  }
  // Wiederholungszeichen: In der Zeile klingt, was ein, zwei oder vier Takte davor steht
  for (const mi of [...repeats.keys()].sort((a, b) => a - b)) {
    const r = out[mi];
    if (!r?.reading) continue;
    for (const [k, n] of repeats.get(mi)) {
      const from = out[mi - n], source = from?.problems.length === 0 && eq(from.total, r.total) && from.reading?.staves[k];
      if (!source || r.marks.some((h) => h.staff === k)) { r.problems.push('repeat'); continue; }
      r.reading.staves[k] = { staff: k + 1, voices: source.voices.map(withoutOuterTies) };
      // Unter der 8va-Linie stehen die Töne so tief wie in dem Takt, den sie wiederholen
      const same = (list, more) => list.filter((h) => h.staff === k).map(({ staff, onset, step, octave, shift }) => ({ staff, onset, step, octave, shift, ...more }));
      r.echo = [...(r.echo || []), ...same(from.marks), ...same(from.graces, { grace: true }), ...(from.echo || []).filter((h) => h.staff === k)];
      if (from.free) { r.free = true; r.end = from.end; } else if (r.end < r.total) r.end = Math.max(r.end, from.end);
    }
    r.repeats = repeats.get(mi);
  }
  return out;
}

const silence = () => ({ pitch: 'rest', duration: 'whole', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' });
/** Eine Stimme, deren Haltebögen den Takt nicht verlassen. */
function withoutOuterTies(voice) {
  const heads = voice.map((n, i) => (n.pitch === 'rest' || n.grace ? -1 : i)).filter((i) => i >= 0), chord = (i) => { while (voice[i].chord) i--; return i; };
  const first = heads.length ? chord(heads[0]) : -1, last = heads.length ? chord(heads.at(-1)) : -1;
  return voice.map((n, i) => {
    let { tie } = n;
    if (heads.includes(i) && chord(i) === first) tie = { stop: 'none', both: 'start' }[tie] ?? tie;
    if (heads.includes(i) && chord(i) === last) tie = { start: 'none', both: 'stop' }[tie] ?? tie;
    return { ...n, tie };
  });
}

const name = (h) => `${h.step}${ACC[h.alter]}${h.octave}`;

/** Akkorde und Pausen eines Takts, wie sie dastehen, auch wenn ihre Zählzeiten offen bleiben: x von 0 bis 1 im Takt. */
function inkOf(c, pm) {
  const at = (x) => (x - pm.box.x0) / (pm.box.x1 - pm.box.x0);
  return [...c.chords.map((e) => ({ staff: e.staff0 + 1, x: at(e.x), pitches: e.heads.map(name), duration: e.stem || e.shape === 'whole' ? e.duration : null, dots: e.dots || 0, stem: e.stem ? (e.up ? 'up' : 'down') : null, small: e.small })),
    ...c.rests.map((r) => ({ staff: r.staff + 1, x: at(r.x), pitches: ['rest'], duration: r.duration, dots: r.dots, stem: null, small: false }))].sort((a, b) => a.staff - b.staff || a.x - b.x);
}

/** Dasselbe als Text für Claude (tools/prompts.mjs): Was gedruckt ist, steht fest, offen ist nur, wie es zusammengehört. */
export function inkText(ink) {
  const line = (o) => `${Math.round(100 * o.x)}% ${o.pitches.join('+')} ${o.duration || 'value not printed'}${'.'.repeat(o.dots)}${o.stem ? ` stem ${o.stem}` : ''}${o.small ? ' small' : ''}`;
  return [...new Set(ink.map((o) => o.staff))].map((k) => `Staff ${k}: ${ink.filter((o) => o.staff === k).map(line).join('; ')}`).join('\n');
}

/**
 * Manche Programme zeichnen jeden Bogen zweimal übereinander; er zählt nur einmal. Ein zum Strich
 * zusammengefallener Bogen (Finale, vom Vorschlag zur Hauptnote) sagt nichts und zählt gar nicht.
 */
function onceDrawn(marks, spacing) {
  const seen = new Set();
  return marks.filter((g) => {
    if (g.type !== 'curve') return true;
    if (Math.hypot(g.x1 - g.x, g.y1 - g.y) < 0.4 * spacing) return false;
    const key = [g.x, g.y, g.x1, g.y1].map((v) => v.toFixed(1)).join('|');
    return !seen.has(key) && seen.add(key);
  });
}

/** Haltebögen: ein Bogen von einem Kopf zum nächsten Kopf derselben Tonhöhe. Über Zeilen- und Seitenwechsel sind es zwei Bögen. */
function ties(drafts, sorted) {
  const order = [...drafts.keys()].sort((a, b) => a - b), seen = new Set();
  const headsOf = (mi) => drafts.get(mi)?.c.main.flatMap((c) => c.heads.map((h) => ({ h, c }))) || [];
  const openEnds = [];
  for (const mi of order) {
    const { pm, s, sys } = drafts.get(mi), marks = sorted[pm.page - 1][pm.system];
    const next = drafts.get(mi + 1), same = next && next.pm.page === pm.page && next.pm.system === pm.system;
    const left = headsOf(mi), pool = same ? [...left, ...headsOf(mi + 1)] : left;
    const flat = marks.filter((k) => k.type === 'curve' && !seen.has(k) && Math.abs(k.y1 - k.y) < 0.6 * s).sort((a, b) => a.x - b.x || a.y - b.y);
    // Stehen Köpfe eines Anschlags versetzt (Sekunden, zwei Stimmen), beginnen und enden alle seine Bögen neben dem äußersten Kopf
    const beside = (o) => pool.filter((p) => p.h.mi === o.h.mi && p.h.staff === o.h.staff && Math.abs(p.c.t - o.c.t) < EPS && Math.abs(p.h.x - o.h.x) < 2.2 * s).map((p) => p.h);
    const right = (o) => Math.max(...beside(o).map((h) => h.right)), leftEdge = (o) => Math.min(...beside(o).map((h) => h.left));
    // Trägt der Zielakkord Vorzeichen, enden die Bögen schon davor
    const signs = marks.filter((g) => g.type === 'accidental'), outer = (o) => Math.min(leftEdge(o), ...beside(o).flatMap((h) => signs.filter((g) => g.x < h.left && h.left - g.x < 4 * s && Math.abs(g.y - h.y) < 0.3 * s).map((g) => g.x)));
    const from = (k) => (o) => Math.abs(k.y - o.h.y) < 1.4 * s && k.x > o.h.x - 0.6 * s && k.x < right(o) + 1.6 * s;
    const to = (k) => (o) => Math.abs(k.y1 - o.h.y) < 1.4 * s && k.x1 < o.h.x + 0.6 * s && k.x1 > outer(o) - 1.6 * s;
    /** Mögliche Notenpaare für einen Bogen mit ihren Kosten. */
    const options = (k) => {
      const list = [], b = pool.filter(to(k));
      for (const p of left.filter(from(k))) for (const q of b) {
        if (p.c === q.c || p.c.held || Math.abs(p.h.y - q.h.y) > 0.2 * s || p.h.staff !== q.h.staff || p.h.tieOut || q.h.tieIn) continue;
        const gap = q.h.mi === mi ? q.c.t - (p.c.t + p.c.q) : q.c.t + (drafts.get(mi).sol.end - (p.c.t + p.c.q));
        if (Math.abs(gap) > EPS || q.c.t + (q.h.mi - mi) * 1000 <= p.c.t) continue;
        const side = k.up ? p.h.y - k.y : k.y - p.h.y; // Bogen oben: Enden über dem Kopf
        list.push({ k, p, q, cost: Math.abs(side - 0.5 * s) + 0.3 * (Math.abs(k.x - right(p)) + Math.abs(k.x1 - leftEdge(q))) });
      }
      return list.sort((x, y) => x.p.h.y - y.p.h.y);
    };
    // Bögen eines Akkords gemeinsam zuordnen: Von oben nach unten stehen sie in derselben Reihenfolge wie die Köpfe
    for (let i = 0, n; i < flat.length; i = n) {
      for (n = i + 1; n < flat.length && flat[n].x - flat[i].x < 0.1 * s && Math.abs(flat[n].x1 - flat[i].x1) < 0.1 * s;) n++;
      const group = flat.slice(i, n).sort((a, b) => a.y - b.y);
      let best = [{ cost: 0, y: -Infinity, picks: [] }]; // je unterstem vergebenem Kopf der günstigste Stand
      for (const k of group) {
        const now = new Map(), keep = (o) => { if (!(now.get(o.y)?.cost <= o.cost)) now.set(o.y, o); };
        for (const o of best) {
          keep({ ...o, cost: o.cost + 4 * s }); // ohne Paar
          for (const x of options(k)) if (x.p.h.y > o.y + 0.2 * s) keep({ cost: o.cost + x.cost, y: x.p.h.y, picks: [...o.picks, x] });
        }
        best = [...now.values()];
      }
      for (const { k, p, q } of best.sort((a, b) => a.cost - b.cost)[0].picks) { p.h.tieOut = q.h; q.h.tieIn = p.h; seen.add(k); }
    }
    for (const k of flat) {
      if (seen.has(k)) continue;
      const a = left.filter(from(k)), b = pool.filter(to(k));
      // Bogen bis zum Zeilenende oder vom Zeilenanfang
      const end = !same && k.x1 > pm.box.x1 - 2.5 * s && a.length;
      const here = b.filter((o) => o.h.mi === mi); // Bögen des nächsten Takts kommen erst dort dran
      const begin = k.x < pm.box.x0 + 40 * s && here.length && !a.length && !drafts.get(mi - 1)?.pm.box === false && (drafts.get(mi - 1)?.pm.system !== pm.system || drafts.get(mi - 1)?.pm.page !== pm.page);
      if (end) { openEnds.push({ mi, dir: 'out', heads: a.map((o) => o.h), k, s }); seen.add(k); } else if (begin) { openEnds.push({ mi, dir: 'in', heads: here.map((o) => o.h), k, s }); seen.add(k); }
    }
  }
  const outs = openEnds.filter((o) => o.dir === 'out'), ins = openEnds.filter((o) => o.dir === 'in');
  // Am Zeilenwechsel von oben nach unten zuordnen: Die Bögen eines Akkords stehen in derselben Reihenfolge wie seine Köpfe
  for (const mi of new Set(outs.map((o) => o.mi))) {
    // Ein Bogen über den Taktstrich geht von einer Note aus, die bis dorthin klingt
    const end = drafts.get(mi).sol.end, held = (o) => { const list = o.heads.filter((h) => Math.abs(h.chord.t + h.chord.q - end) < EPS); return list.length ? list : o.heads; };
    const byY = (list, own) => list.filter((o) => o.mi === own).sort((x, y) => x.k.y - y.k.y), from = byY(outs, mi), into = byY(ins, mi + 1);
    const tones = headsOf(mi).flatMap(({ h: p }) => headsOf(mi + 1).filter(({ h: q }) => p.step === q.step && p.octave === q.octave && p.staff === q.staff).map(({ h: q }) => ({ p, q }))).sort((x, y) => x.p.y - y.p.y);
    let best = [{ n: 0, cost: 0, i: 0, y: -Infinity, picks: [] }]; // je Zahl vergebener Bögen und unterstem Kopf der günstigste Stand
    for (const o of from) {
      const now = new Map(), keep = (v) => { const id = `${v.i}|${v.y}`, was = now.get(id); if (!was || v.n > was.n || (v.n === was.n && v.cost < was.cost)) now.set(id, v); };
      for (const v of best) {
        keep(v);
        for (let i = v.i; i < into.length; i++) for (const { p, q } of tones) {
          if (p.y <= v.y + 0.2 * o.s || p.tieOut || q.tieIn || !held(o).includes(p) || !into[i].heads.includes(q)) continue;
          keep({ n: v.n + 1, cost: v.cost + Math.abs(p.y - o.k.y) + Math.abs(q.y - into[i].k.y), i: i + 1, y: p.y, picks: [...v.picks, { o, i: into[i], p, q }] });
        }
      }
      best = [...now.values()];
    }
    for (const { o, i, p, q } of best.sort((x, y) => y.n - x.n || x.cost - y.cost)[0].picks) { p.tieOut = q; q.tieIn = p; i.used = o.used = true; }
  }
  // Manche Programme drucken nur die Hälfte am Zeilenende: dann zählt der gleiche Ton am Anfang des nächsten Takts
  for (const o of outs) {
    if (o.used) continue;
    const { sol } = drafts.get(o.mi), last = new Set(headsOf(o.mi).filter(({ c }) => Math.abs(c.t + c.q - sol.end) < EPS).map(({ h }) => h));
    const first = headsOf(o.mi + 1).filter(({ c }) => c.t < EPS).map(({ h }) => h);
    let best = null;
    for (const p of o.heads) for (const q of first) if (last.has(p) && !p.tieOut && !q.tieIn && p.step === q.step && p.octave === q.octave && p.staff === q.staff) {
      const cost = Math.abs(p.y - o.k.y);
      if (!best || cost < best.cost) best = { cost, p, q };
    }
    if (best) { best.p.tieOut = best.q; best.q.tieIn = best.p; o.used = true; }
  }
  for (const o of openEnds) if (!o.used) seen.delete(o.k);
  // Übergebundene Noten übernehmen das Vorzeichen der ersten, auch über den Taktstrich
  for (const mi of order) for (const { h } of headsOf(mi)) if (h.tieIn && !h.signed) h.alter = h.tieIn.alter;
  // Auch ein Bogen, dessen erste Note rechnerisch schon verklungen ist, hält denselben Ton über den Taktstrich
  for (const mi of order) {
    const next = drafts.get(mi + 1), { pm, s } = drafts.get(mi);
    if (!next || next.pm.page !== pm.page || next.pm.system !== pm.system) continue;
    for (const k of sorted[pm.page - 1][pm.system]) {
      if (k.type !== 'curve' || seen.has(k) || Math.abs(k.y1 - k.y) > 0.3 * s || !(k.x < pm.box.x1 && k.x1 > pm.box.x1)) continue;
      const at = (list, x) => list.map(({ h }) => h).filter((h) => Math.abs(h.x - x) < 1.6 * s && Math.abs(h.y - k.y) < 1.2 * s);
      const pairs = at(headsOf(mi), k.x).flatMap((p) => at(headsOf(mi + 1), k.x1).filter((q) => q.key === p.key && !q.signed && !q.tieIn).map((q) => [p, q]));
      if (pairs.length === 1) pairs[0][1].alter = pairs[0][0].alter;
    }
  }
  return seen;
}

/**
 * Bindebögen: was nach den Haltebögen an Bögen übrig ist und an zwei verschiedenen Tönen ansetzt. Über einen
 * Zeilenwechsel gehören ein auslaufender und ein einlaufender Bogen zusammen.
 * @param {Set} held Zeichen, die Haltebögen sind
 * @param {boolean} alone Es gibt keine andere Lesung: Lieber die sicheren Bögen eines Takts als gar keine
 * @returns {Map<number, Array|null>} je Takt; null, wenn dort ein Bogen steht, der sich nicht zuordnen lässt. Leer, wenn
 *   die PDF gar keine lesbaren Bögen enthält: Dann sagt ihr Fehlen nichts.
 */
function slursFrom(drafts, sorted, held, alone) {
  const out = new Map();
  if (!held.size && !alone) return out;
  for (const mi of drafts.keys()) out.set(mi, []);
  const outs = [], ins = [], fail = (list) => { if (!alone) for (const mi of list) if (out.has(mi)) out.set(mi, null); };
  const add = (a, b) => { const list = out.get(a.mi); if (list) list.push({ a, b }); };
  sorted.forEach((systems, pi) => systems.forEach((marks, si) => {
    const bars = [...drafts].filter(([, d]) => d.pm.page === pi + 1 && d.pm.system === si).sort((p, q) => p[0] - q[0]);
    if (!bars.length) return;
    const { s } = bars[0][1], right = Math.max(...bars.map(([, d]) => d.pm.box.x1)), left = Math.min(...bars.map(([, d]) => d.pm.box.x0));
    const heads = bars.flatMap(([mi, d]) => [
      ...d.c.main.flatMap((c) => c.heads.map((h) => ({ h, c, x: (h.left + h.right) / 2, at: { mi, staff: h.staff, onset: c.t, step: h.step, octave: h.octave, grace: false } }))),
      ...d.c.grace.flatMap((g) => { const next = d.c.main.filter((c) => c.x > g.x && c.heads.some((h) => h.staff === g.heads[0].staff)).sort((a, b) => a.x - b.x)[0]; return g.heads.map((h) => ({ h, c: g, x: h.x, at: { mi, staff: h.staff, onset: next?.t ?? d.sol.end, step: h.step, octave: h.octave, grace: true } })); }),
    ]);
    // Ende am Kopf oder, auf der Halsseite, an der Spitze des Halses; dort weicht es Fähnchen und Balken nach innen aus (way: 1 am Anfang, -1 am Schluss)
    const end = (x, y, up, way) => heads.map((o) => {
      const { stem } = o.c, dy = up ? o.h.y - y : y - o.h.y, reach = stem && o.c.up === up ? (up ? o.h.y - stem.top : stem.bottom - o.h.y) : 0, off = Math.min(Math.abs(dy), reach ? Math.abs(dy - reach) : Infinity);
      return { ...o, dy, reach, d: Math.abs(o.x - x) + 0.5 * off };
    }).filter((o) => Math.abs(o.x - x) < (o.reach && (x - o.x) * way > 0 ? 2 : 1.4) * s && o.dy > -0.8 * s && o.dy < Math.max(5.5 * s, o.reach + 2 * s)).sort((a, b) => a.d - b.d)[0];
    for (const k of marks) {
      if (k.type !== 'curve' || held.has(k)) continue;
      const a = end(k.x, k.y, k.up, 1), to = end(k.x1, k.y1, k.up, -1), b = to && to.c === a?.c ? null : to, over = bars.filter(([, d]) => k.x < d.pm.box.x1 && k.x1 > d.pm.box.x0).map(([mi]) => mi);
      // Derselbe Ton gleich danach wäre ein Haltebogen; liegt anderes dazwischen oder der Bogen an den Hälsen, ist es ein Bindebogen
      const same = a && b && Math.min(a.dy, b.dy) < 2.2 * s && a.at.step === b.at.step && a.at.octave === b.at.octave && a.at.staff === b.at.staff && !a.at.grace && (a.at.mi === b.at.mi ? b.at.onset : drafts.get(a.at.mi).sol.end + b.at.onset) < a.at.onset + a.c.q + EPS && b.at.mi - a.at.mi < 2;
      if (a && b && a.x < b.x - 0.5 * s && !same) add(a.at, b.at);
      else if (a && !b && k.x1 > right - 2.5 * s) outs.push({ pi, si, at: a.at, over });
      else if (b && !a && k.x < left + 12 * s) ins.push({ pi, si, at: b.at, over });
      else fail(over);
    }
  }));
  for (const o of outs) {
    const last = o.si === sorted[o.pi].length - 1, i = ins.find((x) => !x.used && x.at.staff === o.at.staff && (last ? x.pi === o.pi + 1 && x.si === 0 : x.pi === o.pi && x.si === o.si + 1));
    if (i) { i.used = true; add(o.at, i.at); } else fail(o.over);
  }
  for (const i of ins) if (!i.used) fail(i.over);
  return out;
}
