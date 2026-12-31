/**
 * Leggio – Umrisse und Namen der Zeichen aus einer eingebetteten Schrift.
 *
 * pdf.js baut aus jeder Schrift einer PDF eine OpenType-Datei (font.data, mit fontExtraProperties). Hier wird sie gelesen:
 * Zuordnung Zeichen → Nummer (cmap), Namen (CFF) und Umrisse (CFF mit Type-2-Befehlen oder glyf). Umrisse haben die Form,
 * in der pdf.js auch gezeichnete Pfade liefert: 0 x y (Anfang), 1 x y (Linie), 2 … (kubischer Bogen), 3 … (quadratischer
 * Bogen), 4 (schließen), in Bruchteilen der Schriftgröße. Läuft ohne DOM.
 */

/** Zahl der Koordinaten je Pfadbefehl. */
export const PATH_ARGS = [2, 2, 6, 4, 0];

const DIGITS = 17, LETTERS = 66, CUSTOM = 391; // Nummern der Standardnamen in CFF: „zero“, „a“, erster eigener Name
const NONE = { chars: new Map(), nameOf: () => '', outline: () => null, known: false };

/**
 * @param {Uint8Array} data  OpenType- oder TrueType-Datei
 * @returns {{chars:Map<number,number>, nameOf:(gid:number)=>string, outline:(gid:number)=>number[]|null}}
 *   chars: Zeichencode → Nummer; outline: Pfad oder null (Zeichen fehlt oder ist leer)
 */
export function openFont(data) {
  if (!(data?.length > 12)) return NONE;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength), tables = {};
  for (let i = 0; i < v.getUint16(4) && 28 + 16 * i <= data.length; i++) { const o = 12 + 16 * i; tables[String.fromCharCode(data[o], data[o + 1], data[o + 2], data[o + 3])] = v.getUint32(o + 8); }
  const em = tables.head !== undefined ? v.getUint16(tables.head + 18) || 1000 : 1000;
  let chars = null, glyphs = null;
  const open = () => (glyphs ||= tables['CFF '] !== undefined ? openCFF(v, data, tables['CFF ']) : tables.glyf !== undefined ? openGlyf(v, tables) : NONE);
  return {
    get chars() { return (chars ||= tables.cmap === undefined ? new Map() : readCmap(v, tables.cmap)); },
    nameOf: (gid) => open().nameOf(gid),
    outline(gid) {
      const path = open().outline(gid);
      if (!path?.length) return null;
      for (let i = 0; i < path.length;) { const n = PATH_ARGS[path[i++]]; for (let k = 0; k < n; k++) path[i++] /= em; }
      return path;
    },
  };
}

function readCmap(v, at) {
  const out = new Map(), u16 = (o) => v.getUint16(o), u32 = (o) => v.getUint32(o);
  for (let i = 0; i < u16(at + 2); i++) {
    const t = at + u32(at + 8 + 8 * i), format = u16(t);
    const put = (c, g) => { if (g && !out.has(c)) out.set(c, g); };
    if (format === 0) for (let c = 0; c < 256; c++) put(c, v.getUint8(t + 6 + c));
    else if (format === 6) for (let k = 0; k < u16(t + 8); k++) put(u16(t + 6) + k, u16(t + 10 + 2 * k));
    else if (format === 12) for (let k = 0; k < u32(t + 12); k++) { const g = t + 16 + 12 * k, from = u32(g), to = Math.min(u32(g + 4), from + 0xffff); for (let c = from; c <= to; c++) put(c, u32(g + 8) + c - from); } else if (format === 4) {
      const n = u16(t + 6), end = t + 14, start = end + n + 2, delta = start + n, range = delta + n;
      for (let k = 0; k < n; k += 2) for (let c = u16(start + k); c <= u16(end + k) && c < 0xffff; c++) {
        const r = u16(range + k), o = range + k + r + 2 * (c - u16(start + k)), g = r ? (o + 1 < v.byteLength ? u16(o) : 0) : c;
        if (g || !r) put(c, (g + u16(delta + k)) & 0xffff);
      }
    }
  }
  return out;
}

