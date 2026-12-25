/** Leggio – Tests fürs Abspielen: gehaltene Töne, Haltebögen und Vorschläge (musicxml.js → simulator.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMusicXML } from '../src/score/musicxml.js';
import { ScoreSimulator } from '../src/input/simulator.js';

const note = (step, dur, { octave = 4, voice = 1, chord = false, ties = [], grace = false, alter = 0 } = {}) => `<note>${grace ? '<grace/>' : ''}${chord ? '<chord/>' : ''}<pitch><step>${step}</step><alter>${alter}</alter><octave>${octave}</octave></pitch>${grace ? '' : `<duration>${dur}</duration>`}${ties.map((t) => `<tie type="${t}"/>`).join('')}<voice>${voice}</voice></note>`;
const back = (dur) => `<backup><duration>${dur}</duration></backup>`;
const piece = (...bars) => parseMusicXML(`<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}${b}</measure>`).join('')}</part></score-partwise>`);
/** Töne als [Tonnummer, Anfang, Ende] in Vierteln */
const played = (sc, opts = {}) => {
  const open = new Map(), out = [];
  for (const e of new ScoreSimulator(sc, null, { tempoBpm: 60, legato: 1, ...opts }).generate(0)) {
    if (e.type === 'on') { assert.ok(!open.has(e.pitch), 'Taste ist schon unten'); open.set(e.pitch, e.time); } else { out.push([e.pitch, open.get(e.pitch) / 1000, e.time / 1000]); open.delete(e.pitch); }
  }
  assert.equal(open.size, 0);
  return out.sort((a, b) => a[1] - b[1] || a[0] - b[0]).map((x) => x.map((v) => Math.round(v * 1000) / 1000));
};

test('Ein gehaltener Ton klingt weiter, während die andere Stimme spielt', () => {
  const sc = piece(note('C', 8, { octave: 5 }) + back(8) + ['C', 'D', 'E', 'F'].map((s) => note(s, 2, { voice: 2 })).join(''));
  assert.deepEqual(played(sc), [[60, 0, 1], [72, 0, 4], [62, 1, 2], [64, 2, 3], [65, 3, 4]]);
});

test('Haltebögen ergeben einen Anschlag mit der ganzen Länge, auch über den Taktstrich', () => {
  const sc = piece(note('C', 4) + note('G', 4, { ties: ['start'] }), note('G', 4, { ties: ['stop', 'start'] }) + note('G', 2, { ties: ['stop'] }) + note('A', 2));
  assert.deepEqual(sc.events.map((e) => e.lens), [[2], [5], [1]]);
  assert.deepEqual(played(sc), [[60, 0, 2], [67, 2, 7], [69, 7, 8]]);
});

test('Vor einer Pause endet der Ton', () => {
  const sc = piece(note('C', 2) + '<note><rest/><duration>4</duration></note>' + note('D', 2));
  assert.deepEqual(played(sc), [[60, 0, 1], [62, 3, 4]]);
});

test('Wird ein klingender Ton neu angeschlagen, endet er dort', () => {
  const sc = piece(note('C', 8) + back(8) + note('E', 4, { voice: 2 }) + note('C', 4, { voice: 2 }));
  assert.deepEqual(played(sc), [[60, 0, 2], [64, 0, 2], [60, 2, 4]]);
});

test('Vorschlag klingt kurz vor dem Schlag, zählt aber nicht als Anschlag der Partitur', () => {
  const sc = piece(note('A', 4) + note('C', 0, { grace: true, alter: 1, octave: 5 }) + note('D', 4, { octave: 5 }));
  assert.deepEqual(sc.events.map((e) => [e.pitches, e.graces]), [[[69], undefined], [[74], [[73]]]]);
  assert.deepEqual(played(sc), [[69, 0, 2], [73, 1.91, 2], [74, 2, 4]]);
  const grace = new ScoreSimulator(sc, null).generate(0).find((e) => e.sim === 'grace');
  assert.equal(grace.perfIndex, undefined);
});

test('Ein vom Vorschlag aus gehaltener Ton wird einmal angeschlagen', () => {
  const sc = piece(note('C', 0, { grace: true, ties: ['start'] }) + note('C', 8, { ties: ['stop'] }));
  assert.deepEqual(played(sc), [[60, 0, 4]]);
});
