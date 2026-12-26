// Eine exportierte PDF allein lesen, ohne Leseprogramm: Notenzeilen, Takte, Köpfe und Notenwerte aus nachgebauten Zeichen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { currentReading } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';
import { dropProven } from '../src/omr/printcheck.js';
import { readHeads } from '../src/omr/printhead.js';
import { addSigns, partialBars, readAlone } from '../src/omr/printengine.js';
import { inkText } from '../src/omr/printread.js';
import { numberBars } from '../src/omr/printskeleton.js';
import { borrowMeasures } from '../src/omr/secondreader.js';
import { applyManyReadings, readingToText } from '../src/score/takt.js';
import { Blatt, S } from './helfer/stichel.mjs';

/** Seiten lesen; `takt(i)` nennt die Stimmen von oben nach unten: „D5/4 G4/8 | G3/2.“ */
const lies = (...blaetter) => {
  const pages = blaetter.map((b, i) => b.seite(i + 1)), r = readAlone(pages.map((p) => p.analysis), pages.map((p) => p.glyphs));
  return r && { ...r, pages, takt: (mi) => readingToText(currentReading(r.xml, r.extracted, mi)).split('\n').map((l) => l.replace(/^Zeile \d+, Stimme \d+: /, '')).join(' | ') };
};
const melodie = (zeit = [4, 4], o = {}) => new Blatt({ zeilen: ['G'], ...o }).zeit(170, ...zeit);
const vorzeichen = (b, k, x, alter, ...toene) => toene.forEach((t, i) => b.push({ type: 'accidental', alter, x: x + 14 * i, y: b.y(k, t), w: 14, size: 4 * S }));

test('Klavier im 3/4-Takt: zwei Zeilen, ein Instrument, Vorzeichnung gilt, jeder Takt belegt', () => {
  const b = new Blatt();
  vorzeichen(b, 0, 170, 1, 'F5'); vorzeichen(b, 1, 170, 1, 'F3');
  b.zeit(210, 3, 4).strich(600).strich(1100).strich(1700);
  b.noten(0, 260, 'D5/4 [G4/8 A4/8 B4/8 C5/8]'); b.noten(1, 260, 'G3+B3/2.', { hoch: false });
  b.noten(0, 640, 'F5/2 rest/4'); b.noten(1, 640, 'D3/4 D3/4 D3/4', { hoch: false });
  b.noten(0, 1140, 'E5/4. D5/8 C#5/4'); b.noten(1, 1140, 'A2/2.');
  const r = lies(b);
  assert.deepEqual([r.extracted.parts.map((p) => p.staves), r.extracted.measures.map((m) => m.timeSig.join('/'))], [[2], ['3/4', '3/4', '3/4']]);
  assert.deepEqual([0, 1, 2].map(r.takt), ['D5/4 G4/8 A4/8 B4/8 C5/8 | [G3 B3]/2.', 'F#5/2 rest/4 | D3/4 D3/4 D3/4', 'E5/4. D5/8 C#5/4 | A2/2.']);
  assert.deepEqual(r.covered, [true, true, true]);
});

test('Geht der Taktstrich nicht durch, sind es zwei Instrumente; jede Zeile hat ihre eigene Tonart', () => {
  const b = new Blatt({ zeilen: ['G', 'C'] }).zeit(210, 2, 4).strich(700, { durch: false }).strich(1700, { durch: false });
  vorzeichen(b, 0, 170, 1, 'F5');
  b.noten(0, 260, 'F5/4 G5/4'); b.noten(1, 260, 'F4/2'); b.noten(0, 740, 'A4/2'); b.noten(1, 740, 'E4/4 F4/4');
  const r = lies(b);
  assert.deepEqual(r.extracted.parts.map((p) => p.staves), [1, 1]);
  assert.deepEqual([0, 1].map(r.takt), ['F#5/4 G5/4 | F4/2', 'A4/2 | E4/4 F4/4']);
});