/** Schrift mit CFF: Namen und Umrisse. */
function openCFF(v, data, cff) {
  const u8 = (o) => data[o], u16 = (o) => v.getUint16(o);
  const index = (o) => { // INDEX: Anzahl, Breite der Abstände, Abstände, Daten
    const n = u16(o);
    if (!n) return { at: () => null, n, end: o + 2 };
    const size = u8(o + 2), off = (i) => { let r = 0; for (let k = 0; k < size; k++) r = r * 256 + u8(o + 3 + i * size + k); return r; }, base = o + 2 + (n + 1) * size;
    return { n, at: (i) => (i >= 0 && i < n ? [base + off(i), base + off(i + 1)] : null), end: base + off(n) };
  };
  const dict = ([from, to]) => {
    const d = {};
    for (let o = from, args = []; o < to;) {
      const b = u8(o++);
      if (b <= 21) { d[b === 12 ? 1200 + u8(o++) : b] = args; args = []; } else if (b === 28) { args.push(v.getInt16(o)); o += 2; } else if (b === 29) { args.push(v.getInt32(o)); o += 4; } else if (b === 30) { while ((u8(o) & 15) !== 15 && u8(o) >> 4 !== 15) o++; o++; args.push(NaN); } else if (b <= 246) args.push(b - 139); else if (b <= 250) args.push((b - 247) * 256 + u8(o++) + 108); else args.push(-(b - 251) * 256 - u8(o++) - 108);
    }
    return d;
  };
  const tops = index(index(cff + u8(cff + 2)).end), strings = index(tops.end), globals = index(strings.end);
  const top = dict(tops.at(0));
  if (!top[17]) return NONE;
  const chars = index(cff + top[17][0]);
  const localsOf = (d) => { // eigene Unterprogramme stehen im privaten Teil
    if (!(d[18]?.[0] > 0)) return null;
    const at = cff + d[18][1], own = dict([at, at + d[18][0]]);
    return own[19] ? index(at + own[19][0]) : null;
  };
  let locals = null, partOf = null;
  const localsFor = (gid) => {
    if (!locals) {
      const parts = top[1236] ? index(cff + top[1236][0]) : null; // Schrift aus mehreren Teilen (CID)
      locals = parts ? Array.from({ length: parts.n }, (_, i) => localsOf(dict(parts.at(i)))) : [localsOf(top)];
      partOf = parts && top[1237] ? readParts(v, cff + top[1237][0], chars.n) : null;
    }
    return locals[partOf ? partOf[gid] : 0] || null;
  };
  let names = null;
  return {
    nameOf: (gid) => (names ||= cffNames(v, cff, top, strings, chars.n))[gid] || '',
    outline: (gid) => { const r = chars.at(gid); return r ? runCharstring(v, r, globals, localsFor(gid)) : null; },
  };
}

function readParts(v, o, count) {
  const out = new Uint8Array(count);
  if (v.getUint8(o) === 0) { for (let g = 0; g < count; g++) out[g] = v.getUint8(o + 1 + g); return out; }
  for (let k = 0; k < v.getUint16(o + 1); k++) { const r = o + 3 + 3 * k; out.fill(v.getUint8(r + 2), v.getUint16(r), v.getUint16(r + 3)); }
  return out;
}

function cffNames(v, cff, top, strings, count) {
  if (!(top[15]?.[0] > 2) || top[1230]) return []; // Standardliste oder Schrift ohne Namen
  const sids = [0], u16 = (o) => v.getUint16(o);
  let o = cff + top[15][0];
  const format = v.getUint8(o++);
  while (sids.length < count) {
    const first = u16(o); o += 2;
    let more = 0;
    if (format) { more = format === 1 ? v.getUint8(o) : u16(o); o += format; }
    for (let k = 0; k <= more; k++) sids.push(first + k);
  }
  const text = ([a, b]) => { let s = ''; for (let k = a; k < b; k++) s += String.fromCharCode(v.getUint8(k)); return s; };
  const nameOf = (sid) => {
    if (sid >= DIGITS && sid < DIGITS + 10) return String(sid - DIGITS);
    if (sid >= LETTERS && sid < LETTERS + 26) return String.fromCharCode(97 + sid - LETTERS);
    return sid >= CUSTOM && sid - CUSTOM < strings.n ? text(strings.at(sid - CUSTOM)) : '';
  };
  const names = sids.map(nameOf);
  if (count <= 1 || sids[1]) return names;
  // pdf.js schreibt die Liste um eine Stelle verschoben; der letzte Name fehlt darin und ist der einzige ungenutzte
  return [...names.slice(1), Array.from({ length: strings.n }, (_, i) => (sids.includes(i + CUSTOM) ? '' : text(strings.at(i)))).find((n) => /^[a-z]+\.\S+$/.test(n)) || ''];
}

