import test from 'node:test';
import assert from 'node:assert/strict';
import { questionsFor, signsSeen } from '../src/omr/askabout.js';
import { keyDoubts } from '../src/omr/proof.js';
import { correctPrompt } from '../tools/prompts.mjs';

const n = (pitch, duration = 'quarter', more = {}) => ({ pitch, duration, dots: 0, ...more });
const bar = (...notes) => ({ staves: [{ staff: 1, voices: [notes] }] });

test('Gefragt wird, wo derselbe Ton beidseits eines Taktstrichs steht', () => {
  const q = questionsFor({ prev: bar(n('C5'), n('A4', 'quarter', { tie: 'start' })), current: bar(n('A4', 'quarter', { tie: 'stop' }), n('E5')), next: bar(n('E5'), n('C5')) });
  assert.equal(q.length, 2);
  assert.match(q[0], /A4 ends the previous.*left barline.*has a tie/);
  assert.match(q[1], /E5 ends this.*right barline.*has no tie/);
  // Andere Töne, Pausen, fehlende Nachbarn: keine Frage
  assert.deepEqual(questionsFor({ prev: bar(n('A4'), n('rest')), current: bar(n('A4')), next: undefined }), []);
});

test('Ohne Bild keine Vorzeichen; andere Tonart gibt eine Frage', () => {
  assert.deepEqual(signsSeen({ pm: null, img: null }), []);
  assert.deepEqual(keyDoubts(4, 4), []);
  assert.deepEqual(keyDoubts(4, undefined), []);
  assert.match(keyDoubts(4, 3)[0].text, /mit 3 Kreuzen, Leggio rechnet mit 4 Kreuzen/);
});

test('Fragen, Vorzeichen und Zeilenbild stehen nur im Auftrag, wenn es sie gibt', () => {
  const base = { style: 'scan', number: '1', current: 'Zeile 1, Stimme 1: C4/4', timeSig: [4, 4] };
  const full = correctPrompt({ ...base, line: true, questions: ['Tie?'], signs: ['staff 1, beat 1, head on F5: natural'] });
  assert.match(full, /1\. Tie\?/); assert.match(full, /head on F5: natural/); assert.match(full, /line image/);
  assert.doesNotMatch(correctPrompt(base), /line image|separate detector|one by one|undefined/);
});
