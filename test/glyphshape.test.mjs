// Notenzeichen an der Form: eigene kleine Umrisse, daraus gebaute Schriften und Seiten, dazu Emmentaler (OFL) aus test/fixtures/lilypond.pdf.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFont } from '../src/omr/fontoutline.js';
import { boundsOf, flatten, GRID, likeness, prepared, rasterize, recogniseShape, sizeFit } from '../src/omr/glyphshape.js';
import { glyphsFromOperators, glyphSource, musicName } from '../src/omr/pdfglyphs.js';
import { restOnStaff, splitPath, staffRows, subpaths } from '../src/omr/shapemarks.js';
import { loadRenderLibs, renderAvailable } from '../tools/bench/render.mjs';

const OPS = Object.fromEntries(['save', 'restore', 'transform', 'setLineWidth', 'constructPath', 'fill', 'eoFill', 'stroke', 'closeStroke', 'endPath', 'beginText', 'setFont', 'setTextMatrix', 'showText'].map((k, i) => [k, i + 1]));
const near = (a, b, tol = 0.02) => assert.ok(Math.abs(a - b) <= tol, `${a} statt ${b}`);

// ---- Eigene Umrisse in Zwischenräumen, y nach oben, Bezugspunkt im Ursprung ----
const poly = (...p) => p.flatMap((v, i) => (i % 2 ? [] : [i ? 1 : 0, v, p[i + 1]])).concat(4);
/** Schräge Ellipse als Vieleck; turn < 0 läuft andersherum (Loch). */
const oval = (cx, cy, a, b, tilt = 0, turn = 1) => poly(...Array.from({ length: 28 }, (_, k) => {
  const t = (turn * k * Math.PI) / 14, x = a * Math.cos(t), y = b * Math.sin(t);
  return [cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt)];
}).flat());
const box = (x, y, w, h) => poly(x, y, x + w, y, x + w, y + h, x, y + h);
const under = (c, x) => [x, c - 0.32 + 0.3 * x], above = (c, x) => [x, c + 0.02 + 0.3 * x]; // Kanten der schrägen Kreuzbalken
const FORMS = {
  head: oval(0.6, 0, 0.62, 0.45, 0.42),
  half: [...oval(0.6, 0, 0.62, 0.45, 0.42), ...oval(0.6, 0, 0.54, 0.2, 0.55, -1)],
  whole: [...oval(0.86, 0, 0.86, 0.52), ...oval(0.86, 0, 0.4, 0.33, 2.2, -1)],
  sharp: [...poly(0.23, -1.4, 0.34, -1.4, ...under(-0.5, 0.34), ...under(-0.5, 0.66), 0.66, -1.25, 0.77, -1.25, ...under(-0.5, 0.77), ...under(-0.5, 1), ...above(-0.5, 1), ...above(-0.5, 0.77),
    ...under(0.5, 0.77), ...under(0.5, 1), ...above(0.5, 1), ...above(0.5, 0.77), 0.77, 1.4, 0.66, 1.4, ...above(0.5, 0.66), ...above(0.5, 0.34), 0.34, 1.25, 0.23, 1.25, ...above(0.5, 0.23), ...above(0.5, 0),
    ...under(0.5, 0), ...under(0.5, 0.23), ...above(-0.5, 0.23), ...above(-0.5, 0), ...under(-0.5, 0), ...under(-0.5, 0.23)), ...poly(...above(-0.5, 0.34), ...under(0.5, 0.34), ...under(0.5, 0.66), ...above(-0.5, 0.66))],
  flat: [...poly(0, 1.75, 0, -0.7, 0.35, -0.42, 0.75, -0.02, 0.85, 0.3, 0.7, 0.52, 0.45, 0.5, 0.11, 0.3, 0.11, 1.75), ...poly(0.11, 0.15, 0.4, 0.36, 0.58, 0.25, 0.5, -0.05, 0.11, -0.42)],
  dot: oval(0.2, 0, 0.2, 0.2),
};
const scaled = (d, k, x = 0, y = 0) => flatten(d, [k, 0, 0, k, x, y]).flatMap((r) => poly(...r));

