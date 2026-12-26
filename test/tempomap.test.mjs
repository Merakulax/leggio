/** Leggio – Tests für Tempowechsel und Fermaten (src/score/tempomap.js) und wie der Simulator sie spielt. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicXML } from '../src/score/musicxml.js';
import { applyPlayOrder } from '../src/score/passes.js';
import { readTempoWord, tempoCurve, tempoWarp } from '../src/score/tempomap.js';
import { ScoreSimulator } from '../src/input/simulator.js';

const note = (step, { dur = 1, fermata = false, chord = false, voice = 1 } = {}) => `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${dur}</duration><voice>${voice}</voice>${fermata ? '<notations><fermata/></notations>' : ''}</note>`;
const rest = (dur, fermata) => `<note><rest/><duration>${dur}</duration>${fermata ? '<notations><fermata/></notations>' : ''}</note>`;
const words = (w, extra = '', more = '') => `<direction><direction-type><words>${w}</words></direction-type>${extra}${more}</direction>`;
const metro = (n, unit = 'quarter', offset = '') => `<direction><direction-type><metronome><beat-unit>${unit}</beat-unit><per-minute>${n}</per-minute></metronome></direction-type>${offset}</direction>`;
const bar = 'CDEF'.split('').map((s) => note(s)).join('');
const wrap = (bars) => bars.map((m, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}${m}</measure>`).join('');
const piece = (...ms) => parseMusicXML(`<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${wrap(ms)}</part></score-partwise>`);
const back = '<barline location="right"><repeat direction="backward"/></barline>';

/** Anschlagszeiten in Schlägen des Stücktempos. */
const onsets = (sc, opts = {}) => {
  const at = new Map();
  for (const e of new ScoreSimulator(sc, null, opts).generate(0)) if (e.type === 'on' && !at.has(e.perfIndex)) at.set(e.perfIndex, (e.time * (opts.tempoBpm || sc.tempoBpm)) / 60000);
  return [...at.values()];
};
const gaps = (sc, opts) => { const t = onsets(sc, opts); return t.slice(1).map((x, i) => x - t[i]); };
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg || ''} ${a} statt ${b}`);
const allNear = (list, b, msg) => { for (const a of list) near(a, b, msg); };

test('Tempowörter: Italienisch, Deutsch, Zusätze, Verneinung', () => {
  const kind = (t) => readTempoWord(t)?.kind ?? null;
  for (const t of ['rit.', 'Rit', 'ritard.', 'poco rall.', 'rall - - en - - tan - - do', 'calando', 'allargando', 'breiter werden', 'zögernd', '(rit.)', 'morendo']) {
    assert.deepEqual([t, kind(t), readTempoWord(t)?.way], [t, 'ramp', 'slower']);
  }
  for (const t of ['accel.', 'poco string.', 'stringendo', 'schneller werden']) assert.deepEqual([t, kind(t), readTempoWord(t)?.way], [t, 'ramp', 'faster']);
  for (const t of ['a tempo', '[a tempo]', 'a  tempo ma ben tranquillo', 'Tempo', 'im Zeitmaß', 'Allegro non troppo', 'a tempo, rubato']) assert.equal(kind(t), 'reset', t);
  for (const t of ['Tempo I', 'Tempo 1', 'tempo primo', 'erstes Zeitmaß']) assert.equal(kind(t), 'first', t);
  for (const t of ['più mosso', 'piu mosso', 'etwas schneller', 'Bewegter']) assert.ok(readTempoWord(t).to > 1, t);
  for (const t of ['meno mosso', 'ruhiger']) assert.ok(readTempoWord(t).to < 1, t);
  for (const t of ['senza rit.', 'nicht schleppen', 'nicht schneller', 'cresc.', 'poco a poco cresc.', 'strings', 'rubato', 'con spirito', 'local', 'D.C. al Fine', '', null]) assert.equal(kind(t), null, String(t));
  assert.equal(readTempoWord('molto rit.').degree, 2);
  assert.equal(readTempoWord('poco rit.').degree, 0);
  assert.deepEqual(readTempoWord('rit. poco a poco'), { kind: 'ramp', way: 'slower', degree: 1, long: true });
  assert.equal(readTempoWord('ritenuto molto').now, true);
  assert.equal(readTempoWord('rit.').now, undefined);
});

test('ohne Zeichen spielt der Simulator wie zuvor, auch das Anfangstempo ändert nichts', () => {
  for (const f of ['demo-minuet', 'demo-rondo', 'demo-wiegenlied']) {
    const sc = parseMusicXML(readFileSync(new URL(`../samples/${f}.musicxml`, import.meta.url), 'utf8'));
    assert.equal(tempoWarp(sc), null, f);
  }
  allNear(gaps(piece(metro(90) + bar, bar)), 1);
});

test('rit. bremst allmählich bis zum a tempo, dann gilt sofort das alte Tempo', () => {
  const g = gaps(piece(bar, words('rit.') + bar, words('a tempo') + bar, bar));
  allNear(g.slice(0, 4), 1);
  for (let i = 4; i < 8; i++) assert.ok(g[i] > (i > 4 ? g[i - 1] : 1), 'jeder Schlag länger');
  assert.ok(g[7] < 1 / 0.8 && g[7] > 1.2);
  allNear(g.slice(8), 1);
  const slowest = (w) => Math.max(...gaps(piece(bar, words(w) + bar, words('a tempo') + bar, bar)));
  assert.ok(slowest('poco rit.') < slowest('rit.') && slowest('rit.') < slowest('molto rit.'));
  assert.ok(Math.min(...gaps(piece(bar, words('accel.') + bar, words('a tempo') + bar, bar))) < 0.87);
  near(gaps(piece(bar, words('ritenuto') + bar, words('a tempo') + bar, bar))[4], 1 / 0.8, 'ritenuto sofort');
});

test('rit. ohne a tempo: hört nach zwei Takten oder am nächsten Einschnitt auf', () => {
  const plain = gaps(piece(words('rit.') + bar, ...Array(7).fill(bar)));
  assert.ok(plain[7] > 1.2);
  allNear(plain.slice(8), 1, 'nach zwei Takten');
  const double = gaps(piece(words('rit.') + bar, bar, bar + '<barline location="right"><bar-style>light-light</bar-style></barline>', bar, bar, bar, bar, bar));
  assert.ok(double[11] > 1.2);
  allNear(double.slice(12), 1, 'am Doppelstrich');
  // Gestrichelte Linie bis Takt 4, Schlag 1
  const line = '<direction-type><dashes type="start" number="1"/></direction-type>', stop = '<direction><direction-type><dashes type="stop" number="1"/></direction-type></direction>';
  const dashed = gaps(piece(`<direction><direction-type><words>rit.</words></direction-type>${line}</direction>${bar}`, bar, bar, stop + bar, bar, bar, bar, bar));
  assert.ok(dashed[11] > 1.2);
  allNear(dashed.slice(12), 1, 'am Ende der Linie');
  // Am Schluss des Stücks deutlicher
  const end = gaps(piece(bar, words('rit.') + bar)), middle = gaps(piece(bar, words('rit.') + bar, words('a tempo') + bar));
  assert.ok(end[6] > middle[6] + 0.05);
});

test('neue Metronomzahl, più mosso, Tempo I; das gewählte Tempo zieht alles mit', () => {
  const sc = piece(metro(100) + bar, metro(50) + bar, words('più mosso') + bar, words('Tempo I') + bar);
  const g = gaps(sc);
  allNear(g.slice(0, 4), 1); allNear(g.slice(4, 8), 2); allNear(g.slice(8, 12), 2 / 1.15); allNear(g.slice(12), 1);
  assert.deepEqual(gaps(sc, { tempoBpm: 60 }).map((x) => x.toFixed(6)), g.map((x) => x.toFixed(6)));
  near(gaps(piece(metro(60, 'half') + bar, metro(60) + bar))[5], 2, 'Bezugsnote zählt');
  assert.equal(tempoWarp(piece(metro(100) + bar, metro(9999) + bar, metro(0) + bar, metro('ca. 100') + bar)), null, 'Unsinn und Gleiches zählen nicht');
  near(gaps(piece(metro(100) + bar, bar + metro(50, 'quarter', '<offset>-2</offset>'), bar))[6], 2, 'offset');
});

test('versteckte Tempostufen neben „rit.“ gelten statt des Richtwerts, danach geht es weiter wie davor', () => {
  const g = gaps(piece(metro(100) + bar, words('rit.') + metro(90) + note('C') + note('D') + metro(80) + note('E') + note('F'), ...Array(7).fill(bar)));
  allNear(g.slice(4, 6), 1 / 0.9); allNear(g.slice(6, 8), 1 / 0.8);
  allNear(g.slice(12), 1, 'kein a tempo nötig');
  // Eine Zahl einen Takt später ist ein neues Tempo, kein Teil des rit.
  const next = gaps(piece(metro(100) + bar, words('rit.') + bar, metro(60) + bar, bar, bar, bar));
  allNear(next.slice(8), 1 / 0.6);
});

test('Fermate: hält einmal, auch über zwei Stimmen, auf Pause und Taktstrich', () => {
  const at = (sc) => gaps(sc).map((x) => +x.toFixed(3));
  assert.deepEqual(at(piece(bar, note('C') + note('D') + note('E', { dur: 2, fermata: true }), bar)).slice(4, 7), [1, 1, 3]);
  assert.deepEqual(at(piece(note('C', { dur: 4, fermata: true }) + note('E', { dur: 4, fermata: true, chord: true }), bar)).slice(0, 2), [6, 1]);
  assert.deepEqual(at(piece(note('C') + note('D') + rest(2, true), bar))[1], 4);
  assert.deepEqual(at(piece(bar + '<barline location="right"><fermata/></barline>', bar))[3], 2);
  // Unterstimme ganze Note, Oberstimme bewegt sich darüber: eine Pause am Ende, nicht zwei
  const two = piece(note('C') + note('D') + note('E', { dur: 2, fermata: true }) + '<backup><duration>4</duration></backup>' + note('G', { dur: 4, fermata: true, voice: 2 }), bar);
  assert.deepEqual(at(two).slice(0, 4), [1, 1, 3, 1]);
  assert.equal(tempoCurve(two).holds.length, 1);
  // Der letzte Akkord klingt entsprechend länger
  const last = new ScoreSimulator(piece(bar, note('C', { dur: 4, fermata: true })), null, { legato: 1 }).generate(0).at(-1);
  near((last.time * 100) / 60000, 10);
});

test('Wiederholung und D.C. al Fine: Tempo hängt am notierten Takt, die Fermate über Fine gilt am Schluss', () => {
  const rep = piece(metro(100) + bar, words('rit.') + bar + back, bar);
  const g = gaps(rep);
  assert.deepEqual(g.slice(0, 8).map((x) => x.toFixed(6)), g.slice(8, 16).map((x) => x.toFixed(6)));
  allNear(g.slice(8, 12), 1, 'zweiter Durchgang beginnt im Tempo');
  applyPlayOrder(rep, { skipRepeats: true });
  assert.equal(gaps(rep).length, 11);
  const dc = piece(metro(100) + bar, note('C', { dur: 4, fermata: true }) + words('Fine', '<sound fine="yes"/>'), metro(50) + bar + words('D.C. al Fine', '<sound dacapo="yes"/>'));
  const d = gaps(dc);
  near(d[4], 4, 'Fine beim ersten Mal ohne Halt');
  allNear(d.slice(5, 9), 2);
  allNear(d.slice(9, 13), 1, 'nach D.C. das Anfangstempo');
  const evs = new ScoreSimulator(dc, null, { legato: 1 }).generate(0);
  near(((evs.at(-1).time - evs.findLast((e) => e.type === 'on').time) * 100) / 60000, 6);
});

test('Einstieg mittendrin ergibt dieselben Abstände, die Zeit läuft nie rückwärts', () => {
  const sc = piece(metro(100) + bar, words('rit.') + bar, note('C', { dur: 4, fermata: true }) + back, metro(140) + bar, words('accel.') + bar, bar, words('rit.') + bar);
  const all = gaps(sc);
  for (let k = 0; k < all.length; k++) {
    const part = gaps(sc, { startPerfIndex: k });
    part.forEach((x, i) => near(x, all[k + i], `ab ${k}`));
    assert.ok(all[k] > 0);
  }
});

test('dasselbe Wort über beiden Zeilen zählt einmal, mehrere rit. werden nicht beliebig langsam', () => {
  const once = gaps(piece(bar, words('rit.') + bar, words('a tempo') + bar));
  const twice = gaps(piece(bar, words('rit.') + bar + '<backup><duration>4</duration></backup>' + words('rit.', '<staff>2</staff>') + '<forward><duration>4</duration></forward>', words('a tempo') + bar));
  assert.deepEqual(twice, once);
  const many = gaps(piece(...Array.from({ length: 8 }, () => words('molto rit.') + bar)));
  assert.ok(Math.max(...many) < 1 / 0.45 + 1e-6);
});

test('Tempowechsel aus: gleichmäßig; Umschalten im Spiel schlägt den klingenden Ton nicht noch einmal an', () => {
  const sc = piece(bar, words('rit.') + bar, words('a tempo') + bar);
  allNear(gaps(sc, { steady: true }), 1);
  let now = 0;
  const sent = [];
  const sim = new ScoreSimulator(sc, null, { tempoBpm: 60, now: () => now, onEvent: (e) => { if (e.type === 'on') sent.push([e.perfIndex, now]); } });
  sim.start();
  for (; now < 1500; now += 10) { clearTimeout(sim._timer); sim._tick(); }
  assert.deepEqual(sent.map((x) => x[0]), [0, 1]);
  sim.setTempo(120, true); // mitten im zweiten Ton
  for (; now < 2500; now += 10) { clearTimeout(sim._timer); sim._tick(); }
  sim.stop();
  assert.deepEqual(sent.map((x) => x[0]), [0, 1, 2, 3]);
  assert.ok(Math.abs(sent[2][1] - 1780) <= 20, `Rest des Schlags im neuen Tempo: ${sent[2][1]}`);
});

test('Französische Tempowörter und „Tempo 1º“', () => {
  const kind = (t) => { const r = readTempoWord(t); return r && (r.way || r.kind); };
  assert.deepEqual(['En animant', 'cédez', 'un peu retenu', 'serrez', 'au Mouvt', 'a Tempo 1º', 'Tempo 1°', 'più lento', 'Lento', 'très expressif'].map(kind), ['faster', 'slower', 'slower', 'faster', 'reset', 'first', 'first', 'step', 'reset', null]);
  assert.equal(readTempoWord('peu à peu en animant').degree, 1);
});
