import test from 'node:test';
import assert from 'node:assert/strict';
import { matchedMeasures, referenceSystems } from '../tools/takterkennung.mjs';

test('Takte je System aus der MusicXML, nur erster Part', () => {
  const m = (print = '') => `<measure number="1">${print}<note/></measure>`;
  const xml = `<score-partwise><part-list/><part id="P1">${m('<print/>')}${m()}${m('<print new-system="yes"/>')}${m('<print new-page="yes">x</print>')}${m()}</part><part id="P2">${m()}</part></score-partwise>`;
  assert.deepEqual(referenceSystems(xml), [2, 1, 2]);
});

test('Nur Systeme mit richtiger Taktzahl zählen, in Lesereihenfolge', () => {
  assert.equal(matchedMeasures([4, 5, 4], [4, 5, 4]), 13);
  assert.equal(matchedMeasures([4, 1, 5, 4], [4, 5, 4]), 13); // ein System zu viel
  assert.equal(matchedMeasures([5, 4], [4, 5]), 5);
  assert.equal(matchedMeasures([3, 6, 4], [4, 5, 4]), 4); // Summe stimmt, Systeme nicht
});