test('Notenlinien, die das Programm Takt für Takt zieht, sind eine Zeile; eine Tabulatur darunter zählt nicht', () => {
  const b = melodie([2, 4], { linien: [[100, 700], [700, 1700]] }).strich(700).strich(1700);
  b.noten(0, 260, 'C5/4 D5/4'); b.noten(0, 740, 'E5/4 F5/4');
  for (let i = 0; i < 6; i++) b.linie(100, 600 + i * 20, 1700, 600 + i * 20, 1.5);
  const r = lies(b);
  assert.equal(r.pages[0].analysis.staves.length, 1);
  assert.deepEqual([0, 1].map(r.takt), ['C5/4 D5/4', 'E5/4 F5/4']);
});

test('Ohne sichere Taktstriche liest Leggio nicht allein: Ein Leseprogramm muss her', () => {
  const b = melodie([2, 4]);
  b.noten(0, 260, 'C5/4 D5/4'); b.noten(0, 740, 'E5/2');
  assert.equal(lies(b), null);
});

test('Wiederholung aus zwei dicken Strichen, Auftakt davor und danach; Pausen, die niemand druckt, fehlen nicht', () => {
  // Alte LilyPond-Ausgaben: „:||:“ ist ein dicker Doppelstrich ohne dünnen; der Takt ist auf beide Seiten verteilt
  const b = new Blatt().zeit(170, 3, 4).strich(500).strich(900).strich(1300, { dick: 0.45 * S }).strich(1300 + 0.8 * S, { dick: 0.45 * S }).strich(1700);
  b.doppelpunkt(1285).doppelpunkt(1335);
  b.noten(0, 260, 'G4/4'); // links steht im Auftakt nichts
  b.noten(0, 540, 'C5/2.'); b.noten(1, 540, 'C3/2.');
  b.noten(0, 940, 'E5/2'); b.noten(1, 940, 'C3/2');
  b.noten(0, 1380, 'D5/4'); b.noten(1, 1380, 'G2/4');
  const r = lies(b), m = r.extracted.measures;
  assert.equal(m.length, 4);
  assert.deepEqual(r.covered, [true, true, true, true]);
  assert.deepEqual(m.map((t) => t.lenBeats), [1, 3, 2, 1]);
  const xml = r.xml.split('<measure ').slice(1);
  assert.match(xml[2], /direction="backward"/);
  assert.match(xml[3], /direction="forward"/);
});

test('Triole ohne Klammer: Die 3 steht am Balken oder an den Köpfen, und ohne Ziffer geht es nur so auf', () => {
  const b = melodie([2, 4]).strich(600).strich(1100).strich(1700);
  b.noten(0, 260, '[C5/8 D5/8 E5/8]', { faktor: 2 / 3 }); b.noten(0, 350, 'F5/4');
  b.push({ type: 'digit', value: 3, text: true, x: 290, y: 225, w: 10, size: 26 });
  b.noten(0, 640, '[C5/8 D5/8 E5/8]', { faktor: 2 / 3 }); b.noten(0, 730, 'F5/4');
  b.push({ type: 'digit', value: 3, text: true, x: 670, y: 350, w: 10, size: 26 });
  b.noten(0, 1140, '[C5/8 D5/8 E5/8]', { faktor: 2 / 3 }); b.noten(0, 1230, 'F5/4');
  const r = lies(b);
  for (const i of [0, 1, 2]) assert.equal(r.takt(i), r.takt(0), `Takt ${i + 1}`);
  assert.deepEqual(r.extracted.measures[0].notes.map((n) => Math.round(n.onset * 100) / 100), [0, 0.33, 0.67, 1]);
  assert.deepEqual(r.covered, [true, true, true]);
});

