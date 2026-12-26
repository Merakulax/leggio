/**
 * Leggio – Tests für eingefügte Liedtexte mit Akkorden: Namen, Transponieren, Kopierreste, Längen, Claude.
 * Alle Texte sind für diese Tests geschrieben. Kopierte Liedtexte gehören nicht ins Repo.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chordName, chordNotes, chordTones, guessKey, keyName, readChord, readKey, shiftFor, transposeChord, voicing } from '../src/score/chords.js';
import { applyLabels, bestOf, buildSong, countChords, readSong } from '../src/chords/sheet.js';
import { handsOf, songToMusicXML } from '../src/chords/piano.js';
import { firstWords, inKey, keepBeats, newEntry, nextLength, setBeats, songKey, steps, tappedLength, turnKey } from '../src/chords/song.js';
import { extractNotes } from '../src/omr/notes.js';
import { printedChords } from '../src/score/harmony.js';
import { parseMusicXML } from '../src/score/musicxml.js';
import { createApi } from '../tools/api.mjs';

const lines = (song) => song.sections.flatMap((s) => s.lines);
/** „G:Morning D/F#:empty“: Akkorde mit dem Wort, über dem sie stehen */
const over = (line) => line.chords.map((c) => `${c.name}:${/^\S*/.exec(line.text.slice(c.at))[0]}`).join(' ');

test('Akkordnamen: lesen, Töne, Unsinn ablehnen', () => {
  const tones = { G: [7, 11, 2], Am7: [9, 0, 4, 7], Cmaj7: [0, 4, 7, 11], 'Cm(maj7)': [0, 3, 7, 11], C7sus4: [0, 5, 7, 10], C9sus4: [0, 5, 7, 10, 2], Cadd9: [0, 4, 7, 2], 'C6/9': [0, 4, 7, 9, 2], 'G7(b9)': [7, 11, 2, 5, 8], 'C+7': [0, 4, 10, 8], 'F#m7b5': [6, 9, 0, 4], Bdim7: [11, 2, 5, 8], C5: [0, 7], Cno3: [0, 7], Dsus2: [2, 4, 9] };
  for (const [name, want] of Object.entries(tones)) assert.deepEqual(chordTones(readChord(name)), want, name);
  for (const word of ['I', 'Every', 'Bad', 'Add', 'Cab', 'G320', 'Hey', 'x2', '', 'C/']) assert.equal(readChord(word), null, word);
  assert.deepEqual(readChord('N.C.'), { root: null, kind: 'none', text: 'N.C.' });
  assert.deepEqual(voicing(readChord('NC')), []);
  assert.deepEqual(readChord('D/F#', { source: 'import' }), { root: { step: 'D', alter: 0 }, kind: 'major', bass: { step: 'F', alter: 1 }, text: '', source: 'import' });
});

test('Akkordtöne tragen Rolle und richtige Schreibweise', () => {
  assert.deepEqual(chordNotes(readChord('C7/Bb')).map((n) => `${n.role} ${n.step}${n.alter}`), ['root C0', 'third E0', 'fifth G0', 'seventh B-1', 'bass B-1']);
  assert.deepEqual(chordNotes(readChord('Ebm')).map((n) => n.step + n.alter), ['E-1', 'G-1', 'B-1']);
});

test('Deutsche Schreibweise: H, B, Fis, Es', () => {
  const de = (n) => chordName(readChord(n, { german: true }));
  assert.deepEqual(['H7', 'B', 'Bb', 'Fism', 'Es7', 'As', 'Asus4', 'C/H'].map(de), ['B7', 'B♭', 'B♭', 'F♯m', 'E♭7', 'A♭', 'Asus4', 'C/B']);
  assert.equal(chordName(readChord('Bb/B'), { german: true }), 'B/H');
});

test('Transponieren: richtige Vorzeichen, hin und zurück derselbe Akkord', () => {
  const key = readKey('G'), up = (n, s) => chordName(transposeChord(readChord(n), shiftFor(key, s)));
  assert.deepEqual(['G', 'D/F#', 'Em7', 'Cadd9'].map((n) => up(n, 1)), ['A♭', 'E♭/G', 'Fm7', 'D♭add9']);
  assert.deepEqual(['G', 'D/F#', 'Em7', 'Cadd9'].map((n) => up(n, 2)), ['A', 'E/G♯', 'F♯m7', 'Dadd9']);
  assert.deepEqual(['G', 'D', 'C'].map((n) => up(n, -1)), ['F♯', 'C♯', 'B']);
  for (let s = -11; s < 12; s++) for (const n of ['G', 'Bb7', 'F#m7b5/C']) {
    const c = readChord(n), t = transposeChord(c, shiftFor(key, s));
    assert.deepEqual(chordTones(t), chordTones(c).map((p) => (p + s + 24) % 12), `${n} ${s}`);
    assert.ok(Math.abs(t.root.alter) < 2);
  }
});

