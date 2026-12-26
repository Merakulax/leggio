/**
 * Leggio – Notenzeichen aus PDFs von LilyPond (etwa alle Noten der Mutopia).
 *
 * Die Notenschrift Emmentaler (früher Feta) hat in jeder PDF eine andere Belegung, der Zeichencode sagt also nichts.
 * Verlässlich sind nur die Namen der Zeichen („noteheads.s2“), und die stehen in der eingebetteten Schrift selbst.
 * Auch gezeichnet wird anders: Hälse und Hilfslinien sind schmale Rechtecke, jedes doppelt (Füllung und Rand), und
 * Ziffern der N-tolen und „8va“ stehen in einer gewöhnlichen kursiven Textschrift. Läuft ohne DOM.
 */

const FONT = /^(emmentaler|feta|parmesan)/i;
export const isLilyFont = (name) => FONT.test(name);

const DIGITS = 17, LETTERS = 66, CUSTOM = 391; // Nummern der Standardnamen in CFF: „zero“, „a“, erster eigener Name

/** Namen der Zeichen aus einer eingebetteten Schrift (OpenType mit CFF, wie pdf.js sie erzeugt): Zeichen → Name. */
export function glyphNames(data) {
  const out = new Map();
  if (!data?.length) return out;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength), u8 = (o) => v.getUint8(o), u16 = (o) => v.getUint16(o), tables = {};
  for (let i = 0; i < u16(4); i++) { const o = 12 + 16 * i; tables[String.fromCharCode(u8(o), u8(o + 1), u8(o + 2), u8(o + 3))] = v.getUint32(o + 8); }
  const cff = tables['CFF '], cmap = tables.cmap;
  if (cff === undefined || cmap === undefined) return out;

  const index = (o) => { // INDEX: Anzahl, Breite der Abstände, Abstände, Daten
    const n = u16(o);
    if (!n) return { at: () => null, n, end: o + 2 };
    const size = u8(o + 2), off = (i) => { let r = 0; for (let k = 0; k < size; k++) r = r * 256 + u8(o + 3 + i * size + k); return r; }, base = o + 2 + (n + 1) * size;
    return { n, at: (i) => [base + off(i), base + off(i + 1)], end: base + off(n) };
  };
  const tops = index(index(cff + u8(cff + 2)).end), strings = index(tops.end);
  // Aus dem Kopf der Schrift zählen nur die Lage der Namensliste (15) und der Umrisse (17)
  const top = {}, [from, to] = tops.at(0);
  for (let o = from, args = []; o < to;) {
    const b = u8(o++);
    if (b <= 21) { top[b === 12 ? 1200 + u8(o++) : b] = args; args = []; } else if (b === 28) { args.push(v.getInt16(o)); o += 2; } else if (b === 29) { args.push(v.getInt32(o)); o += 4; } else if (b === 30) { while ((u8(o) & 15) !== 15 && u8(o) >> 4 !== 15) o++; o++; args.push(NaN); } else if (b <= 246) args.push(b - 139); else if (b <= 250) args.push((b - 247) * 256 + u8(o++) + 108); else args.push(-(b - 251) * 256 - u8(o++) - 108);
  }
  if (!(top[15]?.[0] > 2) || !top[17] || top[1230]) return out; // Standardliste oder Schrift ohne Namen
  const count = u16(cff + top[17][0]), sids = [0];
  let o = cff + top[15][0];
  const format = u8(o++);
  while (sids.length < count) {
    const first = u16(o); o += 2;
    let more = 0;
    if (format) { more = format === 1 ? u8(o) : u16(o); o += format; }
    for (let k = 0; k <= more; k++) sids.push(first + k);
  }
  const text = ([a, b]) => { let s = ''; for (let k = a; k < b; k++) s += String.fromCharCode(u8(k)); return s; };
  const nameOf = (sid) => {
    if (sid >= DIGITS && sid < DIGITS + 10) return String(sid - DIGITS);
    if (sid >= LETTERS && sid < LETTERS + 26) return String.fromCharCode(97 + sid - LETTERS);
    return sid >= CUSTOM && sid - CUSTOM < strings.n ? text(strings.at(sid - CUSTOM)) : '';
  };
  let names = sids.map(nameOf);
  if (count > 1 && !sids[1]) {
    // pdf.js schreibt die Liste um eine Stelle verschoben; der letzte Name fehlt darin und ist der einzige ungenutzte
    names = [...names.slice(1), Array.from({ length: strings.n }, (_, i) => (sids.includes(i + CUSTOM) ? '' : text(strings.at(i)))).find((n) => /^[a-z]+\.\S+$/.test(n)) || ''];
  }

  for (let i = 0; i < u16(cmap + 2); i++) {
    const t = cmap + v.getUint32(cmap + 8 + 8 * i);
    if (u16(t) !== 4) continue;
    const n = u16(t + 6), end = t + 14, start = end + n + 2, delta = start + n, range = delta + n;
    for (let k = 0; k < n; k += 2) for (let c = u16(start + k); c <= u16(end + k) && c < 0xffff; c++) {
      const r = u16(range + k), g = r ? u16(range + k + r + 2 * (c - u16(start + k))) : c;
      const name = g || !r ? names[(g + u16(delta + k)) & 0xffff] : '';
      if (name) out.set(String.fromCharCode(c), name);
    }
  }
  return out;
}