test('Quartole über den ganzen 3/4-Takt gegen drei Viertel: Jede Note dauert drei Sechzehntel', () => {
  const b = new Blatt().zeit(170, 3, 4).strich(900).strich(1700);
  b.noten(0, 260, '[C5/8 D5/8 E5/8 F5/8]', { faktor: 3 / 2, viertel: 160 }); b.noten(1, 260, 'C3/4 D3/4 E3/4', { viertel: 160 });
  b.push({ type: 'digit', value: 4, text: true, x: 450, y: 215, w: 10, size: 26 });
  b.noten(0, 940, 'C5/2.'); b.noten(1, 940, 'C3/2.');
  const r = lies(b);
  assert.deepEqual(r.covered, [true, true]);
  assert.deepEqual(r.extracted.measures[0].notes.filter((n) => n.staff === 0).map((n) => n.onset), [0, 0.75, 1.5, 2.25]);
});

test('Ein zu voller Takt wird eingetragen, bleibt aber zur Durchsicht offen', () => {
  const b = melodie([2, 4]).strich(900).strich(1700);
  b.noten(0, 260, 'C5/4 D5/4 E5/4'); b.noten(0, 940, 'C5/2');
  const r = lies(b);
  assert.deepEqual([r.covered, r.reads[0].doubt, r.takt(0)], [[false, true], 'long', 'C5/4 D5/4 E5/4']);
});

test('Schlüsselwechsel hinter der letzten Note gilt ab dem nächsten Takt, einer mitten im Takt ab seiner Stelle', () => {
  const b = melodie([2, 4], { zeilen: ['F'] }).strich(700).strich(1200).strich(1700);
  b.noten(0, 260, 'C3/4 E3/4'); b.schluessel(0, 640, 'G', 0.8 * 4 * S);
  b.noten(0, 740, 'C5/4'); b.schluessel(0, 850, 'F', 0.8 * 4 * S); b.noten(0, 900, 'C3/4'); b.noten(0, 1240, 'G2/2');
  const r = lies(b);
  assert.deepEqual([0, 1, 2].map(r.takt), ['C3/4 E3/4', 'C5/4 C3/4', 'G2/2']);
  assert.deepEqual(r.covered, [true, true, true]);
  assert.deepEqual(r.extracted.measures.map((m) => m.clefs[0].sign), ['F', 'G', 'F']);
});

test('Schlüsselwechsel neben Pausen: hinter der letzten erst ab dem nächsten Takt, dazwischen ab der Note', () => {
  const b = new Blatt().zeit(170, 2, 4).strich(700).strich(1200).strich(1700);
  b.noten(0, 260, 'C5/4 D5/4'); b.noten(1, 260, 'rest/2'); b.schluessel(1, 640, 'G', 0.8 * 4 * S);
  b.noten(0, 740, 'E5/2'); b.noten(1, 740, 'rest/4'); b.schluessel(1, 800, 'F', 0.8 * 4 * S); b.noten(1, 860, 'C3/4');
  b.noten(0, 1240, 'C5/2'); b.noten(1, 1240, 'C3/2');
  const r = lies(b);
  assert.deepEqual([0, 1, 2].map(r.takt), ['C5/4 D5/4 | rest/2', 'E5/2 | rest/4 C3/4', 'C5/2 | C3/2']);
  assert.deepEqual(r.extracted.measures.map((m) => m.clefs[1].sign), ['F', 'G', 'F']);
  assert.equal(readHeads(r.extracted, r.pages.map((p) => p.analysis), r.placed, r.pages.map((p) => p.glyphs)), null); // es gibt nichts mehr zu berichtigen
});