test('Raster: ein Loch bleibt leer, ob es entgegen läuft oder gerade-ungerade gefüllt wird', () => {
  const outer = box(0, 0, 12, 12), hole = box(4, 4, 4, 4), back = poly(4, 4, 4, 8, 8, 8, 8, 4), cell = (d, evenOdd) => { const r = flatten(d), g = rasterize(r, boundsOf(r), evenOdd); return [g[0], g[6 * GRID + 6]].map((v) => Math.round(v)); };
  assert.deepEqual(cell([...outer, ...back]), [1, 0]);
  assert.deepEqual(cell([...outer, ...hole], true), [1, 0]);
  assert.deepEqual(cell([...outer, ...hole]), [1, 1], 'gleicher Drehsinn ist kein Loch');
});

test('Bögen werden zu Vielecken, der Rahmen folgt der Kurve und nicht den Kontrollpunkten', () => {
  const r = flatten([0, 0, 0, 2, 0, 4, 4, 4, 4, 0, 3, 2, -4, 0, 0, 4]);
  near(boundsOf(r)[3], 3); near(boundsOf(r)[1], -2);
  assert.deepEqual(flatten([9, 1, 2]), [], 'unbekannter Befehl');
});

test('Ähnlichkeit: gleich ist 1, die Größe zählt außerhalb der üblichen Spanne', () => {
  const a = prepared(rasterize(flatten(FORMS.head), boundsOf(flatten(FORMS.head))));
  near(likeness(a, a), 1, 1e-6);
  assert.ok(sizeFit(1.05) === 1 && sizeFit(0.7) > 0.9 && sizeFit(0.7, true) < sizeFit(0.7) && sizeFit(2.5) === 0);
});

test('Selbst gezeichnete Zeichen werden erkannt, auch klein und in anderem Maßstab', () => {
  for (const kind of ['head', 'half', 'whole', 'sharp', 'flat', 'dot']) {
    const r = recogniseShape(FORMS[kind], [1, 0, 0, 1, 0, 0], { origin: [0, 0] });
    assert.equal(r?.kind, kind);
    if (kind !== 'dot') { const s = recogniseShape(FORMS[kind], [0.68, 0, 0, 0.68, 3, 5]); assert.equal(s?.kind, kind, `${kind} als Stichnote`); near(s.scale / r.scale, 0.68, 0.01); }
  }
  const r = recogniseShape(scaled(FORMS.head, 10, 70, 30), [0.1, 0, 0, 0.1, 0, 0]);
  near(r.box[0] + r.dx, 7, 0.1); near(r.box[1] + r.dy, 3, 0.05); near(r.w, 1.18, 0.1);
});

test('Kein Notenzeichen: Dreieck, Haarlinie, riesige Fläche, leerer Pfad', () => {
  for (const d of [poly(0, 0, 3, 0, 0, 3), box(0, 0, 8, 0.02), box(0, 0, 30, 30), []]) assert.equal(recogniseShape(d, [1, 0, 0, 1, 0, 0]), null);
});

test('Ganze und halbe Pause: der Bezugspunkt der Schrift oder die Notenlinie entscheidet', () => {
  const at = (y, origin) => recogniseShape(box(0, y, 1.13, 0.5), [1, 0, 0, 1, 0, 0], { origin }).kind;
  assert.deepEqual([at(-0.5, [0, 0]), at(0, [0, 0])], ['rest:whole', 'rest:half']);
  const rows = { s: 10, staves: [{ x0: 0, x1: 500, top: 100, s: 10 }] };
  assert.deepEqual([restOnStaff(rows, 50, 110, 115), restOnStaff(rows, 50, 115, 120), restOnStaff(rows, 50, 112.5, 117.5), restOnStaff(rows, 900, 110, 115)], ['rest:whole', 'rest:half', null, null]);
});

