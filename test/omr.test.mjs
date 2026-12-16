import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePage, pitchToY, bottomLineDiatonic, yToPitch } from '../src/omr/staffdetect.js';
import { extractNotes, measureToText, noteLabel } from '../src/omr/notes.js';
import { assignMeasures, layoutNotes } from '../src/omr/geometry.js';
import { applyEdits } from '../src/omr/edit.js';
import { neutralToMusicXML } from '../src/score/writer.js';
import { transcriptionToMusicXML, sciToMidi } from '../src/omr/transcription.js';
import { parseMusicXML } from '../src/score/musicxml.js';

// --- synthetische Notenseite ----------------------------------------------------------------
const W = 1400, H = 900, SP = 16;
function blank() { return { width: W, height: H, data: new Uint8Array(W * H).fill(255) }; }
function rect(img, x0, y0, x1, y1) {
  for (let y = Math.max(0, Math.round(y0)); y <= Math.min(H - 1, Math.round(y1)); y++)
    for (let x = Math.max(0, Math.round(x0)); x <= Math.min(W - 1, Math.round(x1)); x++) img.data[y * W + x] = 0;
}
function head(img, cx, cy) {
  for (let y = -SP * 0.45; y <= SP * 0.45; y++) for (let x = -SP * 0.65; x <= SP * 0.65; x++) {
    if ((x / (SP * 0.65)) ** 2 + (y / (SP * 0.45)) ** 2 <= 1) img.data[Math.round(cy + y) * W + Math.round(cx + x)] = 0;
  }
  rect(img, cx + SP * 0.55, cy - 3.2 * SP, cx + SP * 0.65, cy); // Hals
}
const X0 = 100, X1 = 1300;
const SYSTEMS = [{ top: 150 }, { top: 500 }];
const BARS = [X0, 250, 600, 950, X1]; // erster Kasten = Kopfbereich (dicker Strich danach)

// 2 Systeme × 3 Takte × 4 Viertel, rechte Hand: Tonleiter-Muster
const RH = [[60, 62, 64, 65], [67, 65, 64, 62], [60, 64, 67, 72], [71, 69, 67, 65], [64, 62, 60, 62], [64, 64, 64, 64]];
const STEP = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];

function drawPage() {
  const img = blank();
  const staves = [];
  for (const sys of SYSTEMS) {
    for (const off of [0, 7 * SP]) {
      const top = sys.top + off;
      for (let k = 0; k < 5; k++) rect(img, X0, top + k * SP, X1, top + k * SP + 1);
      staves.push({ top, bottom: top + 4 * SP, spacing: SP, lines: [0, 1, 2, 3, 4].map((k) => top + k * SP), lineThickness: 2 });
    }
    for (const bx of BARS) rect(img, bx, sys.top, bx + (bx === 250 ? 5 : 1), sys.top + 11 * SP + 1);
  }
  RH.forEach((bar, m) => {
    const sys = Math.floor(m / 3), k = m % 3;
    const st = staves[sys * 2];
    const x0 = BARS[k + 1], x1 = BARS[k + 2];
    const left = x0 + 1.2 * SP, right = x1 - SP;
    bar.forEach((midi, i) => {
      const step = STEP[midi % 12];
      const y = pitchToY(st, step, Math.floor(midi / 12) - 1, { sign: 'G', line: 2 });
      head(img, left + (i / 4) * (right - left) + 0.6 * SP, y);
    });
  });
  return img;
}

function scoreXml(rh = RH) {
  return neutralToMusicXML({
    keyFifths: 0, timeSigs: [{ beat: 0, num: 4, den: 4 }],
    staves: [{ clef: 'G', notes: rh.flat().map((midi, i) => ({ onset: i, dur: 1, midi })) }],
  });
}

test('Notenlinien, Systeme und Taktstriche werden gefunden', () => {
  const page = analyzePage(drawPage());
  assert.equal(page.staves.length, 4);
  assert.equal(page.systems.length, 2);
  assert.deepEqual(page.systems.map((s) => s.staffIdx), [[0, 1], [2, 3]]);
  for (const s of page.systems) assert.equal(s.measures.length, 4); // inkl. Kopfbereich
  assert.ok(Math.abs(page.staves[0].spacing - SP) < 0.5);
});