test('Tonart: angegeben oder aus den Akkorden', () => {
  const guess = (s) => { const k = guessKey(s.split(' ').map((n) => readChord(n))); return keyName(k) + (k.minor ? 'm' : ''); };
  assert.equal(guess('G C D G'), 'G');
  assert.equal(guess('Am F C E7 Am'), 'Am');
  assert.equal(guess('N.C. Bb Eb F7 Bb'), 'B♭');
  assert.deepEqual(readKey('Bbm'), { fifths: -5, minor: true });
  assert.equal(readKey('-'), null);
  // „Key“ meint den Klang, die Griffe stehen in G, Kapo 2: angezeigt wird G
  assert.equal(songKey(readSong('Key: A\nCapo: 2\nG C D G\nla la la').song).fifths, 1);
});

test('Angaben kleben aneinander, Leerzeile nach jeder Zeile, N.C., x2, einzelnes X am Ende', () => {
  const verse = ['N.C.      C    D', 'Paper lanterns,', '          G', 'Paper lanterns,', '          C             D            G', 'Paper lanterns, floating over quiet water.'];
  const spaced = (l) => l.flatMap((x) => [x, '']);
  const text = ['Tuning: [E A D G B E](https://example.com/tuner)Key: GCapo: No capo', '', '```', '[Intro]', '', 'G C D G   x2', '', ' ', '', '[Verse]', '', ...spaced(verse), ...spaced(verse), ' ', '', '[Chorus]', '', ...spaced([' N.C.                C', ' I will carry you a paper lantern,']), 'X', '```'].join('\n');
  const { song, doubts } = readSong(text);
  assert.deepEqual([song.key, song.capo, song.tuning], ['G', 0, 'E A D G B E']);
  assert.deepEqual(song.sections.map((s) => [s.name, s.lines.length]), [['Intro', 1], ['Verse', 6], ['Chorus', 1]]);
  assert.equal(song.sections[0].lines[0].times, 2);
  const [a, b, c] = song.sections[1].lines;
  assert.deepEqual(a.chords.map((x) => [x.name, x.at]), [['N.C.', 0], ['C', 10], ['D', 15]]);
  assert.equal(b.text, 'Paper lanterns,');
  assert.equal(c.chords.length, 3);
  assert.deepEqual(song.skipped.map((s) => s.text), ['Tuning: E A D G B E', 'Key: G', 'Capo: No capo', 'X']);
  assert.deepEqual(doubts, []);
  assert.equal(steps(song).length, 8 + 14 + 2);
});

const SONG = `[Intro]
| G  | D/F# Em7 | C | % |

Verse 1:
G                 D/F#
Morning lights the empty street (let ring)
Em7               Cadd9
I can hear the city breathe

[Chorus x2]
C          G          D         Em
Turn the page and let it ring
C  (hold)         G          Dsus4 - D
One more bar before we sing

Bridge: G D Em C x2

[Solo]
e|-----3-----2-----|
B|---0---0-3---3---|

[Outro]
G
Last words fade
without a chord here
`;

test('Ganze Seite kopiert: Menüs, Griffbilder, Schlagmuster und Kommentare fallen weg', () => {
  const page = `Tabs\nSign up\nPaper Boats chords (ver 2) by Nobody\n4.8 (1,204)\n12,345 views\nAuthor: someone [pro]\nTuning: E A D G B E\nCapo: 2nd fret\nChords\nStrumming\nD DU UDU\nD D U U D U\nG\n320003\nEm7\n022033\nCadd9\nx32030\nD/F#\nEmbed\n\n${SONG}\nLast update: Mar 3, 2024\nTranspose\n-1\n+1\nComments (12)\nA great song, thanks\nI play it like this\nG D Em C\nworks for me\nAbout us`;
  const { song, doubts } = readSong(page);
  assert.deepEqual([song.title, song.artist, song.capo], ['Paper Boats', 'Nobody', 2]);
  assert.deepEqual(song.sections, readSong(SONG).song.sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, from: l.from + 21, ...(l.words !== undefined && { words: l.words + 21 }) })) })));
  assert.deepEqual(song.sections.map((s) => [s.name, s.times, s.tab, s.lines.length]), [['Intro', 1, 0, 1], ['Verse 1', 1, 0, 2], ['Chorus', 2, 0, 2], ['Bridge', 1, 0, 1], ['Solo', 1, 2, 0], ['Outro', 1, 0, 2]]);
  assert.deepEqual(song.sections[0].lines[0].chords.map((c) => [c.name, c.beats]), [['G', 4], ['D/F#', 2], ['Em7', 2], ['C', 4], ['C', 4]]);
  assert.deepEqual(song.sections[2].lines[1].chords.map((c) => c.name), ['C', 'G', 'Dsus4', 'D']);
  assert.deepEqual(doubts, []);
});

