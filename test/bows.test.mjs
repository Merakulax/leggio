import test from 'node:test';
import assert from 'node:assert/strict';
import { addSlur, bowsOf, compareBows, describeSlurs, dropSlurs, followSlurs, slursIn, slursOf, writeSlurs } from '../src/omr/bows.js';
import { applyCorrection, currentReading } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';
import { allNotes, removeNotes, setTies, tag } from '../src/omr/readingedit.js';

const n = (step, extra = '') => `<note><pitch><step>${step}</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>${extra}</note>`;
const slur = (type, number = 1) => `<notations><slur type="${type}" number="${number}"/></notations>`;
const score = (...bars) => `<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>'}${b}</measure>`).join('')}</part></score-partwise>`;
const PLAIN = score(n('C') + n('D') + n('E') + n('F'), n('F') + n('G') + n('A') + n('B'));
const open = (xml, mi) => { const ex = extractNotes(xml), r = tag(currentReading(xml, ex, mi)); r.slurs = slursOf(r, ex.measures[mi]); return { ex, r, u: allNotes(r).map((x) => x.n.u) }; };
const write = (xml, mi, r) => writeSlurs(applyCorrection(xml, extractNotes(xml), mi, r).xml, mi, r);
const bows = (xml) => extractNotes(xml).measures.flatMap((m) => m.notes.flatMap((o) => [o.tieStart && `${o.id}~${o.tieTo || '?'}`, o.tieStop && !o.tieFrom && `?~${o.id}`, ...(o.slurs || []).filter((s) => s.type === 'start' || !s.other).map((s) => `${o.id}(${s.other || '?'}`)].filter(Boolean)));

test('Haltebogen über den Taktstrich: der Nachbartakt bekommt und verliert sein Ende', () => {
  const a = open(PLAIN, 0), tied = write(PLAIN, 0, setTies(a.r, new Set([a.u[3]]), true));
  assert.deepEqual(bows(tied), ['0:0:3~1:0:0']);
  const b = open(tied, 0);
  assert.deepEqual(bows(write(tied, 0, setTies(b.r, new Set([b.u[3]]), false))), []);
});

test('Andere Tonhöhe: das Ende im Nachbartakt bleibt offen und passt wieder, sobald auch dort der Ton stimmt', () => {
  const a = open(PLAIN, 0), tied = write(PLAIN, 0, setTies(a.r, new Set([a.u[3]]), true));
  const sharp = (xml, mi, k) => { const { r } = open(xml, mi); r.staves[0].voices[0][k].pitch = 'F#5'; return write(xml, mi, r); };
  const half = sharp(tied, 0, 3);
  assert.deepEqual(bows(half), ['0:0:3~?', '?~1:0:0']);
  assert.deepEqual(bows(sharp(half, 1, 0)), ['0:0:3~1:0:0']);
});

test('Bindebogen setzen, beschreiben und entfernen, im Takt und in den nächsten', () => {
  const { r, u } = open(PLAIN, 0), one = addSlur(r, new Set([u[0], u[2]]));
  assert.deepEqual(describeSlurs(r, one, { staffCount: 1 }), ["Bindebogen von c'' (Zählzeit 1) bis e'' (Zählzeit 3) neu"]);
  const both = write(PLAIN, 0, addSlur(one, new Set([u[3]]), ['1:0:0']));
  assert.deepEqual(bows(both), ['0:0:0(0:0:2', '0:0:3(1:0:0']);
  // vom anderen Ende aus entfernen
  const b = open(both, 1), hit = slursIn(b.r, new Set([b.u[0]]));
  assert.equal(hit.length, 1);
  assert.deepEqual(bows(write(both, 1, dropSlurs(b.r, hit))), ['0:0:0(0:0:2']);
  assert.equal(addSlur(r, new Set([u[0]]), [null]), null, 'ohne nächsten Takt geht kein Bogen über den Taktstrich');
});

test('Zwei überlappende Bindebögen behalten eigene Nummern', () => {
  const { r, u } = open(PLAIN, 0), xml = write(PLAIN, 0, addSlur(addSlur(r, new Set([u[0], u[2]])), new Set([u[1], u[3]])));
  assert.deepEqual(bows(xml), ['0:0:0(0:0:2', '0:0:1(0:0:3']);
  assert.equal(new Set(xml.match(/number="\d" type="start"|type="start" number="\d"/g)).size, 2);
});

test('Fehlt die Note an einem Ende, wandert der Bogen; bleibt nur ein Ton, fällt er weg', () => {
  const { r, u } = open(score(n('C', slur('start')) + n('D') + n('E', slur('stop')) + n('F')), 0);
  const gone = followSlurs(r, removeNotes(r, new Set([u[2]]), true));
  assert.equal(gone.slurs.length, 1);
  assert.ok([u[1], u[3]].includes(gone.slurs[0].to));
  assert.deepEqual(followSlurs(r, removeNotes(r, new Set(u.slice(1)), true)).slurs, []);
});

test('Vergleich zweier Fassungen: fehlende und überzählige Bögen', () => {
  const lay = (xml) => { const m = extractNotes(xml).measures[0]; return { box: { x0: 0, x1: 100 }, staves: [{ top: 0, bottom: 40, spacing: 10 }], notes: m.notes.map((o, i) => ({ id: o.id, staff: 0, x: 10 + 20 * i, y: 10, note: o })) }; };
  const { r, u } = open(PLAIN, 0), d = compareBows(lay(write(PLAIN, 0, addSlur(r, new Set([u[0], u[1]])))), lay(write(PLAIN, 0, setTies(r, new Set([u[3]]), true))));
  assert.deepEqual([d.absent.map((b) => b.kind), d.extra.size, d.fresh.size], [['tie'], 1, 1]);
  assert.equal(bowsOf(lay(PLAIN)).length, 0);
});