test('Tonhöhe ↔ Höhe auf der Notenzeile', () => {
  const st = { bottom: 200, spacing: 10 };
  assert.equal(bottomLineDiatonic({ sign: 'G', line: 2 }), 4 * 7 + 2); // e'
  assert.equal(bottomLineDiatonic({ sign: 'F', line: 4 }), 2 * 7 + 4); // G
  assert.equal(pitchToY(st, 'E', 4, { sign: 'G', line: 2 }), 200);
  assert.equal(pitchToY(st, 'F', 5, { sign: 'G', line: 2 }), 160);
  assert.deepEqual(yToPitch(st, 180, { sign: 'G', line: 2 }), { step: 'B', octave: 4, diatonic: 34 });
});

test('Zuordnung überspringt den Kopfbereich, Pixelprüfung bestätigt richtige Noten', () => {
  const img = drawPage();
  const page = analyzePage(img);
  // MusicXML hat nur eine Notenzeile, das Bild zwei → Zeilenzahl-Hinweis, Noten liegen auf Zeile 1
  const xml = extractNotes(scoreXml());
  const asg = assignMeasures([page], xml);
  assert.equal(asg.boxes.filter(Boolean).length, 6);
  assert.deepEqual(asg.pageMap, [{ page: 1, firstMeasureIndex: 0 }]);
  assert.ok(asg.boxes[0].x0 >= 249, 'erster Takt beginnt nach dem Kopfbereich');
  const placed = layoutNotes(xml, [page], [img], asg);
  const checks = placed.flatMap((p) => p.notes.map((n) => n.check));
  assert.equal(checks.filter((c) => c === 'ok').length, 24);
});

test('Pixelprüfung meldet eine falsch erkannte Tonhöhe', () => {
  const img = drawPage();
  const page = analyzePage(img);
  const wrong = RH.map((b) => b.slice());
  wrong[1][2] = 65; // e'' → f'': eine Stufe zu hoch
  wrong[4][0] = 76; // e' → e'': Oktave daneben
  const xml = extractNotes(scoreXml(wrong));
  const placed = layoutNotes(xml, [page], [img], assignMeasures([page], xml));
  const bad = placed.flatMap((p) => p.notes.filter((n) => n.check === 'offstep' || n.check === 'nohead').map((n) => [p.measureIndex, n.note.step + n.note.octave, n.check, n.suggest]));
  assert.deepEqual(bad.map((b) => b.slice(0, 2)), [[1, 'F4'], [4, 'E5']]);
  assert.equal(bad[0][2], 'offstep');
  assert.equal(bad[0][3], 'E4');
});

test('extractNotes und Textfassung für den Validator', () => {
  const xml = extractNotes(scoreXml());
  assert.equal(xml.measures.length, 6);
  assert.equal(xml.staffCount, 1);
  const n = xml.measures[0].notes[0];
  assert.equal(noteLabel(n), "c'");
  assert.equal(measureToText(xml.measures[0]), 'T. 1 [Schlüssel: Zeile 1 Violinschlüssel; Tonart: keine Vorzeichen; Takt: 4/4] | Zeile 1: C4/4 D4/4 E4/4 F4/4');
  assert.equal(noteLabel({ step: 'B', alter: -1, octave: 3 }), 'b');
  assert.equal(noteLabel({ step: 'F', alter: 1, octave: 5 }), "fis''");
});

test('applyEdits ändert Tonhöhe mit Vorzeichen und löscht Noten', () => {
  const x = scoreXml();
  const id = extractNotes(x).measures[0].notes[1].id;
  const y = applyEdits(x, [{ id, op: 'pitch', step: 'D', alter: 1, octave: 4 }]);
  const n = extractNotes(y).measures[0].notes[1];
  assert.equal(n.midi, 63);
  assert.equal(n.accidental, 'sharp');
  const z = applyEdits(y, [{ id, op: 'delete' }]);
  assert.equal(extractNotes(z).measures[0].notes[1].rest, true);
  assert.equal(parseMusicXML(z).events.length, 23);
});

