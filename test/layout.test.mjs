/**
 * Leggio – Tests für das Takt-Layout (Taktkästen auf den Seiten), Zeilen-Umbruch, Stücktempo und
 * Seitenpaare mit mehr als zwei Seiten.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildMeasureLayout, validLayout, hitMeasure, pageMapFromLayout, flowRows, measureBoxes, measureRect, layoutCoverage, beatX, validSpots, SPOTS_VERSION, pickLayout, BARS_VERSION,
} from '../src/score/layout.js';
import { quarterBpm, convertTempo, defaultTempo, metronomeFromXml, naturalUnit, tempoLabel } from '../src/score/tempo.js';
import { normalizeDoc, normalizeTempo } from '../src/annot/storage.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { PageTurner } from '../src/turn/pageturner.js';

/** Zwei Seiten (1000×1400 px), je zwei Systeme mit zwei Zeilen; Takte 120 px breit. */
function fakePages() {
  const page = (systemsMeasures) => {
    const staves = [];
    const systems = systemsMeasures.map((n, si) => {
      const top = 200 + si * 500;
      staves.push({ top, bottom: top + 40, spacing: 10, x0: 100, x1: 100 + 120 * n });
      staves.push({ top: top + 100, bottom: top + 140, spacing: 10, x0: 100, x1: 100 + 120 * n });
      const measures = Array.from({ length: n }, (_, k) => ({ x0: 100 + 120 * k, x1: 220 + 120 * k }));
      return { staffIdx: [staves.length - 2, staves.length - 1], top, bottom: top + 140, x0: 100, x1: 100 + 120 * n, spacing: 10, measures, barlines: [] };
    });
    return { width: 1000, height: 1400, staves, systems };
  };
  return [page([4, 4]), page([3, 2])];
}
function fakeAssignment(pages) {
  const boxes = [];
  pages.forEach((pg, pi) => pg.systems.forEach((s, si) => s.measures.forEach((m) => boxes.push({ page: pi + 1, system: si, x0: m.x0, x1: m.x1 }))));
  return { boxes, pageMap: [], log: [] };
}
const extracted = { measures: Array.from({ length: 13 }, () => ({ keyFifths: 1 })) };

test('Layout: Seitenanteile, Systembänder ohne Überlappung, Kopf aus der Tonart', () => {
  const pages = fakePages();
  const L = buildMeasureLayout(pages, fakeAssignment(pages), extracted, { scoreKey: 'k' });
  assert.equal(L.measures.length, 13);
  assert.equal(L.systems.length, 4);
  assert.ok(validLayout(L, { measureCount: 13, pageCount: 2 }));
  assert.ok(!validLayout(L, { measureCount: 12, pageCount: 2 }));
  assert.equal(layoutCoverage(L), 1);
  const s0 = L.systems[0], s1 = L.systems[1];
  assert.ok(s0.bandBottom <= s1.bandTop + 1e-9, 'Bänder überlappen nicht');
  assert.ok(Math.abs(s0.x0 - 0.1) < 1e-6 && s0.headerX1 > s0.x0);
  // kaputte Verweise (z. B. aus altem Speicherstand) gelten nicht als gültiges Layout
  assert.ok(!validLayout({ ...L, measures: L.measures.map((m, i) => (i === 3 ? { ...m, system: 99 } : m)) }, { measureCount: 13, pageCount: 2 }));
  assert.ok(!validLayout({ ...L, systems: L.systems.map((s, i) => (i === 0 ? { ...s, page: 7 } : s)) }, { measureCount: 13, pageCount: 2 }));
  const r = measureRect(L, 5);
  assert.equal(r.page, 1);
  assert.deepEqual(measureBoxes(L)[5], { measureIndex: 5, page: 1, x0: r.x0, x1: r.x1, top: r.top, bottom: r.bottom });
});

test('Layout: Klick trifft den Takt unter dem Mauszeiger (nicht nach Höhe geschätzt)', () => {
  const pages = fakePages();
  const L = buildMeasureLayout(pages, fakeAssignment(pages), extracted);
  // Seite 1, erstes System, zweiter Takt (x 220..340 px), Mitte der oberen Zeile
  let h = hitMeasure(L, 1, 280 / 1000, 220 / 1400);
  assert.equal(h.measureIndex, 1);
  assert.ok(h.exact);
  assert.ok(Math.abs(h.frac - 0.5) < 0.01);
  // knapp über dem System (Fingersatz-Höhe) zählt noch
  h = hitMeasure(L, 1, 130 / 1000, 170 / 1400);
  assert.equal(h.measureIndex, 0);
  // Seite 2, zweites System, letzter Takt
  h = hitMeasure(L, 2, 300 / 1000, 780 / 1400);
  assert.equal(h.measureIndex, 12);
  // Takt am Systemanfang: Lage zählt erst nach Schlüssel und Tonart
  h = hitMeasure(L, 1, 100.5 / 1000, 220 / 1400);
  assert.equal(h.measureIndex, 0);
  assert.equal(h.frac, 0);
});