/** Umrissbefehle einer CFF-Schrift (Type 2) ausführen. */
function runCharstring(v, range, globals, locals) {
  const path = [], st = [];
  let x = 0, y = 0, hints = 0, open = false, done = false;
  const bias = (ix) => (ix.n < 1240 ? 107 : ix.n < 33900 ? 1131 : 32768);
  const go = (dx, dy) => { if (open) path.push(4); open = true; x += dx; y += dy; path.push(0, x, y); };
  const line = (dx, dy) => { x += dx; y += dy; path.push(1, x, y); };
  const curve = (a, b, c, d, e, f) => { const x1 = x + a, y1 = y + b, x2 = x1 + c, y2 = y1 + d; x = x2 + e; y = y2 + f; path.push(2, x1, y1, x2, y2, x, y); };
  const run = ([from, to], depth) => {
    for (let o = from; o < to && !done;) {
      const b = v.getUint8(o++);
      if (b >= 32 || b === 28) {
        if (b === 28) { st.push(v.getInt16(o)); o += 2; } else if (b <= 246) st.push(b - 139); else if (b <= 250) st.push((b - 247) * 256 + v.getUint8(o++) + 108); else if (b <= 254) st.push(-(b - 251) * 256 - v.getUint8(o++) - 108); else { st.push(v.getInt32(o) / 65536); o += 4; }
        continue;
      }
      if (b === 10 || b === 29) {
        const ix = b === 10 ? locals : globals, r = ix?.at(st.pop() + bias(ix));
        if (r && depth < 12) run(r, depth + 1);
        continue;
      }
      if (b === 11) return;
      const n = st.length;
      switch (b) {
        case 1: case 3: case 18: case 23: hints += n >> 1; break;
        case 19: case 20: hints += n >> 1; o += (hints + 7) >> 3; break;
        case 21: go(st[n - 2], st[n - 1]); break;
        case 22: go(st[n - 1], 0); break;
        case 4: go(0, st[n - 1]); break;
        case 5: for (let i = 0; i + 1 < n; i += 2) line(st[i], st[i + 1]); break;
        case 6: case 7: for (let i = 0; i < n; i++) if ((b === 6) === (i % 2 === 0)) line(st[i], 0); else line(0, st[i]); break;
        case 8: for (let i = 0; i + 5 < n; i += 6) curve(...st.slice(i, i + 6)); break;
        case 24: { let i = 0; for (; i + 7 < n; i += 6) curve(...st.slice(i, i + 6)); line(st[i], st[i + 1]); break; }
        case 25: { let i = 0; for (; i + 7 < n; i += 2) line(st[i], st[i + 1]); curve(...st.slice(i, i + 6)); break; }
        case 26: { let i = n % 4, d = i ? st[0] : 0; for (; i + 3 < n; i += 4) { curve(d, st[i], st[i + 1], st[i + 2], 0, st[i + 3]); d = 0; } break; }
        case 27: { let i = n % 4, d = i ? st[0] : 0; for (; i + 3 < n; i += 4) { curve(st[i], d, st[i + 1], st[i + 2], st[i + 3], 0); d = 0; } break; }
        case 30: case 31: {
          let flat = b === 31;
          for (let i = 0; i + 3 < n; i += 4) {
            const last = n - i === 5 ? st[i + 4] : 0;
            if (flat) curve(st[i], 0, st[i + 1], st[i + 2], last, st[i + 3]); else curve(0, st[i], st[i + 1], st[i + 2], st[i + 3], last);
            flat = !flat;
          }
          break;
        }
        case 12: {
          const e = v.getUint8(o++);
          if (e === 34) { curve(st[0], 0, st[1], st[2], st[3], 0); curve(st[4], 0, st[5], -st[2], st[6], 0); } else if (e === 35) { curve(...st.slice(0, 6)); curve(...st.slice(6, 12)); } else if (e === 36) { curve(st[0], st[1], st[2], st[3], st[4], 0); curve(st[5], 0, st[6], st[7], st[8], -(st[1] + st[3] + st[7])); } else if (e === 37) {
            const dx = st[0] + st[2] + st[4] + st[6] + st[8], dy = st[1] + st[3] + st[5] + st[7] + st[9], wide = Math.abs(dx) > Math.abs(dy);
            curve(...st.slice(0, 6)); curve(st[6], st[7], st[8], st[9], wide ? st[10] : -dx, wide ? -dy : st[10]);
          }
          break;
        }
        case 14: done = true; break;
        default: break;
      }
      st.length = 0;
    }
  };
  run(range, 0);
  if (open) path.push(4);
  return path.some(Number.isNaN) ? null : path;
}

