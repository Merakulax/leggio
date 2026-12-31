import test from 'node:test';
import assert from 'node:assert/strict';
import { cellV, cellY, flowRows } from '../src/score/layout.js';
import { createCutter, validCut } from '../src/score/rowcut.js';
import { ownInk } from '../src/score/rowink.js';
import { pageBows, rowBows, scaleMarks } from '../src/score/rowbows.js';

// Eine Seite, 1000 × 1000 px: zwei Systeme mit je zwei Notenzeilen (Linienabstand 10) und zwei Takten zu 400 px.
// Im zweiten System stehen die Notenzeilen 20 px weiter auseinander.
const W = 1000, H = 1000, SP = 10;
const TOPS = [[200, 300], [600, 720]];
const layout = () => ({
  systems: TOPS.map(([a, b]) => ({
    page: 1, x0: 0.1, x1: 0.9, top: a / H, bottom: (b + 40) / H, spacing: SP / H, spacingX: SP / W, headerX1: 0.16,
    bandTop: (a - 60) / H, bandBottom: (b + 100) / H, staves: [a, b].map((t) => ({ top: t / H, bottom: (t + 40) / H })),
  })),
  measures: [0, 0, 1, 1].map((system, i) => ({ system, x0: i % 2 ? 0.5 : 0.1, x1: i % 2 ? 0.9 : 0.5 })),
});
const size = () => ({ w: W, h: H });
const curve = (x, y, x1, op = 1) => ({ type: 'curve', x, y, x1, y1: y, up: true, op, stroke: 0, path: [['M', x, y], ['C', x + 10, y - 10, x1 - 10, y - 10, x1, y], ['C', x1 - 10, y - 8, x + 10, y - 8, x, y]] });

/** Seitenbild und Zeichen; je Zeile Schlüssel und `keys[k]` Kreuze, danach Noten. */
function page({ keys = [1, 1], clefs = [['G', 'F'], ['G', 'F']], extra = [] } = {}) {
  const data = new Uint8Array(W * H).fill(255), marks = [...extra];
  const box = (x0, y0, x1, y1) => { for (let y = y0; y <= y1; y++) data.fill(0, y * W + x0, y * W + x1 + 1); };
  TOPS.forEach((tops, k) => {
    for (const x of [100, 500, 899]) box(x, tops[0], x + 1, tops[1] + 40);
    tops.forEach((top, j) => {
      for (let l = 0; l < 5; l++) box(100, top + l * SP, 900, top + l * SP);
      box(108, top - 5, 130, top + 45);
      marks.push({ type: 'clef', sign: clefs[k][j], line: clefs[k][j] === 'G' ? 2 : 4, octaveChange: 0, x: 108, y: top + (clefs[k][j] === 'G' ? 30 : 10), w: 22, size: 40 });
      const line = clefs[k][j] === 'G' ? 0 : 10;
      for (let i = 0; i < keys[k]; i++) { box(136 + 10 * i, top + line - 12, 142 + 10 * i, top + line + 12); marks.push({ type: 'accidental', alter: 1, x: 136 + 10 * i, y: top + line + 15 * i, w: 8, size: 40 }); }
      for (const x of [200, 400, 560, 800]) { box(x, top + 16, x + 12, top + 24); marks.push({ type: 'head', shape: 'head', x, y: top + 20, w: 12, size: 40 }); }
    });
  });
  return { gray: { data, width: W, height: H }, marks };
}
function cutOf(opts, L = layout()) {
  const { gray, marks } = page(opts), fifths = opts?.keys || [1, 1];
  const cutter = createCutter(L, { measures: L.measures.map((m) => ({ keyFifths: fifths[m.system], clefs: [] })) });
  cutter.page(1, gray, marks);
  L.cut = cutter.finish();
  return L;
}
const kinds = (r) => r.cells.map((c) => (c.kind === 'measure' ? c.mi : c.kind));

