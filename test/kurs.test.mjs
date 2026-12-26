/**
 * Leggio – Tests für „Klavier lernen“ und „Freie Stücke“: Takte gehen auf, jeder neue Ton hat Namen und Finger,
 * ein Schritt endet nur nach dem ganzen Stück, und zu jedem freien Stück liegen Druck, Noten und Herkunft bei.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { CHAPTERS, freshNotes, LESSONS, lessonXml, Through } from '../src/learn/course.js';
import { FREE, freePiece, LEVELS } from '../src/learn/free.js';
import { parseTokens } from '../src/learn/notation.js';
import { loadScoreFile, parseMusicXML } from '../src/score/musicxml.js';
import { listPieces } from '../src/library.js';

const bars = (hand) => (hand ? hand.split('|').map((b) => parseTokens(b)) : []);

test('Kurs: Takte gehen auf, Finger passen zu den Tönen, Reihenfolge der Kapitel stimmt', () => {
  assert.equal(new Set(LESSONS.map((l) => l.id)).size, LESSONS.length);
  const order = LESSONS.map((l) => Object.keys(CHAPTERS).indexOf(l.chapter));
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  for (const l of LESSONS) {
    if (l.rh && l.lh) assert.equal(bars(l.rh).length, bars(l.lh).length, l.id);
    const [beats, unit] = l.time || [4, 4], score = parseMusicXML(lessonXml(l, true));
    assert.equal(score.measures.length, bars(l.rh || l.lh).length, l.id);
    for (const hand of [l.rh, l.lh]) bars(hand).forEach((b, i) => assert.equal(b.reduce((a, t) => a + t.dur, 0) / parseTokens('c4:q')[0].dur, beats * 4 / unit, `${l.id}, Takt ${i + 1}`));
    for (const t of [...bars(l.rh), ...bars(l.lh)].flat()) if (t.fingers?.length) {
      assert.equal(t.fingers.length, t.pitches.length, l.id);
      assert.ok(t.fingers.every((f) => f >= 1 && f <= 5), l.id);
    }
  }
});

test('Kurs: Neues kommt in kleinen Stücken, mit Finger und Namen in den Noten', () => {
  for (const l of LESSONS) {
    const fresh = freshNotes(l);
    assert.ok(fresh.length <= 6, `${l.id}: ${fresh.length} neue Töne`);
    assert.ok(fresh.every((n) => n.finger), l.id);
  }
  assert.deepEqual(freshNotes(LESSONS[0]).map((n) => n.midi), [60, 62, 64]);
  assert.match(lessonXml(LESSONS[0], true), /<text>C<\/text>/);
  assert.doesNotMatch(lessonXml(LESSONS[1], true), /<lyric/); // dieselben drei Töne: Namen stehen nur beim ersten Mal
});

test('Ein Schritt ist zu Ende, wenn jeder Takt einmal klang', () => {
  const t = new Through([0, 1, 2]);
  assert.equal(t.bar(0, 0), null);
  assert.equal(t.bar(2, 0), null); // Takt 2 fehlt
  assert.equal(t.bar(1, 1), null);
  assert.equal(t.bar(2, 0), 'done'); // einmal gehakt
  assert.equal(t.bar(0, 0), null);
  assert.equal(t.bar(1, 0), null);
  assert.equal(t.bar(2, 0), 'smooth');
});

test('Freie Stücke: Druck, Noten und Herkunft liegen bei', async () => {
  const dir = new URL('../samples/frei/', import.meta.url), about = readFileSync(new URL('HERKUNFT.md', dir), 'utf8');
  assert.ok(FREE.length >= 20);
  for (const f of FREE) {
    assert.ok(LEVELS[f.level], f.id);
    assert.match(about, new RegExp(f.mutopia ? `\\| ${f.id} \\|.*\\| ${f.mutopia} \\|.*Public Domain` : `\\| ${f.id} \\|.*\\| CC0 \\|`), f.id);
    assert.equal(readFileSync(new URL(`${f.id}.pdf`, dir)).subarray(0, 5).toString(), '%PDF-', f.id);
    const score = await loadScoreFile(readFileSync(new URL(`${f.id}.mxl`, dir)));
    assert.ok(score.performance.length > 40, f.id);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['HERKUNFT.md', ...FREE.flatMap((f) => [`${f.id}.mxl`, `${f.id}.pdf`])].sort());
});

test('Freie Stücke: Abschnitte wiederholen sich einzeln, nach dem Da capo ist am Fine Schluss', async () => {
  const runs = { // gedruckte Abschnitte, Takte ab 1 gezählt
    'burgmueller-aufrichtigkeit': '1-8 1-16 9-15 17-23', 'burgmueller-bach': '1-8 1-16 1-8', 'burgmueller-fortschritt': '1-8 1-16 1-8',
    'menuett-f-dur': '1-12 1-32 13-32', 'menuett-g-dur-anh-116': '1-16 1-40 17-40', 'musette-d-dur': '1-8 1-20 9-20',
    'mozart-rondo-alla-turca': '1-9 1-26 10-35 27-44 36-61 45-70 62-79 71-96 80-105 97-104 106-137',
  };
  for (const [id, want] of Object.entries(runs)) {
    const score = await loadScoreFile(readFileSync(new URL(`../samples/frei/${id}.mxl`, import.meta.url)));
    const out = [];
    for (const { measureIndex: m } of score.performance) {
      const run = out.at(-1);
      if (run && (m === run[1] || m === run[1] + 1)) run[1] = m; else out.push([m, m]);
    }
    assert.equal(out.map(([from, to]) => `${from + 1}-${to + 1}`).join(' '), want, id);
  }
});

test('Freie Stücke stehen erst im Regal, wenn man sie offen hatte', () => {
  const free = (recent) => listPieces([], [], recent).filter((p) => p.demo?.startsWith('frei-'));
  assert.equal(free([]).length, 0);
  assert.deepEqual(free([{ demo: freePiece(FREE[0]).demo, at: 5 }]).map((p) => [p.name, p.at]), [[freePiece(FREE[0]).name, 5]]);
});