const RESTS = ['rest:whole', 'rest:half', 'rest:quarter', 'rest:eighth', 'rest:16th', 'rest:32nd', 'rest:64th'];
const NAMES = new Map(Object.entries({
  'noteheads.s0': 'whole', 'noteheads.s1': 'half', 'noteheads.s2': 'head',
  'accidentals.flat': 'flat', 'accidentals.natural': 'natural', 'accidentals.sharp': 'sharp', 'accidentals.doublesharp': 'dsharp', 'accidentals.flatflat': 'dflat',
  'accidentals.M2': 'flat', 'accidentals.M4': 'dflat', 'accidentals.-2': 'flat', 'accidentals.0': 'natural', 'accidentals.2': 'sharp', 'accidentals.4': 'dsharp', 'accidentals.-4': 'dflat',
  'timesig.C44': 'time:common', 'timesig.C22': 'time:cut', 'dots.dot': 'dot',
  'scripts.ufermata': 'fermata:1', 'scripts.dfermata': 'fermata:-1', 'scripts.arpeggio': 'arpeggio:1', 'scripts.arpeggio.arrow.1': 'arpeggio:1', 'scripts.arpeggio.arrow.M1': 'arpeggio:-1', 'scripts.arpeggio.arrow.-1': 'arpeggio:-1',
  'scripts.sforzato': 'accent', 'scripts.umarcato': 'strong-accent', 'scripts.dmarcato': 'strong-accent', 'scripts.staccato': 'staccato',
  'scripts.segno': 'segno', 'scripts.coda': 'coda', 'scripts.varcoda': 'coda',
}));

/** Bedeutung eines Zeichennamens in den Kennungen von pdfglyphs.js, null für alles andere. */
export function lilyKind(name) {
  if (NAMES.has(name)) return NAMES.get(name);
  const rest = /^rests\.(\d)(o|classical|z)?$/.exec(name), flag = /^flags\.[ud]([3-7])$/.exec(name), clef = /^clefs\.([GFC])(_change)?$/.exec(name);
  if (rest) return RESTS[rest[1]] || null;
  if (flag) return `flag:${flag[1] - 2}`;
  if (clef) return clef[1];
  if (/^\d$/.test(name)) return `time:${name}`;
  const finger = ['one', 'two', 'three', 'four', 'five'].indexOf(/^fattened\.(\w+)/.exec(name)?.[1]) + 1; // seit LilyPond 2.25
  if (finger) return `finger:${finger}`;
  return /^[pmfrsz]$/.test(name) ? `dynamic:${name}` : null;
}

/** Zeichen ohne eigene Bedeutung für Leggio: Beiwerk, oder unbekannt, wenn es eine Note, Pause oder ein Vorzeichen sein kann. */
export const lilyRest = (name) => (!name.trim() ? null : /^(noteheads|accidentals|rests|flags|clefs)\./.test(name) && !/^accidentals\.(left|right)paren|^flags\.[ud]grace/.test(name) ? { type: 'unknown', font: 'Emmentaler', code: name } : { type: 'sign', name });

