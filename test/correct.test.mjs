import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyCorrection, assess, changedNoteIds, currentReading, describeDiff, diffReadings, fingerprint } from '../src/omr/correct.js';
import { extractNotes } from '../src/omr/notes.js';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { createApi } from '../tools/api.mjs';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const demo = readFileSync(new URL('../samples/demo-minuet.musicxml', import.meta.url), 'utf8');
const clone = (x) => structuredClone(x);
const firstNote = (r, staff = 1) => r.staves.find((s) => s.staff === staff).voices[0].find((n) => n.pitch !== 'rest');
const others = (xml, mi) => extractNotes(xml).measures.filter((_, i) => i !== mi);

test('Nur Tonhöhe geändert: genau eine Note, alles andere bleibt Zeichen für Zeichen', () => {
  const ex = extractNotes(demo), mi = 2;
  const before = currentReading(demo, ex, mi), after = clone(before);
  const n = firstNote(after), old = n.pitch;
  n.pitch = old === 'C5' ? 'D5' : 'C5';
  const { xml, mode } = applyCorrection(demo, ex, mi, after);
  assert.equal(mode, 'pitch');
  const now = extractNotes(xml);
  assert.deepEqual(others(xml, mi), others(demo, mi));
  const changed = now.measures[mi].notes.filter((x, i) => JSON.stringify([x.step, x.octave]) !== JSON.stringify([ex.measures[mi].notes[i].step, ex.measures[mi].notes[i].octave]));
  assert.equal(changed.length, 1);
  const diff = diffReadings(before, after);
  assert.deepEqual(diff.map((d) => d.kind), ['pitch']);
  assert.match(describeDiff(diff, { timeSig: [3, 4], staffCount: 2 })[0], /^Zeile 1, Zählzeit 1: c'' statt /);
  assert.deepEqual([...changedNoteIds(diff, now, mi)], [changed[0].id]);
});