test('Taktnummern wie im Druck: Auftakt 0, geteilte Takte und zweite Klammern zählen nicht doppelt', () => {
  /** laengen: Viertel je Takt im 3/4; „:“ dahinter heißt Wiederholung; zahlen: Taktindex → gedruckte Zahl */
  const nummern = (laengen, zahlen = {}) => {
    const bars = laengen.split(' ').map((t) => ({ lenBeats: parseFloat(t), timeSig: [3, 4] }));
    const xml = `<score-partwise><part id="P1">${laengen.split(' ').map((t) => `<measure number="?">${t.endsWith(':') ? '<barline location="right"><repeat direction="backward"/></barline>' : ''}</measure>`).join('')}</part></score-partwise>`;
    const out = numberBars(xml, { measures: bars }, Object.entries(zahlen).map(([i, n]) => ({ measureIndex: +i, printed: n })));
    return [...out.matchAll(/<measure number="(-?\d+)"( implicit="yes")?/g)].map((m) => m[1] + (m[2] ? '*' : '')).join(' ');
  };
  assert.equal(nummern('3 3 3'), '1 2 3');
  assert.equal(nummern('1 3 2: 1 3'), '0* 1 2 2 3');
  assert.equal(nummern('1 3 2: 1 3 3', { 4: 5, 5: 6 }), '1 2 3 4 5 6'); // diese Ausgabe zählt jeden Strich
  assert.equal(nummern('3 3 3: 3 3', { 1: 2, 4: 4 }), '1 2 3 3 4'); // zweite Klammer
  assert.equal(nummern('3 3 3 3: 3 3 3', { 1: 2, 6: 5 }), '1 2 3 4 3 4 5'); // zwei Takte je Klammer
  assert.equal(nummern('3 3 3 3', { 0: 20, 2: 22 }), '20 21 22 23'); // Ausschnitt
  assert.equal(nummern('3 3 3 3', { 1: 14, 3: 9 }), '1 2 3 4'); // keine Taktzahlen
});

test('Ein weiterer Satz beginnt nach dem Schlussstrich in einer eingerückten Zeile', () => {
  const blatt = (o, ...toene) => { const b = melodie([2, 4], o).strich(900); toene.forEach((t, i) => b.noten(0, i ? 940 : 320, t)); return b; };
  const ende = (b) => b.strich(1690, { dick: 0.45 * S }).strich(1682);
  const r = lies(blatt({}, 'C5/2', 'D5/2').strich(1700), ende(blatt({}, 'E5/2', 'F5/2')), ende(blatt({ links: 160 }, 'G5/2', 'C5/2')));
  assert.deepEqual(r.extracted.measures.map((m) => !!m.movement), [false, false, false, false, true, false]);
  assert.deepEqual(r.extracted.measures.map((m) => m.number), ['1', '2', '3', '4', '5', '6']);
});

test('Ein Takt, der sich nicht lesen lässt, ist so lang wie die Taktart', () => {
  const b = melodie([3, 8]).strich(900).strich(1700);
  b.noten(0, 260, 'C5/8 D5/8 E5/8'); b.noten(0, 940, '~C5/16 ~D5/16 ~E5/16');
  const r = lies(b);
  assert.deepEqual([r.covered, r.extracted.measures.map((m) => m.lenBeats)], [[true, false], [1.5, 1.5]]);
});

test('Haltebogen, Vorschlag und Punktierung über den Taktstrich', () => {
  const b = melodie([3, 4]).strich(900).strich(1700);
  const [, g] = b.noten(0, 260, 'C5/4 E5/2'); b.noten(0, 940, '~D5/8 E5/4. F5/8 G5/4');
  b.push({ type: 'curve', x: g.x + 1.3 * S, y: g.y - 0.8 * S, x1: 960, y1: g.y - 0.8 * S, up: true });
  const r = lies(b);
  assert.equal(r.extracted.measures[1].notes.filter((n) => n.grace).length, 1);
  assert.deepEqual(r.covered, [true, true]);
});

test('Haltebogen, der schon vor den Vorzeichen des nächsten Akkords endet', () => {
  const b = melodie([2, 4]).strich(700).strich(1700);
  vorzeichen(b, 0, 440, 1, 'C5'); vorzeichen(b, 0, 770, 1, 'A4', 'C5');
  const [, c] = b.noten(0, 260, 'E5/4 C5/4', { viertel: 200 }); b.noten(0, 820, 'A4+C5/2');
  b.push({ type: 'curve', x: c.x + 1.4 * S, y: c.y - 0.5 * S, x1: 762, y1: c.y - 0.5 * S, up: true });
  const r = lies(b), tied = r.reads.map((x) => x.reading.staves[0].voices[0].filter((n) => n.tie !== 'none').map((n) => [n.pitch, n.tie]));
  assert.deepEqual(tied, [[['C#5', 'start']], [['C#5', 'stop']]]);
  assert.deepEqual(r.covered, [true, true]);
});

