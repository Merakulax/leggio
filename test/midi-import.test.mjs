import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, isMidi, midiToNeutral } from '../src/score/midifile.js';
import { midiToMusicXML, neutralToMusicXML, estimateKeyFifths, spellPitch } from '../src/score/writer.js';
import { parseMusicXML } from '../src/score/musicxml.js';

// --- kleine MIDI-Schreibhilfe ------------------------------------------------------------------
function vlq(n) {
  const out = [n & 0x7f];
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
  return out;
}
function track(events) { // events: [tick, bytes[]] absolut, sortiert
  const data = [];
  let last = 0;
  for (const [tick, bytes] of events) { data.push(...vlq(tick - last), ...bytes); last = tick; }
  data.push(0, 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x72, 0x6b, (data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...data];
}
function smf(ppq, tracks) {
  return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, tracks.length > 1 ? 1 : 0, 0, tracks.length, ppq >> 8, ppq & 255, ...tracks.flat()]);
}
const on = (t, p, v = 80, ch = 0) => [t, [0x90 | ch, p, v]];
const off = (t, p, ch = 0) => [t, [0x80 | ch, p, 0]];

function scale(ppq = 480) {
  // 3/4, Tempo 90, G-Dur; rechte Hand Tonleiter in Vierteln, linke Hand ganze Takte
  const meta = [[0, [0xff, 0x03, 5, ...[...'Etüde'].map((c) => c.charCodeAt(0) & 255)]], [0, [0xff, 0x51, 3, 0x0a, 0x2c, 0x2b]], [0, [0xff, 0x58, 4, 3, 2, 24, 8]], [0, [0xff, 0x59, 2, 1, 0]]];
  const rh = [];
  [67, 69, 71, 72, 74, 76].forEach((p, i) => { rh.push(on(i * ppq, p), off((i + 1) * ppq - 10, p)); });
  const lh = [on(0, 43), on(0, 50), off(3 * ppq, 43), off(3 * ppq, 50), on(3 * ppq, 48), off(6 * ppq, 48)];
  const sort = (ev) => ev.sort((a, b) => a[0] - b[0]);
  return smf(ppq, [track(sort(meta)), track(sort(rh)), track(sort(lh))]);
}

test('parseMidi liest Kopf, Meta-Ereignisse und Noten', () => {
  const bytes = scale();
  assert.ok(isMidi(bytes));
  const m = parseMidi(bytes);
  assert.equal(m.ppq, 480);
  assert.equal(m.tracks.length, 3);
  assert.equal(m.tempos[0].usPerQuarter, 0x0a2c2b);
  assert.deepEqual(m.timeSigs[0], { tick: 0, num: 3, den: 4 });
  assert.equal(m.keySigs[0].fifths, 1);
  assert.equal(m.tracks[1].notes.length, 6);
  assert.equal(m.tracks[1].notes[0].pitch, 67);
});

test('Running Status und Note-On mit Velocity 0 als Note-Off', () => {
  const data = [0, 0x90, 60, 90, 120, 60, 0, 0, 64, 90, 120, 64, 0, 0, 0xff, 0x2f, 0];
  const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 120, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, data.length, ...data]);
  const m = parseMidi(bytes);
  assert.deepEqual(m.tracks[0].notes.map((n) => [n.pitch, n.tick, n.durTicks]), [[60, 0, 120], [64, 120, 120]]);
});

test('midiToNeutral verteilt zwei Spuren auf rechte und linke Hand', () => {
  const n = midiToNeutral(parseMidi(scale()));
  assert.equal(n.staves.length, 2);
  assert.equal(n.staves[0].clef, 'G');
  assert.equal(n.staves[0].notes[0].midi, 67);
  assert.equal(n.staves[1].clef, 'F');
  assert.equal(n.tempoBpm, 90);
});

test('MIDI → MusicXML → Score: Tonhöhen, Takte und Tempo bleiben erhalten', () => {
  const xml = midiToMusicXML(scale());
  const score = parseMusicXML(xml);
  assert.equal(score.title, 'Etüde');
  assert.equal(score.measures.length, 2);
  assert.deepEqual(score.measures[0].timeSig, [3, 4]);
  assert.equal(score.tempoBpm, 90);
  assert.deepEqual(score.events.map((e) => e.pitches.slice().sort((a, b) => a - b)), [
    [43, 50, 67], [69], [71], [48, 72], [74], [76],
  ]);
  assert.match(xml, /<fifths>1<\/fifths>/);
});

test('Noten über den Taktstrich werden gebunden, Haltebögen erzeugen keinen neuen Anschlag', () => {
  const xml = neutralToMusicXML({ timeSigs: [{ beat: 0, num: 4, den: 4 }], keyFifths: 0, staves: [{ clef: 'G', notes: [{ onset: 3, dur: 2, midi: 60 }, { onset: 5, dur: 1, midi: 62 }] }] });
  assert.match(xml, /<tie type="start"\/>/);
  const score = parseMusicXML(xml);
  assert.deepEqual(score.events.map((e) => [e.measureIndex, e.beatInMeasure, e.pitches[0]]), [[0, 3, 60], [1, 1, 62]]);
});