/** Schrift mit TrueType-Umrissen. */
function openGlyf(v, tables) {
  const long = tables.head !== undefined && v.getInt16(tables.head + 50) === 1, glyf = tables.glyf, loca = tables.loca;
  const count = tables.maxp !== undefined ? v.getUint16(tables.maxp + 4) : 0;
  const at = (g) => (long ? v.getUint32(loca + 4 * g) : 2 * v.getUint16(loca + 2 * g));
  const outline = (gid, depth = 0) => {
    if (loca === undefined || gid < 0 || gid >= count) return null;
    const from = glyf + at(gid), n = at(gid + 1) > at(gid) ? v.getInt16(from) : 0, path = [];
    if (!n) return null;
    let o = from + 10;
    if (n < 0) { // aus anderen Zeichen zusammengesetzt
      for (let flags = 32; flags & 32 && depth < 6;) {
        flags = v.getUint16(o); const part = v.getUint16(o + 2); o += 4;
        let dx, dy;
        if (flags & 1) { dx = v.getInt16(o); dy = v.getInt16(o + 2); o += 4; } else { dx = v.getInt8(o); dy = v.getInt8(o + 1); o += 2; }
        if (!(flags & 2)) dx = dy = 0;
        const f = () => { const r = v.getInt16(o) / 16384; o += 2; return r; }, m = [1, 0, 0, 1];
        if (flags & 8) m[0] = m[3] = f(); else if (flags & 64) { m[0] = f(); m[3] = f(); } else if (flags & 128) for (let k = 0; k < 4; k++) m[k] = f();
        const p = outline(part, depth + 1) || [];
        for (let i = 0; i < p.length;) { const args = PATH_ARGS[p[i++]]; for (let k = 0; k < args; k += 2, i += 2) { const px = p[i], py = p[i + 1]; p[i] = m[0] * px + m[2] * py + dx; p[i + 1] = m[1] * px + m[3] * py + dy; } }
        for (const q of p) path.push(q);
      }
      return path;
    }
    const ends = Array.from({ length: n }, () => { const e = v.getUint16(o); o += 2; return e; }), total = ends[n - 1] + 1;
    o += 2 + v.getUint16(o);
    const flags = [];
    while (flags.length < total) { const f = v.getUint8(o++); flags.push(f); if (f & 8) for (let r = v.getUint8(o++); r > 0; r--) flags.push(f); }
    const axis = (short, same) => { let p = 0; return flags.slice(0, total).map((f) => { if (f & short) p += f & same ? v.getUint8(o++) : -v.getUint8(o++); else if (!(f & same)) { p += v.getInt16(o); o += 2; } return p; }); };
    const xs = axis(2, 16), ys = axis(4, 32);
    let first = 0;
    for (const end of ends) {
      const p = [];
      for (let i = first; i <= end; i++) { // zwischen zwei Stützpunkten liegt in der Mitte ein Punkt der Kurve
        const prev = i > first ? i - 1 : end;
        if (!(flags[i] & 1) && !(flags[prev] & 1)) p.push([(xs[i] + xs[prev]) / 2, (ys[i] + ys[prev]) / 2, 1]);
        p.push([xs[i], ys[i], flags[i] & 1]);
      }
      first = end + 1;
      const s = p.findIndex((q) => q[2]);
      if (s < 0 || p.length < 2) continue;
      const ring = [...p.slice(s), ...p.slice(0, s + 1)];
      path.push(0, ring[0][0], ring[0][1]);
      for (let i = 1; i < ring.length; i++) if (ring[i][2]) path.push(1, ring[i][0], ring[i][1]); else { path.push(3, ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]); i++; }
      path.push(4);
    }
    return path;
  };
  return { nameOf: () => '', outline };
}
