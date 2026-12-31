// Tests für den Korpus-Rahmen (tools/korpus.mjs): Split, Reihenfolge, Referenz-Bereinigung, Schreiben – ohne Netz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hashAnteil, reihenfolge, splitFuer, parseHoldout, ladeHoldout, bereinigeReferenz, slugFuer, slugTeil,
  waehleQuellen, baueKorpus, herkunftMarkdown, holdoutFestschreiben, HOLDOUT_ANTEIL, HOLDOUT_DATEI,
} from '../tools/korpus.mjs';
import { collectPieces } from '../tools/benchmark.mjs';
import { parseMusicXML } from '../src/score/musicxml.js';

const XML = (notes) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
${notes}
</measure></part></score-partwise>`;
const N = (step, extra = '') => `<note${extra.includes('print-object') ? ' print-object="no"' : ''}>${extra.includes('chord') ? '<chord/>' : ''}${extra.includes('cue') ? '<cue/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`;

test('Hash-Anteil ist gleichverteilt und stabil, Holdout liegt bei rund 20 %', () => {
  assert.equal(hashAnteil('openscore-lieder-1'), hashAnteil('openscore-lieder-1'));
  let hold = 0;
  for (let i = 0; i < 4000; i++) {
    const v = hashAnteil(`werk-${i}`);
    assert.ok(v >= 0 && v < 1);
    if (splitFuer(`werk-${i}`) === 'holdout') hold++;
  }
  assert.ok(Math.abs(hold / 4000 - HOLDOUT_ANTEIL) < 0.03, `Holdout-Anteil ${hold / 4000}`);
});

test('holdout.txt geht vor, Kommentare werden ignoriert', () => {
  const set = parseHoldout('# Kopf\nwerk-a\n\n  werk-b  # Notiz\r\n');
  assert.deepEqual([...set], ['werk-a', 'werk-b']);
  const trainWerk = [...Array(100).keys()].map((i) => `w${i}`).find((w) => splitFuer(w) === 'train');
  assert.equal(splitFuer(trainWerk, new Set([trainWerk])), 'holdout');
});

test('eingecheckte holdout.txt stimmt mit der Hash-Regel überein', async () => {
  const set = await ladeHoldout(HOLDOUT_DATEI);
  assert.ok(set.size > 200, `nur ${set.size} Werke`);
  for (const w of set) assert.ok(hashAnteil(w) < HOLDOUT_ANTEIL, `${w} steht in holdout.txt, liegt aber nicht unter dem Hash-Anteil`);
});

test('Reihenfolge hängt nur von basis ab', () => {
  assert.equal(reihenfolge('olimpic-1'), reihenfolge('olimpic-1'));
  assert.notEqual(reihenfolge('olimpic-1'), reihenfolge('olimpic-2'));
  assert.ok(Number.isInteger(reihenfolge('x')));
});

test('Slugs sind ASCII und benchmark-tauglich', () => {
  assert.equal(slugTeil('Schöne Müllerin: Ungeduld (D.795)'), 'schone-mullerin-ungeduld-d-795');
  assert.equal(slugFuer('lieder-x', 'original-druck'), 'lieder-x-original-druck');
  assert.throws(() => slugFuer('', ''), /Slug/);
});

test('Stichnoten und unsichtbare Noten werden zu unsichtbaren Pausen, Akkordtöne entfallen', () => {
  const xml = XML([N('C'), N('D', 'cue'), N('E', 'print-object'), N('G', 'chord print-object'), N('F')].join('\n'));
  const r = bereinigeReferenz(xml);
  assert.equal(r.cue, 1);
  assert.equal(r.unsichtbar, 2);
  const s = parseMusicXML(r.xml);
  const pitches = s.events.flatMap((e) => e.pitches);
  assert.deepEqual(pitches.sort(), [60, 65]); // C4, F4
  assert.equal(s.events.find((e) => e.pitches.includes(65)).beatInMeasure, 3); // Dauer bleibt erhalten
  const unveraendert = XML(N('C'));
  assert.equal(bereinigeReferenz(unveraendert).xml, unveraendert);
});

test('Standardauswahl nimmt nur Quellen mit freier Lizenz', async () => {
  const fake = { a: { quelle: { id: 'a', standard: true }, holen() {} }, b: { quelle: { id: 'b', standard: false }, holen() {} } };
  const laden = async (id) => fake[id] || (() => { throw new Error(`Unbekannte Quelle „${id}“`); })();
  // eigene Liste statt QUELLEN: waehleQuellen mit expliziter Auswahl
  assert.deepEqual((await waehleQuellen('a,b', laden)).map((m) => m.quelle.id), ['a', 'b']);
  await assert.rejects(() => waehleQuellen('gibtsnicht', laden), /Unbekannte Quelle/);
  const std = await waehleQuellen(undefined);
  assert.ok(std.every((m) => m.quelle.standard), 'Standard enthält eine nicht-freie Quelle');
  assert.ok(std.some((m) => m.quelle.id === 'olimpic-scanned'));
  assert.ok(!std.some((m) => m.quelle.id === 'craigsapp-klavier'));
});

test('baueKorpus schreibt Benchmark-Ordner, hält Varianten im selben Split und führt ein Manifest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-korpus-'));
  try {
    const trainWerk = [...Array(200).keys()].map((i) => `werk-${i}`).find((w) => splitFuer(w) === 'train');
    const holdWerk = [...Array(200).keys()].map((i) => `werk-${i}`).find((w) => splitFuer(w) === 'holdout');
    const pdf = new TextEncoder().encode('%PDF-1.4 fake');
    const quelle = {
      quelle: { id: 'fake', titel: 'Fake', kurz: 'Fake', url: 'https://example.org', lizenz: 'CC0-1.0', lizenzUrl: 'https://example.org/l', lizenzGeprueft: 'Test', standard: true, stil: 'scan' },
      async* holen(ctx) {
        assert.equal(ctx.max, 5);
        yield { basis: 'stueck-a', werk: trainWerk, variante: 'original-scan', titel: 'A', komponist: 'K', url: 'https://example.org/a', musicxml: XML(N('C') + N('D', 'cue')), pdf };
        yield { basis: 'stueck-b', werk: holdWerk, titel: 'B', musicxml: XML(N('E')) }; // nur Referenz → nur Render
        yield { basis: 'kaputt', musicxml: '<nix/>' };
      },
    };
    const renderer = {
      async checkFidelity(xml) { return xml.includes('<step>E</step>') ? { ok: true, f1: 1 } : { ok: false, grund: 'Test: nicht treu' }; },
      async renderMusicXml() { return { pdf, pages: 1, svgs: ['<svg/>'], version: 'test' }; },
      async degrade(input, profil) { return { pdf: new TextEncoder().encode(`%PDF ${profil}`), pages: 1 }; },
      hashSeed: (...p) => p.join('').length,
    };
    const logs = [];
    const { manifest, stat } = await baueKorpus({ ziel: dir, cache: join(dir, 'cache'), quellen: [quelle], max: 5, render: ['sauber', 'mittel'], holdout: new Set() }, { renderer, log: (s) => logs.push(s) });
    assert.equal(stat.fehler, 1, logs.join('\n'));
    const train = await readdir(join(dir, 'train', 'stuecke'));
    const hold = await readdir(join(dir, 'holdout', 'stuecke'));
    assert.deepEqual(train.sort(), ['stueck-a-original-scan.json', 'stueck-a-original-scan.musicxml', 'stueck-a-original-scan.pdf']);
    assert.deepEqual(hold.filter((f) => f.endsWith('.pdf')).sort(), ['stueck-b-verovio-druck.pdf', 'stueck-b-verovio-mittel.pdf']);
    const meta = JSON.parse(await readFile(join(dir, 'holdout', 'stuecke', 'stueck-b-verovio-mittel.json'), 'utf8'));
    assert.equal(meta.split, 'holdout');
    assert.equal(meta.stil, 'scan');
    assert.equal(meta.basis, 'stueck-b');
    assert.equal(meta.herkunft.lizenz, 'CC0-1.0');
    assert.equal(meta.render.profil, 'mittel');
    const metaA = JSON.parse(await readFile(join(dir, 'train', 'stuecke', 'stueck-a-original-scan.json'), 'utf8'));
    assert.equal(metaA.kategorie, 'Scan (Fake)');
    assert.equal(typeof metaA.reihenfolge, 'number');
    // Referenz ist bereinigt (Stichnote → Pause)
    const ref = await readFile(join(dir, 'train', 'stuecke', 'stueck-a-original-scan.musicxml'), 'utf8');
    assert.ok(!ref.includes('<cue'));
    // Manifest + Herkunft
    assert.equal(manifest.eintraege.length, 3);
    assert.ok(manifest.eintraege.every((e) => e.lizenz && e.split && Number.isInteger(e.reihenfolge)));
    const md = await readFile(join(dir, 'HERKUNFT.md'), 'utf8');
    assert.match(md, /CC0-1\.0/);
    assert.match(md, /stueck-b-verovio-mittel \| holdout/);
    // Der Benchmark findet die Stücke
    const pieces = await collectPieces(join(dir, 'holdout'));
    assert.deepEqual(pieces.map((p) => p.slug), ['stueck-b-verovio-druck', 'stueck-b-verovio-mittel']);
    assert.ok(pieces.every((p) => p.ref && p.pdf));
    // Zweiter Lauf mit Holdout-Liste: stueck-a wandert nach holdout, train wird geräumt
    await baueKorpus({ ziel: dir, cache: join(dir, 'cache'), quellen: [quelle], max: 5, render: [], holdout: new Set([trainWerk]) }, { renderer, log: () => {} });
    assert.ok(!existsSync(join(dir, 'train', 'stuecke', 'stueck-a-original-scan.pdf')));
    assert.ok(existsSync(join(dir, 'holdout', 'stuecke', 'stueck-a-original-scan.pdf')));
    const m2 = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m2.eintraege.filter((e) => e.slug === 'stueck-a-original-scan').length, 1);
    assert.equal(m2.eintraege.find((e) => e.slug === 'stueck-a-original-scan').split, 'holdout');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('herkunftMarkdown entschärft Tabellenzeichen', () => {
  const md = herkunftMarkdown({ eintraege: [{ slug: 's', split: 'train', quelle: 'q', variante: 'v', titel: 'a|b', komponist: '', lizenz: 'X', basis: 's' }], quellen: { q: { titel: 'Q', lizenz: 'X' } } });
  assert.match(md, /a\\\|b/);
});

test('holdoutFestschreiben hängt nur neue Werke an', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-holdout-'));
  try {
    const f = join(dir, 'holdout.txt');
    await writeFile(f, '# Kopf\nb\n');
    assert.equal(await holdoutFestschreiben(new Set(['b', 'a']), f), 1);
    assert.equal(await readFile(f, 'utf8'), '# Kopf\nb\na\n');
    assert.equal(await holdoutFestschreiben(new Set(['a']), f), 0);
    await mkdir(join(dir, 'x'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