test('Tonartschätzung und Schreibweise', () => {
  const dMajor = [62, 64, 66, 67, 69, 71, 73, 74].map((midi) => ({ midi, dur: 1 }));
  assert.equal(estimateKeyFifths(dMajor), 2);
  const fMajor = [65, 67, 69, 70, 72, 74, 76, 77].map((midi) => ({ midi, dur: 1 }));
  assert.equal(estimateKeyFifths(fMajor), -1);
  assert.deepEqual(spellPitch(70, -1), { step: 'B', alter: -1, octave: 4 });
  assert.deepEqual(spellPitch(66, 2), { step: 'F', alter: 1, octave: 4 });
});

test('kaputte MIDI-Dateien: abgeschnittene Spur, Tempo 0, Taktart-Nenner 2^255, UTF-8-Name', () => {
  const name = [...new TextEncoder().encode('Etüde')];
  const meta = track([[0, [0xff, 0x03, name.length, ...name]], [0, [0xff, 0x51, 3, 0, 0, 0]], [0, [0xff, 0x58, 4, 3, 255, 24, 8]]]);
  const notes = track([on(0, 60), off(480, 60)]);
  // Spur 2 abschneiden: Längenfeld bleibt, Daten fehlen → darf nicht in den nächsten Chunk lesen
  const cut = notes.slice(0, notes.length - 6);
  const bytes = smf(480, [meta, cut, track([on(0, 64), off(480, 64)])]);
  const m = parseMidi(bytes);
  assert.equal(m.title, 'Etüde');
  assert.equal(m.tempos.length, 0);
  assert.equal(m.timeSigs.length, 0);
  const pitches = m.tracks.flatMap((t) => t.notes.map((n) => n.pitch));
  assert.ok(pitches.every((p) => p === 60 || p === 64), `Phantomnoten: ${pitches}`);
  const xml = midiToMusicXML(bytes);
  assert.ok(!/NaN|Infinity/.test(xml));
  // SMPTE-Zeitbasis mit 0 Ticks pro Frame
  const smpte = smf(480, [track([on(0, 60), off(480, 60)])]);
  smpte[12] = 0xe7; smpte[13] = 0;
  assert.ok(!/NaN|Infinity/.test(midiToMusicXML(smpte)));
});

test('Akkordsymbole: mehrere über einer Note bekommen <offset>, N.C. ohne sichtbaren Grundton, Steuerzeichen raus', () => {
  const xml = neutralToMusicXML({ title: 'a\u0000b', keyFifths: 0, timeSigs: [{ beat: 0, num: 4, den: 4 }], staves: [{ clef: 'G', notes: [{ onset: 0, dur: 4, midi: 60 }] }], harmonies: [{ beat: 0, symbol: 'C' }, { beat: 2, symbol: 'G7' }, { beat: 4, symbol: 'N.C.' }], totalBeats: 8 });
  assert.match(xml, /<kind text="7">dominant<\/kind><offset>8<\/offset>/);
  assert.match(xml, /<root-step text="">C<\/root-step><\/root><kind text="N.C.">none<\/kind>/);
  assert.ok(!xml.includes('\u0000'));
  assert.equal(parseMusicXML(xml).measures.length, 2);
});

test('Gehaltene Töne behalten beim Einlesen ihre Länge, auch wenn in derselben Zeile andere Töne einsetzen', () => {
  const n = (midi, onset, dur) => ({ midi, onset, dur });
  const lens = (notes) => parseMusicXML(neutralToMusicXML({ staves: [{ clef: 'G', notes }] })).events.map((e) => e.pitches.map((p, i) => [p, e.lens[i]]));
  // Melodieton über bewegter Unterstimme, dann ein Ton über den Taktstrich unter zwei neuen
  assert.deepEqual(lens([n(76, 0, 3), n(60, 0, 1), n(62, 1, 1), n(64, 2, 1), n(60, 3, 3), n(72, 4, 1), n(74, 5, 1)]),
    [[[60, 1], [76, 3]], [[62, 1]], [[64, 1]], [[60, 3]], [[72, 1]], [[74, 1]]]);
  // Legato gespielt: eine Sechzehntel Überlappung macht keine zweite Stimme
  const legato = neutralToMusicXML({ staves: [{ clef: 'G', notes: [n(60, 0, 1.25), n(62, 1, 1.25), n(64, 2, 2)] }] });
  assert.doesNotMatch(legato, /<voice>2</);
  // Dieselbe Taste noch einmal: Der gehaltene Ton endet dort
  assert.deepEqual(lens([n(60, 0, 4), n(64, 0, 1), n(60, 2, 2)]), [[[60, 2], [64, 1]], [[60, 2]]]);
});

test('Mehr gleichzeitige Stimmen als Platz: jeder Anschlag bleibt erhalten', () => {
  const notes = [48, 52, 55, 60, 64, 67].map((midi, i) => ({ midi, onset: i * 0.5, dur: 8 - i }));
  const sc = parseMusicXML(neutralToMusicXML({ staves: [{ clef: 'G', notes }] }));
  assert.deepEqual(sc.events.map((e) => e.pitches), notes.map((x) => [x.midi]));
  assert.equal(sc.measures.length, 2);
  const same = notes.map((x, i) => ({ midi: x.midi, onset: 0, dur: 1 + i }));
  assert.deepEqual(parseMusicXML(neutralToMusicXML({ staves: [{ clef: 'G', notes: same }] })).events[0].pitches, same.map((x) => x.midi));
});
