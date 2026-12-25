import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRhythm, quarterText } from '../src/score/rhythmcheck.js';
import { buildSkeleton, compressRanges, keyLabel } from '../src/score/skeleton.js';
import { compareScores } from '../src/score/compare.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { extractNotes } from '../src/omr/notes.js';
import { parseXML } from '../src/score/musicxml.js';
import { safeTarget, safeUrlPath, csvCell, parseArgs, mutate } from '../tools/pruefstand.mjs';

// --- kleine MusicXML-Bausteine ----------------------------------------------------------------
/** "C4:1" = Viertel c', "R:2" = halbe Pause, "E4:1.5" = punktierte Viertel; divisions = 12 */
function notes(spec, { voice = 1, staff = 1 } = {}) {
  return spec.trim().split(/\s+/).map((tok) => {
    const [p, d] = tok.split(':');
    const dur = Math.round(Number(d) * 12);
    if (p === 'R') return `<note><rest/><duration>${dur}</duration><voice>${voice}</voice><staff>${staff}</staff></note>`;
    const chord = p.startsWith('+');
    const name = chord ? p.slice(1) : p;
    return `<note>${chord ? '<chord/>' : ''}<pitch><step>${name[0]}</step><octave>${name.slice(-1)}</octave></pitch><duration>${dur}</duration><voice>${voice}</voice><staff>${staff}</staff></note>`;
  }).join('');
}
function measure(n, body, { attrs = '', implicit = false, barline = '', print = '' } = {}) {
  return `<measure number="${n}"${implicit ? ' implicit="yes"' : ''}>${print}${attrs ? `<attributes>${attrs}</attributes>` : ''}${body}${barline}</measure>`;
}
const head = (beats = 4, type = 4, fifths = 0) => `<divisions>12</divisions><key><fifths>${fifths}</fifths></key><time><beats>${beats}</beats><beat-type>${type}</beat-type></time>`;
function score(measures, more = []) {
  const ids = ['P1', ...more.map((_, i) => `P${i + 2}`)];
  const list = ids.map((id) => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('');
  const parts = [measures, ...more].map((ms, i) => `<part id="${ids[i]}">${ms.join('')}</part>`).join('');
  return `<?xml version="1.0"?><score-partwise version="4.0"><part-list>${list}</part-list>${parts}</score-partwise>`;
}
const backup = (q) => `<backup><duration>${Math.round(q * 12)}</duration></backup>`;
const repeatEnd = '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>';
const repeatStart = '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>';

// --- Taktlängen ------------------------------------------------------------------------------
test('Taktlänge: volle Takte sind ok, zu lang und zu kurz werden gemeldet', () => {
  const xml = score([
    measure(1, notes('C4:1 D4:1 E4:1 F4:1'), { attrs: head() }),
    measure(2, notes('G4:2 G4:2.5')), // zu lang (punktierte Halbe statt Halbe gelesen)
    measure(3, notes('E4:1 D4:1 C4:1')), // zu kurz
    measure(4, notes('C4:4')),
  ]);
  const r = checkRhythm(xml);
  assert.deepEqual(r.measures.map((m) => m.status), ['ok', 'over', 'short', 'ok']);
  assert.equal(r.issues.length, 2);
  assert.equal(r.issues[0].severity, 'high');
  assert.match(r.issues[0].description, /4\/4 fasst 1\/1/);
  assert.equal(r.summary.over, 1);
  assert.equal(r.summary.short, 1);
});

test('Taktlänge: Auftakt, Schlusstakt und geteilter Takt an Wiederholung sind erklärt', () => {
  const xml = score([
    measure(0, notes('G4:1'), { attrs: head(3, 4), implicit: true }),
    measure(1, notes('C5:3')),
    measure(2, notes('B4:1 A4:1'), { barline: repeatEnd }), // Teiltakt vor Wiederholung
    measure(3, notes('G4:1'), { barline: repeatStart, implicit: true }),
    measure(4, notes('C5:3')),
    measure(5, notes('C5:2')), // Schlusstakt ergänzt den Auftakt
  ]);
  const r = checkRhythm(xml);
  assert.deepEqual(r.measures.map((m) => m.status), ['pickup', 'ok', 'split', 'split', 'ok', 'final']);
  assert.equal(r.issues.length, 0);
  assert.equal(r.summary.explained, 4);
});

test('Taktlänge: Akkorde, zwei Stimmen, Triolen und 6/8 rechnen richtig', () => {
  const triplet = `<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>`;
  const xml = score([
    measure(1, notes('C4:1 +E4:1 +G4:1 D4:3') + backup(4) + notes('C3:4', { voice: 2, staff: 2 }), { attrs: head() }),
    measure(2, triplet.repeat(3) + notes('D5:3') + backup(4) + notes('C3:2 G2:2', { voice: 2, staff: 2 })),
    measure(3, notes('C4:1.5 D4:1.5'), { attrs: '<time><beats>6</beats><beat-type>8</beat-type></time>' }),
  ]);
  const r = checkRhythm(xml);
  assert.deepEqual(r.measures.map((m) => m.status), ['ok', 'ok', 'ok']);
  assert.equal(r.measures[2].capacity, 3);
  assert.equal(r.issues.length, 0);
});

test('Taktlänge: Stimme, die sonst immer voll ist, fällt einzeln auf', () => {
  const full = (n) => measure(n, notes('C5:4') + backup(4) + notes('C3:4', { voice: 2, staff: 2 }), n === 1 ? { attrs: head() } : {});
  const xml = score([full(1), full(2), full(3), full(4),
    measure(5, notes('C5:2') + backup(2) + notes('C3:4', { voice: 2, staff: 2 })), // Oberstimme halbe statt ganze
    full(6), full(7)]);
  const r = checkRhythm(xml);
  assert.equal(r.measures[4].status, 'voice');
  assert.equal(r.issues.length, 1);
  assert.match(r.issues[0].title, /Takt 5: Stimme 1 zu kurz/);
});

test('quarterText schreibt Brüche lesbar', () => {
  assert.equal(quarterText(3), '3/4');
  assert.equal(quarterText(1.5), '3/8');
  assert.equal(quarterText(4), '1/1');
  assert.equal(quarterText(1 / 3), '1/12');
});

// --- Taktgerüst ------------------------------------------------------------------------------
test('Taktgerüst: Takte, Taktart- und Tonartwechsel, Wiederholung, Spielreihenfolge, Systeme', () => {
  const xml = score([
    measure(1, notes('C4:4'), { attrs: head(4, 4, 2) }),
    measure(2, notes('C4:4'), { barline: repeatEnd }),
    measure(3, notes('C4:3'), { attrs: '<key><fifths>-1</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time>', print: '<print new-system="yes"/>' }),
    measure(4, notes('C4:3')),
  ]);
  const sc = parseMusicXML(xml);
  const ex = extractNotes(xml);
  const sk = buildSkeleton(sc, ex, null, { rhythm: checkRhythm(xml) });
  assert.equal(sk.measures, 4);
  assert.equal(sk.pickup, false);
  assert.deepEqual(sk.timeSigs.map((t) => [t.number, t.label]), [['1', '4/4'], ['3', '3/4']]);
  assert.deepEqual(sk.keys.map((k) => k.fifths), [2, -1]);
  assert.match(sk.keys[0].label, /D-Dur \/ h-Moll/);
  assert.deepEqual(sk.marks.map((m) => m.kind), ['repeat-end']);
  assert.equal(sk.order.text, '1–2, 1–4');
  assert.equal(sk.order.performed, 6);
  assert.deepEqual(sk.systems.map((s) => [s.from, s.to, s.count]), [['1', '2', 2], ['3', '4', 2]]);
  // Signatur ändert sich, wenn ein Wiederholungszeichen verschwindet
  const xml2 = xml.replace(repeatEnd, '');
  const sk2 = buildSkeleton(parseMusicXML(xml2), extractNotes(xml2));
  assert.notEqual(sk.signature, sk2.signature);
});

test('Taktgerüst: Bereiche und Tonartnamen', () => {
  assert.equal(compressRanges(['1', '2', '3', '1', '2', '4', '5']), '1–3, 1–2, 4–5');
  assert.equal(compressRanges(['1', '2', '2a', '3']), '1–2, 2a, 3');
  assert.match(keyLabel(0), /C-Dur \/ a-Moll/);
  assert.match(keyLabel(-3), /3♭ \(Es-Dur \/ c-Moll\)/);
});

// --- Vergleich -------------------------------------------------------------------------------
test('Vergleich: identisch = 1, falsche Tonhöhe, Rhythmusfehler und fehlender Takt werden gezählt', () => {
  const ms = [
    measure(1, notes('C4:1 D4:1 E4:1 F4:1'), { attrs: head() }),
    measure(2, notes('G4:1 A4:1 B4:1 C5:1')),
    measure(3, notes('C5:1 B4:1 A4:1 G4:1')),
    measure(4, notes('F4:1 E4:1 D4:1 C4:1')),
  ];
  const ref = score(ms);
  const same = compareScores(ref, ref);
  assert.equal(same.notes.f1, 1);
  assert.equal(same.measures.missing, 0);

  const cand = score([
    measure(1, notes('C4:1 D4:1 E4:1 G4:1'), { attrs: head() }), // F4 → G4
    // Takt 2 fehlt
    measure(3, notes('C5:2 B4:1 A4:1')), // Rhythmus: B4/A4 rutschen nach hinten, G4 fehlt
    measure(4, notes('F4:1 E4:1 D4:1 C4:1')),
  ]);
  const c = compareScores(ref, cand);
  assert.equal(c.measures.missing, 1);
  assert.equal(c.measures.extra, 0);
  assert.equal(c.notes.ref, 16);
  assert.equal(c.notes.exact, 3 + 1 + 4);
  assert.equal(c.notes.pitchOnly, 2);
  assert.ok(c.notes.recall < 0.6 && c.notes.precision > 0.7);
  assert.equal(c.worst[0].note, 'Takt fehlt');
});

// --- Regressionen aus dem Review --------------------------------------------------------------
const fwd = (q, voice) => `<forward><duration>${Math.round(q * 12)}</duration>${voice ? `<voice>${voice}</voice>` : ''}</forward>`;
const leftRepeat = '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>';

test('Taktart: Vorankündigung am Taktende gilt erst ab dem nächsten Takt, auch nach <clef>', () => {
  const xml = score([
    measure(1, notes('C4:4'), { attrs: head() }),
    // Schlüsselwechsel vorne, Vorankündigung 3/4 hinten
    measure(2, '<attributes><clef><sign>G</sign><line>2</line></clef></attributes>' + notes('C4:4') + '<attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>'),
    measure(3, notes('C4:3')),
    // <backup> auf 0 darf die laufende Taktart nicht überschreiben
    measure(4, notes('C4:3') + backup(3) + '<attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes>' + notes('C3:3', { voice: 2 })),
    measure(5, notes('C4:2')),
  ]);
  const r = checkRhythm(xml);
  assert.deepEqual(r.measures.map((m) => m.capacity), [4, 4, 3, 3, 2]);
  assert.deepEqual(r.issues, []);
});

test('forward ohne Stimme: gültiger Takt ohne Meldung, überlanger Takt wird gemeldet', () => {
  const full = (n) => measure(n, notes('C4:4'), n === 1 ? { attrs: head() } : {});
  const ok = score([full(1), full(2), full(3), measure(4, notes('C4:1') + fwd(1) + notes('D4:2')), full(5), full(6), full(7)]);
  assert.deepEqual(checkRhythm(ok).issues, []);
  const over = score([full(1), measure(2, notes('C4:4') + fwd(2)), full(3)]);
  const r = checkRhythm(over);
  assert.equal(r.measures[1].status, 'over');
  assert.match(r.issues[0].description, /3\/2/);
});

test('Wiederholung links am Vortakt entschuldigt keinen kurzen Takt; Paare nur einmal, nicht mit Auftakt', () => {
  const xml = score([
    measure(1, notes('C4:4'), { attrs: head() }),
    measure(2, notes('C4:4'), { barline: leftRepeat }),
    measure(3, notes('C4:3')), // zu kurz, Vortakt hat nur ‖: links
    measure(4, notes('C4:4')),
  ]);
  assert.equal(checkRhythm(xml).measures[2].status, 'short');
  const chain = score([
    measure(0, notes('G4:1'), { attrs: head(4, 4), implicit: true }), // Auftakt 1/4
    measure(1, notes('C5:3')), // kaputt: 3/4 statt 4/4, ergäbe mit dem Auftakt einen Takt
    measure(2, notes('C5:4')),
    measure(3, notes('C5:2')), measure(4, notes('C5:2')), measure(5, notes('C5:2')), // drei Hälften
    measure(6, notes('C5:4')),
  ]);
  const st = checkRhythm(chain).measures.map((m) => m.status);
  assert.equal(st[1], 'short');
  assert.deepEqual(st.slice(3, 6), ['split', 'split', 'short']);
});

test('mehrere Parts: jede Stimme gegen die Taktart ihres Parts, auch über Part 1 hinaus', () => {
  const p1 = [measure(1, notes('C4:4'), { attrs: head(4, 4) }), measure(2, notes('C4:4'))];
  const p2 = [measure(1, notes('C3:3'), { attrs: head(3, 4) }), measure(2, notes('C3:4')), measure(3, notes('C3:4'))];
  const r = checkRhythm(score(p1, [p2]));
  assert.equal(r.measures[1].status, 'over');
  assert.match(r.issues.find((i) => i.measureIndex === 1).description, /in P2/);
  assert.equal(r.measures[2].status, 'over'); // nur Part 2, trotzdem geprüft
});

test('leerer Takt wird gemeldet, quarterText ohne 0/1', () => {
  const xml = score([measure(1, notes('C4:4'), { attrs: head() }), measure(2, ''), measure(3, notes('C4:4'))]);
  const r = checkRhythm(xml);
  assert.equal(r.measures[1].status, 'empty');
  assert.equal(r.summary.empty, 1);
  assert.notEqual(quarterText(1e-5), '0/1');
});

test('Vergleich: schlecht gelesener Takt bleibt zugeordnet, Tonwiederholung symmetrisch, Pausen = gleich', () => {
  const ms = (third) => [measure(1, notes('C4:1 D4:1 E4:1 F4:1'), { attrs: head() }), measure(2, notes('G4:4')), measure(3, notes(third)), measure(4, notes('C4:4'))];
  const c = compareScores(score(ms('E5:4')), score(ms('C3:4')));
  assert.deepEqual([c.measures.matched, c.measures.missing, c.measures.extra], [4, 0, 0]);
  // Tonwiederholung mit Abstand < 2·tol
  const a = score([measure(1, notes('C4:0.0625 C4:3.9375'), { attrs: '<divisions>48</divisions><time><beats>4</beats><beat-type>4</beat-type></time>' })]);
  const b = score([measure(1, notes('C4:0.125 C4:3.875'), { attrs: '<divisions>48</divisions><time><beats>4</beats><beat-type>4</beat-type></time>' })]);
  assert.equal(compareScores(a, b).notes.f1, compareScores(b, a).notes.f1);
  assert.equal(compareScores(a, b).notes.f1, 1);
  const rests = score([measure(1, notes('R:4'), { attrs: head() })]);
  assert.equal(compareScores(rests, rests).notes.f1, 1);
});

test('Taktgerüst: Signatur sieht Volten, Wiederholungszahl, Nummern und Lücken; Fallback ohne PDF', () => {
  const volta = (nums, stop = true) => `<barline location="left"><ending number="${nums}" type="start"/></barline>`;
  const endStop = (nums) => `<barline location="right"><ending number="${nums}" type="stop"/><repeat direction="backward"/></barline>`;
  const build = (n1, times = '') => score([
    measure(1, notes('C4:4'), { attrs: head() }),
    measure(2, notes('C4:4'), { barline: volta(n1) + endStop(n1).replace('<repeat direction="backward"/>', `<repeat direction="backward"${times}/>`) }),
    measure(3, notes('C4:4'), { barline: '<barline location="left"><ending number="2" type="start"/></barline><barline location="right"><ending number="2" type="discontinue"/></barline>', print: '<print new-system="yes"/>' }),
    measure(4, notes('C4:4')),
  ]);
  const sig = (x) => buildSkeleton(parseMusicXML(x), extractNotes(x)).signature;
  const base = build('1');
  assert.notEqual(sig(base), sig(build('1, 3')));
  assert.notEqual(sig(base), sig(build('1', ' times="3"')));
  assert.notEqual(sig(base), sig(base.replace('<measure number="4"', '<measure number="4a"')));
  // ohne PDF: Systeme aus der MusicXML, keine „ohne Platz“-Meldung
  const sk = buildSkeleton(parseMusicXML(base), extractNotes(base), { boxes: [null, null, null, null] });
  assert.equal(sk.systems.length, 2);
  assert.equal(sk.unplaced, 0);
  // Lücke mitten im System bleibt sichtbar
  const box = (system) => ({ page: 1, system, x0: 0, x1: 1 });
  const sk2 = buildSkeleton(parseMusicXML(base), extractNotes(base), { boxes: [box(0), null, box(0), box(1)] });
  assert.deepEqual(sk2.systems.map((s) => [s.from, s.to]), [['1', '1'], ['3', '3'], ['4', '4']]);
  assert.deepEqual(sk2.gaps.map((g) => g.from), ['2']);
  const sk3 = buildSkeleton(parseMusicXML(base), extractNotes(base), { boxes: [box(0), box(0), null, box(1)] });
  assert.notEqual(sk2.signature, sk3.signature);
  // performanceMeasures fehlt: Reihenfolge = Notenfolge
  const { performanceMeasures, ...noPerf } = parseMusicXML(base);
  assert.equal(buildSkeleton(noPerf).order.text, '1–4');
});

test('Prüfstand: Pfade, CSV und Argumente sind abgesichert', () => {
  assert.throws(() => safeTarget('/tmp/x', '../../samples/demo', '.musicxml'));
  assert.throws(() => safeTarget('/tmp/x', '..', '.musicxml'));
  assert.match(safeTarget('/tmp/x', 'la-candeur-op-100-no-1', '.musicxml'), /la-candeur-op-100-no-1\.musicxml$/);
  assert.throws(() => safeUrlPath('scores/../../x'));
  assert.throws(() => safeUrlPath('/etc/passwd'));
  assert.equal(safeUrlPath('scores/f-burgm-ller/a b.musicxml'), 'scores/f-burgm-ller/a%20b.musicxml');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('Takt'), '"Takt"');
  assert.deepEqual(parseArgs(['selbsttest', 'ordner', '--fehler=2', '--seed', '5', '--json']), { cmd: 'selbsttest', positional: ['ordner'], opts: { fehler: '2', seed: '5', json: true } });
});

test('Prüfstand: Mutation trifft keine Pausen und keine vorbelasteten Takte', () => {
  const xml = score([measure(1, notes('R:2 C4:2'), { attrs: head() }), measure(2, notes('D4:4'))]);
  const rand = () => 0;
  const root = parseXML(xml);
  assert.equal(mutate(root, rand, 'doppelt', new Set([1])), 0);
  const durs = root.children.find((c) => c.name === 'part').children[0].children.filter((c) => c.name === 'note').map((n) => n.children.find((c) => c.name === 'duration').text);
  assert.deepEqual(durs, ['24', '48']); // Pause unverändert, Note verdoppelt
});

test('Doppelstrich erklärt einen kurzen Takt nur, wenn der Rest irgendwo steht', () => {
  const full = notes('C4:4'), dbl = '<barline location="right"><bar-style>light-light</bar-style></barline>';
  const status = (rest) => checkRhythm(score([measure(1, full, { attrs: head() }), measure(2, notes('C4:3'), { barline: dbl }), measure(3, full), measure(4, rest), measure(5, full)])).measures[1].status;
  assert.equal(status(full), 'short');
  assert.equal(status(notes('C4:1')), 'partial');
});