test('Layout: Seitenzuordnung aus den Taktkästen', () => {
  const pages = fakePages();
  const L = buildMeasureLayout(pages, fakeAssignment(pages), extracted);
  assert.deepEqual(pageMapFromLayout(L, 2), [{ page: 1, firstMeasureIndex: 0 }, { page: 2, firstMeasureIndex: 8 }]);
  // Titelseite ohne Takte erbt den Anfang der nächsten Seite
  assert.deepEqual(pageMapFromLayout({ ...L, systems: L.systems.map((s) => ({ ...s, page: s.page + 1 })) }, 3).map((p) => p.firstMeasureIndex), [0, 0, 8]);
});

test('Zeilen: so viele Takte wie passen, Kopf vor Zeilen mitten im System, Zellen an der Notenlinie ausgerichtet', () => {
  const pages = fakePages();
  const L = buildMeasureLayout(pages, fakeAssignment(pages), extracted);
  const size = () => ({ w: 1000, h: 1400 });
  const wide = flowRows(L, size, 1700);
  const narrow = flowRows(L, size, 400);
  const count = (rows) => rows.reduce((a, r) => a + r.cells.filter((c) => c.kind === 'measure').length, 0);
  assert.equal(count(wide), 13);
  assert.equal(count(narrow), 13);
  assert.ok(wide.length < narrow.length, 'breiter Bildschirm → weniger, längere Zeilen');
  for (const r of [...wide, ...narrow]) assert.ok(r.width <= 1700);
  // alle Takte in Reihenfolge
  assert.deepEqual(narrow.flatMap((r) => r.cells.filter((c) => c.kind === 'measure').map((c) => c.mi)), [...Array(13).keys()]);
  // eine Zeile, die mitten im System beginnt, bekommt einen Kopf
  const mid = narrow.find((r) => r.firstMeasureIndex === 3);
  assert.equal(mid.cells[0].kind, 'header');
  const sysStart = narrow.find((r) => r.firstMeasureIndex === 0);
  assert.equal(sysStart.cells[0].kind, 'measure');
  // oberste Notenlinie aller Zellen auf gleicher Höhe
  for (const r of wide) {
    const tops = r.cells.map((c) => c.y + c.asc);
    assert.ok(Math.max(...tops) - Math.min(...tops) < 1.01);
  }
});