test('Werbung mitten im Lied: das Lied bleibt ganz, die fremden Zeilen sind als unsicher markiert', () => {
  const ad = ['Some product text', 'More words here', 'Another line', 'Buy it now', 'Free shipping', 'Limited offer', 'Only today'];
  const { song, lines: raw, doubts } = readSong(`G  C\nFirst line of it\nD  G\nSecond line of it\n\n${ad.join('\n')}\n\nG  C\nThird line of it\nD  G\nFourth line of it`);
  assert.equal(countChords(song), 8);
  assert.deepEqual(doubts.map((d) => raw[d.line]), ad);
});

test('Unsichtbare Zeichen, Tabulatoren, Auszeichnung, ChordPro', () => {
  const a = readSong('\ufeff**[Verse]**\r\nG\u200b\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0D\r\nPaper lanterns glow\r\n').song;
  assert.equal(a.sections[0].name, 'Verse');
  assert.equal(over(lines(a)[0]), 'G:Paper D:terns');
  assert.equal(over(lines(readSong('G\tD\nPaper   lanterns\nC\tD\nPaper   lanterns').song)[0]), 'G:Paper D:lanterns');
  const c = readSong('{title: Paper Boats}\n{artist: Nobody}\n{capo: 3}\n{soc}\n[G]Turn the [D/F#]page and [Em7]let it ring\n{eoc}\n{c: Verse 2}\nNo [G]chord').song;
  assert.deepEqual([c.title, c.artist, c.capo, c.sections.map((s) => s.name)], ['Paper Boats', 'Nobody', 3, ['Chorus', 'Verse 2']]);
  assert.equal(over(lines(c)[0]), 'G:Turn D/F#:page Em7:let');
});

test('Abstände verloren: Akkorde werden verteilt und als geschätzt gemeldet', () => {
  const { song } = readSong('G D Em C\nMorning lights the empty street and nobody knows\nG D\nI can hear the city breathe tonight');
  assert.equal(song.guessed, true);
  assert.equal(over(lines(song)[0]), 'G:Morning D:the Em:street C:nobody');
  assert.equal(readSong(SONG).song.guessed, false);
});

test('Akkorde ohne Klammern im Text werden herausgelöst und sind unsicher', () => {
  const { song, doubts } = readSong('G  D\nPaper lanterns\nG I will C carry Em you a lantern D now');
  assert.equal(over(lines(song)[1]), 'G:I C:carry Em:you D:now');
  assert.equal(lines(song)[1].text, 'I will carry you a lantern now');
  assert.deepEqual(doubts, [{ line: 2, why: 'mixed' }]);
});

test('Text, der wie Akkorde oder Überschriften beginnt, bleibt Text', () => {
  const { song } = readSong('G        C\nA bridge over nothing\nAm       D\nAm I the only one\nBridge over quiet water\nG        C\nChorus of a thousand birds');
  assert.equal(song.sections.length, 1);
  assert.deepEqual(lines(song).map((l) => l.text), ['A bridge over nothing', 'Am I the only one', 'Bridge over quiet water', 'Chorus of a thousand birds']);
  assert.equal(countChords(readSong('Ein Brief ohne Akkorde.\nMit zwei Zeilen.').song), 0);
});

test('Deutsches Lied: H macht aus B ein b', () => {
  const { song } = readSong('Strophe 1\nHm    G      A\nLampen auf dem Wasser\nEm    B      F#\nLampen ohne Namen');
  assert.equal(song.german, true);
  assert.equal(inKey(song).name('B'), 'B');
  assert.equal(inKey(song, { german: false }).name('B'), 'B♭');
  assert.equal(inKey(song, { german: false }).name('Hm'), 'Bm');
});

