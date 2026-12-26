import test from 'node:test';
import assert from 'node:assert/strict';
import { capellaToMusicXML, capxToMusicXML } from '../src/score/capella.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { storedZip } from './helfer/zip.mjs';

// --- kleine capella-Schreibhilfe ---------------------------------------------------------------
const head = (h) => { const [, pitch, sign, tie] = /^([A-G]\d)([#b]?)([<>]*)$/.exec(h); return `<head pitch="${pitch}">${sign ? `<alter step="${sign === '#' ? 1 : -1}"/>` : ''}${tie ? `<tie${tie.includes('<') ? ' begin="true"' : ''}${tie.includes('>') ? ' end="true"' : ''}/>` : ''}</head>`; };
/** n('1/4', 'C5 E5') – c' heißt in capella C5; „<“ beginnt einen Haltebogen, „>“ beendet ihn */
const n = (base, heads, { dur = '', in: inner = '', extra = '' } = {}) => `<chord>${extra}<duration base="${base}"${dur}>${inner}</duration><heads>${heads.split(' ').map(head).join('')}</heads></chord>`;
const r = (base) => `<rest><duration base="${base}"/></rest>`;
const draw = (x, range = 0) => `<drawObjects><drawObj>${range ? `<basic noteRange="${range}"/>` : ''}${x}</drawObj></drawObjects>`;
const sign = (c) => draw(`<text x="0" y="4"><font face="capella3" height="18"/><content>${c}</content></text>`);
const triplet = '<tuplet count="3"/>';
/** systems: je System je Notenzeile die Stimmen */
const capx = (time, systems, { brackets = '' } = {}) => {
  const staves = systems[0].length;
  return `<?xml version="1.0" encoding="UTF-8"?><score xmlns="http://www.capella.de/CapXML/2.0"><layout><staves>${Array.from({ length: staves }, (_, i) => `<staffLayout description="s${i}"><sound instr="0" volume="100"/></staffLayout>`).join('')}</staves>${brackets}</layout><systems>${systems.map((s) => `<system><staves>${s.map((voices, i) => `<staff layout="s${i}" defaultTime="${time}"><voices>${voices.map((v) => `<voice><noteObjects>${v}</noteObjects></voice>`).join('')}</voices></staff>`).join('')}</staves></system>`).join('')}</systems></score>`;
};
const read = (...a) => parseMusicXML(capellaToMusicXML(capx(...a)));
const sounds = (s) => s.events.map((e) => `${e.writtenBeat}:${e.pitches.join('+')}`);

test('Tonhöhen, Vorzeichen, Triolen und Akkorde; Taktstriche entstehen aus der Taktart', () => {
  const s = read('2/4', [[[`<keySign fifths="-1"/>${n('1/8', 'C5', { in: triplet })}${n('1/8', 'D5', { in: triplet })}${n('1/8', 'E5', { in: triplet })}${n('1/4', 'B4b D5')}${n('1/2', 'F5#')}`]]]);
  assert.deepEqual(s.measures.map((m) => m.beats), [2, 2]);
  assert.deepEqual(s.events.map((e) => e.pitches), [[60], [62], [64], [58, 62], [66]]);
  assert.ok(Math.abs(s.events[1].writtenBeat - 1 / 3) < 1e-3);
  assert.equal(s.events[3].writtenBeat, 1);
});

test('Auftakt endet an einem gesetzten Taktstrich, danach zählt der Takt neu', () => {
  const s = read('3/4', [[[`${n('1/4', 'G5')}<barline/>${n('1/2', 'C6', { dur: ' dots="1"' })}${n('1/2', 'G5', { dur: ' dots="1"' })}<barline type="end"/>`]]]);
  assert.deepEqual(s.measures.map((m) => [m.number, m.beats, m.implicit]), [['0', 1, true], ['1', 3, false], ['2', 3, false]]);
});

test('Zeilenwechsel mitten im Takt: Die Hälften gehören zusammen, Haltebogen darüber ist ein Anschlag', () => {
  const s = read('4/4', [
    [[`${n('1/4', 'C5')}<barline/>${n('1/1', 'D5')}${n('1/2', 'E5')}${n('1/4', 'F5<')}`]],
    [[`${n('1/4', 'F5>')}<barline/>${n('1/1', 'G5')}`]],
  ]);
  assert.deepEqual(s.measures.map((m) => m.beats), [1, 4, 4, 4]);
  assert.deepEqual(sounds(s), ['0:60', '1:62', '5:64', '7:65', '9:67']);
  assert.equal(s.events[3].lens[0], 2);
});

test('Wiederholung mit zwei Klammern wird richtig gespielt', () => {
  const volta = (k) => draw(`<volta x1="0" x2="4" y="-6" firstNumber="${k}"/>`);
  const s = read('4/4', [[[`<barline type="repBegin"/>${n('1/1', 'C5')}${n('1/1', 'D5', { extra: volta(1) })}<barline type="repEnd"/>${n('1/1', 'E5', { extra: volta(2) })}<barline type="end"/>`]]]);
  assert.deepEqual(s.performance.map((p) => s.events[p.eventId ?? p].pitches[0]), [60, 62, 60, 64]);
});

test('Haltebögen: zwei Stimmen auf einem Ton, fehlendes Ende hält, fehlender Anfang schlägt neu an', () => {
  const both = read('4/4', [[[`${n('1/2', 'C5')}${n('1/2', 'B4<')}${n('1/1', 'B4>')}`, `${n('1/2', 'E4')}${n('1/2', 'B4<')}${n('1/1', 'B4>')}`]]]);
  assert.deepEqual(sounds(both), ['0:52+60', '2:59']);
  assert.deepEqual(sounds(read('4/4', [[[`${n('1/2', 'C5<')}${n('1/2', 'C5')}`]]])), ['0:60']);
  assert.deepEqual(sounds(read('4/4', [[[`${n('1/2', 'C5')}${n('1/2', 'C5>')}`]]])), ['0:60', '2:60']);
});

test('Wiederholung endet am Zeilenende, die nächste beginnt am Zeilenanfang; „(Fine)“ weit unter den Noten gilt', () => {
  const played = (s) => s.performance.map((p) => s.events[p.eventId].pitches[0]);
  const s = read('4/4', [[[`<barline type="repBegin"/>${n('1/1', 'C5')}<barline type="repEnd"/>`]], [[`<barline type="repBegin"/>${n('1/1', 'D5')}<barline type="repEnd"/>`]]]);
  assert.deepEqual(played(s), [60, 60, 62, 62]);
  const words = (y, text) => draw(`<text x="0" y="${y}"><font face="Arial" height="10"/><content>${text}</content></text>`);
  const fine = read('4/4', [[[`${n('1/1', 'C5', { extra: words(18, '(Fine)') })}<barline type="double"/>${n('1/1', 'D5', { extra: words(18, 'D.C. al Fine') })}<barline type="end"/>`]]]);
  assert.deepEqual(played(fine), [60, 62, 60]);
});

test('„C“ wird in der nächsten Zeile nicht zu einem Taktwechsel auf 4/4', () => {
  const xml = capellaToMusicXML(capx('4/4', [[[`<timeSign time="C"/>${n('1/1', 'C5')}`]], [[n('1/1', 'D5')]]]));
  assert.deepEqual(xml.match(/<time\b[^>]*>/g), ['<time symbol="common">']);
});

test('Zwei Zeilen, zwei Stimmen, Ganztaktpausen über mehrere Takte', () => {
  const s = read('3/4', [[[n('1/2', 'E5', { dur: ' dots="1"' }).repeat(3), n('1/4', 'C5').repeat(9)], [`<clefSign clef="bass"/>${r('2')}${n('1/2', 'C4', { dur: ' dots="1"' })}`]]]);
  assert.deepEqual(s.measures.map((m) => m.beats), [3, 3, 3]);
  assert.deepEqual(sounds(s), ['0:60+64', '1:60', '2:60', '3:60+64', '4:60', '5:60', '6:48+60+64', '7:60', '8:60']);
  assert.equal(new Set(s.events.flatMap((e) => e.lines)).size, 2);
});

test('Vorschlag ohne eigene Zeit, Dynamik, Gabel, Verzierung, Fermate, Fingersatz', () => {
  const finger = draw('<text x="0" y="-5"><font face="Arial" height="9"/><content>3</content></text>');
  const xml = capellaToMusicXML(capx('4/4', [[[`${n('1/8', 'D5', { dur: ' noDuration="true"' })}${n('1/4', 'C5', { extra: sign('p') })}${n('1/4', 'E5', { extra: draw('<wedge x1="0" y1="4" x2="0" y2="4"/>', 1) })}${n('1/4', 'F5', { extra: sign('t') })}${n('1/4', 'G5', { extra: finger })}${n('1/1', 'A5', { extra: sign('u') })}`]]]));
  const s = parseMusicXML(xml);
  assert.deepEqual(sounds(s), ['0:60', '1:64', '2:65', '3:67', '4:69']);
  assert.deepEqual(s.events[0].graces, [[62]]);
  assert.equal(s.dynamicMarks[0].name, 'p');
  assert.deepEqual(s.dynamicMarks[1].until, { measureIndex: 0, beat: 2 });
  assert.match(xml, /<ornaments><trill-mark\/><\/ornaments>/);
  assert.match(xml, /<fingering placement="above">3<\/fingering>/);
  assert.ok(s.tempoMarks.some((m) => m.kind === 'hold' && m.measureIndex === 1));
});

test('Liedtext: Silben mit Trennstrich hängen zusammen', () => {
  const sung = (t, hyphen = '') => `<lyric><verse i="0"${hyphen}>${t}</verse></lyric>`, h = ' hyphen="true"';
  const xml = capellaToMusicXML(capx('4/4', [[[n('1/4', 'C5', { extra: sung('Lau', h) }) + n('1/4', 'D5', { extra: sung('fen', h) }) + n('1/4', 'E5', { extra: sung('de') }) + n('1/4', 'F5', { extra: sung('Welt') })]]]));
  assert.deepEqual([...xml.matchAll(/<syllabic>(\w+)</g)].map((m) => m[1]), ['begin', 'middle', 'end', 'single']);
});

test('Balken nach Zählzeiten, „divide“ trennt', () => {
  const xml = capellaToMusicXML(capx('4/4', [[[n('1/8', 'C5').repeat(4) + n('1/8', 'C5', { extra: '<beam group="divide"/>' }) + n('1/16', 'D5').repeat(2) + n('1/8', 'E5') + r('1/8')]]]));
  assert.deepEqual([...xml.matchAll(/<beam number="1">(\w+)</g)].map((m) => m[1]), ['begin', 'continue', 'continue', 'end', 'begin', 'end']);
});

test('Datei als ZIP und in ISO-8859-1; altes .cap und fremde ZIPs bekommen eine klare Meldung', async () => {
  const text = capx('4/4', [[[n('1/1', 'C5', { extra: '<lyric><verse i="0">schön</verse></lyric>' })]]]).replace('UTF-8', 'ISO-8859-1');
  const xml = await capxToMusicXML(storedZip({ 'score.xml': Buffer.from(text, 'latin1') }));
  assert.match(xml, /<text>schön<\/text>/);
  await assert.rejects(capxToMusicXML(new TextEncoder().encode('cap3-v:123')), /alte capella-Format/);
  await assert.rejects(capxToMusicXML(storedZip({ 'x.txt': Buffer.from('x') })), /score\.xml/);
});