test('Notenzeilen: fünf gleiche Abstände, auch taktweise gezogen; vier Linien oder gestrichelte zählen nicht', () => {
  const line = (x, x1, y, dashed = false) => ({ type: 'line', x, x1, y, y1: y, dashed }), five = [0, 1, 2, 3, 4].map((k) => 100 + 10 * k);
  const r = staffRows(five.flatMap((y) => [line(20, 300, y), line(300, 900, y)]));
  assert.deepEqual([r.s, r.staves.length, r.staves[0].x0, r.staves[0].x1, r.staves[0].top], [10, 1, 20, 900, 100]);
  assert.equal(staffRows(five.slice(1).map((y) => line(20, 900, y))), null);
  assert.equal(staffRows(five.map((y) => line(20, 900, y, true))), null);
  assert.equal(staffRows([100, 110, 123, 130, 140].map((y) => line(20, 900, y))), null);
});

test('Ein Pfad mit mehreren Zeichen zerfällt, Löcher bleiben bei ihrem Umriss', () => {
  const d = [...scaled(FORMS.half, 1), ...scaled(FORMS.head, 1, 5), ...scaled(FORMS.half, 1, 10)];
  assert.equal(subpaths(d).length, 5);
  const parts = splitPath(d);
  assert.deepEqual(parts.map((p) => subpaths(p).length).sort(), [1, 2, 2]);
  assert.deepEqual(parts.map((p) => recogniseShape(p, [1, 0, 0, 1, 0, 0]).kind).sort(), ['half', 'half', 'head']);
});

test('Namen aus Schriften: SMuFL-Namen und uniXXXX gelten, gewöhnliche nicht', () => {
  assert.deepEqual(['noteheadBlack', 'uniE0A4', 'uniE0A4.salt', 'timeSig4'].map(musicName), [0xe0a4, 0xe0a4, 0xe0a4, 0xe084]);
  assert.deepEqual(['', undefined, 'b', 'uni0062', 'uniF0CF', 'constructor'].map(musicName), [0, 0, 0, 0, 0, 0]);
});

// ---- Eine Schrift nur aus Umrissen: TrueType mit glyf und cmap (Format 6) ----
const u16 = (...v) => v.flatMap((n) => [(n >> 8) & 255, n & 255]), u32 = (n) => u16(n >>> 16, n & 0xffff);
/** @param {Record<string, number[]>} chars  Zeichen → Umriss in Zwischenräumen (250 Einheiten) */
function ownFont(chars) {
  const list = Object.entries(chars).sort(([a], [b]) => a.charCodeAt(0) - b.charCodeAt(0)), first = list[0][0].charCodeAt(0), last = list.at(-1)[0].charCodeAt(0);
  const glyphs = [[]].concat(list.map(([, d]) => {
    const rings = flatten(d, [250, 0, 0, 250, 0, 0]).map((r) => r.map(Math.round)), points = rings.map((r) => r.length / 2), all = rings.flat();
    let n = 0, px = 0, py = 0;
    const xs = [], ys = [];
    for (let i = 0; i < all.length; i += 2) { xs.push(...u16(all[i] - px)); ys.push(...u16(all[i + 1] - py)); px = all[i]; py = all[i + 1]; }
    const g = [...u16(rings.length, ...boundsOf(rings)), ...points.flatMap((p) => u16((n += p) - 1)), 0, 0, ...Array(n).fill(1), ...xs, ...ys]; // 1 = auf der Kurve, Koordinaten mit 16 Bit
    return g.length % 2 ? [...g, 0] : g;
  }));
  let at = 0;
  const loca = [0, ...glyphs.map((g) => (at += g.length))].flatMap(u32);
  const head = [...Array(18).fill(0), ...u16(1000), ...Array(30).fill(0), ...u16(1), 0, 0];
  const map = u16(6, 10 + 2 * (last - first + 1), 0, first, last - first + 1, ...Array.from({ length: last - first + 1 }, (_, k) => list.findIndex(([c]) => c.charCodeAt(0) === first + k) + 1));
  const tables = { cmap: [...u16(0, 1, 3, 1), ...u32(12), ...map], glyf: glyphs.flat(), head, loca, maxp: [...u32(0x10000), ...u16(glyphs.length)] };
  const names = Object.keys(tables), dir = [...u32(0x10000), ...u16(names.length, 0, 0, 0)], body = [];
  for (const n of names) { while (body.length % 4) body.push(0); dir.push(...[...n].map((c) => c.charCodeAt(0)), ...u32(0), ...u32(12 + 16 * names.length + body.length), ...u32(tables[n].length)); body.push(...tables[n]); }
  return Uint8Array.from([...dir, ...body]);
}