test('KI-Transkription (JSON) → MusicXML mit Akkordsymbolen', () => {
  assert.equal(sciToMidi('F#4'), 66);
  assert.equal(sciToMidi('Bb3'), 58);
  assert.equal(sciToMidi('rest'), null);
  const sys = {
    clefs: ['G'], keyFifths: -1, timeNum: 4, timeDen: 4, uncertain: ['Takt 2: Bogen unklar'],
    measures: [
      { x0: 0.05, x1: 0.5, chordSymbols: [{ symbol: 'Dm7', beat: 0 }, { symbol: 'G7', beat: 2 }], staves: [{ staff: 1, notes: [
        { pitch: 'A4', duration: 'quarter', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: false },
        { pitch: 'F4', duration: 'quarter', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: false },
        { pitch: 'B4', duration: 'half', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: false },
      ] }] },
      { x0: 0.5, x1: 0.95, chordSymbols: [{ symbol: 'Cmaj7', beat: 0 }], staves: [{ staff: 1, notes: [
        { pitch: 'C5', duration: 'whole', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: false },
      ] }] },
    ],
  };
  const out = transcriptionToMusicXML([sys], { title: 'Test' });
  assert.equal(out.measureCount, 2);
  assert.match(out.xml, /<kind text="maj7">major-seventh<\/kind>/);
  assert.match(out.xml, /<fifths>-1<\/fifths>/);
  const sc = parseMusicXML(out.xml);
  assert.deepEqual(sc.events.map((e) => e.pitches[0]), [69, 65, 71, 72]);
  assert.deepEqual(out.uncertain, ['System 1: Takt 2: Bogen unklar']);
});

test('KI-Abschrift: Auftakt, Haltebögen, übervolle Takte, Akkorde im Validator-Text', () => {
  const sys = {
    clefs: ['G'], keyFifths: 0, timeNum: 4, timeDen: 4, uncertain: [],
    measures: [
      { x0: 0, x1: 0.2, chordSymbols: [], staves: [{ staff: 1, notes: [{ pitch: 'G4', duration: 'quarter', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: false }] }] },
      { x0: 0.2, x1: 0.6, chordSymbols: [{ symbol: 'Cmaj7', beat: 0 }, { symbol: 'A-7', beat: 2 }], staves: [{ staff: 1, notes: [
        { pitch: 'C5', duration: 'half', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: false },
        { pitch: 'E5', duration: 'half', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: true }] }] },
      { x0: 0.6, x1: 1, chordSymbols: [], staves: [{ staff: 1, notes: [
        { pitch: 'E5', duration: 'half', dots: 0, triplet: false, chordWithPrevious: false, tieToNext: false },
        { pitch: 'D5', duration: 'whole', dots: 99, triplet: false, chordWithPrevious: false, tieToNext: false }] }] },
    ],
  };
  const { xml, measureCount, uncertain } = transcriptionToMusicXML([sys]);
  assert.equal(measureCount, 3);
  assert.match(xml, /<measure number="0" implicit="yes">/);
  const score = parseMusicXML(xml);
  // Anschläge: G4, C5, E5 (gebunden, nur einmal), D5 (auf 2 Schläge gekürzt)
  assert.deepEqual(score.events.map((e) => e.pitches[0]), [67, 72, 76, 74]);
  assert.ok(uncertain.some((u) => /Überhang/.test(u)));
  const x = extractNotes(xml);
  assert.match(measureToText(x.measures[1]), /^T\. 1 \[Akkorde: Cmaj7@0 A-7@2\]/);
});

test('Bearbeiten: Pause räumt Balken/Bögen auf, Vorzeichen berücksichtigt frühere im Takt', () => {
  const xml = `<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"/></part-list><part id="P1"><measure number="1">
    <attributes><divisions>2</divisions><key><fifths>1</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>F</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type><accidental>natural</accidental><beam number="1">begin</beam><beam number="2">begin</beam><notations><tied type="start"/><tied type="start"/></notations></note>
    <note><pitch><step>F</step><alter>1</alter><octave>5</octave></pitch><duration>1</duration><type>eighth</type></note>
    <note><pitch><step>G</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type></note>
  </measure></part></score-partwise>`;
  const r = applyEdits(xml, [{ id: '0:0:0', op: 'rest' }]);
  const first = r.slice(r.indexOf('<note'), r.indexOf('</note>'));
  assert.ok(!/beam|tied|notations|accidental/.test(first), first);
  // F natural vorher im Takt → F# (Tonart) braucht jetzt ein sichtbares Kreuz
  const r2 = applyEdits(xml, [{ id: '0:0:1', op: 'pitch', step: 'F', alter: 1, octave: 5 }]);
  const second = r2.split('<note').slice(2, 3)[0];
  assert.match(second, /<accidental>sharp<\/accidental>/);
});
