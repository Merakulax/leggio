/** Leggio – Tests für Swing: Angaben lesen (musicxml.js, temposigns.js), Zeitachse (swing.js) und Abspielen (simulator.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDoc } from '../src/annot/storage.js';
import { ScoreSimulator } from '../src/input/simulator.js';
import { extractNotes } from '../src/omr/notes.js';
import { readTempoSigns, writeTempoSigns } from '../src/omr/temposigns.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { canSwingEighths, normalizeSwing, printedSwing, readSwingWord, swingInUse, swingWarp } from '../src/score/swing.js';
import { metronomeFromXml } from '../src/score/tempo.js';

const D = 24; // Einheiten je Viertel
const note = (beats, step = 'C') => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${beats * D}</duration></note>`;
const run = (beats, n) => Array.from({ length: n }, (_, i) => note(beats, 'CDEFGAB'[i % 7])).join('');
const back = (beats) => `<backup><duration>${beats * D}</duration></backup>`;
const says = (text) => `<direction><direction-type><words>${text}</words></direction-type></direction>`;
const sound = (inner) => `<direction><direction-type><words/></direction-type><sound><swing>${inner}</swing></sound></direction>`;
const xmlOf = (bars, { time = [4, 4], attrs = [] } = {}) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}" ${attrs[i] || ''}>${i ? '' : `<attributes><divisions>${D}</divisions><time><beats>${time[0]}</beats><beat-type>${time[1]}</beat-type></time></attributes>`}${b}</measure>`).join('')}</part></score-partwise>`;
const piece = (bars, o) => parseMusicXML(xmlOf(bars, o));
const r3 = (v) => Math.round(v * 1000) / 1000;
const events = (sc, swing, o = {}) => new ScoreSimulator(sc, null, { tempoBpm: 60, legato: 1, swing, ...o }).generate(0);
/** Anschläge in Vierteln */
const ons = (sc, swing, o) => events(sc, swing, o).filter((e) => e.type === 'on').map((e) => r3(e.time / 1000));
const EIGHTH = { style: 'eighth' }, SIXTEEN = { style: '16th' };

