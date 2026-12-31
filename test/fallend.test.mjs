/** Leggio – Tests für „Fallende Tasten“ (src/game/falling.js): Bahn aus den Noten, Warten, Treffen im Tempo, Mikrofon. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { songToMusicXML } from '../src/chords/piano.js';
import { newEntry } from '../src/chords/song.js';
import { bestOf } from '../src/chords/sheet.js';
import { film, handTones, PALETTES, pairOf, tooClose } from '../src/ui/fallfarben.js';
import { buildTrack, FallingGame, handLines, keyboardFor, staffLines, starsOf } from '../src/game/falling.js';

const minuet = parseMusicXML(readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8'));
/** Kurze Bahn von Hand: je Griff Zeit und Töne, eine Zeile „0/1“ rechts, „0/2“ links */
const trackOf = (...groups) => ({
  groups: groups.map(([t, mine, other = []], i) => ({ t, perfIndex: i, measureIndex: i, notes: [...mine.map((pitch) => ({ pitch, t, dur: 400, line: '0/1', mine: true, state: '' })), ...other.map((pitch) => ({ pitch, t, dur: 400, line: '0/2', mine: false, state: '' }))] })),
  bars: [], end: groups.at(-1)[0] + 1000,
});
const play = (track, opts) => { const said = [], game = new FallingGame(track, { ...opts, on: (name, x) => said.push([name, x.pitch ?? x.note.pitch, x.grade].filter((v) => v !== undefined).join(' ')) }); game.advance(0); return { game, said }; };
/** Bild für Bild bis zur Uhrzeit `to` */
const run = (game, from, to) => { for (let t = from; t <= to; t += 10) game.advance(t); };

test('Bahn: jeder Anschlag der Spielfolge, Wiederholungen eingerechnet, im gewählten Tempo', () => {
  const full = buildTrack(minuet), half = buildTrack(minuet, { speed: 0.5 });
  assert.equal(full.groups.length, minuet.performance.length);
  assert.equal(full.bars.length, minuet.performanceMeasures.length);
  assert.equal(full.groups[0].t, half.groups[0].t, 'die erste Note fällt immer gleich lange');
  const span = (t) => t.groups.at(-1).t - t.groups[0].t;
  assert.ok(Math.abs(span(half) / span(full) - 2) < 1e-6);
  assert.ok(Math.abs(full.groups[1].t - full.groups[0].t - 60000 / minuet.tempoBpm) < 1);
});

test('Bahn: nur eine Hand, nur der Übebereich', () => {
  const [right, left] = staffLines(minuet);
  assert.deepEqual([right, left], ['0/1', '0/2']);
  const track = buildTrack(minuet, { lines: [left], range: [2, 3] });
  assert.deepEqual([...new Set(track.groups.map((g) => g.measureIndex))], [2, 3]);
  for (const n of track.groups.flatMap((g) => g.notes)) assert.equal(n.mine, n.line === left);
  assert.equal(buildTrack(minuet, { range: [900, 901] }).groups.length, 0);
});

test('Wartet: hält an der Note, auch ein Akkord nacheinander zählt, erst dann geht es weiter', () => {
  const { game, said } = play(trackOf([1000, [60, 64], [36]], [1500, [65]]));
  run(game, 0, 3000);
  assert.ok(Math.abs(game.pos - 1000) < 1, `steht an der Note, ist ${game.pos}`);
  assert.ok(game.standing > 1900);
  assert.deepEqual(said, [], 'die andere Hand wartet mit');
  game.press({ pitch: 60, time: 3000 });
  run(game, 3000, 3200);
  assert.ok(Math.abs(game.pos - 1000) < 1);
  game.press({ pitch: 64, time: 3200 });
  assert.deepEqual(said, ['hit 60 exact', 'hit 64 exact', 'pass 36']);
  run(game, 3200, 3500);
  assert.ok(game.pos > 1000);
});

/** Spielt eine Bahn im eigenen Tempo; `late`: so viel später erfährt es das Spiel. @returns {number[]} Bahn-ms je ms, Bild für Bild */
function follow(game, { pace = 1, late = 0, deaf = [] }) {
  const plan = game.mine.map((g, i) => ({ g, i, at: game.mine[0].t + (g.t - game.mine[0].t) / pace })), speed = [];
  let k = 0, was = game.pos;
  for (let t = 10; t <= plan.at(-1).at; t += 10) {
    game.advance(t);
    for (; k < plan.length && plan[k].at + late <= t; k++) if (!deaf.includes(k)) for (const n of plan[k].g.notes) game.press({ pitch: n.pitch, time: plan[k].at });
    speed.push((game.pos - was) / 10); was = game.pos;
  }
  return speed;
}
const scale = (n, gap) => trackOf(...Array.from({ length: n }, (_, i) => [1000 + i * gap, [60 + [0, 2, 4, 5, 7, 9, 11, 12][i % 8]]]));

