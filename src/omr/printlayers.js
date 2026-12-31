/**
 * Leggio – ordnen, was in einer exportierten PDF wozu gehört, bevor Takte gelesen werden.
 *
 * Zwei Fragen klärt die Lage allein nicht. Erstens: Zu welcher Zeile gehört ein Kopf weit außerhalb der Linien, samt Hals
 * und Balken? Das sagen Hilfslinien und Hälse. Zweitens: Was gehört zur Begleitung? In Leadsheets stehen über der Zeile
 * Rhythmusstriche mit eigenen Pausen, Punkten, Balken und Ziffern; sie sind keine Töne der Melodie. Läuft ohne DOM.
 */

const mid = (g) => g.x + (g.w || 0) / 2;
const upright = (g, s) => g.type === 'line' && Math.abs(g.x - g.x1) < 0.05 * s && Math.abs(g.y - g.y1) > 0.8 * s;
const flat = (g, s) => g.type === 'line' && Math.abs(g.y - g.y1) < 0.05 * s && Math.abs(g.x1 - g.x) > 0.9 * s && Math.abs(g.x1 - g.x) < 4 * s;
const top = (g) => Math.min(g.y, g.y1), bottom = (g) => Math.max(g.y, g.y1);
const beamY = (b, x) => b.y + ((b.y1 - b.y) * (x - b.x)) / (b.x1 - b.x || 1);
const onBeam = (b, x, s) => x > Math.min(b.x, b.x1) - 0.2 * s && x < Math.max(b.x, b.x1) + 0.2 * s;
const most = (list) => { const n = new Map(); for (const v of list) n.set(v, (n.get(v) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]; };

/**
 * Zeichen einer Seite den Systemen zuordnen. Im Zweifel gilt das nächste System; ein Kopf zwischen zwei Systemen gehört
 * dorthin, wohin seine Hilfslinien führen, und nimmt Hals, Balken, Fähnchen, Punkte, Vorzeichen, Bögen und N-tolen-Ziffern mit.
 * @returns {Array<Array>} je System seine Zeichen, in der Reihenfolge der Seite
 */
export function bySystem(page, glyphs) {
  const systems = page.systems, home = new Map(), loose = new Set();
  const far = (sys, y) => Math.max(sys.top - y, y - sys.bottom, 0);
  for (const g of glyphs) {
    let best = -1, d = Infinity, next = Infinity;
    systems.forEach((sys, i) => {
      const dist = far(sys, g.y);
      if (dist < d) { next = d; d = dist; best = i; } else if (dist < next) next = dist;
    });
    if (best < 0) continue;
    const s = systems[best].spacing;
    if (d < 10 * s) home.set(g, best);
    // Weit weg von der Zeile und nicht viel weiter vom nächsten System: Die Lage entscheidet nicht
    if (d > s && next < 14 * s) loose.add(g);
  }
  if (loose.size) settle(systems, glyphs, home, loose, far);
  const out = systems.map(() => []);
  for (const g of glyphs) if (home.has(g)) out[home.get(g)].push(g);
  return out;
}

function settle(systems, glyphs, home, loose, far) {
  const s = systems[0].spacing, of = (test) => glyphs.filter(test), move = (g, k) => { if (k !== undefined && loose.has(g)) home.set(g, k); };
  const heads = of((g) => g.type === 'head'), ledgers = of((g) => flat(g, s) && loose.has(g) || flat(g, s) && systems.some((y) => g.y < y.top || g.y > y.bottom));
  for (const h of heads) {
    if (!loose.has(h)) continue;
    const mine = ledgers.filter((l) => l.x < mid(h) && l.x1 > mid(h));
    const chains = systems.flatMap((sys, i) => {
      if (h.y >= sys.top && h.y <= sys.bottom) return [];
      const dir = h.y < sys.top ? 1 : -1, edge = dir > 0 ? sys.top : sys.bottom, used = [];
      if (Math.abs(edge - h.y) > 14 * s) return [];
      for (let y = h.y - dir * 0.3 * s; ;) {
        if ((edge - y) * dir < 1.45 * s) return used.length ? [{ i, used, first: Math.abs(used[0].y - h.y) }] : [];
        const step = mine.filter((l) => (l.y - y) * dir > 0.2 * s && (l.y - y) * dir < 1.45 * s).sort((a, b) => (a.y - b.y) * dir)[0];
        if (!step) return [];
        used.push(step); y = step.y;
      }
    });
    if (chains.length !== 1) continue;
    move(h, chains[0].i);
    for (const l of chains[0].used) move(l, chains[0].i);
  }
  const stems = of((g) => upright(g, s));
  for (const t of stems) {
    if (!loose.has(t) && !loose.size) continue;
    const at = heads.filter((h) => h.y > top(t) - 0.6 * s && h.y < bottom(t) + 0.6 * s && (Math.abs(t.x - h.x) < 0.35 * s || Math.abs(t.x - h.x - h.w) < 0.6 * s));
    move(t, most(at.map((h) => home.get(h))));
  }
  for (const g of loose) {
    if (g.type === 'beam') move(g, most(stems.filter((t) => onBeam(g, t.x, s) && beamY(g, t.x) > top(t) - 0.7 * s && beamY(g, t.x) < bottom(t) + 0.7 * s).map((t) => home.get(t))));
    else if (g.type === 'flag') move(g, home.get(stems.filter((t) => Math.abs(t.x - g.x) < 0.5 * s && g.y > top(t) - 1.5 * s && g.y < bottom(t) + 1.5 * s).sort((a, b) => Math.abs(top(a) - g.y) - Math.abs(top(b) - g.y))[0]));
    else if (g.type === 'dot' || g.type === 'accidental' || g.type === 'arpeggio') {
      const near = heads.filter((h) => Math.abs(h.y - g.y) < (g.type === 'arpeggio' ? 1.5 : 0.8) * s && (g.type === 'dot' ? g.x > h.x && g.x < h.x + 4 * s : h.x > g.x && h.x < g.x + 5 * s)).sort((a, b) => Math.abs(a.x - g.x) - Math.abs(b.x - g.x))[0];
      if (near) move(g, home.get(near));
    } else if (g.type === 'curve') {
      const near = (x, y) => heads.filter((h) => Math.abs(h.y - y) < 1.6 * s && Math.abs(mid(h) - x) < 2.2 * s).sort((a, b) => Math.hypot(mid(a) - x, a.y - y) - Math.hypot(mid(b) - x, b.y - y))[0];
      const at = near(g.x, g.y) || near(g.x1, g.y1);
      if (at) move(g, home.get(at));
    }
  }
  // 8va steht über ihrer Zeile, 8vb darunter; die gestrichelte Linie gehört zu ihrem Zeichen, auch wenn sie der Zeile davor näher ist
  const lines = of((g) => g.type === 'line');
  for (const g of loose) if (g.type === 'ottava') {
    const k = (ottavaLine(lines, g, s).side || g.value) > 0 ? systems.findIndex((y) => y.top > g.y) : systems.findLastIndex((y) => y.bottom < g.y);
    if (k >= 0 && far(systems[k], g.y) < 14 * s) move(g, k);
  }
  for (const g of loose) if (g.type === 'line' && g.dashed && Math.abs(g.y1 - g.y) < 0.2 * s) {
    move(g, home.get(of((o) => o.type === 'ottava' && Math.abs(g.y - o.y) < 2.5 * s && g.x > o.x - s && g.x - o.x < 5 * s).sort((a, b) => Math.abs(a.x - g.x) - Math.abs(b.x - g.x))[0]));
  }
  // Die Ziffer einer N-tole gehört zu dem Balken, über oder unter dem sie steht
  const beams = of((g) => g.type === 'beam');
  for (const g of loose) if (g.type === 'digit') {
    const away = (b) => Math.min(Math.abs(beamY(b, mid(g)) - g.y), Math.abs(beamY(b, mid(g)) - (g.y - s)));
    move(g, home.get(beams.filter((b) => onBeam(b, mid(g), s) && away(b) < 2 * s).sort((a, b) => away(a) - away(b))[0]));
  }
}

/**
 * Die gestrichelte Linie eines Oktavzeichens. Der Haken an ihrem Ende zeigt zu den Noten: nach unten (side 1) heißt eine Oktave
 * höher, nach oben (-1) eine tiefer. Ohne Haken, etwa vor einem Zeilenwechsel, ist side 0.
 */
function ottavaLine(lines, g, s) {
  const line = lines.filter((l) => l.dashed && Math.abs(l.y1 - l.y) < 0.2 * s && Math.abs(l.y - g.y) < 2.5 * s && l.x > g.x - s && l.x - g.x < 5 * s).sort((a, b) => b.x1 - a.x1)[0];
  const hook = line && lines.find((l) => Math.abs(l.x - line.x1) < 0.3 * s && Math.abs(l.x1 - l.x) < 0.1 * s && Math.abs(l.y1 - l.y) > 0.4 * s && Math.abs(l.y1 - l.y) < 2 * s && Math.min(Math.abs(l.y - line.y), Math.abs(l.y1 - line.y)) < 0.3 * s);
  return { line, side: hook ? Math.sign((hook.y + hook.y1) / 2 - line.y) : 0 };
}

/**
 * Oktavzeichen eines Systems: für welche Zeile sie gelten, von wo bis wo und um wie viele Oktaven. Viele Ausgaben drucken über und
 * unter den Noten dieselbe „8“; dann entscheidet der Haken der Linie, und ohne Haken gilt sie unter der letzten Zeile nach unten.
 * @returns {Array<{x0:number, x1:number, staff:number, value:number, g:object}>}
 */
export function ottavasOf(marks, staves, s) {
  const lines = marks.filter((g) => g.type === 'line');
  return marks.filter((g) => g.type === 'ottava').map((g) => {
    const { line, side } = ottavaLine(lines, g, s), down = side ? side < 0 : g.value < 0 || g.y > staves.at(-1).bottom;
    const staff = down ? staves.findLastIndex((st) => st.bottom < g.y) : staves.findIndex((st) => g.y < st.top);
    return { x0: g.x - 0.5 * s, x1: line ? line.x1 + 0.5 * s : g.x + 2 * s, staff: staff >= 0 ? staff : down ? 0 : staves.length - 1, value: down ? -Math.abs(g.value) : Math.abs(g.value), g };
  });
}

/** Mitte eines Rhythmusstrichs; die Lage im Druck ist sein unteres Ende. */
const slashY = (g, s) => g.y - 1.2 * s;

/**
 * Rhythmusstriche und Kreuze (Schlagzeug) eines Takts mit allem, was an ihnen hängt.
 * @param {Array} marks  Zeichen des Systems
 * @param {object} pm    Takt mit box und staves
 * @returns {{apart:Set, beats:Array<{x, y, staff, duration, dots, stem}>}} apart = Zeichen der Begleitung über oder unter
 *   der Zeile; beats = Striche in der Zeile: Zeit ohne Töne, stem = ausgeschriebener Rhythmus
 */
export function slashLayer(marks, pm, s) {
  const x0 = pm.box.x0 - 0.3 * s, x1 = pm.box.x1 - 0.3 * s, apart = new Set(), beats = [];
  const slashes = marks.filter((g) => (g.type === 'slash' || g.type === 'cross') && mid(g) > x0 && mid(g) < x1);
  if (!slashes.length) return { apart, beats };
  const heads = marks.filter((g) => g.type === 'head'), stems = marks.filter((g) => upright(g, s)), beams = marks.filter((g) => g.type === 'beam');
  const headed = new Set(stems.filter((t) => heads.some((h) => h.y > top(t) - 0.5 * s && h.y < bottom(t) + 0.5 * s && (Math.abs(t.x - h.x) < 0.3 * s || Math.abs(t.x - h.x - h.w) < 0.6 * s))));
  const items = slashes.map((g) => {
    if (g.type === 'cross') return { g, x: mid(g), y: g.y, staff: -1, stem: stems.find((t) => !headed.has(t) && g.y > top(t) - 0.6 * s && g.y < bottom(t) + 0.6 * s && t.x > g.x - 0.3 * s && t.x < g.x + g.w + 0.3 * s) };
    const y = slashY(g, s), staff = pm.staves.findIndex((st) => y > st.top - 0.4 * s && y < st.bottom + 0.4 * s);
    const stem = stems.find((t) => !headed.has(t) && ((Math.abs(t.x - g.x - g.w) < 0.4 * s && Math.abs(bottom(t) - (g.y - 2.2 * s)) < 0.8 * s) || (Math.abs(t.x - g.x) < 0.4 * s && Math.abs(top(t) - g.y) < 0.8 * s)));
    return { g, x: mid(g), y, staff, stem };
  });
  const own = beams.filter((b) => {
    const at = (t) => onBeam(b, t.x, s) && beamY(b, t.x) > top(t) - 0.5 * s && beamY(b, t.x) < bottom(t) + 0.5 * s;
    return items.some((i) => i.stem && at(i.stem)) && !stems.some((t) => headed.has(t) && at(t));
  });
  for (const i of items) {
    const flag = i.stem && marks.find((g) => g.type === 'flag' && Math.abs(g.x - i.stem.x) < 0.5 * s && g.y > top(i.stem) - 1.5 * s && g.y < bottom(i.stem) + 1.5 * s);
    const mine = i.stem ? own.filter((b) => onBeam(b, i.stem.x, s)) : [];
    const dots = marks.filter((g) => g.type === 'dot' && g.x > i.g.x + i.g.w - 0.4 * s && g.x < i.g.x + i.g.w + 1.4 * s && (Math.abs(g.y - i.y) < 1.1 * s || Math.abs(g.y - i.g.y) < 0.6 * s) && !heads.some((h) => g.x > h.x && g.x < h.x + 2.5 * s && Math.abs(h.y - g.y) < 0.6 * s));
    for (const g of [i.g, i.stem, flag, ...mine, ...dots]) if (g) i.staff < 0 && apart.add(g);
    if (i.staff >= 0) beats.push({ x: i.x, y: i.y, staff: i.staff, stem: !!i.stem, dots: Math.min(2, dots.length), duration: ['quarter', 'eighth', '16th', '32nd', '64th'][mine.length || flag?.value || 0], marks: [i.g, i.stem, flag, ...mine, ...dots].filter(Boolean) });
  }
  const out = items.filter((i) => i.staff < 0);
  if (out.length) {
    const level = (g) => out.some((i) => Math.abs(g.y - i.y) < 1.6 * s), outside = (g) => pm.staves.every((st) => g.y < st.top - 0.3 * s || g.y > st.bottom + 0.3 * s);
    const lids = own.filter((b) => apart.has(b));
    for (const g of marks) {
      if (g.type === 'rest' && level(g) && outside(g) && mid(g) > x0 && mid(g) < x1) {
        apart.add(g);
        for (const d of marks) if (d.type === 'dot' && d.x > g.x + g.w - 0.2 * s && d.x < g.x + g.w + 1.5 * s && Math.abs(d.y - g.y) < 1.2 * s) apart.add(d);
      } else if (g.type === 'digit' && lids.some((b) => onBeam(b, mid(g), s) && Math.abs(beamY(b, mid(g)) - g.y) < 3 * s)) apart.add(g);
      else if (g.type === 'curve' && [[g.x, g.y], [g.x1, g.y1]].some(([x, y]) => out.some((i) => Math.abs(i.x - x) < 1.6 * s && Math.abs(i.y - y) < 1.8 * s)) && ![[g.x, g.y], [g.x1, g.y1]].some(([x, y]) => heads.some((h) => Math.abs(mid(h) - x) < 1.4 * s && Math.abs(h.y - y) < 1.3 * s))) apart.add(g);
    }
  }
  return { apart, beats };
}

/**
 * Takte, in denen eine Zeile nur ein Wiederholungszeichen hat. Das Zeichen für zwei oder vier Takte steht auf
 * dem mittleren Taktstrich. Steht es über der Zeile, gilt es der Begleitung.
 * @returns {Map<number, Map<number, number>>} Takt → Zeile im System → so viele Takte zurück steht, was zu spielen ist
 */
export function barRepeats(placed, sorted) {
  const out = new Map(), at = new Map(placed.filter((p) => p.box).map((p) => [p.measureIndex, p]));
  for (const pm of at.values()) {
    const s = pm.staves[0].spacing;
    for (const g of sorted[pm.page - 1][pm.system]) {
      const staff = g.type === 'barrepeat' ? pm.staves.findIndex((st) => g.y > st.top + 0.5 * s && g.y < st.bottom + 0.6 * s) : -1, n = g.value;
      if (staff < 0) continue;
      const set = (mi) => { if (!out.has(mi)) out.set(mi, new Map()); out.get(mi).set(staff, n); };
      if (n === 1) { if (mid(g) > pm.box.x0 && mid(g) < pm.box.x1) set(pm.measureIndex); continue; }
      if (Math.abs(mid(g) - pm.box.x0) > 1.5 * s) continue;
      for (let k = -n / 2; k < n / 2; k++) if (at.has(pm.measureIndex + k)) set(pm.measureIndex + k);
    }
  }
  return out;
}