test('Zwei Stimmen, gleicher Ton, verschiedener Notenwert: die richtige Stimme ändert sich', () => {
  const note = (voice, type, dur) => `<note><pitch><step>C</step><octave>4</octave></pitch><duration>${dur}</duration><voice>${voice}</voice><type>${type}</type></note>`;
  const rest = (voice, type, dur) => `<note><rest/><duration>${dur}</duration><voice>${voice}</voice><type>${type}</type></note>`;
  const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${rest(1, 'quarter', 1)}<backup><duration>1</duration></backup>${rest(2, 'quarter', 1)}${note(2, 'half', 2)}<backup><duration>2</duration></backup>${note(1, 'quarter', 1)}${rest(1, 'quarter', 1)}</measure></part></score-partwise>`;
  // Stimme 1 beginnt im Dokument zuerst, ihr C4 steht aber hinter dem von Stimme 2
  const ex = extractNotes(xml), after = currentReading(xml, ex, 0);
  for (const target of ['quarter', 'half']) {
    const next = clone(after);
    next.staves[0].voices.flat().find((n) => n.pitch !== 'rest' && n.duration === target).pitch = 'D4';
    const r = applyCorrection(xml, ex, 0, next);
    assert.equal(r.mode, 'pitch');
    const got = extractNotes(r.xml).measures[0].notes.filter((n) => !n.rest).map((n) => `${n.type}:${n.step}`).sort();
    assert.deepEqual(got, target === 'half' ? ['half:D', 'quarter:C'] : ['half:C', 'quarter:D']);
  }
});

test('Neue Pause: steht in der MusicXML und wird als geändert markiert', () => {
  const ex = extractNotes(demo), mi = ex.measures.findIndex((m) => m.notes.some((n) => n.staff === 0 && n.type === 'quarter' && !n.chord));
  const before = currentReading(demo, ex, mi), after = clone(before);
  const v = after.staves[0].voices[0], k = v.findIndex((n) => n.duration === 'quarter' && n.pitch !== 'rest');
  v[k].duration = 'eighth';
  v.splice(k + 1, 0, { pitch: 'rest', duration: 'eighth', dots: 0, chord: false, grace: false, tuplet: 0, tie: 'none' });
  const { xml } = applyCorrection(demo, ex, mi, after);
  const now = extractNotes(xml), rest = now.measures[mi].notes.find((n) => n.rest && n.staff === 0);
  assert.equal(rest.type, 'eighth');
  assert.equal(checkRhythm(xml).measures[mi].status, 'ok');
  const ids = changedNoteIds(diffReadings(before, after), now, mi);
  assert.ok(ids.has(rest.id));
  assert.equal(ids.size, 2);
});

test('Rhythmusfehler: Takt neu schreiben, übrige Takte gleich, Taktlänge geht wieder auf', () => {
  // Fehler einbauen: erste Note des Takts mit doppeltem Wert
  const ex = extractNotes(demo), mi = 2;
  const good = currentReading(demo, ex, mi), bad = clone(good);
  const n = firstNote(bad);
  n.duration = { eighth: 'quarter', quarter: 'half', half: 'whole' }[n.duration];
  const broken = applyCorrection(demo, ex, mi, bad).xml;
  assert.equal(checkRhythm(broken).measures[mi].status, 'over');
  const bex = extractNotes(broken);
  const { xml, mode } = applyCorrection(broken, bex, mi, good);
  assert.equal(mode, 'measure');
  assert.equal(checkRhythm(xml).measures[mi].status, checkRhythm(demo).measures[mi].status);
  assert.deepEqual(diffReadings(currentReading(xml, extractNotes(xml), mi), good), []);
  assert.deepEqual(others(xml, mi).map((m) => m.notes.length), others(demo, mi).map((m) => m.notes.length));
  const lines = describeDiff(diffReadings(currentReading(broken, bex, mi), good), { timeSig: [3, 4] });
  assert.match(lines[0], /Zeile 1, Zählzeit 1: .*(Achtel|Viertel|Halbe) statt/);
});

test('Fehlende Zeile im Vorschlag löscht nichts, fremde Zeile wird abgewiesen', () => {
  const ex = extractNotes(demo), mi = 1;
  const r = currentReading(demo, ex, mi);
  const upper = { staves: [clone(r.staves[0]), { staff: 2, voices: [] }] };
  upper.staves[0].voices[0].pop();
  const now = extractNotes(applyCorrection(demo, ex, mi, upper).xml);
  assert.equal(now.measures[mi].notes.filter((n) => n.staff === 1).length, ex.measures[mi].notes.filter((n) => n.staff === 1).length);
  assert.ok(!diffReadings(r, upper).some((d) => d.staff === 2));
  assert.throws(() => applyCorrection(demo, ex, mi, { staves: [...r.staves, { staff: 3, voices: [[{ pitch: 'C4', duration: 'quarter' }]] }] }), /Zeile 3/);
});

test('Zwei Parts: Zeilen durchgezählt, nur der betroffene Part ändert sich', () => {
  const part = (id, p) => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>${p.map((s) => `<note><pitch><step>${s}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`).join('')}</measure></part>`;
  const xml = `<score-partwise><part-list><score-part id="P1"><part-name>R</part-name></score-part><score-part id="P2"><part-name>L</part-name></score-part></part-list>${part('P1', ['C', 'D'])}${part('P2', ['E', 'F'])}</score-partwise>`;
  const ex = extractNotes(xml), r = currentReading(xml, ex, 0);
  assert.deepEqual(r.staves.map((s) => s.staff), [1, 2]);
  r.staves[1].voices[0] = [{ ...r.staves[1].voices[0][0], duration: 'half' }];
  const now = extractNotes(applyCorrection(xml, ex, 0, r).xml).measures[0].notes;
  assert.deepEqual(now.map((n) => `${n.staff}${n.step}${n.dur}`), ['0C1', '0D1', '1E2']);
});