test('Wartet: Wer im Takt spielt, bei dem läuft die Bahn gleichmäßig durch, auch wenn das Mikrofon erst später meldet', () => {
  for (const late of [0, 200]) {
    const { game } = play(scale(30, 400), { ear: late > 0, follow: true }), speed = follow(game, { late }).slice(150);
    assert.ok(Math.min(...speed) > 0.7 && Math.max(...speed) < 1.4, `${late} ms: ${Math.min(...speed)} bis ${Math.max(...speed)}`);
    assert.equal(game.standing > 300, false);
  }
});

test('Wartet: „Geht mit“ übernimmt das Tempo des Spielers, ohne bleibt das eingestellte', () => {
  for (const pace of [0.7, 1.3]) {
    const { game } = play(scale(30, 400), { follow: true }), speed = follow(game, { pace }).slice(-200);
    assert.ok(Math.abs(game.rate - pace) < 0.06, `${game.rate} statt ${pace}`);
    assert.ok(speed.every((v) => v > pace * 0.7 && v < pace * 1.4));
    const fixed = play(scale(30, 400), {}).game;
    follow(fixed, { pace });
    assert.equal(fixed.rate, 1);
  }
});

test('Mikrofon: Ein überhörter Griff hält nicht auf, wenn man weiterspielt; zweimal dieselbe falsche Taste überspringt nichts', () => {
  const { game } = play(scale(20, 400), { ear: true, follow: true });
  follow(game, { late: 150, deaf: [5, 11, 12] });
  run(game, 9000, 9400);
  assert.ok(game.next >= 19, `bei Griff ${game.next}`);
  const stay = play(scale(20, 400), { ear: true }).game;
  run(stay, 0, 1000);
  for (const time of [1000, 1500]) { stay.press({ pitch: 62, time }); run(stay, time + 10, time + 400); }
  assert.equal(stay.next, 0);
});

test('Mikrofon: Die Bahn wird nie schneller als eingestellt, auch wenn Griffe zu früh kommen', () => {
  const { game } = play(scale(30, 400), { ear: true, follow: true });
  follow(game, { pace: 1.5, late: 150 });
  assert.equal(game.rate, 1);
});

test('Mikrofon: Klopfen und Rascheln, viel leiser als gespielt, zählt nicht; wer wirklich leise weiterspielt, wird wieder gehört', () => {
  const { game } = play(scale(20, 400), { ear: true }), hit = (velocity, time) => { game.press({ pitch: game.current.notes[0].pitch, time, velocity }); run(game, time + 10, time + 390); };
  run(game, 0, 1000);
  for (const k of [0, 1, 2]) hit(60, 1000 + k * 400);
  assert.equal(game.next, 3);
  for (const k of [3, 4]) hit(1, 1000 + k * 400);
  assert.equal(game.next, 3);
  for (let k = 5; k < 12; k++) hit(15, 1000 + k * 400);
  assert.ok(game.next >= 7, `bei Griff ${game.next}`);
});

test('Mikrofon: Ein einzelner Ton des Griffs reicht nur, wenn nichts Fremdes mitklang', () => {
  for (const [with_, next] of [[[], 1], [[80], 0]]) {
    const { game } = play(trackOf([1000, [60, 64]], [2000, [65]]), { ear: true });
    run(game, 0, 1000);
    for (const pitch of [60, ...with_]) game.press({ pitch, time: 1000 });
    run(game, 1010, 1400);
    assert.equal(game.next, next);
  }
});

test('Tempo beim Spielen umgestellt: Die Bahn läuft anders weiter, gemessen wird in echten ms', () => {
  const { game, said } = play(trackOf([1000, [60]], [2000, [62]]), { mode: 'flow' });
  run(game, 0, 1000);
  game.setTempo(0.5);
  run(game, 1010, 2000);
  assert.ok(Math.abs(game.pos - 1500) < 6);
  run(game, 2010, 3100);
  game.press({ pitch: 62, time: 3100 }); // 100 ms zu spät
  assert.deepEqual(said, ['miss 60', 'hit 62 good']);
});

test('Im Tempo: Meldet das Mikrofon alles gleich viel zu spät, gilt das nicht als zu spät gespielt', () => {
  const { game, said } = play(scale(20, 400), { mode: 'flow', ear: true });
  for (let t = 10, k = 0; t < 9500; t += 10) { game.advance(t); if (k < 20 && t >= 1000 + k * 400 + 130) { game.press({ pitch: game.mine[k].notes[0].pitch, time: t }); k++; } }
  assert.deepEqual(said.slice(-10).map((x) => x.split(' ')[2]), Array(10).fill('exact'));
});

