/** Leggio – Tests für den Klang (src/input/synth.js), soweit sie ohne Web Audio gehen. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { attackAt, loadGrand, nearestSample } from '../src/input/synth.js';

test('Jeder Ton des Klaviers liegt höchstens einen Halbton neben einer Aufnahme', () => {
  for (let p = 21; p <= 108; p++) assert.ok(Math.abs(nearestSample(p) - p) <= 1, String(p));
  assert.deepEqual([nearestSample(0), nearestSample(127)], [21, 108]);
});

test('Alle Aufnahmen liegen bei; die Stille vor dem Anschlag wird übersprungen', async () => {
  const quiet = new Float32Array(1000); quiet.fill(0.9, 480);
  assert.ok(Math.abs(attackAt(quiet, 48000) - 0.007) < 1e-6);
  assert.equal(attackAt(new Float32Array(10), 48000), 0);
  const c = { decodeAudioData: async (b) => { assert.equal(Buffer.from(b).toString('latin1', 0, 4), 'OggS'); return { sampleRate: 48000, getChannelData: () => quiet }; } };
  const all = await loadGrand(c, async (url) => { const b = readFileSync(url); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; });
  assert.equal(all.size, 30);
  await assert.rejects(loadGrand(c, async () => ({ ok: false, status: 404 })), /404/);
});
