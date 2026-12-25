import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  READING_SCHEMA, READING_TEXT_LEGEND, applyReading, measureCount, readingFromMeasure, readingToText, replaceMeasure, validateReading,
} from '../src/score/takt.js';
import { parseXML, parseMusicXML } from '../src/score/musicxml.js';
import { extractNotes } from '../src/omr/notes.js';
import { compareScores } from '../src/score/compare.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';

const SAMPLES = new URL('../samples/', import.meta.url);
const load = (name) => readFileSync(new URL(name, SAMPLES), 'utf8');
const MINUET = load('demo-minuet.musicxml'); // G-Dur, 3/4, divisions 4, zwei Zeilen (Stimme 1 oben, 2 unten)

// --- Helfer --------------------------------------------------------------------------------------
const kids = (n, name) => n.children.filter((c) => c.name === name);
const kid = (n, name) => n.children.find((c) => c.name === name) || null;
const rootOf = (xml) => { const r = parseXML(xml); return r.name === '#document' ? r.children.find((c) => c.name === 'score-partwise') : r; };
const measuresOf = (xml, pi = 0) => kids(kids(rootOf(xml), 'part')[pi], 'measure');
/** Vergleichbare Textform eines Teilbaums. */
const canon = (n) => `<${n.name} ${Object.keys(n.attrs).sort().map((k) => `${k}=${n.attrs[k]}`).join(',')}>${n.text.trim()}${n.children.map(canon).join('')}</${n.name}>`;
/** Noten eines Takts als sortierte Schlüssel (Zeile, Tonhöhe, Einsatz, Dauer, Vorschlag, Haltebogen). */
const noteKeys = (m, { pitchedOnly = false } = {}) => m.notes.filter((n) => !pitchedOnly || !n.rest)
  .map((n) => `${n.staff}|${n.rest ? 'r' : n.midi}|${n.onset.toFixed(6)}|${n.dur.toFixed(6)}|${n.grace}|${n.tieStop}`).sort();
