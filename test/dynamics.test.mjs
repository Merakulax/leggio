/** Leggio – Tests für laut und leise: Zeichen lesen (musicxml.js), Verlauf (dynamics.js), Abspielen (simulator.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ScoreSimulator } from '../src/input/simulator.js';
import { dynamicsOf, loudnessOf, readDynamic, readDynamicWord, readTouchWord } from '../src/score/dynamics.js';
import { parseMusicXML } from '../src/score/musicxml.js';

const note = (step = 'C', { dur = 1, octave = 4, staff = 1, chord = false, art = '', extra = '' } = {}) => `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration><voice>${staff}</voice><staff>${staff}</staff>${art || extra ? `<notations>${art && `<articulations>${art}</articulations>`}${extra}</notations>` : ''}</note>`;
const four = (o) => 'CDEF'.split('').map((s) => note(s, o)).join('');
const dir = (inner, staff) => `<direction><direction-type>${inner}</direction-type>${staff ? `<staff>${staff}</staff>` : ''}</direction>`;
const dyn = (name, staff) => dir(`<dynamics><${name}/></dynamics>`, staff);
const wedge = (type) => dir(`<wedge type="${type}"/>`), says = (t) => dir(`<words>${t}</words>`), pedal = (type) => dir(`<pedal type="${type}"/>`);
const back = '<backup><duration>4</duration></backup>';
const piece = (...bars) => parseMusicXML(`<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}${b}</measure>`).join('')}</part></score-partwise>`);
const vel = (sc) => { const d = dynamicsOf(sc); return sc.events.map((e) => Math.round(d.velocity(e, 0))); };
const play = (sc, o = {}) => new ScoreSimulator(sc, null, { tempoBpm: 60, legato: 1, ...o }).generate(0);

test('Ein Zeichen gilt bis zum nächsten; ohne Zeichen bleibt alles, wie es war', () => {
  assert.deepEqual(vel(piece(four() + '', dyn('p') + four(), dyn('ff') + four())), [80, 80, 80, 80, 52, 52, 52, 52, 110, 110, 110, 110]);
  const plain = piece(four());
  assert.equal(dynamicsOf(plain), null);
  assert.deepEqual(play(plain), play(plain, { flat: true }));
  // Nichts schwankt von selbst: gleiche Stärke, wo kein Zeichen wechselt
  assert.deepEqual([...new Set(play(plain).filter((e) => e.type === 'on').map((e) => e.velocity))], [80]);
});

test('Anzeige: welches Zeichen gilt, seit wann, wohin es geht und was nur einen Anschlag trifft', () => {
  const sc = piece(four(), dyn('p') + note() + wedge('crescendo') + note() + note() + wedge('stop') + note('E', { art: '<accent/>' }), dyn('f') + four(), dyn('sf') + note());
  const d = dynamicsOf(sc), at = (i) => d.signs(sc.events[i]);
  assert.deepEqual(at(0), []);
  assert.deepEqual([4, 5, 8].map((i) => at(i)[0]), [{ name: 'p', since: 1, way: 0 }, { name: 'p', since: 1, way: 1 }, { name: 'f', since: 2, way: 0 }]);
  assert.deepEqual([4, 7, 12].map((i) => d.accents(sc.events[i])), [[], ['>'], ['sf']]);
  assert.deepEqual(loudnessOf(sc), { signs: [{ measureIndex: 1, name: 'p' }, { measureIndex: 1, name: 'cresc.' }, { measureIndex: 2, name: 'f' }, { measureIndex: 3, name: 'sf' }], accents: 1 });
  const apart = piece(dyn('p', 2) + dyn('f', 1) + four({ octave: 5 }) + back + four({ staff: 2, octave: 3 }));
  assert.deepEqual(dynamicsOf(apart).signs(apart.events[0]).map((s) => s.name), ['f', 'p']); // obere Zeile zuerst
});

test('Gabel und „cresc.“ führen zum nächsten Zeichen, ohne Zeichen eine Stufe weiter', () => {
  assert.deepEqual(vel(piece(dyn('p') + wedge('crescendo') + four() + wedge('stop'), dyn('f') + four())), [52, 63, 74, 85, 96, 96, 96, 96]);
  assert.deepEqual(vel(piece(dyn('p') + says('cresc.') + four(), dyn('f') + note())), [52, 63, 74, 85, 96]);
  assert.deepEqual(vel(piece(wedge('crescendo') + note() + note() + wedge('stop') + wedge('diminuendo') + note() + note() + wedge('stop'), note())), [80, 88, 95, 88, 80]);
  // crescendo, dann plötzlich leise: nicht rückwärts
  assert.deepEqual(vel(piece(dyn('mf') + wedge('crescendo') + four() + wedge('stop'), dyn('p') + note())), [80, 84, 88, 91, 52]);
});

test('Viele Gabeln ohne Zeichen laufen nicht ins Unhörbare', () => {
  const v = vel(piece(...Array.from({ length: 6 }, () => wedge('diminuendo') + four() + wedge('stop'))));
  assert.equal(Math.min(...v), 50);
});

test('sf, fp und Akzente treffen nur einen Anschlag', () => {
  assert.deepEqual(vel(piece(dyn('p') + note() + dyn('sf') + note() + note('E', { art: '<accent/>' }) + note(), dyn('fp') + note() + note())), [52, 76, 66, 52, 96, 52]);
});

test('Zwischen den Zeilen gilt ein Zeichen für beide Hände, zwei Zeichen an einer Stelle je für ihre', () => {
  const both = piece(dyn('p', 1) + four({ octave: 5 }) + back + four({ staff: 2, octave: 3 }));
  const d = dynamicsOf(both);
  assert.deepEqual([0, 1].map((i) => d.velocity(both.events[0], i)), [52, 52]);
  const apart = piece(dyn('p', 2) + dyn('f', 1) + four({ octave: 5 }) + back + four({ staff: 2, octave: 3 }));
  const e = dynamicsOf(apart);
  assert.deepEqual([0, 1].map((i) => e.velocity(apart.events[0], i)), [52, 96]); // unten links, oben rechts
});

test('Staccato klingt halb so lang, auch im ganzen Akkord; das Pedal hält bis zum Loslassen', () => {
  const offs = (sc, o) => play(sc, o).filter((x) => x.type === 'off').map((x) => [x.pitch, Math.round(x.time) / 1000]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  assert.deepEqual(offs(piece(note('C', { art: '<staccato/>' }) + note('E', { chord: true }) + note('D') + note('E') + note('F'))).slice(0, 3), [[60, 0.5], [64, 0.5], [62, 2]]);
  const sc = piece(pedal('start') + note('C') + note('D') + note('C') + pedal('change') + note('E'), note('F') + pedal('stop') + note('G'));
  // C wird unter dem Pedal neu angeschlagen und endet dort; der Wechsel dämpft alles
  assert.deepEqual(offs(sc), [[60, 2], [60, 3], [62, 3], [64, 5], [65, 5], [67, 6]]);
  assert.deepEqual(offs(sc, { flat: true }).map(([, t]) => t), [1, 2, 3, 4, 5, 6]);
});

test('Laut und leise ändert keinen Zeitpunkt; umschalten geht beim Spielen', () => {
  const sc = piece(dyn('p') + four(), dyn('f') + four({ art: '<staccato/>' }));
  const ons = (o) => play(sc, { seed: 3, tempoDrift: 0.02, wrongNoteRate: 0.2, ...o }).filter((e) => e.type === 'on').map((e) => [e.pitch, e.time]);
  assert.deepEqual(ons(), ons({ flat: true }));
  let now = 0;
  const sim = new ScoreSimulator(sc, null, { tempoBpm: 60, now: () => now });
  try { sim.start(0); now = 10; sim._tick(); sim.setStyle({ flat: true }); assert.equal(sim.opts.startPerfIndex, 1); assert.ok(sim.playing); } finally { sim.stop(); }
});

test('Wörter und seltene Zeichen', () => {
  assert.deepEqual(['cresc.', 'poco a poco dim.', 'Decrescendo', 'non cresc.', 'dolce', 'dimmed'].map(readDynamicWord), [1, -1, -1, 0, 0, 0]);
  assert.ok(readDynamic('sfz').accent > 0);
  assert.equal(readDynamic('sffz').level, undefined);
  assert.deepEqual(readDynamic('irgendwas', 100), { level: 90 });
  assert.equal(readDynamic('irgendwas'), null);
  assert.equal(vel(piece(`${note('C', { extra: '<dynamics><pp/></dynamics>' })}`))[0], 40);
});

test('„staccato“, „legato“ und „una corda“ als Wort gelten weiter, ein Punkt am Ton geht vor', () => {
  const sc = piece(says('sempre staccato') + four(), four(), says('legato') + note() + note('D', { art: '<staccato/>' }) + note() + note()), d = dynamicsOf(sc);
  assert.deepEqual(sc.events.map((e) => d.share(e, 0)), [...Array(8).fill(0.5), 1, 0.5, 1, 1]);
  assert.deepEqual([7, 8, 9].map((i) => d.joined(sc.events[i], 0)), [false, true, false]);
  const nine = piece(says('stacc.') + four(), ...Array(9).fill(four()));
  assert.equal(nine.events.filter((e) => dynamicsOf(nine).share(e, 0) < 1).length, 32); // ohne „sempre“ höchstens 8 Takte
  assert.deepEqual(vel(piece(says('una corda') + note(), says('tre corde') + note())), [70, 80]);
  assert.deepEqual(vel(piece(says('sotto voce') + note(), dyn('pp') + says('sotto voce') + note())), [46, 40]);
  for (const t of ['senza staccato', 'Marcello', 'Allegro', 'cresc.', '']) assert.equal(readTouchWord(t), null, t);
});

test('Triller, Doppelschlag und Mordent klingen mit den Nachbarn der Tonart, auf den Ton genau so lang', () => {
  const orn = (x) => `<ornaments>${x}</ornaments>`, on = (sc) => play(sc).filter((e) => e.type === 'on');
  const trill = piece(note('B', { dur: 2, extra: orn('<trill-mark/>') }) + note()), sound = on(trill).filter((e) => e.time < 1999);
  assert.deepEqual(trill.events[0].ornaments, [{ kind: 'trill', up: 72, down: 69 }]);
  assert.ok(sound.length > 15 && sound.length % 2 === 1 && sound.every((e, i) => e.pitch === (i % 2 ? 72 : 71)));
  assert.deepEqual(sound.map((e) => e.perfIndex), [0, ...Array(sound.length - 1).fill(undefined)]);
  assert.deepEqual(on(piece(note('C', { extra: orn('<turn/>') }))).map((e) => e.pitch), [60, 62, 60, 59, 60]);
  assert.deepEqual(on(piece(note('E', { extra: orn('<mordent/>') }))).map((e) => e.pitch), [64, 62, 64]);
  const flat = piece('<attributes><key><fifths>-2</fifths></key></attributes>' + note('A', { extra: orn('<inverted-mordent/>') }) + note('D', { extra: orn('<trill-mark/><accidental-mark>natural</accidental-mark>') }));
  assert.deepEqual(flat.events.map((e) => e.ornaments[0].up), [70, 64]);
  const all = play(trill), offs = all.filter((e) => e.type === 'off');
  assert.equal(all.length - offs.length, offs.length);
});