test('Achtelpaare werden lang und kurz, der Schlag bleibt stehen, die Stärke ist einstellbar', () => {
  const sc = piece([run(0.5, 8)]);
  assert.deepEqual(ons(sc), [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
  assert.deepEqual(ons(sc, EIGHTH), [0, 0.667, 1, 1.667, 2, 2.667, 3, 3.667]);
  assert.deepEqual(ons(sc, { style: 'eighth', ratio: 0.6 }).slice(0, 4), [0, 0.6, 1, 1.6]);
  assert.deepEqual(ons(sc, { style: 'straight' }), ons(sc));
  assert.equal(swingWarp(sc), null);
});

test('Auch das Ende eines Achtels vor einer Pause rückt mit', () => {
  const sc = piece([note(0.5) + `<note><rest/><duration>${D / 2}</duration></note>` + note(3)]);
  assert.deepEqual(events(sc, EIGHTH).map((e) => [e.type, r3(e.time / 1000)]).slice(0, 3), [['on', 0], ['off', 0.667], ['on', 1]]);
});

test('Sechzehntel im Achtelpaar gehen mit; Triolen, Sextolen und Quintolen bleiben stehen', () => {
  assert.deepEqual(ons(piece([note(0.25) + note(0.25) + note(0.5) + note(3)]), EIGHTH), [0, 0.333, 0.667, 1]);
  assert.deepEqual(ons(piece([run(1 / 3, 3) + note(3)]), EIGHTH), [0, 0.333, 0.667, 1]);
  assert.deepEqual(ons(piece([run(1 / 6, 6) + note(3)]), EIGHTH), [0, 0.167, 0.333, 0.5, 0.667, 0.833, 1]);
  // Achtel gegen Triole: fällt auf den dritten Ton, auch bei stärkerem Swing
  assert.deepEqual(ons(piece([run(1 / 3, 3) + note(3) + back(4) + run(0.5, 2)]), { style: 'eighth', ratio: 0.75 }), [0, 0.333, 0.667, 0.667, 1]);
});

test('Sechzehntel-Swing lässt Achtel gerade', () => {
  assert.deepEqual(ons(piece([run(0.25, 4) + run(0.5, 2) + note(2)]), SIXTEEN), [0, 0.333, 0.5, 0.833, 1, 1.5, 2]);
});

test('Im 6/8-Takt swingen Achtel nicht, Sechzehntel schon', () => {
  const sc = piece([run(0.5, 6)], { time: [6, 8] });
  assert.equal(swingWarp(sc, EIGHTH), null);
  assert.equal(canSwingEighths(sc), false);
  assert.ok(swingWarp(sc, SIXTEEN));
});

test('Ein Achtel als Auftakt ist die kurze Note', () => {
  const sc = piece([note(0.5), run(0.5, 8)], { attrs: ['implicit="yes"'] });
  assert.deepEqual(ons(sc, EIGHTH).slice(0, 4), [0, 0.333, 1, 1.333]);
});

test('Wörter: Swing, Shuffle und Straight ja, Titel und Verneintes nicht', () => {
  assert.deepEqual(readSwingWord('Swing!'), { style: 'eighth', ratio: 2 / 3 });
  for (const t of ['Medium Swing', '(swung 8ths)', 'Shuffle', 'Shuffle feel', 'swingende Achtel', 'With a swing', 'Slow Blues Shuffle']) assert.equal(readSwingWord(t)?.style, 'eighth', t);
  for (const t of ['Swing 16ths', 'Sechzehntel geswingt']) assert.equal(readSwingWord(t)?.style, '16th', t);
  for (const t of ['Straight', 'straight 8ths', 'gerade Achtel', 'no swing', 'ohne Swing', 'even eighths']) assert.equal(readSwingWord(t)?.style, 'straight', t);
  assert.equal(readSwingWord('Light swing').ratio, 0.6);
  for (const t of ['Swing Low, Sweet Chariot', 'Sultans of Swing', 'Allegro', 'rit.', 'mf', '']) assert.equal(readSwingWord(t), null, t);
});

test('<sound><swing>, Wörter und gezeichnete Noten gelten ab ihrer Stelle, bis etwas anderes kommt', () => {
  const sc = piece([run(0.5, 8), sound('<first>3</first><second>1</second><swing-type>eighth</swing-type>') + run(0.5, 8), sound('<straight/>') + run(0.5, 8), says('Shuffle') + run(0.5, 8)]);
  const t = ons(sc);
  assert.deepEqual([1, 9, 17, 25].map((i) => r3(t[i] % 1)), [0.5, 0.75, 0.5, 0.667]);
  assert.equal(printedSwing(sc).ratio, 0.75);
  assert.deepEqual([1, 9, 17, 25].map((i) => r3(ons(sc, { ratio: 0.6 })[i] % 1)), [0.5, 0.6, 0.5, 0.6]); // nur die Stärke: Abschnitte bleiben
  assert.deepEqual([1, 9, 17, 25].map((i) => r3(ons(sc, { style: 'straight' })[i] % 1)), [0.5, 0.5, 0.5, 0.5]);
  const n = (type, tuplet = '') => `<metronome-note><metronome-type>${type}</metronome-type>${tuplet && '<metronome-tuplet type="start"><actual-notes>3</actual-notes><normal-notes>2</normal-notes></metronome-tuplet>'}</metronome-note>`;
  const drawn = `<direction><direction-type><metronome>${n('eighth')}${n('eighth')}<metronome-relation>equals</metronome-relation>${n('quarter', 1)}${n('eighth', 1)}</metronome></direction-type></direction>`;
  const xml = xmlOf([`${drawn}<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>210</per-minute></metronome></direction-type></direction>${run(0.5, 8)}`]);
  assert.equal(printedSwing(parseMusicXML(xml)).style, 'eighth');
  assert.equal(metronomeFromXml(xml).bpm, 210);
});

test('Nach einer Wiederholung gilt wieder, was dort steht', () => {
  const rep = '<barline location="right"><repeat direction="backward"/></barline>';
  const sc = piece([run(0.5, 8), says('Swing') + run(0.5, 8) + rep]);
  assert.deepEqual([1, 9, 17, 25].map((i) => r3(ons(sc)[i] % 1)), [0.5, 0.667, 0.5, 0.667]);
});

test('Swing und Tempowechsel zusammen: die Schläge liegen wie ohne Swing', () => {
  const sc = piece([run(0.5, 8), says('rit.') + run(0.5, 8), run(0.5, 8)]);
  const a = ons(sc), b = ons(sc, EIGHTH);
  assert.ok(sc.tempoMarks.length);
  a.forEach((t, i) => (i % 2 ? assert.ok(b[i] > t) : assert.equal(b[i], t)));
});

test('Eigene Wahl: gespeichert, geprüft, geht vor', () => {
  assert.deepEqual(normalizeDoc({ swing: { style: '16th', ratio: 0.6, x: 1 } }, { name: 'a', hash: 'b' }).swing, { style: '16th', ratio: 0.6 });
  for (const s of [null, 'eighth', { style: 'x' }, { ratio: 3 }]) assert.equal(normalizeSwing(s), null);
  const sc = piece([says('Swing') + run(0.5, 8)]);
  assert.equal(swingInUse(sc, null).style, 'eighth');
  assert.equal(swingInUse(sc, { style: 'straight' }).style, 'straight');
});

test('Umschalten beim Abspielen setzt am nächsten Anschlag fort', () => {
  let now = 0;
  const sim = new ScoreSimulator(piece([run(0.5, 8)]), null, { tempoBpm: 60, now: () => now });
  try {
    sim.start(0); now = 10; sim._tick();
    sim.setTempo(60, false, EIGHTH);
    assert.equal(sim.opts.startPerfIndex, 1);
    const queue = sim._queue;
    sim.setTempo(60, false, { ...EIGHTH });
    assert.equal(sim._queue, queue); // nichts geändert, nichts neu geplant
  } finally { sim.stop(); }
});

test('PDF: „♩ = 210  Swing! ♫ = ♩♪“ ergibt Swing in Takt 1, auch wenn nur die Noten gezeichnet sind', () => {
  const xml = xmlOf([run(1, 4), run(1, 4)]).replaceAll('</note>', '<staff>1</staff></note>'), ex = extractNotes(xml);
  const staves = [{ top: 200, bottom: 240, spacing: 10 }];
  const placed = ex.measures.map((m, i) => ({ measureIndex: i, page: 1, system: 0, box: { x0: 100 + 200 * i, x1: 300 + 200 * i, top: 180, bottom: 260 }, staves, notes: m.notes.map((n) => ({ id: n.id, staff: n.staff, rest: n.rest, x: 120 + 200 * i + 45 * n.onset, note: n })) }));
  const t = (text, x0, x1) => ({ text, x0, x1, x: (x0 + x1) / 2, y: 170, size: 12 });
  const read = (...texts) => readTempoSigns(ex, [{ texts, glyphs: [] }], placed).marks.map((m) => [m.measureIndex, m.text || m.tempo.bpm]);
  assert.deepEqual(read(t('q = 210', 60, 95), t('Swing!', 107, 143), t('ŒÂ = Œ Ç‰', 146, 190)), [[0, 210], [0, 'Swing!']]);
  assert.deepEqual(read(t('ŒÂ = Œ Ç‰', 146, 190)), [[0, 'Swing']]);
  assert.deepEqual(read(t('q = 210 Swing', 107, 190)), [[0, 210], [0, 'Swing']]);
  const signs = readTempoSigns(ex, [{ texts: [t('Swing!', 107, 143)], glyphs: [] }], placed), out = writeTempoSigns(xml, signs).xml;
  assert.match(out.replace(/>\s+</g, '><'), /<words>Swing!<\/words>[\s\S]*<swing><first>2<\/first><second>1<\/second><swing-type>eighth<\/swing-type><\/swing>/);
  assert.equal(printedSwing(parseMusicXML(out)).style, 'eighth');
  assert.equal(writeTempoSigns(out, signs).changed, 0);
});