const issueKeys = (xml) => checkRhythm(xml).issues.map((i) => `${i.measureIndex}:${i.code}`).sort();
const N = (pitch, duration, o = {}) => ({ pitch, duration, dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none', ...o });
const notesOf = (m) => kids(m, 'note');
const accidentals = (m) => notesOf(m).filter((n) => kid(n, 'pitch')).map((n) => kid(n, 'accidental')?.text ?? '-');

function divisionsBefore(ms, mi) {
  let d = 1;
  for (let i = 0; i < mi; i++) for (const a of kids(ms[i], 'attributes')) { const v = Number(kid(a, 'divisions')?.text); if (v > 0) d = v; }
  return d;
}
/** Zeitposition (in Vierteln, einschließlich <offset>) aller Nicht-Noten-Elemente eines Takts. */
function elementTimes(xml, mi) {
  const ms = measuresOf(xml);
  let div = divisionsBefore(ms, mi), t = 0;
  const out = [];
  for (const c of ms[mi].children) {
    if (c.name === 'attributes') { const v = Number(kid(c, 'divisions')?.text); if (v > 0) div = v; }
    const dur = () => Number(kid(c, 'duration').text) / div;
    if (c.name === 'note') { if (!kid(c, 'chord') && !kid(c, 'grace')) t += dur(); }
    else if (c.name === 'backup') t -= dur();
    else if (c.name === 'forward') t += dur();
    else out.push({ name: c.name, t: t + (Number(kid(c, 'offset')?.text) || 0) / div, node: c });
  }
  return out;
}

// --- Schema und Text -----------------------------------------------------------------------------

test('READING_SCHEMA: strikt genug für strukturierte Ausgaben (Claude/OpenAI)', () => {
  const types = new Set(['string', 'integer', 'boolean', 'array', 'object']);
  let objects = 0;
  const walk = (s, path) => {
    assert.ok(types.has(s.type), `${path}: Typ ${s.type}`);
    if (s.enum) assert.ok(s.type === 'string' && s.enum.every((e) => typeof e === 'string'), `${path}: enum`);
    if (s.type === 'object') {
      objects++;
      assert.equal(s.additionalProperties, false, `${path}: additionalProperties`);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), `${path}: required`);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${path}.${k}`);
    }
    if (s.type === 'array') walk(s.items, `${path}[]`);
  };
  walk(READING_SCHEMA, 'reading');
  assert.equal(objects, 3);
  const note = READING_SCHEMA.properties.staves.items.properties.voices.items.items;
  assert.deepEqual(note.properties.duration.enum, ['whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th']);
  assert.deepEqual(note.properties.tie.enum, ['none', 'start', 'stop', 'both']);
  for (const k of Object.keys(note.properties)) assert.ok(note.properties[k].description, `Beschreibung für ${k}`);
  assert.deepEqual(JSON.parse(JSON.stringify(READING_SCHEMA)), READING_SCHEMA);
});

test('readingToText: eine Zeile je Zeile/Stimme, Punkte, Triolen, Haltebögen, Vorschläge', () => {
  const r = { staves: [
    { staff: 1, voices: [[N('F#4', 'eighth'), N('A4', 'quarter'), N('C5', 'quarter', { chord: true }), N('rest', 'eighth'), N('E5', '16th', { grace: true }), N('G4', 'quarter', { dots: 1 })]] },
    { staff: 2, voices: [] },
  ] };
  assert.equal(readingToText(r), 'Zeile 1, Stimme 1: F#4/8 [A4 C5]/4 rest/8 Vorschlag(E5/16) G4/4.\nZeile 2: leer');
  const r2 = { staves: [{ staff: 2, voices: [
    [N('E5', 'eighth', { tuplet: 3 }), N('F5', 'eighth', { tuplet: 3, tie: 'start' }), N('F5', 'eighth', { tuplet: 3, tie: 'stop' }), N('E5', '16th', { grace: true }), N('G5', '16th', { grace: true, chord: true }), N('Bb4', '16th', { grace: true }), N('A4', 'quarter', { dots: 2, tie: 'both' })],
    [N('A3', 'quarter', { tie: 'stop' }), N('C4', 'half', { chord: true, tie: 'start' }), N('rest', 'whole')],
  ] }] };
  assert.equal(readingToText(r2), 'Zeile 2, Stimme 1: E5/8(3) F5/8(3)~ ~F5/8(3) Vorschlag([E5 G5]/16 Bb4/16) ~A4/4..~\n'
    + 'Zeile 2, Stimme 2: [~A3/4 C4/2~] rest/1');
  // Schreibweisen werden vereinheitlicht, Zeilen sortiert
  assert.equal(readingToText({ staves: [{ staff: 2, voices: [[N('f♯3', 'half')]] }, { staff: 1, voices: [[N('Bb4', 'half')]] }] }), 'Zeile 1, Stimme 1: Bb4/2\nZeile 2, Stimme 1: F#3/2');
  assert.match(READING_TEXT_LEGEND, /Vorschlag/);
});

test('readingFromMeasure: Takt 2 des Menuetts', () => {
  assert.deepEqual(readingFromMeasure(MINUET, 1), { staves: [
    { staff: 1, voices: [[N('F#5', 'eighth'), N('E5', 'eighth'), N('D5', 'half')]] },
    { staff: 2, voices: [[N('D3', 'quarter'), N('A3', 'quarter'), N('C4', 'quarter', { chord: true }), N('A3', 'quarter'), N('C4', 'quarter', { chord: true })]] },
  ] });
  assert.equal(readingToText(readingFromMeasure(MINUET, 1)), 'Zeile 1, Stimme 1: F#5/8 E5/8 D5/2\nZeile 2, Stimme 1: D3/4 [A3 C4]/4 [A3 C4]/4');
  // Haltebogen über den Taktstrich (Rondo: ganze Note A5 an Viertel gebunden)
  const rondo = load('demo-rondo.musicxml');
  const s = parseMusicXML(rondo);
  const tied = s.measures.findIndex((m, i) => readingToText(readingFromMeasure(rondo, i)).includes('A5/1~'));
  assert.ok(tied >= 0);
  assert.match(readingToText(readingFromMeasure(rondo, tied + 1)), /~A5\/4/);
});

// --- Rundreise ------------------------------------------------------------------------------------

test('Rundreise: applyReading(readingFromMeasure) lässt jeden Takt aller Beispiele musikalisch gleich', () => {
  const files = readdirSync(SAMPLES).filter((f) => f.endsWith('.musicxml'));
  assert.ok(files.length >= 3);
  for (const f of files) {
    const xml = load(f);
    const ref = extractNotes(xml);
    const refIssues = issueKeys(xml);
    const refOrder = parseMusicXML(xml).performanceMeasures.map((p) => p.measureIndex);
    const refMeasures = measuresOf(xml).map(canon);
    const count = measureCount(xml);
    assert.equal(count, ref.measures.length);
    for (let mi = 0; mi < count; mi++) {
      const reading = readingFromMeasure(xml, mi);
      const out = applyReading(xml, mi, reading);
      const where = `${f} Takt-Index ${mi}`;
      const cmp = compareScores(xml, out);
      assert.equal(cmp.notes.f1, 1, where);
      assert.ok(cmp.perMeasure.every((p) => p.f1 === 1 && p.refIndex === p.candIndex), where);
      const got = extractNotes(out);
      got.measures.forEach((m, i) => assert.deepEqual(noteKeys(m), noteKeys(ref.measures[i]), `${where}, Noten in Takt ${i}`));
      assert.deepEqual(got.measures[mi].clefs, ref.measures[mi].clefs, where);
      assert.deepEqual(issueKeys(out), refIssues, `${where}: checkRhythm`);
      assert.deepEqual(parseMusicXML(out).performanceMeasures.map((p) => p.measureIndex), refOrder, `${where}: Wiederholungen/Sprünge`);
      assert.deepEqual(readingFromMeasure(out, mi), reading, `${where}: Lesung stabil`);
      const outMeasures = measuresOf(out).map(canon);
      outMeasures.forEach((c, i) => { if (i !== mi) assert.equal(c, refMeasures[i], `${where}: Takt ${i} unverändert`); });
    }
  }
});

test('Rundreise über alle Takte nacheinander: Stimmen 1–4 oben, 5–8 unten', () => {
  let xml = MINUET;
  for (let mi = 0; mi < measureCount(MINUET); mi++) xml = applyReading(xml, mi, readingFromMeasure(xml, mi));
  assert.equal(compareScores(MINUET, xml).notes.f1, 1);
  assert.deepEqual(issueKeys(xml), issueKeys(MINUET));
  for (const m of measuresOf(xml)) {
    for (const n of notesOf(m)) assert.equal(kid(n, 'voice').text, kid(n, 'staff').text === '1' ? '1' : '5');
  }
  // Kopf von Takt 1 (Schlüssel, Tempo, Wiederholungsstrich) und Volten bleiben
  const m1 = measuresOf(xml)[0];
  assert.deepEqual(m1.children.slice(0, 3).map((c) => c.name), ['attributes', 'direction', 'barline']);
  assert.equal(parseMusicXML(xml).tempoBpm, 108);
});

// --- andere Lesung --------------------------------------------------------------------------------

// Takt 2 des Menuetts neu: Triole, Vorschlag, Akkord, zweite Stimme, Tonhöhen und Rhythmus geändert
const NEW_M2 = { staves: [
  { staff: 1, voices: [
    [N('E5', 'eighth', { tuplet: 3 }), N('F5', 'eighth', { tuplet: 3 }), N('G5', 'eighth', { tuplet: 3 }), N('A5', '16th', { grace: true }), N('B4', 'quarter'), N('D5', 'quarter', { chord: true }), N('F#5', 'quarter')],
    [N('G4', 'half', { dots: 1 })],
  ] },
  { staff: 2, voices: [[N('D3', 'quarter'), N('rest', 'quarter'), N('A3', 'quarter'), N('C4', 'quarter', { chord: true })]] },
] };
// dieselbe Musik von Hand als MusicXML (divisions 12 nur in diesem Takt)
const P = (step, oct, alter = 0) => `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${oct}</octave></pitch>`;
const EXPECTED_M2 = `<measure number="2"><attributes><divisions>12</divisions></attributes>
  <note>${P('E', 5)}<duration>4</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
  <note>${P('F', 5)}<duration>4</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
  <note>${P('G', 5)}<duration>4</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
  <note><grace/>${P('A', 5)}<voice>1</voice><type>16th</type><staff>1</staff></note>
  <note>${P('B', 4)}<duration>12</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
  <note><chord/>${P('D', 5)}<duration>12</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
  <note>${P('F', 5, 1)}<duration>12</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
  <backup><duration>36</duration></backup>
  <note>${P('G', 4)}<duration>36</duration><voice>2</voice><type>half</type><dot/><staff>1</staff></note>
  <backup><duration>36</duration></backup>
  <note>${P('D', 3)}<duration>12</duration><voice>3</voice><type>quarter</type><staff>2</staff></note>
  <note><rest/><duration>12</duration><voice>3</voice><type>quarter</type><staff>2</staff></note>
  <note>${P('A', 3)}<duration>12</duration><voice>3</voice><type>quarter</type><staff>2</staff></note>
  <note><chord/>${P('C', 4)}<duration>12</duration><voice>3</voice><type>quarter</type><staff>2</staff></note>
</measure>`;
const REFERENCE = MINUET.replace(/<measure number="2">[\s\S]*?<\/measure>/, EXPECTED_M2)
  .replace('<measure number="3">', '<measure number="3"><attributes><divisions>4</divisions></attributes>');

test('applyReading: andere Lesung (Triole, Vorschlag, Akkord, zweite Stimme) gegen unabhängige Referenz', () => {
  const out = applyReading(MINUET, 1, NEW_M2);
  // gegen die Referenz: alles gleich
  const vsRef = compareScores(REFERENCE, out);
  assert.equal(vsRef.notes.f1, 1);
  assert.ok(vsRef.perMeasure.every((p) => p.f1 === 1));
  const got = extractNotes(out), exp = extractNotes(REFERENCE);
  got.measures.forEach((m, i) => assert.deepEqual(noteKeys(m), noteKeys(exp.measures[i]), `Takt ${i}`));
  // gegen das Original: nur Takt-Index 1 anders
  const vsOrig = compareScores(MINUET, out);
  vsOrig.perMeasure.forEach((p, i) => (i === 1 ? assert.ok(p.f1 < 1) : assert.equal(p.f1, 1, `Takt ${i}`)));
  assert.equal(vsOrig.perMeasure[1].f1, compareScores(MINUET, REFERENCE).perMeasure[1].f1);
  // Rhythmus geht auf, keine neuen Befunde
  assert.deepEqual(issueKeys(out), issueKeys(MINUET));
  // Lesung kommt unverändert zurück
  assert.deepEqual(readingFromMeasure(out, 1), NEW_M2);

  // Schreibweise im Takt
  const ms = measuresOf(out);
  const m2 = ms[1];
  assert.equal(kid(kid(m2, 'attributes'), 'divisions').text, '12');
  const notes = notesOf(m2);
  assert.deepEqual(notes.map((n) => kid(n, 'voice').text), ['1', '1', '1', '1', '1', '1', '1', '2', '5', '5', '5', '5']);
  assert.deepEqual(notes.map((n) => kid(n, 'duration')?.text ?? 'grace'), ['4', '4', '4', 'grace', '12', '12', '12', '36', '12', '12', '12', '12']);
  assert.deepEqual(kids(m2, 'backup').map((b) => kid(b, 'duration').text), ['36', '36']);
  assert.deepEqual(accidentals(m2), ['-', 'natural', '-', '-', '-', '-', 'sharp', '-', '-', '-', '-']); // F5 in G-Dur: Auflöser; F#5 danach: Kreuz
  const tm = kid(notes[0], 'time-modification');
  assert.deepEqual([kid(tm, 'actual-notes').text, kid(tm, 'normal-notes').text], ['3', '2']);
  const tuplets = notes.map((n) => kid(n, 'notations')).map((nt) => (nt ? kids(nt, 'tuplet').map((t) => t.attrs.type).join() : ''));
  assert.deepEqual(tuplets.slice(0, 3), ['start', '', 'stop']);
  // divisions nur für diesen Takt: Takt 3 bekommt die 4 zurück, sonst unverändert
  const orig = measuresOf(MINUET);
  ms.forEach((m, i) => {
    if (i === 1) return;
    if (i === 2) {
      assert.equal(canon(m.children[0]), canon({ name: 'attributes', attrs: {}, text: '', children: [{ name: 'divisions', attrs: {}, text: '4', children: [] }] }));
      assert.equal(canon({ ...m, children: m.children.slice(1) }), canon(orig[2]));
    } else assert.equal(canon(m), canon(orig[i]), `Takt ${i}`);
  });
});

test('applyReading: kurzer Takt bleibt kurz (kein Auffüllen), Taktpause füllt den Takt', () => {
  const short = applyReading(MINUET, 4, { staves: [
    { staff: 1, voices: [[N('A4', 'quarter'), N('B4', 'quarter')]] },
    { staff: 2, voices: [[N('A3', 'half')]] },
  ] });
  assert.equal(parseMusicXML(short).measures[4].beats, 2);
  assert.ok(checkRhythm(short).issues.some((i) => i.measureIndex === 4 && i.code === 'short'));
  // nur eine Stimme zu kurz: wird als „Stimme zu kurz“ gemeldet
  const voice = applyReading(MINUET, 4, { staves: [
    { staff: 1, voices: [[N('A4', 'quarter'), N('B4', 'quarter')]] },
    { staff: 2, voices: [[N('A3', 'half', { dots: 1 })]] },
  ] });
  assert.ok(checkRhythm(voice).issues.some((i) => i.measureIndex === 4 && i.code.startsWith('voice:')));
  // ganze Pause allein in einer Stimme = Taktpause in 3/4
  const rest = applyReading(MINUET, 4, { staves: [
    { staff: 1, voices: [[N('A4', 'quarter'), N('B4', 'quarter'), N('C5', 'quarter')]] },
    { staff: 2, voices: [[N('rest', 'whole')]] },
  ] });
  const r = notesOf(measuresOf(rest)[4]).find((n) => kid(n, 'rest'));
  assert.equal(kid(r, 'rest').attrs.measure, 'yes');
  assert.equal(kid(r, 'duration').text, '12');
  assert.deepEqual(issueKeys(rest), issueKeys(MINUET));
  assert.match(readingToText(readingFromMeasure(rest, 4)), /Zeile 2, Stimme 1: rest\/1$/);
});

// --- Vorzeichen -----------------------------------------------------------------------------------

test('Vorzeichen: Auflöser in Kreuz-Tonart, im Takt fortgeltende Vorzeichen nicht wiederholt', () => {
  // G-Dur (fis): F4 braucht einen Auflöser, das zweite F4 nicht; F#4 danach wieder ein Kreuz;
  // F5 ist eine andere Oktave (wieder Auflöser). Unten: F#3 nichts, F3 Auflöser, Bb2 b.
  const out = applyReading(MINUET, 2, { staves: [
    { staff: 1, voices: [[N('F4', 'eighth'), N('F4', 'eighth'), N('F#4', 'eighth'), N('F#4', 'eighth'), N('F5', 'quarter')]] },
    { staff: 2, voices: [[N('F#3', 'quarter'), N('F3', 'quarter'), N('Bb2', 'quarter')]] },
  ] });
  const m = measuresOf(out)[2];
  assert.deepEqual(accidentals(m), ['natural', '-', 'sharp', '-', 'natural', '-', 'natural', 'flat']);
  assert.deepEqual(notesOf(m).map((n) => kid(kid(n, 'pitch'), 'alter')?.text ?? '0'), ['0', '0', '1', '1', '0', '1', '0', '-1']);
  assert.equal(readingToText(readingFromMeasure(out, 2)), 'Zeile 1, Stimme 1: F4/8 F4/8 F#4/8 F#4/8 F5/4\nZeile 2, Stimme 1: F#3/4 F3/4 Bb2/4');

  // über Stimmen hinweg nach der Zeit: F4 (Stimme 1, Zeit 0) gilt für F4 in Stimme 2 auf Zeit 1
  const voices = applyReading(MINUET, 2, { staves: [
    { staff: 1, voices: [[N('F4', 'half', { dots: 1 })], [N('rest', 'quarter'), N('F4', 'quarter'), N('F#4', 'quarter')]] },
  ] });
  assert.deepEqual(accidentals(measuresOf(voices)[2]), ['natural', '-', 'sharp']);

  // F-Dur (b): H braucht einen Auflöser, B nicht
  const wiegenlied = load('demo-wiegenlied.musicxml');
  const fdur = applyReading(wiegenlied, 2, { staves: [{ staff: 1, voices: [[N('B4', 'quarter'), N('Bb4', 'quarter'), N('B4', 'quarter')]] }] });
  assert.deepEqual(accidentals(measuresOf(fdur)[2]), ['natural', 'flat', 'natural']);

  // Haltebogen über den Taktstrich: die gebundene Note bekommt kein Vorzeichen, ein späteres F#4 schon
  const rondo = load('demo-rondo.musicxml'); // C-Dur
  const tied = applyReading(rondo, 3, { staves: [{ staff: 1, voices: [[N('F#4', 'quarter', { tie: 'stop' }), N('F#4', 'quarter'), N('G4', 'half')]] }] });
  const tm = measuresOf(tied)[3];
  assert.deepEqual(accidentals(tm), ['-', 'sharp', '-']);
  assert.deepEqual(kids(notesOf(tm)[0], 'tie').map((t) => t.attrs.type), ['stop']);
  assert.deepEqual(kids(kid(notesOf(tm)[0], 'notations'), 'tied').map((t) => t.attrs.type), ['stop']);
});

// --- replaceMeasure -------------------------------------------------------------------------------

/** Dasselbe Menuett mit divisions 12 statt 4 (alle Dauern × 3). */
const MINUET_X3 = MINUET.replace(/<divisions>4<\/divisions>/g, '<divisions>12</divisions>')
  .replace(/<duration>(\d+)<\/duration>/g, (_, d) => `<duration>${Number(d) * 3}</duration>`);

test('replaceMeasure: Takt aus einer Datei mit anderen divisions übernehmen', () => {
  assert.equal(compareScores(MINUET, MINUET_X3).notes.f1, 1);
  // Takt-Index 4 verderben (wie eine schlechte Erkennung), dann aus der ×3-Fassung ersetzen
  const broken = applyReading(MINUET, 4, { staves: [
    { staff: 1, voices: [[N('A4', 'half'), N('C5', 'eighth'), N('D5', 'eighth')]] },
    { staff: 2, voices: [[N('A3', 'quarter'), N('C4', 'half')]] },
  ] });
  assert.ok(compareScores(MINUET, broken).perMeasure[4].f1 < 1);
  const fixed = replaceMeasure(broken, 4, MINUET_X3, 4);
  assert.equal(compareScores(MINUET, fixed).notes.f1, 1);
  assert.deepEqual(issueKeys(fixed), issueKeys(MINUET));
  extractNotes(fixed).measures.forEach((m, i) => assert.deepEqual(noteKeys(m), noteKeys(extractNotes(MINUET).measures[i]), `Takt ${i}`));
  assert.equal(kids(measuresOf(fixed)[4], 'attributes').length, 0); // divisions 4 reicht, nichts eingefügt

  // umgekehrt: divisions 4 → Ziel mit 12; jeder Takt einzeln
  let x3 = MINUET_X3;
  for (let mi = 0; mi < measureCount(MINUET); mi++) x3 = replaceMeasure(x3, mi, MINUET, mi);
  assert.equal(compareScores(MINUET, x3).notes.f1, 1);
  assert.equal(compareScores(MINUET_X3, x3).notes.f1, 1);
  assert.deepEqual(issueKeys(x3), issueKeys(MINUET));
  assert.equal(kid(notesOf(measuresOf(x3)[4])[0], 'duration').text, '12'); // Viertel in divisions 12
  // anderer Takt als Quelle: Takt 9 des Menuetts ist musikalisch Takt 1
  assert.equal(compareScores(MINUET, replaceMeasure(MINUET, 8, MINUET_X3, 0)).notes.f1, 1);
  // Triolen aus der Quelle (divisions 12) in ein Ziel mit divisions 4: dort wird für einen Takt erhöht
  const withTriplet = applyReading(MINUET_X3, 1, NEW_M2);
  const moved = replaceMeasure(MINUET, 1, withTriplet, 1);
  assert.equal(compareScores(REFERENCE, moved).notes.f1, 1);
  assert.deepEqual(readingFromMeasure(moved, 1), NEW_M2);
});

/** Eine Seite wie von homr mit einer einzigen Zeile (divisions 2), ein Takt mit A4 B4 C5. */
const ONE_STAFF = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>2</divisions><key><fifths>1</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
<note>${P('A', 4)}<duration>2</duration><voice>1</voice><type>quarter</type></note><!-- imgpos: 1, 2 -->
<note>${P('B', 4)}<duration>2</duration><voice>1</voice><type>quarter</type></note>
<note>${P('C', 5)}<duration>2</duration><voice>1</voice><type>quarter</type></note>
</measure></part></score-partwise>`;

test('replaceMeasure: fehlende Zeilen der Quelle (keep / rest / empty), zu viele Zeilen = Fehler', () => {
  const keep = replaceMeasure(MINUET, 4, ONE_STAFF, 0);
  assert.equal(compareScores(MINUET, keep).notes.f1, 1); // untere Zeile blieb stehen
  assert.deepEqual(issueKeys(keep), issueKeys(MINUET));

  // 'rest': untere Zeile wird eine Taktpause über den ganzen 3/4-Takt (extractNotes zählt Zeilen ab 0)
  const rest = replaceMeasure(MINUET, 4, ONE_STAFF, 0, { missingStaves: 'rest' });
  const m = extractNotes(rest).measures[4];
  assert.deepEqual(m.notes.filter((n) => n.staff === 0).map((n) => n.midi), [69, 71, 72]);
  const lower = m.notes.filter((n) => n.staff === 1);
  assert.equal(lower.length, 1);
  assert.ok(lower[0].rest && lower[0].measureRest);
  assert.equal(lower[0].dur, 3);
  assert.deepEqual(issueKeys(rest), issueKeys(MINUET));

  const empty = replaceMeasure(MINUET, 4, ONE_STAFF, 0, { missingStaves: 'empty' });
  assert.deepEqual(extractNotes(empty).measures[4].notes.map((n) => n.staff), [0, 0, 0]);

  const three = ONE_STAFF.replace('<voice>1</voice><type>quarter</type></note><!--', '<voice>1</voice><type>quarter</type><staff>3</staff></note><!--');
  assert.throws(() => replaceMeasure(MINUET, 4, three, 0), /Zeile 3 gibt es hier nicht/);
});

// --- Elemente zwischen den Noten, <forward>, Notationen ----------------------------------------

test('Elemente zwischen den Noten (Dynamik, Schlüsselwechsel) bleiben an ihrer Zeit', () => {
  // in Takt 2: „p“ oben auf Zeit 1 (vor D5), Violinschlüssel unten auf Zeit 1 (vor A3/C4)
  const DYN = '<direction><direction-type><dynamics><p/></dynamics></direction-type><staff>1</staff></direction>';
  const CLEF = '<attributes><clef number="2"><sign>G</sign><line>2</line></clef></attributes>';
  const parts = MINUET.split('<measure number="2">');
  const [m2, rest] = parts[1].split('</measure>');
  const lines = m2.split('\n');
  const d5 = lines.findIndex((l) => l.includes('<step>D</step><octave>5</octave>'));
  lines.splice(d5, 0, DYN);
  const a3 = lines.findIndex((l) => l.includes('<step>A</step><octave>3</octave>'));
  lines.splice(a3, 0, CLEF);
  const xml = `${parts[0]}<measure number="2">${lines.join('\n')}</measure>${parts[1].slice(m2.length + '</measure>'.length)}`;
  assert.ok(rest !== undefined);
  const before = elementTimes(xml, 1).map((e) => `${e.name}@${e.t}`);
  assert.deepEqual(before, ['direction@1', 'attributes@1']);

  const out = applyReading(xml, 1, readingFromMeasure(xml, 1));
  assert.deepEqual(elementTimes(out, 1).map((e) => `${e.name}@${e.t}`), before);
  const clefs = (x) => extractNotes(x).measures[1].notes.map((n) => `${n.staff}:${n.midi}:${n.clef.sign}`);
  assert.deepEqual(clefs(out), clefs(xml));
  assert.deepEqual(clefs(out).filter((c) => c.startsWith('1:')), ['1:50:F', '1:57:G', '1:60:G', '1:57:G', '1:60:G']);

  // neue Fassung ohne Grenze auf Zeit 1: „p“ rückt nach vorn und bekommt <offset> 4 (= 1 Viertel)
  const changed = applyReading(xml, 1, { staves: [
    { staff: 1, voices: [[N('F#5', 'quarter', { dots: 1 }), N('E5', 'eighth'), N('D5', 'quarter')]] },
    { staff: 2, voices: [[N('D3', 'half'), N('A3', 'quarter'), N('C4', 'quarter', { chord: true })]] },
  ] });
  const times = elementTimes(changed, 1);
  const dyn = times.find((e) => e.name === 'direction');
  assert.equal(dyn.t, 1);
  assert.equal(kid(dyn.node, 'offset').text, '4');
  assert.deepEqual(dyn.node.children.map((c) => c.name), ['direction-type', 'offset', 'staff']);
  assert.equal(times.find((e) => e.name === 'attributes').t, 2); // Schlüssel bleibt vor A3, das jetzt auf Zeit 2 steht
});

test('readingFromMeasure: <forward> und unsichtbare Pausen werden Pausen, Einsätze bleiben', () => {
  // Takt 4: unten G3 durch <forward> ersetzt, oben G4/2 durch G4/4 + unsichtbare Pause
  const parts = MINUET.split('<measure number="4">');
  const end = parts[1].indexOf('</measure>');
  let m4 = parts[1].slice(0, end);
  m4 = m4.replace('<note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice><type>quarter</type><staff>2</staff></note>',
    '<forward><duration>4</duration><voice>2</voice><staff>2</staff></forward>');
  m4 = m4.replace('<note><pitch><step>G</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>',
    '<note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>'
    + '<note print-object="no"><rest/><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>');
  const xml = `${parts[0]}<measure number="4">${m4}${parts[1].slice(end)}`;
  assert.equal(readingToText(readingFromMeasure(xml, 3)), 'Zeile 1, Stimme 1: B4/8 A4/8 G4/4 rest/4\nZeile 2, Stimme 1: rest/4 [B3 D4]/2');
  const out = applyReading(xml, 3, readingFromMeasure(xml, 3));
  assert.equal(compareScores(xml, out).notes.f1, 1);
  assert.deepEqual(noteKeys(extractNotes(out).measures[3], { pitchedOnly: true }), noteKeys(extractNotes(xml).measures[3], { pitchedOnly: true }));
  assert.deepEqual(issueKeys(out), issueKeys(xml));

  // <forward> ohne <voice> am Ende einer Stimme zählt zu ihr (checkRhythm sieht die Stimme voll)
  const trailing = xml.replace('<note print-object="no"><rest/><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>', '<forward><duration>4</duration></forward>');
  assert.match(readingToText(readingFromMeasure(trailing, 3)), /^Zeile 1, Stimme 1: B4\/8 A4\/8 G4\/4 rest\/4$/m);
  assert.deepEqual(issueKeys(applyReading(trailing, 3, readingFromMeasure(trailing, 3))), issueKeys(trailing));
});

test('applyReading: Fingersatz und Lage unveränderter Noten bleiben, geänderte Noten sind neu', () => {
  const first = '<note><pitch><step>B</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>';
  const xml = MINUET.replace(first, '<note default-x="80"><pitch><step>B</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><stem>up</stem><staff>1</staff>'
    + '<notations><slur type="start"/><technical><fingering>3</fingering></technical></notations></note>');
  const reading = readingFromMeasure(xml, 0);
  reading.staves[0].voices[0][1].pitch = 'E5'; // D5 → E5
  const out = applyReading(xml, 0, reading);
  const [b4, e5] = notesOf(measuresOf(out)[0]);
  assert.equal(b4.attrs['default-x'], '80');
  assert.deepEqual(kid(b4, 'notations').children.map((c) => c.name), ['slur', 'technical']); // Bogen bleibt
  assert.equal(kid(e5, 'notations'), null);
  assert.equal(kid(kid(e5, 'pitch'), 'step').text, 'E');
  const plain = applyReading(xml, 0, reading, { keepNotations: false });
  assert.deepEqual(notesOf(measuresOf(plain)[0])[0].attrs, {});
});

test('partIndex: nur der gewählte Part ändert sich', () => {
  const two = MINUET.replace('</part-list>', '<score-part id="P2"><part-name>Zwei</part-name></score-part></part-list>')
    .replace('</score-partwise>', `${MINUET.slice(MINUET.indexOf('<part id="P1">'), MINUET.lastIndexOf('</part>') + 7).replace('<part id="P1">', '<part id="P2">')}\n</score-partwise>`);
  assert.equal(measureCount(two, { partIndex: 1 }), measureCount(MINUET));
  const out = applyReading(two, 1, NEW_M2, { partIndex: 1 });
  assert.deepEqual(measuresOf(out, 0).map(canon), measuresOf(two, 0).map(canon));
  assert.deepEqual(readingFromMeasure(out, 1, { partIndex: 1 }), NEW_M2);
  assert.deepEqual(readingFromMeasure(out, 1), readingFromMeasure(MINUET, 1));
  assert.throws(() => measureCount(two, { partIndex: 2 }), /Part-Index 2 gibt es nicht/);
});

// --- Fehler ---------------------------------------------------------------------------------------

test('Fehlerhafte Lesung: deutsche Meldung, Eingaben unverändert', () => {
  const good = () => ({ staves: [{ staff: 1, voices: [[N('B4', 'quarter'), N('D5', 'quarter'), N('G5', 'quarter')]] }] });
  const cases = [
    [(r) => { r.staves[0].voices[0][1].duration = 'quaver'; }, /Zeile 1, Stimme 1, Note 2: unbekannter Notenwert „quaver“/],
    [(r) => { r.staves[0].voices[0][1].pitch = 'H4'; }, /Zeile 1, Stimme 1, Note 2: unbekannte Tonhöhe „H4“.*deutsches H/],
    [(r) => { r.staves[0].voices[0][0].chord = true; }, /Akkordton .*ohne vorangehende Note/],
    [(r) => { r.staves[0].voices[0][1].tuplet = 4; }, /„tuplet“ 4 geht nicht/],
    [(r) => { r.staves[0].voices[0][1].dots = -1; }, /„dots“/],
    [(r) => { r.staves[0].voices[0][1].tie = 'yes'; }, /unbekannter Haltebogen „yes“/],
    [(r) => { r.staves[0].voices[0][0] = N('rest', '16th', { grace: true }); }, /Vorschlagsnote kann keine Pause sein/],
    [(r) => { r.staves[0].voices[0][1] = N('rest', 'quarter'); r.staves[0].voices[0][2].chord = true; }, /Akkordton nach einer Pause/],
    [(r) => { r.staves[0].staff = 0; }, /„staff“ muss eine ganze Zahl ab 1 sein/],
    [(r) => { delete r.staves; }, /„staves“/],
  ];
  const xmlBefore = MINUET.slice();
  for (const [spoil, msg] of cases) {
    const r = good();
    spoil(r);
    const copy = structuredClone(r);
    assert.throws(() => applyReading(MINUET, 0, r), msg);
    assert.throws(() => readingToText(r), msg);
    assert.throws(() => validateReading(r), msg);
    assert.deepEqual(r, copy, 'Lesung nicht verändert');
  }
  assert.equal(MINUET, xmlBefore);
  // Zeile, die es im Part nicht gibt; unbekannter Takt
  assert.throws(() => applyReading(MINUET, 0, { staves: [{ staff: 3, voices: [[N('C4', 'whole')]] }] }), /Zeile 3 gibt es hier nicht: Part-Index 0 hat 2 Notenzeilen/);
  assert.throws(() => applyReading(MINUET, 99, good()), /Takt-Index 99 gibt es nicht/);
  assert.throws(() => readingFromMeasure(MINUET, -1), /Takt-Index -1 gibt es nicht/);
  assert.throws(() => applyReading(MINUET, 0, good(), { missingStaves: 'weg' }), /missingStaves/);
  // gültige Lesung danach weiter verwendbar; fehlende Felder bekommen Standardwerte
  assert.equal(compareScores(MINUET, applyReading(MINUET, 0, readingFromMeasure(MINUET, 0))).notes.f1, 1);
  assert.deepEqual(validateReading({ staves: [{ staff: 1, voices: [[{ pitch: 'c#5', duration: 'half' }]] }] }),
    { staves: [{ staff: 1, voices: [[N('C#5', 'half')]] }] });
});

/** Ein Takt 4/4 mit acht Achteln, Balken zu vieren und einem Bogen von der 2. zur 5. Note. */
const beamed = () => {
  const steps = ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C'];
  return `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>K</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${steps.map((st, i) => `<note><pitch><step>${st}</step><octave>${i === 7 ? 5 : 4}</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><beam number="1">${['begin', 'continue', 'continue', 'end'][i % 4]}</beam>${i === 1 || i === 4 ? `<notations><slur number="1" type="${i === 1 ? 'start' : 'stop'}"/></notations>` : ''}</note>`).join('')}</measure></part></score-partwise>`;
};
const beamsOf = (n) => n.children.filter((c) => c.name === 'beam').map((b) => b.text);
const slursOf = (xml) => notesOf(measuresOf(xml)[0]).map((n) => (kid(n, 'notations')?.children || []).filter((c) => c.name === 'slur').map((c) => c.attrs.type).join()).map((t, i) => t && `${i}:${t}`).filter(Boolean);

test('applyReading: Bogen wandert mit, Balken bleiben, wo nichts anders ist', () => {
  const xml = beamed(), r = readingFromMeasure(xml, 0), v = r.staves[0].voices[0];
  v[0].duration = '16th'; v.splice(1, 0, { ...v[0], pitch: 'B3' }); // C wird zu C B als Sechzehntel
  const out = applyReading(xml, 0, r), notes = notesOf(measuresOf(out)[0]);
  assert.deepEqual(slursOf(out), ['2:start', '5:stop']);
  assert.deepEqual(notes.map(beamsOf), [['begin', 'begin'], ['continue', 'end'], ['end'], ['begin'], ['end'], ['begin'], ['continue'], ['continue'], ['end']]);
});

test('applyReading: Bogen verschwindet, wenn nur eine seiner Noten übrig ist, und Balken kommen nicht neu ins Stück', () => {
  const xml = beamed(), r = readingFromMeasure(xml, 0), n = r.staves[0].voices[0][1];
  r.staves[0].voices[0] = [{ ...n, duration: 'whole' }];
  assert.deepEqual(slursOf(applyReading(xml, 0, r)), []);
  const plain = xml.replace(/<beam.*?<\/beam>/g, ''), p = readingFromMeasure(plain, 0);
  p.staves[0].voices[0].reverse();
  assert.ok(!applyReading(plain, 0, p).includes('<beam'));
});