test('TrueType-Schrift: Zeichen, Umriss in Schrifthöhen, fehlende Zeichen', () => {
  const f = openFont(ownFont({ q: FORMS.head, r: FORMS.half })), path = f.outline(f.chars.get(0x71));
  const b = boundsOf(flatten(path)), want = boundsOf(flatten(FORMS.head));
  b.forEach((v, i) => near(v, want[i] / 4, 0.002));
  assert.equal(subpaths(f.outline(f.chars.get(0x72))).length, 2);
  assert.equal(f.chars.get(0x73), undefined);
  assert.equal(f.outline(0), null, 'leeres Zeichen');
  assert.equal(openFont(new Uint8Array(4)).chars.size, 0);
  assert.equal(openFont(null).outline(1), null);
});

// ---- Eine Seite: Zeile von y = 100 bis 140, Zwischenraum 10, Pixel wie PDF-Einheiten mit y nach unten ----
const S = 10, VIEW = [1, 0, 0, -1, 0, 1000], up = (y) => 1000 - y;
const paint = (d, how = OPS.fill) => [[OPS.constructPath, how, [d], null]];
const rule = (x, y, w, h) => poly(x, up(y), x + w, up(y), x + w, up(y + h), x, up(y + h));
const STAFF = [0, 1, 2, 3, 4].map((k) => rule(20, 99.5 + 10 * k, 800, 1));
/** [Art, x, y, Größe]: Vorzeichen und Kopf, Stichnote, Halbe mit Hals, Ganze */
const NOTES = [['sharp', 100, 110], ['head', 115, 110], ['head', 160, 125], ['flat', 200, 130], ['head', 215, 130], ['dot', 230, 125], ['head', 260, 105, 0.68], ['half', 300, 120], ['whole', 360, 130], ['head', 420, 115], ['head', 470, 140]];
const STEMS = NOTES.filter(([k]) => k === 'head' || k === 'half').map(([, x, y, k = 1]) => rule(x + 11.4 * k, y - 35 * k, 0.8, 34 * k));
const read = (ops, fonts = {}) => glyphsFromOperators({ fnArray: ops.map((o) => o[0]), argsArray: ops.map((o) => o.slice(1)) }, OPS, VIEW, (id) => fonts[id]?.name || '', (id) => glyphSource(fonts[id], OPS));
const ALTER = { sharp: 1, flat: -1 };
/** Kennung und Lage der Notenzeichen, von links. */
const signs = (marks) => marks.filter((g) => ['head', 'accidental', 'dot', 'clef', 'rest', 'flag', 'time', 'unknown'].includes(g.type)).sort((a, b) => a.x - b.x)
  .map((g) => [g.type === 'head' ? g.shape : g.type === 'accidental' ? Object.keys(ALTER).find((k) => ALTER[k] === g.alter) : g.type, Math.round(g.x), Math.round(g.y)]);