test('Tempo: Bezugsnote mit Punkt, Umrechnung, Vorschlag aus Taktart und Metronomangabe', () => {
  assert.equal(quarterBpm({ bpm: 60, beatUnit: 'quarter', dots: 1 }), 90);
  assert.equal(quarterBpm({ bpm: 120, beatUnit: 'eighth', dots: 0 }), 60);
  assert.deepEqual(convertTempo({ bpm: 120, beatUnit: 'quarter', dots: 0 }, 'eighth', 0), { bpm: 240, beatUnit: 'eighth', dots: 0 });
  assert.deepEqual(convertTempo({ bpm: 90, beatUnit: 'quarter', dots: 0 }, 'quarter', 1), { bpm: 60, beatUnit: 'quarter', dots: 1 });
  assert.deepEqual(naturalUnit([6, 8]), { beatUnit: 'quarter', dots: 1 });
  assert.deepEqual(naturalUnit([3, 8]), { beatUnit: 'eighth', dots: 0 });
  assert.deepEqual(naturalUnit([2, 2]), { beatUnit: 'half', dots: 0 });
  assert.deepEqual(defaultTempo({ tempoBpm: 90, measures: [{ timeSig: [6, 8] }] }), { bpm: 60, beatUnit: 'quarter', dots: 1 });
  const xml = '<direction><direction-type><metronome><beat-unit>eighth</beat-unit><beat-unit-dot/><per-minute>92</per-minute></metronome></direction-type></direction>';
  assert.deepEqual(metronomeFromXml(`<measure number="1">${xml}</measure>`), { bpm: 92, beatUnit: 'eighth', dots: 1 });
  // ein Tempowechsel später im Stück ist nicht das Stücktempo
  assert.equal(metronomeFromXml(`<measure number="1"><note/></measure><measure number="50">${xml}</measure>`), null);
  assert.equal(tempoLabel({ bpm: 92, beatUnit: 'eighth', dots: 1 }), '♪. = 92');
  const minuet = parseMusicXML(readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8'));
  const t = defaultTempo(minuet);
  assert.equal(quarterBpm(t), minuet.tempoBpm);
  assert.equal(normalizeTempo({ bpm: 5, beatUnit: 'quarter' }), null);
  assert.equal(normalizeTempo({ bpm: 80, beatUnit: 'dotted-quarter' }), null);
});

test('Annotationsdokument: Tempo, Layout und unbekannte Notiz-Arten bleiben erhalten', () => {
  const doc = normalizeDoc({
    version: 1, file: { name: 'x.pdf', hash: 'h' }, pageMap: [],
    tempo: { bpm: 72, beatUnit: 'quarter', dots: 1 },
    layout: { version: 1, measures: [], systems: [] },
    items: [
      { id: 'a', kind: 'finger', value: '3', anchor: { mode: 'pdf', page: 1, x: 0.1, y: 0.2 } },
      { id: 'b', kind: 'dynamic', value: 'mf', anchor: { mode: 'pdf', page: 1, x: 0.1, y: 0.3 } },
      { id: 'c', kind: 'hairpin', value: '<', anchor: { mode: 'pdf', page: 1, x: 0.1, y: 0.3 }, end: { page: 1, x: 0.3, y: 0.3 } },
      { id: 'd', kind: '', anchor: {} },
    ],
  }, { name: 'x.pdf', hash: 'h' });
  assert.deepEqual(doc.tempo, { bpm: 72, beatUnit: 'quarter', dots: 1 });
  assert.ok(doc.layout);
  assert.deepEqual(doc.items.map((i) => i.kind), ['finger', 'dynamic', 'hairpin']);
  assert.deepEqual(doc.items[2].end, { page: 1, x: 0.3, y: 0.3 });
});

test('PageTurner: drei Seiten nebeneinander blättern als ein Blatt', () => {
  const minuet = parseMusicXML(readFileSync(new URL('../samples/demo-rondo.musicxml', import.meta.url), 'utf8'));
  const pm = [0, 12, 24, 36, 48, 60].map((m, i) => ({ page: i + 1, firstMeasureIndex: m }));
  const t = new PageTurner(minuet, pm, { spread: 3 });
  assert.equal(t.viewOf(1), t.viewOf(3));
  assert.notEqual(t.viewOf(3), t.viewOf(4));
  assert.equal(t.spreadStart(5), 4);
  t.setSpread(2);
  assert.equal(t.spreadStart(4), 3);
});

test('Markierung: läuft über die gedruckten Einsätze, ohne sie gleichmäßig hinter dem Kopf der Zeile', () => {
  const pages = fakePages(), L = buildMeasureLayout(pages, fakeAssignment(pages), extracted);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} statt ${b}`);
  near(beatX(L, 0, 0, 4), L.systems[0].headerX1);
  near(beatX(L, 1, 1, 4), 0.25);
  near(beatX(L, 1, 4, 4), 0.34);
  L.spots = { version: SPOTS_VERSION, bars: L.measures.map((_, i) => (i === 1 ? [[0, 0.24], [2, 0.3], [3, 0.31]] : i === 2 ? [[1, 0.4]] : null)) };
  assert.ok(validSpots(L));
  near(beatX(L, 1, 0, 4), 0.24);
  near(beatX(L, 1, 1, 4), 0.27);
  near(beatX(L, 1, 3.5, 4), 0.325);
  near(beatX(L, 1, 1, 2), 0.29); // kürzerer Takt: Einsätze dahinter zählen nicht
  near(beatX(L, 2, 0, 4), 0.34);
  L.spots.bars[1][2][1] = 0.29;
  assert.ok(!validSpots(L), 'rückwärts');
  assert.ok(!validSpots({ ...L, spots: { version: SPOTS_VERSION, bars: [] } }));
});

test('Layout aussuchen: altes vom Einlesen einmal neu suchen, von Hand gerichtetes nie', () => {
  const pages = fakePages(), now = buildMeasureLayout(pages, fakeAssignment(pages), extracted);
  const { bars, ...old } = { ...now, source: 'einlesen' };
  assert.equal(bars, BARS_VERSION);
  assert.deepEqual(pickLayout(old, null), { layout: old, stale: true });
  assert.deepEqual(pickLayout(old, now), { layout: now, stale: false });
  assert.deepEqual(pickLayout(old, now, true), { layout: old, stale: false });
  assert.deepEqual(pickLayout({ ...old, bars }, now).layout.source, 'einlesen');
  assert.equal(pickLayout(null, old).stale, false, 'ohne Einlese-Stand unklar, ob gerichtet');
  assert.equal(pickLayout(null, { ...old, source: 'berechnet' }).stale, true);
  assert.deepEqual(pickLayout(null, null), { layout: null, stale: false });
});
