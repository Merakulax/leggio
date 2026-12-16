/**
 * PSheetHero – Tests für den MusicXML-Parser (XML-Grundlagen, Anschläge, Wiederholungen, .mxl).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseXML, parseMusicXML, loadScoreFile, unzip } from '../src/score/musicxml.js';

const sample = (name) => readFileSync(new URL(`../samples/${name}`, import.meta.url), 'utf8');

// --- helpers to write tiny MusicXML documents ---------------------------------------------------
const STEPS = { c: 'C', d: 'D', e: 'E', f: 'F', g: 'G', a: 'A', b: 'B' };
/** note('c4', 4), note('f#3', 2, { chord: true, tie: 'stop' }), note(null, 4) = rest */
function note(pitch, dur, o = {}) {
  let body;
  if (!pitch) body = '<rest/>';
  else {
    const m = /^([a-g])(#|b)?(\d)$/.exec(pitch);
    body = `<pitch><step>${STEPS[m[1]]}</step>${m[2] ? `<alter>${m[2] === '#' ? 1 : -1}</alter>` : ''}<octave>${m[3]}</octave></pitch>`;
  }
  const ties = (o.tie || '').split(' ').filter(Boolean).map((t) => `<tie type="${t}"/>`).join('');
  return `<note>${o.grace ? '<grace/>' : ''}${o.chord ? '<chord/>' : ''}${body}${o.grace ? '' : `<duration>${dur}</duration>`}${ties}</note>`;
}
const attrs = (div = 1, beats = 4, type = 4) => `<attributes><divisions>${div}</divisions><time><beats>${beats}</beats><beat-type>${type}</beat-type></time></attributes>`;
const measure = (n, body, extra = '') => `<measure number="${n}"${extra}>${body}</measure>`;
const part = (id, measures) => `<part id="${id}">${measures.join('')}</part>`;
const doc = (...parts) => `<?xml version="1.0"?><score-partwise version="3.1"><part-list/>${parts.join('')}</score-partwise>`;
const C = (n, extraBody = '', first = false) => measure(n, `${first ? attrs() : ''}${extraBody}${note('c4', 4)}`);
const order = (score) => score.performanceMeasures.map((m) => m.measureIndex);
const repF = '<barline location="left"><repeat direction="forward"/></barline>';
const repB = (times) => `<barline location="right"><repeat direction="backward"${times ? ` times="${times}"` : ''}/></barline>`;
const endStart = (n) => `<barline location="left"><ending number="${n}" type="start"/></barline>`;
const endStop = (n, rep = false) => `<barline location="right"><ending number="${n}" type="${rep ? 'stop' : 'discontinue'}"/>${rep ? '<repeat direction="backward"/>' : ''}</barline>`;
/** measures of one whole note each; `spec[i]` = extra XML placed before (pre) / after (post) the note */
function wholeNotes(spec) {
  return doc(part('P1', spec.map((s, i) => measure(i + 1, `${i === 0 ? attrs() : ''}${s.pre || ''}${note('c4', 4)}${s.post || ''}`))));
}

test('XML parser: entities, CDATA, comments, PIs, doctype, both quote styles', () => {
  const root = parseXML(`﻿<?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE a [ <!ENTITY x "y"> <!-- > --> ]>
    <!-- comment with <tags> -->
    <a one="1 &amp; 2" two='say "hi"' three = "x&#65;&#x42;">
      text &lt;b&gt; &#228; &unknown;
      <![CDATA[ raw <c> & stuff ]]>
      <?pi ignored > ?>
      <b/><b empty=""></b>
      <ns:c>inner<!-- gone --></ns:c>
    </a>`);
  assert.equal(root.name, 'a');
  assert.deepEqual(root.attrs, { one: '1 & 2', two: 'say "hi"', three: 'xAB' });
  assert.match(root.text, /text <b> ä &unknown;/);
  assert.match(root.text, / raw <c> & stuff /);
  assert.deepEqual(root.children.map((c) => c.name), ['b', 'b', 'ns:c']);
  assert.equal(root.children[2].text, 'inner');
  assert.throws(() => parseXML('   '), /Wurzelelement/);
  assert.throws(() => parseMusicXML('<html></html>'), /Kein MusicXML/);
});

test('chords, backup/forward, rests and ties become onset groups', () => {
  const xml = doc(part('P1', [
    measure(1, attrs(2)
      + note('c4', 2) + note('e4', 2, { chord: true }) + note('g4', 2, { chord: true })   // beat 0: chord
      + note(null, 2)                                                                     // beat 1: rest
      + note('d4', 4, { tie: 'start' })                                                   // beat 2
      + '<backup><duration>8</duration></backup>'
      + note('c3', 4)                                                                     // beat 0 (second voice)
      + '<forward><duration>2</duration></forward>'
      + note('g2', 2)),                                                                   // beat 3
    measure(2, note('d4', 4, { tie: 'stop' }) + note('e4', 2, { tie: 'start' }) + note('g4', 2, { chord: true })
      + note('e4', 2, { tie: 'stop start' }) + note('a4', 2, { chord: true })
      + '<backup><duration>8</duration></backup>' + note('c3', 8)),
  ]));
  const s = parseMusicXML(xml);
  assert.equal(s.divisionsNote, 'beats are quarter notes');
  assert.deepEqual(s.measures.map((m) => [m.startBeat, m.beats]), [[0, 4], [4, 4]]);
  assert.deepEqual(s.events.map((e) => [e.measureIndex, e.beatInMeasure, e.pitches]), [
    [0, 0, [48, 60, 64, 67]],
    [0, 2, [62]],
    [0, 3, [43]],
    [1, 0, [48]],          // tied d4 does not sound again
    [1, 2, [64, 67]],
    [1, 3, [69]],          // e4 tied on, only a4 is new
  ]);
  assert.deepEqual(s.events.map((e) => e.writtenBeat), [0, 2, 3, 4, 6, 7]);
  assert.deepEqual(s.events.map((e) => e.id), [0, 1, 2, 3, 4, 5]);
  assert.equal(s.performance.length, 6);
  assert.equal(s.tempoBpm, 100);
});

test('grace notes are ignored, tempo and title are read, accidentals and tied notations work', () => {
  const xml = `<score-partwise><work><work-title>T&amp;T</work-title></work><part id="P1">
    <measure number="1">${attrs(1, 3, 4)}<direction><sound tempo="72"/></direction>
      ${note('d5', 0, { grace: true })}${note('c#5', 1)}${note('bb4', 1)}
      <note><pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><duration>1</duration><notations><tied type="stop"/></notations></note>
    </measure></part></score-partwise>`;
  const s = parseMusicXML(xml);
  assert.equal(s.title, 'T&T');
  assert.equal(s.tempoBpm, 72);
  assert.deepEqual(s.events.map((e) => e.pitches), [[73], [70]]);
  assert.deepEqual(s.measures[0].timeSig, [3, 4]);
});

test('divisions and time signature changes, pickup measure', () => {
  const xml = doc(part('P1', [
    measure(0, attrs(1, 3, 4) + note('g4', 1), ' implicit="yes"'),
    measure(1, note('c5', 1) + note('d5', 1) + note('e5', 1)),
    measure(2, attrs(4, 6, 8) + note('f5', 6) + note('g5', 2) + note('a5', 2) + note('b5', 2)),
    measure(3, note(null, 12)),
  ]));
  const s = parseMusicXML(xml);
  assert.deepEqual(s.measures.map((m) => m.beats), [1, 3, 3, 3]);
  assert.deepEqual(s.measures.map((m) => m.startBeat), [0, 1, 4, 7]);
  assert.deepEqual(s.measures.map((m) => m.timeSig), [[3, 4], [3, 4], [6, 8], [6, 8]]);
  assert.deepEqual(s.measures.map((m) => m.number), ['0', '1', '2', '3']);
  assert.deepEqual(s.events.map((e) => e.writtenBeat), [0, 1, 2, 3, 4, 5.5, 6, 6.5]);
  assert.equal(s.totalPerfBeats, 10);
});

test('several parts are merged by time; timewise scores are accepted', () => {
  const p1 = [measure(1, attrs(2) + note('c5', 4) + note('d5', 4)), measure(2, note('e5', 8))];
  const p2 = [measure(1, attrs(1) + note('c3', 1) + note('g3', 1) + note('c3', 2)), measure(2, note('c5', 2) + note('e5', 2))];
  const s = parseMusicXML(doc(part('P1', p1), part('P2', p2)));
  assert.deepEqual(s.events.map((e) => [e.writtenBeat, e.pitches]), [
    [0, [48, 72]], [1, [55]], [2, [48, 74]], [4, [72, 76]], [6, [76]],
  ]);
  const tw = `<score-timewise>
    <measure number="1"><part id="P1">${attrs(2)}${note('c5', 4)}${note('d5', 4)}</part><part id="P2">${attrs(1)}${note('c3', 1)}${note('g3', 1)}${note('c3', 2)}</part></measure>
    <measure number="2"><part id="P1">${note('e5', 8)}</part><part id="P2">${note('c5', 2)}${note('e5', 2)}</part></measure>
  </score-timewise>`;
  assert.deepEqual(parseMusicXML(tw).events, s.events);
});

test('repeats: plain, times="3", implicit start', () => {
  assert.deepEqual(order(parseMusicXML(wholeNotes([{}, { pre: repF }, { post: repB() }, {}]))), [0, 1, 2, 1, 2, 3]);
  assert.deepEqual(order(parseMusicXML(wholeNotes([{}, { post: repB() }, {}]))), [0, 1, 0, 1, 2]);
  assert.deepEqual(order(parseMusicXML(wholeNotes([{ pre: repF }, { post: repB(3) }, {}]))), [0, 1, 0, 1, 0, 1, 2]);
  // two repeated sections in a row
  assert.deepEqual(order(parseMusicXML(wholeNotes([{ pre: repF }, { post: repB() }, { pre: repF }, { post: repB() }]))), [0, 1, 0, 1, 2, 3, 2, 3]);
});

test('voltas: first/second ending and number lists like "1, 2"', () => {
  const s = parseMusicXML(wholeNotes([
    { pre: repF }, {}, { pre: endStart('1'), post: endStop('1', true) }, { pre: endStart('2'), post: endStop('2') }, {},
  ]));
  assert.deepEqual(order(s), [0, 1, 2, 0, 1, 3, 4]);
  assert.deepEqual(s.performance.map((p) => p.perfBeat), [0, 4, 8, 12, 16, 20, 24]);
  assert.deepEqual(s.performance.map((p) => p.eventId), [0, 1, 2, 0, 1, 3, 4]);

  const s2 = parseMusicXML(wholeNotes([
    { pre: repF }, { pre: endStart('1, 2'), post: endStop('1, 2', true) }, { pre: endStart('3'), post: endStop('3') }, {},
  ]));
  assert.deepEqual(order(s2), [0, 1, 0, 1, 0, 2, 3]);

  // a two-measure first ending, then a new repeated section starts with pass 1 again
  const s3 = parseMusicXML(wholeNotes([
    {}, { pre: endStart('1') }, { post: endStop('1', true) }, { pre: endStart('2'), post: endStop('2') },
    { pre: repF }, { pre: endStart('1'), post: endStop('1', true) }, { pre: endStart('2'), post: endStop('2') },
  ]));
  assert.deepEqual(order(s3), [0, 1, 2, 0, 3, 4, 5, 4, 6]);
});

test('D.C. al Fine, D.S. al Coda; repeats are not taken again after the jump', () => {
  const snd = (a) => `<direction><direction-type><words>x</words></direction-type><sound ${a}="yes"/></direction>`;
  const dc = parseMusicXML(wholeNotes([{}, { post: snd('fine') }, {}, { post: snd('dacapo') }]));
  assert.deepEqual(order(dc), [0, 1, 2, 3, 0, 1]);

  const ds = parseMusicXML(wholeNotes([
    {}, { pre: '<sound segno="segno"/>' }, { post: snd('tocoda') }, {}, { post: '<sound dalsegno="segno"/>' }, { pre: '<sound coda="coda"/>' }, {},
  ]));
  assert.deepEqual(order(ds), [0, 1, 2, 3, 4, 1, 2, 5, 6]);

  const rep = parseMusicXML(wholeNotes([
    { pre: repF }, { pre: endStart('1'), post: endStop('1', true) }, { pre: endStart('2'), post: endStop('2') + snd('fine') }, { post: snd('dacapo') },
  ]));
  assert.deepEqual(order(rep), [0, 1, 0, 2, 3, 0, 2]);
});

test('sample pieces parse with the expected structure', () => {
  const minuet = parseMusicXML(sample('demo-minuet.musicxml'));
  assert.equal(minuet.title, 'Kleines Menuett in G');
  assert.equal(minuet.measures.length, 34);
  assert.equal(minuet.tempoBpm, 108);
  const expected = [];
  for (let i = 0; i < 16; i++) expected.push(i);
  for (let i = 0; i < 14; i++) expected.push(i);
  expected.push(16, 17);
  for (let pass = 0; pass < 2; pass++) for (let i = 18; i < 34; i++) expected.push(i);
  assert.deepEqual(order(minuet), expected);
  assert.equal(minuet.totalPerfBeats, 64 * 3);
  assert.ok(minuet.events.some((e) => e.pitches.length >= 3), 'has chords with both hands');
  // the tie into the last measure: g4 (67) must not be struck again there
  const last = minuet.events.filter((e) => e.measureIndex === 33);
  assert.deepEqual(last.map((e) => e.pitches), [[43, 50, 55]]);
  for (let i = 1; i < minuet.performance.length; i++) assert.ok(minuet.performance[i].perfBeat > minuet.performance[i - 1].perfBeat);

  const rondo = parseMusicXML(sample('demo-rondo.musicxml'));
  assert.equal(rondo.measures.length, 68);
  assert.equal(rondo.performance.length, rondo.events.length);
  const pitchesOf = (m) => JSON.stringify(rondo.events.filter((e) => e.measureIndex === m).map((e) => [e.beatInMeasure, e.pitches]));
  for (let k = 0; k < 8; k++) for (const start of [16, 40, 56]) assert.equal(pitchesOf(start + k), pitchesOf(k), 'A returns identically');

  const lull = parseMusicXML(sample('demo-wiegenlied.musicxml'));
  assert.equal(lull.measures[0].beats, 1);
  assert.equal(lull.measures[0].implicit, true);
  assert.deepEqual(order(lull), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(lull.events.filter((e) => e.measureIndex === 3).map((e) => e.beatInMeasure), [0, 1, 1.5, 2]);
});

// --- .mxl ---------------------------------------------------------------------------------------
async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** Minimal ZIP writer for the test (CRC left 0: the reader does not verify it). */
async function makeZip(entries) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const raw = enc.encode(e.text);
    const data = e.store ? raw : await deflateRaw(raw);
    const local = new Uint8Array(30 + name.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(8, e.store ? 0 : 8, true);
    dv.setUint32(18, data.length, true); dv.setUint32(22, raw.length, true); dv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(10, e.store ? 0 : 8, true);
    cv.setUint32(20, data.length, true); cv.setUint32(24, raw.length, true); cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cen.set(name, 46);
    chunks.push(local, data);
    central.push(cen);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, eocd];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}

test('loadScoreFile reads plain text, buffers, Blobs and compressed .mxl', async () => {
  const xml = sample('demo-minuet.musicxml');
  const ref = parseMusicXML(xml);
  const container = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="score/menuett.xml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>';
  const zip = await makeZip([
    { name: 'mimetype', text: 'application/vnd.recordare.musicxml', store: true },
    { name: 'META-INF/container.xml', text: container },
    { name: 'score/menuett.xml', text: xml },
  ]);
  assert.ok(zip.length < xml.length / 4, 'really compressed');
  const files = await unzip(zip);
  assert.deepEqual([...files.keys()], ['mimetype', 'META-INF/container.xml', 'score/menuett.xml']);

  const fromMxl = await loadScoreFile(zip.buffer, 'menuett.mxl');
  assert.deepEqual(fromMxl.events, ref.events);
  assert.deepEqual(fromMxl.performance, ref.performance);
  assert.equal(fromMxl.fileName, 'menuett.mxl');

  // without container.xml the first MusicXML file is used
  const zip2 = await makeZip([{ name: 'x.musicxml', text: xml, store: true }]);
  assert.deepEqual((await loadScoreFile(new Blob([zip2]), 'x.mxl')).events, ref.events);

  const bytes = new TextEncoder().encode(xml);
  assert.deepEqual((await loadScoreFile(bytes, 'a.musicxml')).events, ref.events);
  assert.deepEqual((await loadScoreFile(xml)).events, ref.events);
  const untitled = await loadScoreFile(wholeNotes([{}]), 'Mein Stück.musicxml');
  assert.equal(untitled.title, 'Mein Stück');
  await assert.rejects(loadScoreFile(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])), /ZIP/);
});