const WANT = NOTES.map(([k, x, y]) => [k, x, y]);
const same = (got, want = WANT) => { assert.deepEqual(got.map((g) => g[0]), want.map((g) => g[0])); got.forEach((g, i) => { near(g[1], want[i][1], 1.5); near(g[2], want[i][2], 1); }); };
const typed = (id, text, x, y, size, width = 300) => [[OPS.beginText], [OPS.setFont, id, size], [OPS.setTextMatrix, [1, 0, 0, 1, x, up(y)]], [OPS.showText, [...text].map((c) => ({ unicode: c, fontChar: c, operatorListId: c, originalCharCode: c.charCodeAt(0), width }))]];

test('Unbekannte Notenschrift: Codes wie gewöhnliche Buchstaben, die Form sagt, was sie sind', () => {
  const code = { head: 'q', half: 'h', whole: 'w', sharp: 's', flat: 'f', dot: 'k' }, data = ownFont(Object.fromEntries(Object.entries(code).map(([k, c]) => [c, FORMS[k]])));
  const page = [...STAFF.map((d) => paint(d)[0]), ...STEMS.map((d) => paint(d)[0]), ...NOTES.flatMap(([k, x, y, z = 1]) => typed('g_1', code[k], x, y, 4 * S * z))];
  const marks = read(page, { g_1: { name: 'ABCDEF+Hausschrift', data } });
  same(signs(marks));
  assert.deepEqual(marks.filter((g) => g.type === 'head').map((g) => Math.round(g.size)), [40, 40, 40, 27, 40, 40, 40, 40], 'Schrifthöhe, an der man Stichnoten erkennt');
  assert.deepEqual(signs(read(page.slice(5), { g_1: { name: 'Hausschrift', data } })), [], 'ohne Notenlinien kein Maßstab');
});

test('Type-3-Schrift: Zeichen mit eigenen Zeichenbefehlen', () => {
  const code = { q: 'head', h: 'half', w: 'whole', s: 'sharp', f: 'flat', k: 'dot' }, m = [0.25, 0, 0, 0.25, 0, 0];
  const lists = new Map(Object.entries(code).map(([c, k]) => [c, { fnArray: [OPS.save, OPS.transform, OPS.constructPath, OPS.restore], argsArray: [null, [2, 0, 0, 2, 0, 0], [OPS.fill, [scaled(FORMS[k], 0.5)], null], null] }]));
  const font = { name: 'T3', isType3Font: true, fontMatrix: m, charProcOperatorList: lists }, back = Object.fromEntries(Object.entries(code).map(([c, k]) => [k, c]));
  same(signs(read([...STAFF.map((d) => paint(d)[0]), ...STEMS.map((d) => paint(d)[0]), ...NOTES.flatMap(([k, x, y, z = 1]) => typed('g_1', back[k], x, y, 4 * S * z, 1.2))], { g_1: font })));
});

test('Liedtext bleibt Text: „o“ und „b“ sehen aus wie Halbe und Be', () => {
  const text = { name: 'Serifen', data: ownFont({ o: FORMS.half, b: FORMS.flat, l: box(0, 0, 0.2, 2), '.': FORMS.dot, w: poly(0, 1, 0.4, 0, 0.8, 1, 1.2, 0, 1.6, 1) }) };
  const lyrics = [...typed('g_2', 'blob.wol', 90, 171, 24), ...typed('g_2', 'lobbob', 180, 171, 24), ...typed('g_2', 'olo', 300, 87.3, 24), ...typed('g_2', 'blow', 400, 171, 24)];
  assert.deepEqual(signs(read([...STAFF.map((d) => paint(d)[0]), ...lyrics], { g_2: text })), []);
  const drawn = [...STAFF, ...STEMS, ...NOTES.map(([k, x, y, z = 1]) => scaled(FORMS[k], S * z, x, up(y)))].map((d) => paint(d)[0]);
  same(signs(read([...drawn, ...lyrics], { g_2: text })));
});