test('Wartet: falsche Taste und langes Stehen sind Stocken, die Suche nach dem ersten Griff nicht', () => {
  const { game, said } = play(trackOf([100, [60]], [200, [62]], [300, [64]], [400, [65]]));
  run(game, 0, 5000);
  game.press({ pitch: 60, time: 5000 });                 // lange gesucht, aber am Anfang
  run(game, 5000, 5300);
  game.press({ pitch: 61, time: 5300 }); game.press({ pitch: 62, time: 5310 });
  run(game, 5310, 7500);
  game.press({ pitch: 64, time: 7500 });                 // zu lange gestanden
  run(game, 7500, 7700);
  game.press({ pitch: 65, time: 7700 });
  assert.ok(said.includes('wrong 61'));
  assert.deepEqual({ ...game.stats }, { total: 4, done: 4, good: 2, skipped: 0, wrong: 1, streak: 1, best: 1 });
  run(game, 7700, 9700);
  assert.ok(game.over);
  assert.ok(Math.abs(game.share - 0.8) < 1e-9, 'Stocken kostet Punkte, aber nicht alle');
});

test('Wartet: Wer alles findet, bekommt einen Stern, auch wenn er jedes Mal wartet; Übersprungenes zählt nicht', () => {
  const steps = Array.from({ length: 10 }, (_, i) => [100 + i * 100, [60 + i]]);
  const slow = play(trackOf(...steps)).game, lazy = play(trackOf(...steps)).game;
  steps.forEach(([, [pitch]], i) => { run(slow, i * 3000, i * 3000 + 2990); slow.press({ pitch, time: i * 3000 + 2990 }); lazy.skip(); });
  assert.equal(slow.stats.done, 10);
  assert.equal(starsOf(slow.share), 1);
  assert.equal(starsOf(lazy.share), 0);
  assert.equal(lazy.stats.skipped, 10);
});

test('Wartet: Wer der Bahn weit voraus ist, wird trotzdem gehört', () => {
  const { game } = play(trackOf([1000, [60]], [4000, [62]], [7000, [64]]));
  run(game, 0, 100);
  game.press({ pitch: 60, time: 100 }); game.press({ pitch: 62, time: 110 }); game.press({ pitch: 64, time: 120 });
  assert.equal(game.stats.good, 3);
});

test('Vorschläge und Triller sind keine falschen Tasten, verlangt werden sie nicht', () => {
  const track = trackOf([1000, [60]], [1500, [64]]);
  track.groups[0].extras = new Set([62]);
  for (const mode of ['wait', 'flow']) {
    const { game } = play(track, { mode });
    run(game, 0, 1000);
    for (const pitch of [62, 60, 62]) game.press({ pitch, time: 1000 });
    assert.equal(game.stats.wrong, 0, mode);
    game.press({ pitch: 61, time: 1000 });
    assert.equal(game.stats.wrong, 1, mode);
  }
});

test('Wartet: wer schneller spielt, wird eingeholt; Überspringen bringt weiter', () => {
  const { game } = play(trackOf([1000, [60]], [1600, [62]], [2200, [64]]));
  run(game, 0, 500);
  game.press({ pitch: 60, time: 500 });
  run(game, 510, 700);
  assert.ok(game.pos > 1000, `Bahn bei ${game.pos}`);
  game.skip();
  assert.equal(game.current.notes[0].pitch, 64);
  assert.equal(game.stats.good, 1);
});

test('Im Tempo: genau, daneben, verpasst und falsch', () => {
  const { game, said } = play(trackOf([1000, [60]], [1500, [62]], [2000, [64]]), { mode: 'flow' });
  run(game, 0, 1020);
  game.press({ pitch: 60, time: 1020 });
  run(game, 1030, 1380);
  game.press({ pitch: 62, time: 1380 });
  game.press({ pitch: 70, time: 1380 });
  run(game, 1390, 3100);
  assert.deepEqual(said, ['hit 60 exact', 'hit 62 good', 'wrong 70', 'miss 64']);
  assert.ok(game.over);
  assert.equal(game.share, 0.5, 'die falsche Taste zählt dagegen');
});

test('Im Tempo: angehalten vergeht keine Zeit, und es zählt der Anschlag, nicht die Meldung', () => {
  const { game, said } = play(trackOf([1000, [60]]), { mode: 'flow', ear: true });
  run(game, 0, 500);
  game.pause();
  run(game, 90_000, 90_700);
  assert.equal(game.pos, 1200);
  game.press({ pitch: 60, time: 90_510 });
  assert.deepEqual(said, ['hit 60 exact']);
});