test('Prüfung: guter Vorschlag ohne Warnung; falscher Takt, falsche Länge und Pixel warnen', () => {
  const ex = extractNotes(demo), mi = 2, before = currentReading(demo, ex, mi);
  const pm = (bad) => ({ box: {}, notes: Array.from({ length: bad }, () => ({ check: 'nohead' })) });
  const base = { before, after: before, newXml: demo, mi, placedBefore: pm(1), placedAfter: pm(0), match: 'same', confidence: 'high' };
  assert.equal(assess(base).ok, true);
  assert.match(assess({ ...base, match: 'other' }).checks[0].text, /anderen Takt/);
  assert.equal(assess({ ...base, placedAfter: pm(2) }).ok, false);
  assert.equal(assess({ ...base, confidence: 'low' }).ok, false);
  const alien = clone(before);
  for (const s of alien.staves) for (const v of s.voices) for (const n of v) if (n.pitch !== 'rest') n.pitch = 'C#8';
  assert.match(assess({ ...base, after: alien }).checks[0].text, /Nur 0 von/);
  const long = clone(before); firstNote(long).duration = 'whole';
  const r = assess({ ...base, after: long, newXml: applyCorrection(demo, ex, mi, long).xml });
  assert.match(r.checks[1].text, /Taktlänge geht nicht auf/);
});

test('Fingerabdruck ändert sich mit Noten und Taktkasten', () => {
  const m = extractNotes(demo).measures[1], box = { page: 1, system: 0, x0: 10, x1: 90 };
  const a = fingerprint(m, box);
  assert.equal(a, fingerprint(clone(m), { ...box }));
  assert.notEqual(a, fingerprint(m, { ...box, x1: 140 }));
  const m2 = clone(m); m2.notes[0].octave++;
  assert.notEqual(a, fingerprint(m2, box));
});

test('API: Korrektur mit Opus 5.6, Effort wählbar, Schema-Abbruch wird einmal wiederholt', async (t) => {
  const calls = [], replies = [];
  const stream = (p) => { calls.push(p); return { finalMessage: async () => replies.shift() }; };
  const api = createApi('/nicht/da', { cfgDir: await mkdtemp(join(tmpdir(), 'leggio-cfg-')), anthropicClient: { messages: { stream }, beta: { messages: { stream } } } });
  const srv = createServer((q, r) => api(q, r));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const post = async (body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/correct`, { method: 'POST', headers: { 'X-Leggio': '1' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const ok = { stop_reason: 'end_turn', model: 'claude-sonnet-5-6', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: '{"unchanged":true}' }] };
  const cut = { ...ok, stop_reason: 'schema_enforcement_failed', content: [{ type: 'text', text: '{"unch' }] };
  const body = { image: 'data:image/png;base64,AAAA', overlay: 'data:image/png;base64,AAAA', current: 'Zeile 1: C4/4', number: '7', timeSig: [3, 4], clefs: [{ sign: 'G', line: 2 }], findings: ['fis fehlt'] };
  replies.push(ok);
  assert.equal((await post(body)).status, 200);
  assert.equal(calls[0].model, 'claude-sonnet-5-6');
  assert.equal(calls[0].output_config.effort, 'medium');
  assert.equal(calls[0].thinking, undefined);
  assert.match(calls[0].messages[0].content.at(-1).text, /measure 7[\s\S]*fis fehlt/);
  replies.push(cut, ok);
  const r = await post({ ...body, effort: 'low', model: 'claude-opus-5-6' });
  assert.equal(r.body.usage.input_tokens, 20); // beide Versuche zählen
  assert.equal(calls[2].output_config.effort, 'low');
  assert.equal(calls[2].model, 'claude-opus-5-6');
  replies.push(cut, cut);
  assert.equal((await post(body)).status, 502);
  assert.equal((await post({ ...body, clefs: 'x' })).status, 400);
  assert.equal((await post({ current: '' })).status, 400);
  // alte Modellnamen (gespeicherte Einstellung) fallen auf den Standard zurück
  replies.push(ok);
  await post({ ...body, model: 'claude-opus-5-5' });
  assert.equal(calls.at(-1).model, 'claude-sonnet-5-6');
});