test('Zeilen: Schlüssel und Vorzeichen eines alten Zeilenanfangs fallen mitten in der Zeile weg', () => {
  const L = cutOf();
  assert.ok(validCut(L));
  const end = L.cut.heads[1].x1 * W;
  assert.ok(end > 142 && end < 200, `Kopf endet hinter dem Kreuz und vor der ersten Note: ${end}`);
  assert.ok(!L.cut.heads[1].keep);
  const [row] = flowRows(L, size, 2000, L.cut);
  assert.deepEqual(kinds(row), [0, 1, 2, 3]);
  assert.equal(row.cells[0].sx0, 0.1, 'am Zeilenanfang bleibt der Kopf');
  assert.equal(row.cells[2].sx0, L.cut.heads[1].x1);
  assert.equal(flowRows(L, size, 2000)[0].cells[2].sx0, 0.1, 'ohne Schnitt wie bisher');
});

test('Zeilen: neue Tonart oder neuer Schlüssel bleibt stehen', () => {
  for (const opts of [{ keys: [1, 2] }, { clefs: [['G', 'F'], ['G', 'G']] }]) {
    const L = cutOf(opts), row = flowRows(L, size, 2000, L.cut)[0];
    assert.equal(L.cut.heads[1].keep, true, JSON.stringify(opts));
    assert.equal(row.cells[2].sx0, 0.1);
  }
});

test('Zeilen: Notenlinien laufen durch, auch wenn die alten Systeme verschieden weit auseinanderstehen', () => {
  const L = cutOf(), [row] = flowRows(L, size, 2000, L.cut);
  for (const j of [0, 1]) {
    const ys = row.cells.map((c) => cellY(c, L.systems[c.system].staves[j].top));
    assert.ok(Math.max(...ys) - Math.min(...ys) <= 1.01, `Zeile ${j}: ${ys}`);
  }
  assert.ok(row.cells[0].gaps && !row.cells[2].gaps, 'gestreckt wird nur das engere System');
  for (const c of row.cells) for (const v of [0.02, 0.3, 0.9].map((f) => c.sy0 + f * (c.sy1 - c.sy0))) assert.ok(Math.abs(cellV(c, cellY(c, v)) - v) < 1e-9);
});

test('Zeilen: Ein Bogen, durch den gestreckt wird, bleibt ganz und bei seiner Notenzeile', () => {
  const L = cutOf(), at = L.cut.splits[0][0] * H, inside = (y, op) => ({ ...curve(200, y, 260, op), path: [[0, 200, y], [2, 210, y - 12, 250, y - 12, 260, y], [2, 250, y - 10, 210, y - 10, 200, y], [4]] });
  const bows = pageBows(L, 1, [inside(at + 5, 7), inside(at + 40, 8)], W, H);
  assert.deepEqual(bows.map((b) => b.ops), [[7]], 'nur der Bogen an der Naht wird neu gezogen');
  const [row] = flowRows(L, size, 2000, L.cut), cell = row.cells[0], [b, ...more] = rowBows(L, row, new Map([[1, bows]]), size);
  assert.ok(cell.gaps[0].add > 15 && !more.length && b.paths);
  assert.ok(Math.abs(b.dy - (cellY(cell, 0.3) - 300)) < 1.01, `mit der unteren Zeile verschoben: ${b.dy}`);
});

test('Zeilen: Am alten Zeilenende bleibt das Wiederholungszeichen ganz, auch mitten in der neuen Zeile', () => {
  const L = layout(), { gray, marks } = page();
  for (let y = TOPS[0][0]; y <= TOPS[0][1] + 40; y++) gray.data.fill(0, y * W + 905, y * W + 910); // dünner Strich bei 899, dicker dahinter
  const cutter = createCutter(L, { measures: L.measures.map(() => ({ keyFifths: 1, clefs: [] })) });
  cutter.page(1, gray, marks);
  L.cut = cutter.finish();
  assert.ok(validCut(L));
  assert.deepEqual(L.cut.ends.map((v) => v !== null), [false, true, false, false]);
  for (const width of [2000, 900]) {
    const c = flowRows(L, size, width, L.cut).flatMap((r) => r.cells).find((x) => x.mi === 1);
    assert.ok(c.sx1 * W >= 910 && c.sx1 * W < 914, `Breite ${width}: ${c.sx1 * W}`);
  }
});