test('In Kurven gewandelte Noten: jedes Zeichen ein Pfad oder die ganze Seite in einem', () => {
  const parts = [...STAFF, ...STEMS, ...NOTES.map(([k, x, y, z = 1]) => scaled(FORMS[k], S * z, x, up(y)))];
  const each = read(parts.map((d) => paint(d)[0])), heads = each.filter((g) => g.type === 'head').map((g) => g.size);
  same(signs(each));
  assert.ok(heads[3] < 0.8 * heads[0], 'die Stichnote ist kleiner');
  same(signs(read(paint(parts.flat()))));
});

test('Gezeichnete Pausen: ein Rechteck an der Linie ist eine Pause, mit Hals ein Balken', () => {
  const notes = [...STAFF, ...STEMS, ...NOTES.map(([k, x, y, z = 1]) => scaled(FORMS[k], S * z, x, up(y)))].map((d) => paint(d)[0]);
  const rests = (more) => read([...notes, ...more.map((d) => paint(d)[0])]).filter((g) => g.type === 'rest').map((g) => [g.duration, g.x, g.y]);
  assert.deepEqual(rests([rule(600, 110, 11, 5), rule(700, 115, 11, 5)]), [['whole', 600, 110], ['half', 700, 120]]);
  assert.deepEqual(rests([rule(600, 110, 11, 5), rule(600, 110, 0.8, 30), rule(610.2, 110, 0.8, 30)]), []);
});

test('Taktart in Textziffern zählt, wenn die Seite keine Notenschrift hat; Fingersatz und Taktzahl nicht', () => {
  const notes = [...STAFF, ...STEMS, ...NOTES.map(([k, x, y, z = 1]) => scaled(FORMS[k], S * z, x, up(y)))].map((d) => paint(d)[0]), text = { name: 'Helvetica' };
  const time = read([...notes, ...typed('g_3', '3', 60, 119, 27), ...typed('g_3', '4', 60, 139, 27), ...typed('g_3', '2', 118, 92, 12), ...typed('g_3', '7', 20, 90, 12)], { g_3: text }).filter((g) => g.type === 'time');
  assert.deepEqual(time.map((g) => [g.value, g.y]), [[3, 110], [4, 130]]);
});

test('Emmentaler aus der LilyPond-PDF: Namen und Form sagen dasselbe', { skip: (await renderAvailable()) ? false : 'pdfjs-dist/@napi-rs/canvas nicht installiert' }, async () => {
  const { pdfjs, fonts, wasm } = await loadRenderLibs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await readFile(new URL('./fixtures/lilypond.pdf', import.meta.url))), standardFontDataUrl: fonts, wasmUrl: wasm, fontExtraProperties: true, isEvalSupported: false, verbosity: 0 }).promise;
  const page = await doc.getPage(1), vp = page.getViewport({ scale: 3 }), list = await page.getOperatorList();
  const font = (id) => { try { return page.commonObjs.get(id); } catch { return null; } }, name = (id) => font(id)?.name || '';
  const byName = glyphsFromOperators(list, pdfjs.OPS, vp.transform, name, (id) => glyphSource(font(id), pdfjs.OPS));
  // Dieselbe Seite, Namen und Codes verdeckt
  const blind = { ...list, argsArray: list.argsArray.map((a, i) => (list.fnArray[i] === pdfjs.OPS.showText ? [a[0].map((it) => (it?.fontChar ? { ...it, unicode: '\u0001' } : it))] : a)) };
  const byShape = glyphsFromOperators(blind, pdfjs.OPS, vp.transform, () => 'Verdeckt', (id) => { const s = glyphSource(font(id), pdfjs.OPS); return s && { ...s, lily: false, nameOf: () => '' }; });
  const count = (marks) => { const n = {}; for (const g of marks) if (['head', 'accidental', 'clef', 'rest', 'flag', 'dot'].includes(g.type)) { const k = [g.type, g.shape, g.alter, g.sign, g.duration, g.value].filter((v) => v !== undefined).join(' '); n[k] = (n[k] || 0) + 1; } return n; };
  assert.ok(Object.keys(count(byName)).length > 6);
  assert.deepEqual(count(byShape), count(byName));
  await doc.loadingTask.destroy();
});
