/**
 * Leggio – Tests für MusicXML von außen: aus einer Chat-Antwort herauslösen, falsche Takte finden, neue Dateien im
 * Noten-Ordner von umbenannten unterscheiden.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { offBars, pastedScore } from '../src/score/incoming.js';
import { arrivals } from '../src/library.js';

const bar = (n, quarters) => `<measure number="${n}">${n === 1 ? '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>' : ''}${'<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>'.repeat(quarters)}</measure>`;
const score = (bars, title = '') => `<score-partwise version="4.0">${title && `<work><work-title>${title}</work-title></work>`}<part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list><part id="P1">${bars.map((q, i) => bar(i + 1, q)).join('')}</part></score-partwise>`;

test('MusicXML aus einer Chat-Antwort: Text drumherum fällt weg, der Titel wird zum Namen', () => {
  const xml = score([4, 4], 'Regen &amp; Wind');
  const got = pastedScore(['Hier ist dein Song:\n```xml\n<?xml version="1.0"?>\n' + xml + '\n```\nViel Spaß!']);
  assert.equal(got.title, 'Regen & Wind');
  assert.equal(got.xml, `<?xml version="1.0" encoding="UTF-8"?>\n${xml}\n`);
  assert.equal(pastedScore([xml.replaceAll('score-partwise', 'score-timewise')]).title, 'Regen & Wind');
  assert.equal(pastedScore([score([4])]).title, '');
});

test('Abgeschnittene MusicXML wird erkannt, eine vollständige Fassung geht vor, Liedtext bleibt Liedtext', () => {
  const xml = score([4]);
  assert.deepEqual(pastedScore([xml.slice(0, -30)]), { cut: true });
  assert.ok(pastedScore([xml.slice(0, -30), xml]).xml);
  assert.equal(pastedScore(['Am        F\nEin selbst geschriebener Text']), null);
});

test('Takte, die nicht aufgehen: zu lang und zu kurz, aber nicht Auftakt und Schluss', () => {
  assert.deepEqual(offBars(score([1, 4, 5, 4, 3, 4, 3])).map((m) => [m.mi, m.number, m.mark]), [[2, '3', '+1/4'], [4, '5', '−1/4']]);
  for (const f of ['minuet', 'rondo', 'wiegenlied']) assert.deepEqual(offBars(readFileSync(new URL(`../samples/demo-${f}.musicxml`, import.meta.url), 'utf8')), [], f);
});

test('Neu im Noten-Ordner: Umbenanntes und Noten neben einer PDF zählen nicht', () => {
  const f = (path, mtime, more) => ({ path, name: path, kind: 'musicxml', size: 3, mtime, ...more });
  const before = [f('A.musicxml', 1), f('B.pdf', 2, { kind: 'pdf', beside: [] })];
  const now = [f('Alt/A.musicxml', 1), f('B.pdf', 2, { kind: 'pdf', beside: ['B.musicxml'] }), f('B.musicxml', 3), f('Song.musicxml', 4)];
  assert.deepEqual(arrivals(before, now).map((x) => x.path), ['Song.musicxml']);
  assert.deepEqual(arrivals(now, now), []);
});