test('Sextole über beide Zeilen: Die 6 steht jenseits der Köpfe, aber genau über der Mitte', () => {
  const b = new Blatt().zeit(170, 2, 4).strich(1000).strich(1700), mitte = (b.zeilen[0].top + 4 * S + b.zeilen[1].top) / 2, x = (i) => 260 + 50 * i, W = 1.25 * S;
  const stiel = [];
  ['A2', 'C3', 'E3', 'C5', 'E5', 'A5'].forEach((ton, i) => {
    const k = i < 3 ? 1 : 0, y = b.y(k, ton), sx = k ? x(i) + W - 0.5 : x(i) + 0.5;
    b.push({ type: 'head', shape: 'head', x: x(i), y, w: W, size: 4 * S }); b.linie(sx, y, sx, k ? mitte : mitte + 12); stiel.push(sx);
    if (ton === 'A5') b.linie(x(i) - 4, b.zeilen[0].top - S, x(i) + W + 4, b.zeilen[0].top - S, 1.5);
  });
  for (const d of [0, 12]) b.push({ type: 'beam', x: stiel[0], y: mitte + d, x1: stiel[5], y1: mitte + d, w: stiel[5] - stiel[0], h: 8 });
  b.push({ type: 'digit', value: 6, text: true, x: (stiel[0] + stiel[5]) / 2 - 5, y: b.zeilen[0].top - 3 * S, w: 10, size: 26 });
  b.noten(0, 640, 'C5/4'); b.noten(1, 640, 'C3/4');
  b.noten(0, 1040, 'C5/4 D5/4'); b.noten(1, 1040, 'C3/4 D3/4');
  const r = lies(b);
  assert.deepEqual(r.extracted.measures[0].notes.filter((n) => !n.rest && n.onset < 0.99).map((n) => Math.round(n.onset * 6)).sort(), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(r.covered, [true, true]);
});

test('Bindebögen: auch von einem Ton zum selben Ton, wenn anderes dazwischen liegt; ein unklarer Bogen kostet die übrigen nicht', () => {
  const b = melodie([4, 4]).strich(900).strich(1700);
  const n = b.noten(0, 260, 'C5/4 D5/4 C5/4 E5/4', { hoch: false }), m = b.noten(0, 940, 'G4/4 F4/4 A4/4 A4/4', { hoch: true });
  const bogen = (p, q, dy = 1) => b.push({ type: 'curve', x: p.x + 10, y: p.y - dy * S, x1: q.x + 10, y1: q.y - dy * S, up: true });
  bogen(n[0], n[2]); bogen(m[0], m[1]); bogen(m[2], m[3], 4.4); // der letzte liegt an den Hälsen: kein Haltebogen
  b.push({ type: 'curve', x: 1150, y: 200, x1: 1190, y1: 190, up: true });
  const r = lies(b), ton = new Map(r.extracted.measures.flatMap((t) => t.notes.map((o) => [o.id, o.step])));
  assert.deepEqual(r.extracted.measures.map((t) => t.notes.flatMap((o) => (o.slurs || []).filter((x) => x.type === 'start').map((x) => o.step + ton.get(x.other)))), [['CC'], ['GF', 'AA']]);
  assert.equal(r.extracted.measures[1].notes.some((o) => o.tieStart), false);
});

test('Pedal, Tenuto, Triller und Tempo kommen aus der PDF dazu, ohne eine Note zu ändern', () => {
  const b = new Blatt().zeit(170, 2, 4).strich(900).strich(1700);
  const [a] = b.noten(0, 260, 'C5/4 D5/4'); b.noten(1, 260, 'C3/2'); b.noten(0, 940, 'E5/2'); const [c] = b.noten(1, 940, 'G2/2');
  const unten = b.unten + 3 * S, zeichen = (name, x, w) => b.push({ type: 'sign', name, x, y: unten, w, size: 4 * S });
  zeichen('pedal.Ped', 255, 48); zeichen('pedal.*', c.x, 20);
  b.push({ type: 'sign', name: 'scripts.tenuto', x: a.x + 0.3 * S, y: a.y + S, w: 9, size: 4 * S });
  b.push({ type: 'sign', name: 'scripts.trill', x: a.x, y: a.y - 5 * S, w: 20, size: 4 * S });
  const r = lies(b), xml = addSigns(r.xml, r.extracted, r.pages, r.placed);
  assert.equal(xml.match(/<ornaments>\s*<trill-mark/g)?.length, 1);
  assert.deepEqual([(xml.match(/<pedal[^>]*type="start"/g) || []).length, (xml.match(/<pedal[^>]*type="stop"/g) || []).length, (xml.match(/<tenuto/g) || []).length], [1, 1, 1]);
  assert.equal((xml.match(/<note/g) || []).length, (r.xml.match(/<note/g) || []).length);
  assert.equal(addSigns(xml, r.extracted, r.pages, r.placed), xml, 'ein zweiter Lauf ändert nichts');
});

test('Überschneiden sich zwei Stimmen mit gleicher Halsrichtung, bleibt der Takt trotz Lesung offen', () => {
  // Zwei Halbe im 3/4-Takt gehen nur auf, wenn die zweite mitten in der ersten anfängt und die Pausen fehlen
  const b = new Blatt().zeit(170, 3, 4).strich(1000).strich(1700);
  b.noten(0, 260, 'C5/2'); b.noten(0, 350, 'E5/2'); b.noten(1, 260, 'C3/4 D3/4 E3/4'); b.noten(0, 1040, 'C5/4 D5/4 E5/4'); b.noten(1, 1040, 'C3/2.');
  const r = lies(b);
  assert.deepEqual([r.covered, r.reads[0].doubt, !!r.reads[0].reading], [[false, true], 'crossing', true]);
});

test('Gehaltene Brechung: Jeder Ton des Laufs klingt bis zum Akkord weiter', () => {
  const b = new Blatt().zeit(170, 4, 4).strich(1100).strich(1700), v = 400;
  b.noten(0, 330, '[C5/32 E5/32 G5/32 B5/32]', { hoch: false, viertel: v });
  // Dieselben Köpfe noch einmal mit Hals nach oben: jeder Wert reicht bis zum Ende der Gruppe
  ['C5/8', 'E5/16.', 'G5/16', 'B5/32'].forEach((wort, i) => b.noten(0, 330 + (i * v) / 8, wort));
  b.noten(0, 260, 'rest/8'); b.noten(0, 530, 'C5+E5+G5+B5/4'); b.noten(0, 800, 'C5+E5+G5+B5/2');
  b.noten(1, 260, 'C3/4 D3/4 E3/2', { viertel: 270 }); b.noten(0, 1140, 'C5/1'); b.noten(1, 1140, 'C3/1');
  const r = lies(b), at = (step) => r.extracted.measures[0].notes.filter((n) => n.staff === 0 && !n.rest && n.step === step && n.onset < 1).map((n) => [n.onset, n.dur]).sort((p, q) => p[1] - q[1]);
  assert.deepEqual(r.reads[0].problems, []);
  assert.deepEqual([at('C'), at('E'), at('G'), at('B')], [[[0.5, 0.125], [0.5, 0.5]], [[0.625, 0.125], [0.625, 0.375]], [[0.75, 0.125], [0.75, 0.25]], [[0.875, 0.125], [0.875, 0.125]]]);
  assert.deepEqual(r.covered, [true, true]);
});

test('Klein gestochene Kadenz hinter einer Ganzen: Jede Note zählt, der Takt wird länger; ein kurzer Nachschlag nicht', () => {
  const b = new Blatt().zeit(170, 4, 4).strich(1300).strich(1700);
  b.noten(0, 260, 'A5/1'); b.noten(1, 260, 'G2+B2/1');
  'G5 F5 E5 D5 F5 C5 B4 D5 A4 G4'.split(' ').forEach((t, i) => b.noten(0, 420 + 60 * i, `~${t}/8`)); b.noten(0, 1060, '~F4/4');
  for (const [k, ton] of ['C5', 'C3'].entries()) b.noten(k, 1330, Array(8).fill(`${ton}/8`).join(' '));
  const r = lies(b), m = r.extracted.measures[0];
  assert.deepEqual(r.covered, [true, true]);
  assert.deepEqual([m.free, m.lenBeats, m.notes.filter((n) => n.grace).length], [true, 10, 0]);
  assert.deepEqual(m.notes.filter((n) => n.staff === 0 && !n.rest).map((n) => n.onset), [0, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9]);
  assert.equal(r.extracted.measures[1].lenBeats, 4);
  assert.deepEqual(r.placed[0].notes.filter((n) => !n.rest && n.check !== 'ok'), [], 'jede Note liegt auf ihrem Kopf');
});

test('Offener Takt: Köpfe, Werte und Hälse stehen trotzdem fest und gehen als Text an Claude', () => {
  const b = melodie([3, 4]).strich(1000).strich(1700);
  vorzeichen(b, 0, 400, 1, 'F5');
  b.noten(0, 260, 'C5/2'); b.noten(0, 350, 'E5/2'); b.noten(0, 440, 'F5/8'); b.noten(0, 1040, 'C5/4 D5/4 E5/4');
  const r = lies(b);
  assert.deepEqual(r.covered, [false, true]);
  assert.match(inkText(r.reads[0].ink), /^Staff 1: \d+% C5 half stem up; \d+% E5 half stem up; \d+% F#5 eighth stem up/);
});

test('Tremolo zwischen zwei Halben: Jede klingt halb so lang, wie sie aussieht', () => {
  const b = melodie([2, 4]).strich(900).strich(1700);
  const [c, e] = b.noten(0, 260, 'C5/2 E5/2', { faktor: 1 / 2, viertel: 200 }); b.noten(0, 940, 'C5/4 D5/4');
  for (const d of [0, 12, 24]) b.push({ type: 'beam', x: c.hals, y: c.ende + d, x1: e.hals, y1: e.ende + d, w: e.hals - c.hals, h: 8 });
  const r = lies(b);
  assert.deepEqual(r.covered, [true, true]);
  assert.deepEqual(r.extracted.measures[0].notes.map((n) => [n.onset, n.dur]), [[0, 1], [1, 1]]);
});

test('8vb unter der Zeile: eine Oktave tiefer, bis die Linie endet', () => {
  const b = melodie([3, 4], { zeilen: ['F'] }).strich(900).strich(1700), y = b.unten + 4 * S;
  b.noten(0, 260, 'C3/4 D3/4 E3/4'); b.noten(0, 940, 'C3/2.');
  b.push({ type: 'ottava', value: -1, x: 255, y, w: 40, size: 40 }, { ...b.marks[0], x: 300, y: y - 4, x1: 372, y1: y - 4, dashed: true });
  b.linie(372, y - 4, 372, y - 16);
  assert.equal(lies(b).takt(0), 'C2/4 D2/4 E3/4');
});

test('Zwei Seiten: Schlüssel, Tonart und Taktart gelten weiter, eine kleine Ossia-Zeile ist kein eigenes System', () => {
  const a = melodie([2, 4]).strich(900).strich(1700), b = new Blatt({ zeilen: ['G'] }).strich(900).strich(1700);
  a.noten(0, 260, 'C5/4 D5/4'); a.noten(0, 940, 'E5/2'); b.noten(0, 260, 'F5/4 G5/4'); b.noten(0, 940, 'C5/2');
  for (let i = 0; i < 5; i++) b.linie(900, 150 + i * 10, 1300, 150 + i * 10, 1);
  const r = lies(a, b);
  assert.deepEqual([0, 1, 2, 3].map(r.takt), ['C5/4 D5/4', 'E5/2', 'F5/4 G5/4', 'C5/2']);
  assert.match(r.xml, /<measure number="3">\s*<print new-page="yes"/);
});

test('Ein kürzerer Takt mitten im Stück braucht einen Anlass im Druck', () => {
  const b = melodie([2, 4]).strich(500).strich(800).strich(1100).strich(1110).strich(1700), p = b.seite();
  assert.deepEqual(partialBars([p.analysis], [p.glyphs]), []);
  b.noten(0, 260, 'C5/4 D5/4'); b.noten(0, 540, 'E5/4'); b.noten(0, 840, 'E5/2'); b.noten(0, 1140, 'C5/2');
  const q = b.seite();
  assert.deepEqual(partialBars([q.analysis], [q.glyphs]), [true, false, true, true]);
  assert.deepEqual(lies(b).covered, [true, false, true, true]);
});

test('Offene Takte kommen aus einer anderen Lesung, gelesene bleiben; andere Besetzung passt nicht', () => {
  const zwei = (gestoert) => {
    const b = melodie([2, 4]).strich(900).strich(1700);
    b.noten(0, 260, gestoert ? 'C5/4 D5/4 E5/16' : 'C5/4 D5/4'); b.noten(0, 940, gestoert ? 'E5/4 E5/4' : 'F5/4 F5/4');
    const r = lies(b);
    return { xml: r.xml, extracted: r.extracted, boxes: r.placed.map((m) => ({ page: m.page, system: m.system, ...m.box })) };
  };
  const ziel = zwei(true), quelle = zwei(false), { xml, filled } = borrowMeasures(ziel, quelle, [0]);
  assert.deepEqual(filled, [0]);
  assert.deepEqual(extractNotes(xml).measures.map((m) => m.notes.map((n) => n.step + n.octave).join(' ')), ['C5 D5', 'E5 E5']);
  assert.deepEqual(borrowMeasures(ziel, { ...quelle, extracted: { ...quelle.extracted, staffCount: 2 } }, [0]).filled, []);
});

test('Ein Takt, der sich nicht schreiben lässt, bleibt stehen; die übrigen werden geschrieben', () => {
  const b = melodie([2, 4]).strich(900).strich(1700);
  b.noten(0, 260, 'C5/4 D5/4'); b.noten(0, 940, 'E5/4 F5/4');
  const r = lies(b), ton = (pitch) => ({ staves: [{ staff: 1, voices: [[{ pitch, duration: 'half', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' }]] }] });
  const { xml, failed } = applyManyReadings(r.xml, [{ measureIndex: 0, list: [{ reading: ton('H9'), partIndex: 0 }] }, { measureIndex: 1, list: [{ reading: ton('G5'), partIndex: 0 }] }]);
  assert.deepEqual(failed, [0]);
  assert.deepEqual(extractNotes(xml).measures.map((m) => m.notes.map((n) => n.step).join('')), ['CD', 'G']);
});

test('Ist ein Takt Zeichen für Zeichen gelesen, entfallen die Befunde aus dem Vergleich nach Lage', () => {
  const at = (measureIndex, o) => ({ measureIndex, ...o }), print = { diffs: [at(0, { staff: 0, clef: true }), at(1, { staff: 1 })], noNote: [at(0), at(1)], noHead: [at(0)], octaves: [], clefs: [{ staff: 0 }], matched: 5 };
  const left = dropProven(print, (mi) => mi === 0);
  assert.deepEqual([left.diffs.length, left.noNote.length, left.noHead.length, left.clefs.length, left.matched], [1, 1, 0, 0, 6]);
});

test('Jede Hand hat ihre eigene Tonart', () => {
  const xml = '<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key number="1"><fifths>2</fifths></key><key number="2"><fifths>-3</fifths></key><time><beats>1</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><note><rest/><duration>1</duration><staff>1</staff></note></measure></part></score-partwise>';
  assert.deepEqual(extractNotes(xml).measures[0].staffFifths, [2, -3]);
});