test('Zeilen: Eine Tempoangabe über dem ersten System fällt ganz weg oder gar nicht', () => {
  const dark = (x, y) => (x >= 100 && x < 108 && y >= 45 && y < 75) || (x >= 115 && x < 125 && (y === 60 || y === 64)) || (x >= 132 && x < 150 && y >= 48 && y < 74) || (x >= 60 && x < 300 && y >= 5 && y < 20);
  const [o] = ownInk(dark, 400, 200, [{ top: 100, bottom: 140, sp: 10, bandTop: 50, bandBottom: 180 }]);
  assert.ok(o.top <= 45, `oben ${o.top}`);
  assert.ok(o.wipe.every(([, y0]) => y0 < 21), 'nur der Titel wird gelöscht');
});

test('Zeilen: Haltebogen über den alten Zeilenumbruch wird ein Bogen, am neuen Umbruch zwei halbe', () => {
  const extra = [curve(816, 210, 897, 1), curve(170, 610, 198, 2), curve(416, 210, 556, 3)];
  const L = cutOf({ extra }), bows = new Map([[1, pageBows(L, 1, page({ extra }).marks, W, H)]]);
  assert.deepEqual(bows.get(1).map((b) => b.kind).sort(), ['in', 'out', 'over']);
  const [one] = flowRows(L, size, 2000, L.cut), all = rowBows(L, one, bows, size);
  assert.equal(all.filter((b) => b.arc).length, 1, 'ein neuer Bogen über die Nahtstelle');
  assert.equal(all.filter((b) => b.paths).length, 1, 'der Bogen im System behält seine Form');
  const at = (mi) => one.cells.find((c) => c.mi === mi), arc = all.find((b) => b.arc).arc;
  assert.ok(Math.abs(arc.x - (at(1).x + 816 - 500)) < 2 && arc.x1 > at(2).x && arc.x1 < at(2).x + 60);
  // je Takt eine Zeile: Der Bogen im System wird geteilt, die zweite Hälfte bekommt Platz vor der Note
  const rows = flowRows(L, size, 450, L.cut);
  assert.deepEqual(rows.map((r) => r.cells.at(-1).mi), [0, 1, 2, 3]);
  const half = rows.slice(0, 2).map((r) => rowBows(L, r, bows, size));
  assert.ok(half[0].some((b) => b.arc && b.arc.x1 <= rows[0].width));
  const into = half[1].find((b) => b.arc && b.arc.x < rows[1].cells.at(-1).x + 60);
  assert.ok(into && into.arc.x1 - into.arc.x > SP, 'der hereinkommende Bogen ist lang genug, um ihn zu sehen');
});

test('Zeilen: ein Schnitt, der nicht zum Layout passt, wird nicht benutzt', () => {
  const L = cutOf();
  assert.ok(!validCut({ ...L, measures: L.measures.slice(1) }));
  assert.ok(!validCut({ ...L, cut: { ...L.cut, version: 0 } }));
  assert.ok(!validCut({ ...L, cut: { ...L.cut, starts: L.cut.starts.map(() => 'x') } }));
  assert.ok(!validCut({ ...L, cut: undefined }));
});

test('Zeichen umrechnen: Lage, Breite und Bogenpfad im selben Maßstab', () => {
  const [g] = scaleMarks([curve(10, 20, 40)], 2);
  assert.deepEqual([g.x, g.y, g.x1, g.path[0], g.up], [20, 40, 80, ['M', 20, 40], true]);
});