test('Mikrofon: ein Teil des Akkords reicht, Nachzügler und Obertöne schaden nicht', () => {
  const { game } = play(trackOf([100, [48, 60, 64, 67]], [600, [48, 60]]), { ear: true });
  run(game, 0, 300);
  game.press({ pitch: 79, time: 300 });
  game.press({ pitch: 60, time: 300 }); game.press({ pitch: 67, time: 305 });
  run(game, 310, 310); // entschieden wird im nächsten Bild
  assert.equal(game.next, 1);
  run(game, 320, 900);
  game.press({ pitch: 48, time: 310 }); // tiefer Ton des ersten Griffs, spät gemeldet
  assert.equal(game.next, 1);
  assert.equal(game.stats.wrong, 0);
});

test('Mikrofon: klingt statt des fehlenden Tons einer dicht daneben, war es ein anderer Griff', () => {
  const { game } = play(trackOf([100, [60, 63, 67]]), { ear: true });
  run(game, 0, 300);
  for (const pitch of [60, 67, 64]) game.press({ pitch, time: 300 }); // C-Dur statt c-Moll
  run(game, 310, 400);
  assert.equal(game.next, 0);
  for (const pitch of [60, 67]) game.press({ pitch, time: 900 }); // richtig, die Terz überhört
  run(game, 910, 920);
  assert.equal(game.next, 1);
});

test('Hände: bei Gesang mit Klavier die des Klaviers, bei Quartett keine', () => {
  assert.deepEqual(handLines(['0/1', '0/2']), ['0/1', '0/2']);
  assert.deepEqual(handLines(['0/1', '1/1', '1/2']), ['1/1', '1/2']);
  assert.deepEqual(handLines(['0/1', '1/1', '2/1', '3/1']), []);
});

test('Lied aus einem Songtext: Jede Lage des Akkords gilt, ein anderer Akkord nicht', () => {
  const entry = newEntry(bestOf(['Testlied\n\n[Verse]\nC           G\nHeute regnet es im Garten\nAm          F\nmorgen kommt die Sonne wieder\n']));
  const track = buildTrack(parseMusicXML(songToMusicXML(entry)));
  const { game } = play(track, { anyOctave: true });
  run(game, 0, 3000);
  for (const pitch of [65, 69, 60]) game.press({ pitch, time: 3000 }); // F-Dur: nur das C passt
  assert.equal(game.next, 0);
  for (const pitch of [76, 79]) game.press({ pitch, time: 3100 }); // Rest von C-Dur, eine Oktave höher
  assert.equal(game.next, 1);
});

test('Klaviatur: ganze Oktaven, mindestens zwei, nie über das Klavier hinaus', () => {
  assert.equal(keyboardFor(60, 64).white, 14);
  const all = keyboardFor(21, 108);
  assert.equal(all.keys.size, 88);
  assert.equal(all.white, 52);
  assert.deepEqual([starsOf(1), starsOf(0.8), starsOf(0.5), starsOf(0.2)], [3, 2, 1, 0]);
});

test('Klaviatur: Ist Platz, kommen Oktaven dazu, aber nie mehr, als passen', () => {
  assert.equal(keyboardFor(60, 64, 53).white, 52);
  for (const room of [16, 30, 45]) {
    const { keys, white } = keyboardFor(60, 64, room);
    assert.ok(white <= room && white > room - 9, `${white} von ${room}`);
    assert.ok(keys.has(60) && keys.has(64) && ![...keys.values()][0].black);
  }
  assert.equal(keyboardFor(24, 100, 10).white, keyboardFor(24, 100).white); // was vorkommt, ist immer da
});

test('Farben: Vorschläge lassen sich unterscheiden, auch bei Rot-Grün-Schwäche, und Licht wird nie weiß', () => {
  for (const [name, [right, left]] of Object.entries(PALETTES)) assert.ok(!tooClose(right, left), name);
  assert.ok(tooClose('#e0843f', '#d0803f'));
  assert.ok(tooClose('#4d74f2', '#7a5cf0')); // Blau und Violett: für manche Augen dasselbe
  for (const hex of [...Object.values(PALETTES).flat(), '#000000', '#ffffff', '#ff0000']) for (const tone of Object.values(handTones(hex))) {
    const hot = film(tone, 50);
    assert.ok(hot.every((v) => v >= 0 && v <= 255.001) && Math.min(...hot) < 235, `${hex} ${hot}`);
  }
  assert.equal(handTones('#123456'), handTones('#123456')); // dieselben Objekte, daran hängt das vorgemalte Licht
  assert.deepEqual(pairOf({ colors: 'own', right: '#111111', left: '#222222' }), ['#111111', '#222222']);
});
