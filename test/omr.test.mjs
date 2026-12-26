import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePage, staffAt, pitchToY, bottomLineDiatonic, stepAt, stepOffset, yToPitch } from '../src/omr/staffdetect.js';
import { extractNotes, measureToText, noteLabel } from '../src/omr/notes.js';
import { assignMeasures, layoutNotes, refineAssignment, toPageFractions } from '../src/omr/geometry.js';
import { createSpotter } from '../src/omr/beatspots.js';
import { buildMeasureLayout, validSpots } from '../src/score/layout.js';
import { expectedAccidentals, inkCheck, ledgerFactor, readPrinted } from '../src/omr/inkcheck.js';
import { assessMeasures } from '../src/omr/suspicion.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';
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

function scoreXml(rh = RH, left = []) {
  return neutralToMusicXML({
    keyFifths: 0, timeSigs: [{ beat: 0, num: 4, den: 4 }],
    staves: [{ clef: 'G', notes: rh.flat().map((midi, i) => ({ onset: i, dur: 1, midi })) }, ...left],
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

/** Bild scheren: jede Spalte um dy(x) nach unten schieben, jede Zeile um dx(y) zur Seite (≈ Drehung). */
function warp(img, dy, dx = () => 0) {
  const out = blank();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.round(x - dx(y)), sy = Math.round(y - dy(x));
    if (sx >= 0 && sx < W && sy >= 0 && sy < H) out.data[y * W + x] = img.data[sy * W + sx];
  }
  return out;
}

for (const [name, dy, dx] of [
  ['2° gedreht', (x) => (x - W / 2) * 0.035, (y) => -(y - H / 2) * 0.035],
  ['gewellt', (x) => 12 * Math.sin(x / 260), undefined],
]) test(`Schiefer Scan (${name}): gleiche Takte, Noten bleiben auf ihren Linien`, () => {
  const img = warp(drawPage(), dy, dx);
  const page = analyzePage(img);
  assert.deepEqual(page.systems.map((s) => s.staffIdx), [[0, 1], [2, 3]]);
  for (const s of page.systems) assert.equal(s.measures.length, 4);
  for (const x of [200, 700, 1200]) assert.ok(Math.abs(staffAt(page.staves[0], x).top - (SYSTEMS[0].top + dy(x))) < 2, `Linie bei x=${x}`);
  const xml = extractNotes(scoreXml());
  const checks = layoutNotes(xml, [page], [img], assignMeasures([page], xml)).flatMap((p) => p.notes.map((n) => n.check));
  assert.ok(checks.filter((c) => c === 'ok').length >= 22, checks.join(' '));
  assert.ok(!checks.includes('nohead'));
});

test('Schwarzer Scanrand verlängert die Notenzeile nicht', () => {
  const img = drawPage();
  rect(img, 0, 0, 40, H - 1);
  const page = analyzePage(img);
  assert.equal(page.systems.length, 2);
  for (const s of page.systems) assert.ok(Math.abs(s.x0 - X0) <= 3, `x0 = ${s.x0}`);
});

test('Leere Seite: keine Zeilen, keine Systeme', () => {
  const page = analyzePage(blank());
  assert.deepEqual([page.staves, page.systems], [[], []]);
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
  assert.equal(noteLabel({ step: 'E', alter: -2, octave: 5 }), "eses''");
  assert.equal(noteLabel({ step: 'A', alter: -2, octave: 4 }), "ases'");
  assert.equal(noteLabel({ step: 'B', alter: -2, octave: 3 }), 'heses');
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

// --- Taktstriche gegen übereinanderliegende Hälse (Klaviersatz, Köpfe auf Hilfslinien) --------
for (const gapBars of [true, false]) test(`Übereinanderliegende Hälse sind kein Taktstrich (Striche ${gapBars ? 'durchgehend' : 'je Zeile'})`, () => {
  const img = blank();
  const top = 150, s = SP;
  const staves = [top, top + 7 * s];
  for (const t of staves) for (let k = 0; k < 5; k++) rect(img, X0, t + k * s, X1, t + k * s + 1);
  for (const bx of [X0, 500, 900, X1]) {
    if (gapBars) rect(img, bx, top, bx + 1, top + 11 * s + 1); // durchgehend
    else for (const t of staves) rect(img, bx, t, bx + 1, t + 4 * s + 1);
  }
  if (!gapBars) rect(img, X0, top, X0 + 1, top + 11 * s + 1); // Akkoladenstrich verbindet die Zeilen
  // drei Halspaare mitten in Takt 2: Hälse über alle fünf Linien, Köpfe unterhalb der Zeilen (Hilfslinien)
  for (const x of [600, 680, 760]) {
    for (const t of staves) {
      rect(img, x, t - 0.5 * s, x + 1, t + 6 * s);              // Hals bis unter die Zeile
      const cy = t + 6 * s, cx = x - 0.6 * s;                   // Kopf links unten am Hals
      for (let y = -s * 0.45; y <= s * 0.45; y++) for (let dx = -s * 0.65; dx <= s * 0.65; dx++) {
        if ((dx / (s * 0.65)) ** 2 + (y / (s * 0.45)) ** 2 <= 1) img.data[Math.round(cy + y) * W + Math.round(cx + dx)] = 0;
      }
      rect(img, cx - s, t + 5 * s, cx + s, t + 5 * s + 1);      // Hilfslinie
    }
  }
  const page = analyzePage(img);
  assert.equal(page.systems.length, 1);
  const sys = page.systems[0];
  assert.deepEqual(sys.measures.map((m) => [Math.round(m.x0), Math.round(m.x1)]).map(([a, b]) => b > a), [true, true, true]);
  assert.equal(sys.measures.length, 3, `Kästen: ${sys.measures.map((m) => `${m.x0}-${m.x1}`).join(' ')}`);
  if (gapBars) assert.ok(sys.barlines.every((b) => b.through));
});

test('Überzählige Kästen: Auswahl nach Taktbreiten', async () => {
  const { chooseBoxes } = await import('../src/omr/geometry.js');
  // echte Takte 0–300, 300–500, 500–800; dazu falsche Striche bei 100, 150, 200 (nicht durchgehend)
  const cuts = [0, 100, 150, 200, 300, 500, 800];
  const through = new Set([300, 500, 800]);
  const bx = cuts.slice(0, -1).map((x, i) => ({ x0: x, x1: cuts[i + 1], endThrough: through.has(cuts[i + 1]) }));
  const ms = [{ widthTenths: 300, lenBeats: 3 }, { widthTenths: 200, lenBeats: 3 }, { widthTenths: 300, lenBeats: 3 }];
  assert.deepEqual(chooseBoxes(bx, ms).map((b) => [b.x0, b.x1]), [[0, 300], [300, 500], [500, 800]]);
  // ohne Durchgangs-Info allein nach Breiten
  const plain = bx.map(({ x0, x1 }) => ({ x0, x1 }));
  assert.deepEqual(chooseBoxes(plain, ms).map((b) => [b.x0, b.x1]), [[0, 300], [300, 500], [500, 800]]);
  // weniger oder gleich viele Kästen: unverändert
  assert.equal(chooseBoxes(bx.slice(0, 2), ms).length, 2);
});

test('Vorschlagsnoten: Overlay vor der Hauptnote, nur Hinweis bei der Pixelprüfung, im Validator-Text', () => {
  const img = drawPage();
  const page = analyzePage(img);
  let xmlText = scoreXml();
  // Vorschlag a' vor die erste Note von Takt 2
  const m2 = xmlText.indexOf('<measure number="2"');
  const n1 = xmlText.indexOf('<note', m2);
  xmlText = xmlText.slice(0, n1) + '<note><grace slash="yes"/><pitch><step>A</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>' + xmlText.slice(n1);
  const xml = extractNotes(xmlText);
  const placed = layoutNotes(xml, [page], [img], assignMeasures([page], xml));
  const pm = placed[1];
  const g = pm.notes.find((n) => n.grace);
  assert.ok(g, 'Vorschlag ist im Overlay');
  const main = pm.notes.find((n) => !n.grace && n.note.onset === 0);
  assert.ok(g.x < main.x, 'links vor der Hauptnote');
  assert.equal(g.check, 'weak', 'kein gedruckter Kopf → nur „unsicher“, kein Fehlerbefund');
  const base = layoutNotes(extractNotes(scoreXml()), [page], [img], assignMeasures([page], extractNotes(scoreXml())))[1];
  assert.equal(pm.status, base.status, 'Taktstatus unverändert');
  assert.equal(pm.counts.pitched, 4);
  assert.match(measureToText(xml.measures[1]), /Vorschlag\(A4\/8\) G4\/4/);
  // gedruckter kleiner Kopf an der Stelle → gefunden
  const st = page.staves[0];
  const y = pitchToY(st, 'A', 4, { sign: 'G', line: 2 });
  for (let yy = -SP * 0.3; yy <= SP * 0.3; yy++) for (let xx = -SP * 0.42; xx <= SP * 0.42; xx++) img.data[Math.round(y + yy) * W + Math.round(g.x + xx)] = 0;
  const again = layoutNotes(xml, [page], [img], assignMeasures([page], xml))[1].notes.find((n) => n.grace);
  assert.equal(again.check, 'ok');
});

// --- Fehlerverdacht -------------------------------------------------------------------------
/** Partitur `rh` auf die gezeichnete Seite legen, wie in „Noten einlesen“. */
function assess(rh) {
  const img = drawPage(), page = analyzePage(img), text = scoreXml(rh, [{ clef: 'F', notes: [] }]), xml = extractNotes(text);
  const asg = refineAssignment(xml, [page], [img], assignMeasures([page], xml));
  const placed = layoutNotes(xml, [page], [img], asg);
  return { asg, ink: inkCheck(xml, [page], [img], placed), rated: assessMeasures(xml, checkRhythm(text), [page], [img], placed) };
}

test('Weiter gesetzte Hilfslinien: Höhe und Tonhöhe passen in beide Richtungen', () => {
  const st = { top: 160, bottom: 200, spacing: 10, ledger: 1.2 }, clef = { sign: 'G', line: 2 };
  assert.equal(pitchToY(st, 'F', 5, clef), 160); // auf den Notenlinien ohne Einfluss
  assert.equal(pitchToY(st, 'C', 4, clef), 212);
  for (const [step, octave] of [['A', 3], ['C', 4], ['B', 4], ['A', 5], ['E', 6]]) {
    const p = yToPitch(st, pitchToY(st, step, octave, clef), clef);
    assert.deepEqual([p.step, p.octave], [step, octave]);
  }
});

test('Druckstellen: halbe Linienabstände und Pixel passen in beide Richtungen', () => {
  const st = { top: 160, bottom: 200, spacing: 10, ledger: 1.2 };
  for (let k = -9; k <= 17; k++) assert.ok(Math.abs(stepAt(st, st.top + stepOffset(k, st)) - k) < 1e-9);
  assert.equal(stepOffset(8, st), 40);
  assert.equal(stepOffset(-4, st), -24);
});

/** Zeile mit großen, schrägen Köpfen wie in Handschrift-Notensatz; `ks` = Druckstellen, `f` = Hilfslinien-Abstand. */
function slantedPage(ks, f) {
  const img = blank(), st = { top: 400, bottom: 400 + 4 * SP, spacing: SP, lineThickness: 2, x0: X0, x1: X1, ledger: f };
  for (let l = 0; l < 5; l++) rect(img, X0, st.top + l * SP, X1, st.top + l * SP + 1);
  ks.forEach((k, i) => {
    const cx = X0 + 100 + i * 80, cy = st.top + stepOffset(k, st), a = 0.8 * SP, b = 0.5 * SP, c = Math.cos(0.45), s = Math.sin(0.45);
    for (let y = -SP; y <= SP; y++) for (let x = -SP; x <= SP; x++) if (((x * c - y * s) / a) ** 2 + ((x * s + y * c) / b) ** 2 <= 1) img.data[Math.round(cy + y) * W + cx + x] = 0;
    for (let l = k < 0 ? -2 : 10; k < 0 ? l >= k : l <= k; l += k < 0 ? -2 : 2) { const y = st.top + stepOffset(l, st); rect(img, cx - 1.05 * SP, y, cx + 1.05 * SP, y + 1); }
  });
  return { img, page: { staves: [{ ...st, ledger: undefined }] } };
}

test('Hilfslinien-Abstand kommt von den gedruckten Hilfslinien, auch bei großen, schrägen Köpfen', () => {
  const ks = [13, 13, 13, 12, 11, 13, -3, -4, -5, -6, -7, -3];
  for (const f of [1, 1.1, 1.2]) {
    const { img, page } = slantedPage(ks, f), { ledger, pages: [[heads]] } = readPrinted([img], [page]);
    assert.ok(Math.abs(ledger - f) < 0.03, `${f}: ${ledger}`);
    assert.deepEqual(ks.map((k, i) => heads.find((h) => Math.abs(h.x - (X0 + 100 + i * 80)) < 0.5 * SP)?.k), ks);
  }
  const { img, page } = slantedPage([2, 4, 6], 1); // nichts außerhalb der Zeile
  assert.equal(readPrinted([img], [page]).ledger, 1);
  assert.equal(ledgerFactor([1.3, 1.1]), 1); // zu wenige Striche
});

test('Seitenanteile behalten den Hilfslinien-Abstand für die Anzeige', () => {
  const st = { top: 100, bottom: 140, spacing: 10, lines: [], ledger: 1.1 };
  const [pm] = toPageFractions([{ page: 1, box: { x0: 0, x1: 1, top: 0, bottom: 1 }, staves: [st], notes: [] }], [{ width: 100, height: 200 }]);
  assert.equal(pm.staves[0].ledger, 1.1);
});

test('Vorzeichen: gilt bis Taktende, übergebundene Noten brauchen keins', () => {
  const n = (id, onset, step, alter, more) => ({ id, onset, dur: 1, step, alter, octave: 4, staff: 0, fifths: 1, ...more });
  const e = expectedAccidentals({ keyFifths: 1, notes: [n('a', 0, 'F', 1), n('b', 1, 'F', 0), n('c', 2, 'F', 0), n('d', 3, 'C', 1, { tieStop: true }), n('e', 3, 'F', 1)] });
  assert.deepEqual([...e], [['a', 'none'], ['b', 'needed'], ['c', 'optional'], ['d', 'optional'], ['e', 'needed']]);
});

test('Fehlerverdacht: richtige Lesung unauffällig, falsche Note und übersehener Kopf fallen auf', () => {
  const right = assess(RH);
  assert.deepEqual(right.rated.map((r) => r.level), RH.map(() => null));
  assert.ok(right.ink.every((m) => !m.unclaimed.length && !m.accidentals.length));

  const wrong = RH.map((b) => b.slice());
  wrong[1][2] = 72; // e' gelesen als c'': der gedruckte Kopf bleibt übrig
  const bad = assess(wrong);
  assert.equal(bad.rated[1].hints.filter((h) => h.code === 'unclaimed').length, 1);
  assert.ok(bad.rated[1].p > 2 * right.rated[1].p);
});

test('Vorzeichen gelesen, das nicht gedruckt ist: Zweifel an genau dieser Note', () => {
  const wrong = RH.map((b) => b.slice());
  wrong[0][3] = 66; // f' → fis'
  const { ink } = assess(wrong);
  assert.deepEqual(ink.map((m) => m.accidentals.length), [1, 0, 0, 0, 0, 0]);
});

test('Ein nicht gelesener Takt verschiebt die folgenden nicht', () => {
  const { asg } = assess(RH.filter((_, i) => i !== 2));
  assert.deepEqual(asg.boxes.slice(2).map((b) => [b.system, Math.round(b.x0 / 50)]), assess(RH).asg.boxes.slice(3).map((b) => [b.system, Math.round(b.x0 / 50)]));
});

test('8va-Klammer ohne Ende gilt nur in ihrem Takt, mit Ende bis dorthin', () => {
  const oct = (type) => `<direction><direction-type><octave-shift type="${type}" size="8" number="1"/></direction-type><staff>1</staff></direction>`;
  const note = '<note><pitch><step>C</step><octave>6</octave></pitch><duration>2</duration><type>half</type><staff>1</staff></note>';
  const score = (...ms) => extractNotes(`<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${ms.map((m, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions></attributes>'}${m}</measure>`).join('')}</part></score-partwise>`)
    .measures.map((m) => m.notes.map((n) => n.clef.octaveChange));
  // wie von Audiveris am Zeilenumbruch: Beginn, noch ein Beginn, nie ein Ende
  assert.deepEqual(score(note + oct('down') + note, oct('down') + note + note, note + note), [[0, 1], [1, 1], [0, 0]]);
  // vollständige Klammer über den Taktstrich bleibt, wie sie ist
  assert.deepEqual(score(note + oct('down') + note, note + oct('stop') + note, note + note), [[0, 1], [1, 0], [0, 0]]);
});

test('Schläge im Druck: jeder Einsatz bekommt die Lage seines Kopfes', () => {
  const img = drawPage(), page = analyzePage(img), xml = extractNotes(scoreXml()), asg = assignMeasures([page], xml);
  const L = buildMeasureLayout([page], asg, xml), spotter = createSpotter(L, xml);
  spotter.page(1, img);
  L.spots = spotter.finish();
  assert.ok(validSpots(L));
  const placed = layoutNotes(xml, [page], [img], asg);
  L.spots.bars.forEach((b, mi) => {
    assert.deepEqual(b.map(([beat]) => beat), [0, 1, 2, 3]);
    for (const [beat, x] of b) assert.ok(placed[mi].notes.some((n) => n.note.onset === beat && Math.abs(n.x / W - x) < 0.3 * SP / W), `Takt ${mi + 1}, Schlag ${beat}`);
  });
});