test('Zwischenablage: die Fassung mit den heilen Abständen gewinnt', () => {
  const good = 'G            D\nMorning lights the street\nC            D\nPaper on the water now', bad = good.replace(/ {2,}/g, ' ');
  assert.equal(bestOf([bad, good]).text, good);
  assert.equal(bestOf([good, good]).text, good);
  assert.equal(bestOf(['', ' ']), null);
});

test('Längen: gleiche Zeilen lernen mit, beim Aufräumen bleiben sie, Mitklopfen rundet', () => {
  const { song, lines: raw, kinds } = readSong('[Chorus]\nC      G\nTurn the page\n[Verse]\nC      G\nAnother line\n[Chorus]\nC      G\nTurn the page');
  const [a, b, c] = lines(song);
  setBeats(song, a, a.chords[1], 2);
  assert.deepEqual([a, b, c].map((l) => l.chords[1].beats), [2, undefined, 2]);
  assert.deepEqual(steps(song).map((s) => s.beats), [4, 2, 4, 4, 4, 2]);
  kinds[5] = 'drop';
  assert.deepEqual(steps(keepBeats(song, buildSong(raw, kinds))).map((s) => s.beats), [4, 2, 4, 4, 4, 2]);
  assert.deepEqual([nextLength(4, 1), nextLength(4, -1), nextLength(1, -1), nextLength(16, 1)], [6, 3, 1, 16]);
  assert.deepEqual([1900, 1050, 480, 4100].map((ms) => tappedLength(ms, 120)), [4, 2, 1, 8]);
  assert.equal(firstWords(song), 'Turn the page');
});

test('Claudes Etiketten: gelten, wo sie zur Zeile passen', () => {
  const { lines: raw, kinds } = readSong('G  C\nPaper lanterns\nThe A lamp Em is low\nBuy now\nD  G\nOver quiet water');
  const { kinds: k, given, picks } = applyLabels(raw, kinds, { title: 'Lanterns', artist: '', key: 'x', capo: 0, tempo: 999, parts: [{ from: 1, to: 1, is: 'chords' }, { from: 2, to: 2, is: 'chords' }, { from: 3, to: 3, is: 'mixed' }, { from: 4, to: 4, is: 'drop' }, { from: 5, to: 99, is: 'unfug' }], mixed: [{ line: 3, chords: ['A', 'Em'] }] });
  assert.deepEqual(k, ['chords', 'lyrics', 'mixed', 'drop', 'chords', 'lyrics']);
  const song = buildSong(raw, k, given, picks);
  assert.deepEqual([song.title, song.key, song.bpm], ['Lanterns', '', 0]);
  assert.equal(over(lines(song)[1]), 'A:lamp Em:is');
});