/** Ein Textbefehl kann mehrere Ziffern weit auseinander setzen: seine Wörter mit Abstand vom Anfang und Breite, in Tausendsteln der Schriftgröße. */
export function textRuns(items) {
  const runs = [];
  let at = 0, run = null;
  for (const it of items) {
    if (typeof it === 'number') { if (Math.abs(it) > 400) run = null; at -= it; continue; }
    if (!it) continue;
    if (!run) runs.push(run = { text: '', from: at, to: at });
    run.text += it.unicode || ''; at += it.width || 0; run.to = at;
  }
  return runs;
}

/** Kursiver Text, der bei LilyPond Notenzeichen ist: Ziffern der N-tolen und Oktavzeichen. */
export function lilyText(fontName, text) {
  const t = text.trim(), ottava = /^(8|15)\s*(va|vb|ma|mb)\.?$/.exec(t);
  if (ottava) return { type: 'ottava', value: (ottava[1] === '8' ? 1 : 2) * (ottava[2][1] === 'b' ? -1 : 1), text: true };
  return /ita|obli/i.test(fontName) && /^\d{1,2}$/.test(t) ? { type: 'digit', value: Number(t), text: true } : null;
}

const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** Zeichen einer LilyPond-Seite in die Form bringen, die alle anderen Programme liefern. */
export function lilyMarks(marks) {
  const sizes = marks.filter((g) => g.type === 'head').map((g) => g.size);
  if (!sizes.length) return marks;
  const size = median(sizes), s = size / 4; // die Schrifthöhe ist immer vier Zwischenräume
  const seen = new Map(), out = [];
  for (const g of marks) {
    let m = g;
    if (g.type === 'time' && g.value !== undefined) {
      if (g.size < 0.85 * size) { out.push({ ...g, type: 'finger' }); continue; } // Fingersatz
      m = { ...g, y: g.y - s }; // Ziffern stehen auf der Linie, gemeint ist ihre Mitte
    } else if (g.type === 'arpeggio') m = { ...g, y1: g.y - g.size / 4 };
    else if (g.type === 'beam') {
      const w = g.x1 - g.x;
      if (w < 0.3 * s && g.h > 2 * w) { const x = (g.x + g.x1) / 2; m = { type: 'line', x, x1: x, y: g.y - g.h / 2, y1: g.y + g.h / 2, dashed: false, stroke: w + (g.stroke || 0) }; } else if (g.h < 0.28 * s && w > 2 * g.h) m = { type: 'line', x: g.x, y: g.y, x1: g.x1, y1: g.y1, dashed: false, stroke: g.h + (g.stroke || 0) };
    }
    // Zwei Stimmen auf demselben Ton setzen Vorzeichen und Fähnchen doppelt an dieselbe Stelle
    if ((g.type === 'accidental' || g.type === 'flag') && out.some((o) => o.type === g.type && o.value === g.value && o.alter === g.alter && Math.abs(o.x - g.x) < 0.06 * s && Math.abs(o.y - g.y) < 0.06 * s)) continue;
    // Ein kleines Vorzeichen über einem Triller gehört zur Verzierung, nicht zu einer Note
    if (g.type === 'accidental' && g.size < 0.9 * size && marks.some((o) => o.type === 'sign' && /^scripts\./.test(o.name) && Math.abs(o.x + o.w / 2 - g.x - g.w / 2) < 0.8 * s && Math.abs(o.y - g.y) < 3 * s)) m = { ...g, type: 'sign', name: 'ornament-accidental' };
    if (m.type === 'line' || m.type === 'beam') {
      const column = Math.round(m.x / s), near = [-1, 0, 1].flatMap((d) => seen.get(column + d) || []);
      const twin = near.find((o) => ['x', 'y', 'x1', 'y1'].every((k) => Math.abs(o[k] - m[k]) < 0.06 * s));
      if (twin) { twin.stroke = Math.max(twin.stroke || 0, m.stroke || 0); continue; }
      m = { ...m };
      if (seen.has(column)) seen.get(column).push(m); else seen.set(column, [m]);
    }
    out.push(m);
  }
  return octaves(joined(wholeBeams(out, s), s), s);
}

