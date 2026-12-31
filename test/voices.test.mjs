import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeDoc } from '../src/annot/storage.js';
import { ScoreSimulator } from '../src/input/simulator.js';
import { SoundFeed } from '../src/remote/sound.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { fitVoices, hiddenLines, levelOf, normalizeVoices, voicing, voicesOf } from '../src/score/voices.js';
import { pale } from '../src/view/voiceveil.js';

const note = (step, octave, duration, more = '') => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${duration}</duration>${more}</note>`;
/** parts: [{ name, clef, staves, bars: [Inhalt …] }] */
const xml = (parts) => `<score-partwise><part-list>${parts.map((p, i) => `<score-part id="P${i}"><part-name>${p.name || ''}</part-name></score-part>`).join('')}</part-list>${parts.map((p, i) => `<part id="P${i}">${p.bars.map((b, k) => `<measure number="${k + 1}">${k ? '' : `<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>${p.staves ? `<staves>${p.staves}</staves>` : ''}<clef><sign>${p.clef || 'G'}</sign></clef></attributes>`}${b}</measure>`).join('')}</part>`).join('')}</score-partwise>`;
const names = (parts) => voicesOf(parseMusicXML(xml(parts))).map((v) => `${v.line} ${v.name}`);
const one = [note('C', 4, 4)];
const duo = parseMusicXML(xml([
  { name: 'Violine', bars: [note('E', 5, 1) + note('G', 4, 1) + note('A', 4, 2), note('C', 5, 4)] },
  { name: 'Cello', bars: [note('C', 3, 1) + note('G', 4, 3), note('C', 3, 4)] },
]));
const play = (voices, opts = {}, score = duo) => new ScoreSimulator(score, null, { voices, tempoBpm: 60, legato: 1, ...opts }).generate();
const heard = (evs) => evs.filter((e) => e.type === 'on' && !e.mute).map((e) => e.pitch);

test('Namen: Hände am Klavier, gedruckte Namen, namenlose Streichquartette', () => {
  assert.deepEqual(names([{ name: 'Piano', staves: 2, bars: one }]), ['0/1 Rechte Hand', '0/2 Linke Hand']);
  assert.deepEqual(names([{ name: 'Flöte', bars: one }, { name: 'Klavier', staves: 2, bars: one }]), ['0/1 Flöte', '1/1 Klavier: Rechte Hand', '1/2 Klavier: Linke Hand']);
  assert.deepEqual(names([{ name: 'Violin', bars: one }, { name: 'Violin', bars: one }]), ['0/1 Violin 1', '1/1 Violin 2']);
  assert.deepEqual(names(['G', 'G', 'C', 'F'].map((clef) => ({ name: 'Voice', clef, bars: one }))), ['0/1 Violine 1', '1/1 Violine 2', '2/1 Viola', '3/1 Violoncello']);
  assert.deepEqual(names(['G', 'G', 'G', 'F'].map((clef) => ({ clef, bars: one }))), ['0/1 Stimme 1', '1/1 Stimme 2', '2/1 Stimme 3', '3/1 Stimme 4']);
  assert.deepEqual(voicesOf(null), []);
});

test('Stumm: Die Töne fehlen im Klang, für die Stelle kommen sie weiter', () => {
  const all = play(null), quiet = play({ mute: ['1/1'], front: [] });
  assert.deepEqual(quiet.filter((e) => e.type === 'on').map((e) => e.pitch), all.filter((e) => e.type === 'on').map((e) => e.pitch));
  assert.deepEqual(heard(quiet), [76, 67, 69, 72]);
  assert.deepEqual(heard(play({ mute: ['0/1', '1/1'] })), []);
});

test('Spielen zwei Stimmen denselben Ton, klingt er, solange eine davon zu hören ist, und so lang wie dort', () => {
  const length = (mute) => { const e = play({ mute }), on = e.find((x) => x.type === 'on' && x.pitch === 67); return !on.mute && Math.round(e.find((x) => x.type === 'off' && x.pitch === 67).time - on.time); };
  assert.equal(length(['0/1']), 3000);
  assert.equal(length(['1/1']), 1000);
  assert.equal(length(['0/1', '1/1']), false);
});

test('Haltebögen und Vorschläge gehören zu ihrer Stimme', () => {
  const tie = (type) => `<tie type="${type}"/>`, grace = '<note><grace/><pitch><step>B</step><octave>4</octave></pitch></note>';
  const s = parseMusicXML(xml([{ bars: [note('C', 5, 4, tie('start')), note('C', 5, 4, tie('stop'))] }, { bars: [grace + note('C', 5, 1) + note('D', 5, 3), note('E', 5, 4)] }]));
  assert.deepEqual(s.events[0].shared, [[{ line: '0/1', len: 8 }, { line: '1/1', len: 1 }]]);
  assert.deepEqual(s.events[0].graceLines, ['1/1']);
  assert.deepEqual(heard(play({ mute: ['1/1'] }, {}, s)), [72]);
  assert.deepEqual(heard(play({ mute: ['0/1'] }, {}, s)), [71, 72, 74, 76]);
});

test('Ein stummer Ton beendet keinen klingenden auf derselben Taste', () => {
  const s = parseMusicXML(xml([{ bars: [note('C', 5, 4)] }, { bars: [note('E', 4, 2) + note('C', 5, 2)] }]));
  const off = (mute) => play({ mute, front: [] }, {}, s).find((e) => e.type === 'off' && e.pitch === 72 && !e.mute).time;
  assert.equal(Math.round(off(['1/1'])), 4000);
});

test('Hervorheben: lauter als der Rest, aber nur, wenn die Stimme klingt', () => {
  const vel = (voices, pitch) => play(voices).find((e) => e.type === 'on' && e.pitch === pitch).velocity;
  assert.ok(vel({ front: ['0/1'] }, 76) > vel(null, 76));
  assert.ok(vel({ front: ['0/1'] }, 48) < vel(null, 48));
  assert.equal(vel({ front: ['0/1'], mute: ['0/1'] }, 48), vel(null, 48));
});

test('Umschalten mitten im Spiel, auch wenn alles stumm war', () => {
  let now = 0;
  const sim = new ScoreSimulator(duo, null, { tempoBpm: 60, now: () => now, voices: { mute: ['0/1', '1/1'] } });
  sim.start(0); clearTimeout(sim._timer);
  assert.deepEqual(heard(sim._queue), []);
  now = 500; sim._tick(); clearTimeout(sim._timer);
  sim.setVoices(null); clearTimeout(sim._timer);
  assert.deepEqual(heard(sim._queue), [67, 69, 48, 72]);
  const plan = sim._queue;
  sim.setVoices({ mute: [], front: [] });
  assert.equal(sim._queue, plan, 'gleiche Wahl plant nicht neu');
  sim.stop();
});

test('Stumme Töne gehen auch nicht ans Tablet', () => {
  const sent = [], evs = play({ mute: ['1/1'] });
  const feed = new SoundFeed({ ahead: () => evs.splice(0), skipAhead() {} }, { send: (m) => sent.push(...m.ev), velocity: (e) => e.velocity, voice: () => ({}), now: () => 0 });
  feed.begin(); feed.stop();
  assert.ok(sent.length && sent.every(([, pitch]) => pitch !== 48));
});

test('Die Wahl übersteht Speichern und wird geprüft', () => {
  assert.equal(normalizeVoices({ mute: [], front: [] }), null);
  assert.equal(normalizeVoices('x'), null);
  assert.deepEqual(normalizeVoices({ mute: ['0/2', '0/2', 5, '<b>'] }), { mute: ['0/2'], front: [], hide: [], level: {} });
  const file = { hash: 'h', name: 'n' };
  assert.deepEqual(normalizeDoc({ file, items: [], voices: { mute: ['0/2'], front: [] } }, file).voices, { mute: ['0/2'], front: [], hide: [], level: {} });
  assert.equal('voices' in normalizeDoc({ file, items: [], voices: 7 }, file), false);
});

test('Blasse Streifen: alles außer der gewählten Zeile, unklare Systeme bleiben', () => {
  const staves = [0, 1, 2, 3].map((k) => ({ top: 10 + 20 * k, bottom: 14 + 20 * k }));
  assert.deepEqual(pale(staves, { on: [2], of: 4 }, 0, 90, 1), [[4, 42], [62, 90]]);
  assert.deepEqual(pale(staves, { on: [0, 3], of: 4 }, 0, 90, 1), [[22, 62]]);
  assert.deepEqual(pale(staves.slice(1), { on: [2], of: 4 }, 0, 90, 1), []);
});

test('Ausgeblendetes fehlt nur im Blatt, und eine Zeile bleibt immer stehen', () => {
  const two = [{ line: '0/1', staff: '0/1' }, { line: '0/2', staff: '0/2' }], hide = (...lines) => normalizeVoices({ hide: lines });
  assert.deepEqual(hiddenLines(two, hide('0/2')), ['0/2']);
  assert.deepEqual(hiddenLines(two, hide('0/1', '0/2')), []);
  assert.deepEqual(hiddenLines(two, hide('5/1')), []);
  assert.deepEqual(hiddenLines(two, null), []);
  assert.equal(voicing(hide('0/2')), null);
});

test('Triller in einer stummen Stimme sind auch mit ihren Nebentönen still', () => {
  const sc = parseMusicXML(xml([{ bars: [note('A', 4, 4, '<notations><ornaments><trill-mark/></ornaments></notations>')] }, { bars: [note('C', 3, 4)] }]));
  assert.ok(heard(play(null, {}, sc)).length > 4);
  assert.deepEqual(heard(play({ mute: ['0/1'] }, {}, sc)), [48]);
  assert.ok(play({ mute: ['0/1'] }, {}, sc).filter((e) => e.type === 'off' && e.pitch !== 48).every((e) => e.mute));
});

const back = (n) => `<backup><duration>${n}</duration></backup>`;
const sung = (step, octave, len, voice, staff) => note(step, octave, len, `<voice>${voice}</voice><staff>${staff}</staff>`);
const choral = (last = '') => xml([{ name: 'Klavier', staves: 2, bars: [0, 1].map(() => sung('C', 5, 4, 1, 1) + back(4) + sung('E', 4, 2, 2, 1) + sung('F', 4, 2, 2, 1) + back(4) + sung('G', 3, 4, 5, 2) + back(4) + sung('C', 3, 4, 6, 2)).concat(last || []) }]);

test('Chorsatz auf zwei Zeilen: Sopran, Alt, Tenor, Bass einzeln', () => {
  const sc = parseMusicXML(choral());
  assert.deepEqual(voicesOf(sc).map((v) => `${v.line} ${v.staff} ${v.name}`), ['0/1.1 0/1 Sopran', '0/1.2 0/1 Alt', '0/2.1 0/2 Tenor', '0/2.2 0/2 Bass']);
  assert.deepEqual(sc.events[0].lines, ['0/2', '0/2', '0/1', '0/1']); // die Zeilen bleiben, wie der Follower sie kennt
  assert.deepEqual(heard(play({ mute: ['0/1.2', '0/2.1'] }, {}, sc)), [48, 72, 48, 72]);
  assert.deepEqual(heard(play({ mute: ['0/1'] }, {}, sc)), [48, 55, 48, 55]); // eine Wahl für die ganze Zeile gilt weiter
  assert.deepEqual(fitVoices(voicesOf(sc), { mute: ['0/1', '7/1'] }).mute, ['0/1.1', '0/1.2']);
});

test('Chorsatz: Takt mit nur einem Hals je Zeile, oben Sopran, unten Alt, ein einzelner Ton gehört beiden', () => {
  const sc = parseMusicXML(choral(sung('E', 4, 2, 1, 1) + `<note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><staff>1</staff></note>` + sung('A', 4, 2, 1, 1)));
  const last = (mute) => heard(play({ mute }, {}, sc)).slice(-3);
  assert.deepEqual(last(['0/2', '0/1.1']).slice(-2), [64, 69]);
  assert.deepEqual(last(['0/2', '0/1.2']).slice(-2), [67, 69]);
});

test('Eine zweite Stimme in wenigen Takten trennt die Zeile nicht', () => {
  const one = sung('C', 4, 4, 1, 1), two = one + back(4) + sung('E', 3, 4, 2, 1);
  assert.deepEqual(names([{ name: 'Flöte', bars: [one, one, one, two] }, { name: 'Oboe', bars: [one] }]), ['0/1 Flöte', '1/1 Oboe']);
  assert.deepEqual(names([{ name: 'Flöte', bars: [one, two] }, { name: 'Oboe', bars: [one] }]), ['0/1.1 Flöte 1', '0/1.2 Flöte 2', '1/1 Oboe']);
});

test('Lautstärke: 50 % sind am Flügel 6 dB, Hervorheben stellt nur die Regler, die niemand bewegt hat', () => {
  const vel = (voices) => play(voices).find((e) => e.type === 'on' && e.pitch === 48).velocity;
  const drop = 48 * Math.log10(vel({ level: { '1/1': 100, '0/1': 50 } }) / vel({ level: { '1/1': 50 } }));
  assert.ok(Math.abs(drop - 6) < 0.3, String(drop));
  assert.ok(vel({ level: { '1/1': 150 } }) > vel(null));
  const own = normalizeVoices({ front: ['0/1'], level: { '1/1': 100, '2/1': 7000, x: 5, '3/1': 'laut' } });
  assert.deepEqual(own.level, { '1/1': 100, '2/1': 150 });
  assert.deepEqual(['0/1', '1/1', '5/1'].map((l) => levelOf(own, l)), [125, 100, 60]);
  assert.equal(normalizeVoices({ level: { '0/1': 100 } }), null);
});