test('POST /api/song: Haiku bekommt nummerierte Zeilen, Unbrauchbares wird abgelehnt', async () => {
  const calls = [];
  const answer = { title: '', artist: '', key: '', capo: 0, tempo: 0, parts: [{ from: 1, to: 1, is: 'chords' }], mixed: [] };
  const client = { messages: { stream: (p) => { calls.push(p); return { finalMessage: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 5 }, model: p.model }) }; } } };
  const api = createApi('.', { cfgDir: await mkdtemp(join(tmpdir(), 'leggio-song-')), anthropicClient: client });
  const server = createServer((req, res) => api(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/song`, { method: 'POST', headers: { 'X-Leggio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const r = await post({ lines: ['G  C', '', 'Paper lanterns'] });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).data, answer);
    assert.equal(calls[0].model, 'claude-haiku-5-5');
    assert.equal(calls[0].output_config.effort, 'low');
    assert.match(calls[0].messages[0].content[0].text, /<lines>\n1\| G {2}C\n3\| Paper lanterns\n<\/lines>$/);
    assert.deepEqual(await Promise.all([{}, { lines: [] }, { lines: [1] }, { lines: Array(2001).fill('a') }].map(async (b) => (await post(b)).status)), [400, 400, 400, 413]);
    assert.equal(calls.length, 1);
  } finally { server.close(); }
});

test('Kein Stil aus werkstatt.css trifft Blatt und Akkorde der Liedseite', () => {
  // Beide Seiten teilen sich werkstatt.css. Eine dort neue Regel „.sheet button“ hat einmal alle Akkorde übereinandergelegt.
  const css = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const own = ['song-sheet', 'ln', 'w', 's', 'c', 'pick', 'title', 'by', 'part', 'times', 'blatt', 'past', 'unsure', 'acts', 'act', 'left', 'check-box', 'grips', 'grip', 'views', 'more'];
  const starts = [...css('werkstatt.css').matchAll(/(?:^|[{},])\s*\.([\w-]+)/g)].map((m) => m[1]);
  assert.deepEqual(own.filter((c) => starts.includes(c)), []);
});

// ---- Klaviernoten ----

const BOATS = `[Intro]
G  D/F#

[Strophe]
   G                D/F#
Am Morgen glänzt die leere Straße,
Em7              C
keiner ist schon wach.
  N.C.         C7sus4   Cadd9
Papierboote   fahren    los.`;
const boats = (more = {}) => ({ ...newEntry({ ...bestOf([BOATS]), text: BOATS }), title: 'Papierboote', bpm: 92, ...more });
const sung = (xml) => xml.split('</measure>').map((m) => [...m.matchAll(/<text xml:space="preserve">([^<]*)</g)].map((t) => t[1]).join(' | '));

test('Klaviernoten: Akkorde, Text und Auftakt stehen im richtigen Takt, die Töne gehören zum Akkord', () => {
  const xml = songToMusicXML(boats({ pattern: 'beats' })), x = extractNotes(xml), score = parseMusicXML(xml);
  const names = ['G', 'D/F#', 'G', 'D/F#', 'Em7', 'C', 'N.C.', 'C7sus4', 'Cadd9'];
  assert.deepEqual(x.measures.flatMap((m) => m.harmonies.map((h) => h.text)), names);
  assert.equal(printedChords(x).length, names.length - 1); // N.C. hat keinen Griff
  assert.equal(score.title, 'Papierboote'); assert.equal(score.tempoBpm, 92); assert.equal(score.measures.length, names.length);
  assert.deepEqual(sung(xml).slice(0, 9), ['', 'Am', 'Morgen glänzt die', 'leere Straße,', 'keiner ist schon', 'wach. | Pa-', 'pierboote', 'fahren', 'los.']);
  assert.deepEqual([...xml.matchAll(/<rehearsal[^>]*>([^<]*)/g)].map((m) => m[1]), ['Intro', 'Strophe']);
  for (const e of score.events) {
    const chord = readChord(names[e.measureIndex]), allowed = new Set(chordNotes(chord).map((n) => n.pc));
    for (const n of e.pitches) assert.ok(allowed.has(n % 12), `Takt ${e.measureIndex + 1}`);
  }
  assert.ok(!score.events.some((e) => e.measureIndex === 6), 'N.C. bleibt stumm');
});

test('Klaviernoten: Griff einmal, in Vierteln oder gebrochen; Längen und Tonart gelten', () => {
  const onsets = (more) => parseMusicXML(songToMusicXML(boats(more))).events.filter((e) => e.measureIndex === 0).length;
  assert.deepEqual(['held', 'beats', 'broken', undefined].map((pattern) => onsets({ pattern })), [1, 4, 8, 1]);
  assert.equal((songToMusicXML(boats({ pattern: 'broken' })).match(/<beam number="1">begin/g) || []).length, 2 * 8);
  const up = songToMusicXML(boats({ semitones: 1 }));
  assert.match(up, /<fifths>-4</);
  assert.doesNotMatch(up, /<alter>1</); // As-Dur ohne Kreuze
  const e = boats(), [line] = e.song.sections[0].lines;
  setBeats(e.song, line, line.chords[0], 6);
  assert.equal(parseMusicXML(songToMusicXML(e)).measures.length, 10); // zwei Schläge mehr: alles rückt, der letzte Takt ist halb leer
});

test('Griff: links der Bass, rechts zwischen c und h, richtig geschrieben', () => {
  const say = (name) => handsOf(readChord(name)).map((n) => `${n.step}${{ 1: '#', '-1': 'b' }[n.alter] || ''}${n.midi}`).join(' ');
  assert.equal(say('D/F#'), 'F#42 D62 F#66 A69');
  assert.equal(say('Eb'), 'Eb51 Eb63 G67 Bb70');
  assert.equal(say('N.C.'), '');
  assert.deepEqual([turnKey(0, 1), turnKey(6, 1), turnKey(-5, -1)], [1, -5, 6]);
});

test('Text ändern behält Titel, Längen und Spielweise', () => {
  const old = boats({ pattern: 'held', semitones: 2, bpm: 70, bpmSet: true });
  const next = newEntry({ ...bestOf([BOATS]), text: BOATS }, old);
  assert.deepEqual([next.id, next.title, next.pattern, next.semitones, next.bpm, next.bpmSet], [old.id, 'Papierboote', 'held', 2, 70, true]);
});