/** Ältere Fassungen zeichnen einen Balken in Stücken von Hals zu Hals; hier wird er wieder einer. */
function wholeBeams(marks, s) {
  const beams = marks.filter((g) => g.type === 'beam').sort((a, b) => a.x - b.x), out = [];
  const slope = (b) => (b.y1 - b.y) / (b.x1 - b.x || 1);
  for (const b of beams) {
    const a = out.find((o) => Math.abs(o.x1 - b.x) < 0.2 * s && b.x1 > o.x1 && Math.abs(o.y1 - b.y) < 0.15 * s && Math.abs(slope(o) - slope(b)) < 0.05 && Math.abs(o.h - b.h) < 0.05 * s);
    if (a) Object.assign(a, { x1: b.x1, y1: b.y1 }); else out.push({ ...b });
  }
  return [...marks.filter((g) => g.type !== 'beam'), ...out];
}

/** Taktstriche bestehen aus einem Stück je Notenzeile und einem dazwischen; hier wird daraus ein Strich. */
function joined(marks, s) {
  const up = marks.filter((g) => g.type === 'line' && !g.dashed && Math.abs(g.x1 - g.x) < 0.02 * s).map((g) => ({ g, x: g.x, a: Math.min(g.y, g.y1), b: Math.max(g.y, g.y1) })).sort((p, q) => p.x - q.x || p.a - q.a);
  const gone = new Set(), used = new Set(), out = [];
  up.forEach((first, i) => {
    if (used.has(first)) return;
    const chain = [first];
    for (let k = 0; k < chain.length; k++) for (let j = i + 1; j < up.length && up[j].x - first.x < 0.05 * s; j++) {
      if (!used.has(up[j]) && !chain.includes(up[j]) && (Math.abs(up[j].a - chain[k].b) < 0.1 * s || Math.abs(up[j].b - chain[k].a) < 0.1 * s)) chain.push(up[j]);
    }
    if (chain.length < 3) return; // zwei Hälse können sich berühren, drei Stücke hat nur ein Taktstrich
    for (const c of chain) { used.add(c); gone.add(c.g); }
    out.push({ type: 'line', x: first.x, x1: first.x, y: Math.min(...chain.map((c) => c.a)), y1: Math.max(...chain.map((c) => c.b)), dashed: false, stroke: Math.max(...chain.map((c) => c.g.stroke || 0)) });
  });
  return [...marks.filter((g) => !gone.has(g)), ...out];
}

/** Eine kursive 8 ist an einer gestrichelten Linie ein Oktavzeichen und an einem Schlüssel dessen Oktavierung. */
function octaves(marks, s) {
  const lines = marks.filter((g) => g.type === 'line' && g.dashed), out = [];
  const clefs = marks.filter((g) => g.type === 'clef'), shifted = new Map();
  for (const g of marks) {
    if (!g.text) { out.push(g); continue; }
    const eight = g.type === 'digit' && (g.value === 8 || g.value === 15);
    if (g.type === 'ottava' || eight) {
      const line = lines.filter((l) => Math.abs(l.y1 - l.y) < 0.2 * s && Math.abs(l.y - g.y) < 2.5 * s && l.x > g.x - s && l.x < g.x + 5 * s && l.x1 > l.x + 0.5 * s).sort((a, b) => b.x1 - a.x1)[0];
      // Der Haken am Ende zeigt zu den Noten: nach unten heißt eine Oktave höher
      const hook = line && marks.find((l) => l.type === 'line' && Math.abs(l.x - line.x1) < 0.3 * s && Math.abs(l.x1 - l.x) < 0.1 * s && Math.abs(l.y1 - l.y) > 0.4 * s && Math.abs(l.y1 - l.y) < 1.6 * s && Math.min(Math.abs(l.y - line.y), Math.abs(l.y1 - line.y)) < 0.3 * s);
      const n = Math.abs(g.type === 'ottava' ? g.value : g.value === 8 ? 1 : 2);
      if (g.type === 'ottava' || line) { out.push({ ...g, type: 'ottava', value: hook ? ((hook.y + hook.y1) / 2 > line.y ? n : -n) : g.type === 'ottava' ? g.value : n }); continue; }
      const mid = g.x + g.w / 2, clef = clefs.find((c) => mid > c.x - 0.3 * s && mid < c.x + c.w + 0.3 * s && Math.abs(c.y - g.y) < 6 * s);
      if (clef) { shifted.set(clef, g.y > clef.y ? -n : n); continue; }
    }
    out.push(g);
  }
  return shifted.size ? out.map((g) => (shifted.has(g) ? { ...g, octaveChange: shifted.get(g) } : g)) : out;
}
