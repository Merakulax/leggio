/** Leggio – Tests für das lebendige Spielen: Zugaben je Ton (expression.js) und Abspielen (simulator.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ScoreSimulator } from '../src/input/simulator.js';
import { expressionOf } from '../src/score/expression.js';
import { parseMusicXML } from '../src/score/musicxml.js';

/** Töne einer Zeile: „C5 E5+G5 -“ mit gleicher Länge, + ist ein Akkord, - eine Pause */
const line = (text, dur, staff) => text.split(' ').map((n) => (n === '-' ? `<note><rest/><duration>${dur}</duration><staff>${staff}</staff></note>`
  : n.split('+').map((p, i) => `<note>${i ? '<chord/>' : ''}<pitch><step>${p[0]}</step><octave>${p[1]}</octave></pitch><duration>${dur}</duration><staff>${staff}</staff></note>`).join(''))).join('');
const back = '<backup><duration>8</duration></backup>';
const piece = (...bars) => parseMusicXML(`<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}${b}</measure>`).join('')}</part></score-partwise>`);
const extra = (sc) => { const x = expressionOf(sc); return sc.events.map((e) => e.pitches.map((_, i) => Math.round(x(e, i)))); };
const play = (sc, o = {}) => new ScoreSimulator(sc, null, { tempoBpm: 100, seed: 2, ...o }).generate(1000);

test('Die Oberstimme tritt hervor, Füllstimmen und Bass treten zurück', () => {
  const [first] = extra(piece(line('E4+C5 D5 C5 D5', 2, 1) + back + line('C3+G3 - - -', 2, 2)));
  assert.ok(first[3] > 4 && first[3] <= 10, String(first));
  assert.deepEqual(first.slice(0, 3), [-4, -2, -2]); // Bass, übrige linke Hand, innen
});

test('Unter einem gehaltenen Ton ist die zweite Stimme keine Melodie', () => {
  const x = extra(piece(line('A5', 8, 1) + back + line('C5 D5 E5 F5', 2, 1) + back + line('C3 G3 C3 G3', 2, 2), line('G5 A5 B5 A5', 2, 1)));
  assert.equal(x[1].at(-1), 0);
  assert.ok(x[4].at(-1) >= 2);
});

test('Im Zweifel bleibt alles gleich: Melodie in der linken Hand, nur eine Zeile', () => {
  const left = piece(line('E4+G4 E4+G4 E4+G4 E4+G4', 2, 1) + back + line('C3 D3 E3 F3', 2, 2));
  assert.deepEqual(extra(left).flat(), Array(12).fill(0));
  assert.deepEqual(extra(piece(line('C4 G4 C5 G4', 2, 1))).flat(), [0, 0, 0, 0]);
});

test('Gedruckte Zeichen gehen vor: p bleibt leiser als f', () => {
  const dyn = (n) => `<direction><direction-type><dynamics><${n}/></dynamics></direction-type></direction>`;
  const bar = line('E5 F5 G5 F5', 2, 1) + back + line('C3 G3 C3 G3', 2, 2);
  const v = (from) => play(piece(dyn('p') + bar, dyn('f') + bar), { lively: true }).filter((e) => e.type === 'on' && Math.floor(e.perfIndex / 4) === from).map((e) => e.velocity);
  assert.ok(Math.max(...v(0)) < Math.min(...v(1)));
});

test('Kleine Ungenauigkeit im Akkord; ausgeschaltet bleibt alles wie zuvor, Spielfehler bleiben dieselben', () => {
  const sc = piece(line('E5+G5 F5 G5 F5', 2, 1) + back + line('C3 G3 C3 G3', 2, 2));
  assert.deepEqual(play(sc, { lively: false }), play(sc));
  const on = (o) => play(sc, { wrongNoteRate: 0.3, ...o }).filter((e) => e.type === 'on').sort((a, b) => a.perfIndex - b.perfIndex || a.pitch - b.pitch);
  const a = on(), b = on({ lively: true });
  assert.deepEqual(b.map((e) => e.pitch), a.map((e) => e.pitch));
  const off = b.map((e, i) => Math.abs(e.time - a[i].time));
  assert.ok(Math.max(...off) <= 12.001 && Math.max(...off) > 0);
});
