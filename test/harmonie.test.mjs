/**
 * Leggio – Tests für Akkorde aus den Noten: rechnen, Claudes Antwort lesen und verbinden, Griffe, Plätze auf dem Blatt.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractNotes } from '../src/omr/notes.js';
import { chordName, chordTones, gripOf, readChord, turnsOf } from '../src/score/chords.js';
import { chordAt, findChords, mergeAnswer, notesIn, notesText, printedChords, readAnswer, rolesOf } from '../src/score/harmony.js';
import { beatPlaces, ChordBand, dodge, fitting, hueOf, laneFor } from '../src/view/chordband.js';
import { guessCents, paidCents } from '../src/ui/chords.js';
import { normalizeDoc } from '../src/annot/storage.js';
import { createApi } from '../tools/api.mjs';

/** Ein Takt je Eintrag: „C4 E4 G4 | C3“ = rechts gebrochen in Vierteln, links ganze Note; „C4+E4“ klingt zusammen. */
function piece(bars, { fifths = 0, harmony = [] } = {}) {
  const note = (name, dur, staff, chord) => {
    const [, step, acc, oct] = /^([A-G])(b|#)?(\d)$/.exec(name);
    return `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step>${acc ? `<alter>${acc === 'b' ? -1 : 1}</alter>` : ''}<octave>${oct}</octave></pitch><duration>${dur}</duration><voice>${staff}</voice><staff>${staff}</staff></note>`;
  };
  const hand = (text, staff) => { const beats = text.trim().split(/\s+/); return beats.map((b) => b.split('+').map((n, i) => note(n, 8 / beats.length, staff, i > 0)).join('')).join(''); };
  const xml = bars.map((bar, i) => {
    const [r, l] = bar.split('|');
    const head = i ? '' : `<attributes><divisions>2</divisions><key><fifths>${fifths}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>`;
    return `<measure number="${i + 1}">${head}${harmony[i] || ''}${hand(r, 1)}<backup><duration>8</duration></backup>${hand(l, 2)}</measure>`;
  }).join('');
  return extractNotes(`<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list><part id="P1">${xml}</part></score-partwise>`);
}
const say = (list) => list.map((f) => `${f.from.measureIndex + 1}.${f.from.beat} ${chordName(f.chord)}`);
const CADENCE = ['E4 G4 C5 G4 | C3', 'F4 A4 C5 A4 | F2', 'F4 G4 B4 D5 | G2', 'E4 G4 C5 G4 | C3'];

test('Rechnen: gebrochene Akkorde, Wechsel im Takt, Umkehrung, Schreibweise', () => {
  const list = findChords(piece(CADENCE));
  assert.deepEqual(say(list), ['1.0 C', '2.0 F', '3.0 G7', '4.0 C']);
  assert.ok(list.every((f) => f.sure));
  assert.deepEqual(say(findChords(piece(['C4+E4+G4 C4+E4+G4 B3+D4+G4 B3+D4+G4 | C3 C3 G2 G2']))), ['1.0 C', '1.2 G']);
  assert.deepEqual(say(findChords(piece(['C4+G4+C5 C4+G4+C5 | E3']))), ['1.0 C/E']);
  assert.deepEqual(say(findChords(piece(['G4+Bb4+Eb5 G4+Bb4+Eb5 | Eb3'], { fifths: -3 }))), ['1.0 E♭']);
});

test('Gleiche Nachbarn werden einer, auch über den Taktstrich; Pausen bleiben leer', () => {
  const x = piece(['E4 G4 C5 G4 | C3', 'E4 G4 C5 G4 | C3']);
  const [f, ...rest] = findChords(x);
  assert.equal(rest.length, 0);
  assert.deepEqual([f.from, f.to], [{ measureIndex: 0, beat: 0 }, { measureIndex: 1, beat: 4 }]);
  assert.deepEqual(notesIn(x, f), [48, 64, 67, 72]);
  assert.equal(chordAt([f], { measureIndex: 1, beat: 2 }), f);
  assert.equal(chordAt([f], { measureIndex: 1, beat: 4 }), null);
  assert.deepEqual(findChords({ measures: [{ index: 0, timeSig: [4, 4], keyFifths: 0, lenBeats: 4, notes: [] }] }), []);
});

test('Demostücke: jeder Takt bekommt einen Akkord', async () => {
  for (const name of ['demo-minuet', 'demo-wiegenlied', 'demo-rondo']) {
    const x = extractNotes(await readFile(new URL(`../samples/${name}.musicxml`, import.meta.url), 'utf8')), list = findChords(x);
    for (const m of x.measures) if (m.notes.some((n) => !n.rest)) assert.ok(list.some((f) => f.from.measureIndex <= m.index && f.to.measureIndex >= m.index), `${name}, Takt ${m.index + 1}`);
  }
});

test('Gedruckte Akkordnamen gelten, einzelne Verleser nicht', () => {
  const h = (step, kind) => `<harmony><root><root-step>${step}</root-step></root><kind>${kind}</kind></harmony>`;
  assert.deepEqual(say(printedChords(piece(CADENCE, { harmony: [h('A', 'minor'), '', h('G', 'dominant'), ''] }))), ['1.0 Am', '3.0 G7']);
  assert.equal(printedChords(piece(CADENCE, { harmony: [h('A', 'minor')] })), null);
  assert.equal(printedChords(piece(CADENCE)), null);
});

test('Claudes Antwort: Unbrauchbares fällt weg, geänderte Takte werden wieder gerechnet', () => {
  const x = piece(CADENCE), auto = findChords(x);
  assert.match(notesText(x)[0], /^T1 \(4\/4, Vorzeichen 0\) \| R 0:E4=1 1:G4=1 2:C5=1 3:G4=1 \| L 0:C3=4$/);
  assert.match(notesText(x)[1], /^T2 R /);
  const bars = readAnswer(['T1 0:Cmaj7 2:Am7', 'T2 0:F', 'T3 0:Quatsch 9:G', 'T4 0:Am', 'T99 0:C', 'Hier die Akkorde:'], x);
  assert.deepEqual(bars.map((b) => b && b.slice(1)), [[[0, 'Cmaj7'], [2, 'Am7']], [[0, 'F']], null, [[0, 'Am']]]);
  const { list, stale } = mergeAnswer(bars, x, auto);
  assert.deepEqual(say(list), ['1.0 Cmaj7', '1.2 Am7', '2.0 F', '3.0 G7', '4.0 Am']);
  assert.deepEqual(list.map((f) => f.sure), [true, false, true, true, false]); // sicher = Rechnung nennt denselben Grundton
  assert.equal(stale, 1);
  const y = piece(['E4 G4 C5 G4 | C3', 'D4 F4 A4 F4 | D3', ...CADENCE.slice(2)]), late = mergeAnswer(bars, y, findChords(y));
  assert.deepEqual([late.stale, say(late.list)[2]], [2, '2.0 Dm']);
  assert.deepEqual(mergeAnswer([], x, auto).list.map((f) => f.chord), auto.map((f) => f.chord));
});

test('Griff: Bei einer Umkehrung liegt ihr Ton ganz unten, der Bass links nur auf Wunsch', () => {
  const grip = (name, turn, bass) => gripOf(readChord(name), turn, bass).map((n) => n.midi);
  assert.deepEqual([0, 1, 2].map((t) => grip('C', t)), [[60, 64, 67], [64, 67, 72], [55, 60, 64]]);
  assert.deepEqual([0, 1, 2].map((t) => grip('C', t, true)), [[48, 60, 64, 67], [48, 64, 67, 72], [48, 55, 60, 64]]);
  assert.equal(turnsOf(readChord('Cm7')), 4);
  assert.deepEqual([grip('C/E', 0, true)[0], grip('C/E')[0]], [40, 60]);
  assert.deepEqual(grip('C/D', 1), [50, 64, 67, 72]); // fremder Bass ist immer dabei
  assert.deepEqual(gripOf(readChord('N.C.')), []);
  for (const root of 'CDEFGAB') for (const kind of ['', 'm7b5', '6', '9', '13', 'sus4']) {
    const chord = readChord(root + kind), tones = chordTones(chord);
    tones.forEach((pc, t) => {
      const keys = grip(root + kind, t), both = grip(root + kind, t, true);
      assert.equal(keys[0] % 12, pc, `${root}${kind}, Umkehrung ${t}`);
      assert.ok(keys.at(-1) - keys[0] < 12 && both[0] < both[1] && both[0] % 12 === tones[0]);
      assert.deepEqual([both.slice(1), keys.every((n, i) => !i || n > keys[i - 1])], [keys, true]);
    });
  }
  assert.deepEqual(rolesOf(readChord('C'), [48, 62, 64]).map((n) => n.role), ['root', null, 'third']);
});

test('Plätze: alle Namen einer Zeile auf einer Höhe, möglichst frei von Noten', () => {
  const line = { sp: 6, top: 100, bottom: 200, gap: [124, 176], room: [0, 260], hit: () => false };
  const names = [0, 1, 2, 3].map((i) => ({ x: i * 100, w: 30, x1: i * 100 + 90 }));
  assert.deepEqual(['under', 'over', 'between'].map((p) => laneFor(line, names, 12, p)), [206, 82, 144]);
  // Eine tiefe Note unter dem ersten Namen: Die ganze Zeile rückt darunter
  const y = laneFor({ ...line, hit: (x0, y0, x1, y1) => x0 < 40 && y0 < 215 && y1 > 200 }, names, 12, 'under');
  assert.ok(y >= 215 && y < 220, String(y));
  // Alles voll: so nah wie möglich an der Zeile
  assert.equal(laneFor({ ...line, hit: () => true }, names, 12, 'under'), 206);
  // Kurzer Akkord mit langem Namen: Er wird zum Strich, wenn der nächste selbst Platz hat, sonst weicht der nächste
  assert.deepEqual(fitting([{ x: 0, w: 30, x1: 10 }, { x: 10, w: 28, x1: 40 }, { x: 40, w: 30, x1: 80 }], 2), [false, true, true]);
  assert.deepEqual(fitting([{ x: 0, w: 30, x1: 10 }, { x: 10, w: 28, x1: 20 }, { x: 40, w: 30, x1: 80 }], 2), [true, false, true]);
});

test('Ausweichen: Nur der Name auf den Noten rückt, ohne Platz dorthin, wo am wenigsten steht', () => {
  const line = { sp: 6, top: 100, bottom: 200, gap: null, room: [0, 300], near: [false, true], hit: () => false };
  const names = [0, 1, 2].map((i) => ({ x: i * 100, w: 30, x1: i * 100 + 90 })), black = (l, t, r, b) => (x0, y0, x1, y1) => x0 < r && x1 > l && y0 < b && y1 > t;
  assert.deepEqual(dodge(line, names, 210, 12, 'under'), names.map((n) => ({ x: n.x, y: 210 })));
  // Tiefe Note unter dem zweiten Namen: er allein geht darunter
  const [a, b, c] = dodge({ ...line, hit: black(95, 200, 140, 226) }, names, 210, 12, 'under');
  assert.deepEqual([a.y, c.y, b.x], [210, 210, 100]);
  assert.ok(b.y + 12 * 0.1 >= 226 && b.y < 232, String(b.y));
  // Nur sein Anfang liegt auf einem Hals: ein Stück nach rechts, die Höhe bleibt
  const [, side] = dodge({ ...line, hit: black(95, 150, 102, 290) }, names, 210, 12, 'under');
  assert.ok(side.y === 210 && side.x > 102 && side.x <= 112);
  // Nie über die Mitte zur Nachbarzeile
  const [, near] = dodge({ ...line, room: [0, 240], hit: black(95, 200, 140, 226), ink: () => 0.5 }, names, 210, 12, 'under');
  assert.equal(near.y, 210);
  // Alles voll: weg von den Noten, notfalls auf die dünne Klammer
  const [, thin] = dodge({ ...line, hit: () => true, ink: (x0, y0) => (y0 < 220 ? 0.4 : 0.05) }, names, 210, 12, 'under');
  assert.ok(thin.y >= 218 && thin.y < 224, String(thin.y));
});

test('Zeile aus zwei Seiten: neu setzen, sobald die zweite gezeichnet ist', () => {
  const band = new ChordBand(), drawn = [];
  band.draw = (page) => drawn.push(page);
  band.layers = [{ pages: [1, 2], ready: false }, { pages: [3], ready: true }];
  for (const page of [2, 3, 4]) band.pageDrawn(page);
  assert.deepEqual(drawn, [2]);
});

test('Farben: gleicher Grundton gleich, auch bei anderer Schreibweise; zwölf verschiedene', () => {
  const hue = (name) => hueOf(readChord(name));
  assert.equal(hue('C#m7'), hue('Db'));
  assert.equal(new Set(['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'].map(hue)).size, 12);
});

test('Schläge im Takt: nach den Notenplätzen, sonst gleichmäßig', () => {
  const n = (onset, defaultX) => ({ onset, defaultX });
  const m = { lenBeats: 4, widthTenths: 200, notes: [n(0, 40), n(1, 60), n(2, 140)] };
  assert.equal(beatPlaces(m).first, 0.2);
  assert.deepEqual([0, 1, 1.5, 3].map((b) => +beatPlaces(m).of(b).toFixed(3)), [0.2, 0.3, 0.5, 0.85]);
  const even = beatPlaces({ ...m, notes: [n(0, null)] });
  assert.ok(even.first < 0.1 && Math.abs(even.of(2) - 0.5) < 0.05);
});

test('Kosten: vorher geschätzt, hinterher aus dem Verbrauch', () => {
  assert.ok(Math.abs(paidCents({ input_tokens: 10000, output_tokens: 2000 }) - 4) < 1e-9);
  assert.equal(paidCents(undefined), 0);
  assert.ok(guessCents(Array(100).fill('x'.repeat(200))) > guessCents(Array(20).fill('x'.repeat(200))));
});

test('Beim Stück gespeichert: Claudes Akkorde überstehen das Laden, Kaputtes nicht', () => {
  const chords = { model: 'claude-sonnet-5-6', bars: [['abc', [0, 'C']], null] };
  assert.deepEqual(normalizeDoc({ chords }).chords, chords);
  assert.equal('chords' in normalizeDoc({ chords: { bars: 'x' } }), false);
});

test('POST /api/chords: ein Aufruf mit Sonnet, Unbrauchbares wird abgelehnt', async () => {
  const calls = [], answer = { bars: ['T1 0:C'] };
  const stream = (p) => { calls.push(p); return { finalMessage: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 5 }, model: p.model }) }; };
  const client = { messages: { stream }, beta: { messages: { stream } } };
  const api = createApi('.', { cfgDir: await mkdtemp(join(tmpdir(), 'leggio-akkorde-')), anthropicClient: client });
  const server = createServer((req, res) => api(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/chords`, { method: 'POST', headers: { 'X-Leggio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const r = await post({ lines: ['T1 R 0:C4=4 | L'], model: 'claude-opus-5-6' });
    assert.equal(r.status, 200);
    const out = await r.json();
    assert.deepEqual([out.data, out.usage.output_tokens], [answer, 5]);
    assert.equal(calls[0].model, 'claude-sonnet-5-6');
    assert.equal(calls[0].output_config.effort, 'medium');
    assert.match(calls[0].messages[0].content[0].text, /\nT1 R 0:C4=4 \| L$/);
    assert.deepEqual(await Promise.all([{}, { lines: [] }, { lines: [1] }, { lines: Array(1501).fill('a') }].map(async (b) => (await post(b)).status)), [400, 400, 400, 413]);
    assert.equal(calls.length, 1);
  } finally { server.close(); }
});
