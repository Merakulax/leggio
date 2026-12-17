// Tests für den A/B/C-Benchmark (tools/benchmark.mjs, tools/bench/*) – ohne Audiveris, ohne Netz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scoreCandidate, evaluateDetector, sumEvaluations, ornamentsByMeasure } from '../tools/bench/metrics.mjs';
import { fullSwitches, switchesForFeatures, switchArgList, runAudiverisBench, SWITCH_PREFIX } from '../tools/bench/audiveris-run.mjs';
import { targetedPromptAddon, arbiterPrompt, ARBITER_SCHEMA, ruleDetector, homrDiffDetector } from '../tools/bench/detectors.mjs';
import { toMarkdown, toHtml } from '../tools/bench/report.mjs';
import { renderAvailable } from '../tools/bench/render.mjs';
import { runBenchmark, prepareDemo, demoProviderFactory, collectPieces } from '../tools/benchmark.mjs';

const canRender = await renderAvailable();

const NOTE = (step, oct, { dur = 1, type = 'quarter', grace = false, finger = null, chord = false } = {}) =>
  `<note>${grace ? '<grace/>' : ''}${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${oct}</octave></pitch>${grace ? '' : `<duration>${dur}</duration>`}<voice>1</voice><type>${type}</type>`
  + (finger ? `<notations><technical><fingering>${finger}</fingering></technical></notations>` : '') + '</note>';

function score(measures) {
  const body = measures.map((m, i) => `<measure number="${i + 1}">${i === 0 ? '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>' : ''}${m}</measure>`).join('');
  return `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`;
}

const four = (a = 'C', b = 'D', c = 'E', d = 'F') => NOTE(a, 4) + NOTE(b, 4) + NOTE(c, 4) + NOTE(d, 4);

test('Vorschlagsnoten und Fingersatz werden je Takt gezählt', () => {
  const t = score([NOTE('B', 3, { grace: true }) + NOTE('C', 4, { finger: 1 }) + NOTE('D', 4) + NOTE('E', 4) + NOTE('F', 4, { finger: 4 })]);
  const o = ornamentsByMeasure(t);
  assert.deepEqual(o.grace[0], [59]);
  assert.deepEqual(o.fingering[0], ['60:1', '65:4']);
});

test('Wahrheit je Takt: Tonhöhe, Rhythmus, Notenwert, Vorschlag, zusätzlicher Takt', () => {
  const ref = score([
    four(),
    NOTE('B', 3, { grace: true }) + four(),
    four('G', 'A', 'B', 'C'),
    NOTE('C', 4, { dur: 2, type: 'half' }) + NOTE('E', 4) + NOTE('G', 4),
    NOTE('C', 4) + NOTE('D', 4) + NOTE('E', 4, { dur: 2, type: 'half' }),
  ]);
  const cand = score([
    four(),                                                     // korrekt
    four(),                                                     // Vorschlag fehlt
    four('G', 'A', 'B', 'D'),                                   // Tonhöhe
    NOTE('C', 4) + NOTE('E', 4, { dur: 2, type: 'half' }) + NOTE('G', 4), // Rhythmus (Einsätze verschoben)
    NOTE('C', 4) + NOTE('D', 4) + NOTE('E', 4, { dur: 1 }),     // Notenwert (letzte Note zu kurz)
    four('A', 'A', 'A', 'A'),                                   // zusätzlicher Takt
  ]);
  const { truth, quality } = scoreCandidate(ref, cand);
  assert.deepEqual([...truth.correct], [0]);
  assert.equal(truth.errors.get(1), 'Vorschlagsnote');
  assert.equal(truth.errors.get(2), 'Tonhöhe');
  assert.equal(truth.errors.get(3), 'Rhythmus');
  assert.equal(truth.errors.get(4), 'Notenwert');
  assert.equal(truth.errors.get(5), 'zusätzlicher Takt');
  assert.equal(quality.grace.ref, 1);
  assert.equal(quality.grace.hit, 0);
  assert.equal(quality.measures.extra, 1);
});

test('Detektor-Auswertung: Recall, Treffsicherheit, Fehlalarm-Quote', () => {
  const truth = { errors: new Map([[1, 'Tonhöhe'], [2, 'Rhythmus'], [3, 'Tonhöhe']]), correct: new Set([0, 4, 5, 6]) };
  const e = evaluateDetector(truth, [1, 2, 4]);
  assert.equal(e.tp, 2); assert.equal(e.fp, 1); assert.equal(e.fn, 1);
  assert.ok(Math.abs(e.recall - 2 / 3) < 1e-9);
  assert.ok(Math.abs(e.precision - 2 / 3) < 1e-9);
  assert.equal(e.falseAlarmRate, 0.25);
  assert.deepEqual(e.hitByType, { Tonhöhe: 1, Rhythmus: 1 });
  const s = sumEvaluations([e, evaluateDetector(truth, [])]);
  assert.equal(s.errors, 6); assert.equal(s.tp, 2); assert.equal(s.recall, 2 / 6);
});

test('Regel-Detektor markiert zu lange Takte, homr-Abgleich markiert abweichende', () => {
  const a = score([four(), four() + NOTE('G', 4), four()]);
  assert.deepEqual([...ruleDetector(a).flagged], [1]);
  const homr = score([four(), four(), four('C', 'D', 'E', 'G')]);
  const d = homrDiffDetector(a, homr);
  assert.ok(d.flagged.has(1) && d.flagged.has(2) && !d.flagged.has(0));
  assert.equal(d.pairs.get(2), 2);
});

test('Schalter: Werkswerte, Merkmale → Schalter, Kommandozeile', () => {
  const cat = { smallHeads: { audiveris: false, feature: 'small_noteheads' }, smallBeams: { audiveris: false, feature: 'small_beams' }, lyrics: { audiveris: true, feature: 'lyrics' } };
  assert.deepEqual(fullSwitches(cat), { smallHeads: false, smallBeams: false, lyrics: true });
  const on = switchesForFeatures(cat, ['small_beams']);
  assert.deepEqual(on, { smallBeams: true, smallHeads: true });
  const args = switchArgList(fullSwitches(cat, on));
  assert.deepEqual(args.slice(0, 2), ['-constant', `${SWITCH_PREFIX}smallHeads=true`]);
  assert.throws(() => switchArgList({ 'x=1 -y': true }), /ungültig/);
});

test('Prompt-Bausteine für KI gezielt und Schiedsrichter', () => {
  const t = targetedPromptAddon(['Regel: Takt 3: zu lang', 'Pixel: kein Kopf']);
  assert.match(t, /Regel: Takt 3: zu lang/);
  assert.match(t, /false alarms/);
  assert.match(arbiterPrompt('T. 3 | Zeile 1: C4/4', 'T. 3 | Zeile 1: D4/4'), /Reading A: T\. 3/);
  assert.deepEqual(ARBITER_SCHEMA.required, ['verdict', 'audiveris_wrong', 'reason']);
});

test('Bericht: Markdown und HTML aus denselben Bausteinen, HTML maskiert', () => {
  const blocks = [{ h: 1, text: 'Titel' }, { p: '**fett** <b>' }, { table: { head: ['a', 'b'], rows: [['1', 'x|y']] } }, { details: { summary: 'mehr', blocks: [{ list: ['eins'] }] } }];
  const md = toMarkdown(blocks);
  assert.match(md, /^# Titel/);
  assert.match(md, /x\\\|y/);
  const html = toHtml(blocks, 'T');
  assert.match(html, /<b>fett<\/b> &lt;b&gt;/);
  assert.match(html, /<details><summary>mehr<\/summary>/);
});

test('Audiveris-Lauf mit Fake-Audiveris: Schalter kommen als -constant an', { skip: process.platform === 'win32' ? 'Fake-Audiveris ist ein Shell-Skript' : false }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-fakeaud-'));
  try {
    const argsFile = join(dir, 'args.txt');
    const exe = join(dir, 'audiveris');
    await writeFile(exe, `#!/bin/sh
printf '%s\\n' "$@" > "${argsFile}"
out=""; prev=""
for a in "$@"; do [ "$prev" = "-output" ] && out="$a"; prev="$a"; done
mkdir -p "$out/input"
printf '%s' '${score([four()]).replace(/'/g, '')}' > "$out/input/input.musicxml"
echo "sheet#1 fertig"
`);
    await chmod(exe, 0o755);
    const pdf = join(dir, 'Stück & Co.pdf');
    await writeFile(pdf, '%PDF-1.4 fake');
    const res = await runAudiverisBench({ exe, pdfPath: pdf, switches: { smallHeads: true, lyrics: false }, logFile: join(dir, 'lauf.log') });
    assert.match(res.musicxml, /score-partwise/);
    const args = (await readFile(argsFile, 'utf8')).split('\n');
    assert.ok(args.includes(`${SWITCH_PREFIX}smallHeads=true`));
    assert.ok(args.includes(`${SWITCH_PREFIX}lyrics=false`));
    assert.ok(args.at(-2).endsWith('input.pdf'), 'PDF unter festem Namen übergeben');
    assert.match(await readFile(join(dir, 'lauf.log'), 'utf8'), /sheet#1/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Stücke finden: Metadaten, fehlende Referenz', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-bench-'));
  try {
    await mkdir(join(dir, 'stuecke'));
    await writeFile(join(dir, 'stuecke', 'b.pdf'), '%PDF');
    await writeFile(join(dir, 'stuecke', 'a.pdf'), '%PDF');
    await writeFile(join(dir, 'stuecke', 'a.musicxml'), score([four()]));
    await writeFile(join(dir, 'stuecke', 'a.json'), '{"kategorie":"scan","merkmale":["fingerings"]}');
    const p = await collectPieces(dir);
    assert.deepEqual(p.map((x) => x.slug), ['a', 'b']);
    assert.equal(p[0].meta.kategorie, 'scan');
    assert.ok(p[0].ref.endsWith('a.musicxml'));
    assert.equal(p[1].ref, null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Ende zu Ende: Demo mit simulierter KI, homr-Abgleich, Schiedsrichter und kaputtem Stück', { skip: canRender ? false : 'pdfjs-dist/@napi-rs/canvas nicht installiert' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-bench-e2e-'));
  try {
    const { injected } = await prepareDemo(dir);
    // homr-„Ausgabe“ = Referenz → der Abgleich markiert genau die Takte, die A anders liest
    await mkdir(join(dir, 'laeufe', 'homr'), { recursive: true });
    await writeFile(join(dir, 'laeufe', 'homr', 'demo-minuet.musicxml'), await readFile(join(dir, 'stuecke', 'demo-minuet.musicxml')));
    // kaputtes Stück ohne Referenz darf den Lauf nicht abbrechen
    await writeFile(join(dir, 'stuecke', 'kaputt.pdf'), 'keine pdf');
    const demo = demoProviderFactory(injected.A);
    const arbiterCalls = [];
    const providerFactory = (spec) => (spec === 'richter'
      ? { provider: 'fake', model: 'richter', prices: { richter: [1, 1] }, async ask(req) { arbiterCalls.push(req); return { data: { verdict: 'B', audiveris_wrong: true, reason: 'x' }, usage: { input: 1000, output: 100 }, costUsd: null, model: 'richter' }; } }
      : demo(spec));
    const lines = [];
    const { results, summary, outDir } = await runBenchmark(
      { dir, opts: { varianten: 'A,B-orakel,B-alle,homr', 'ohne-audiveris': true, ki: 'demo', 'ki-gezielt': true, schiedsrichter: 'richter' } },
      { providerFactory, homr: { cmd: { file: 'fake-homr', args: [] } }, log: (s) => lines.push(s), config: {}, demo: true, now: new Date('2026-12-17T12:00:00Z') });
    const r = results.find((x) => x.slug === 'demo-minuet');
    assert.ok(r.variants.A.truth.errors.size >= 4, 'eingebaute Fehler werden als Fehler erkannt');
    const c = r.c.A;
    assert.ok(c.eval.Regel.tp >= 1, 'Regel findet Rhythmusfehler');
    assert.ok(c.eval['Regel ∪ Pixel'].recall >= c.eval.Regel.recall);
    assert.ok(c.eval['homr-Abgleich'], 'homr-Abgleich ausgewertet');
    assert.equal(c.eval['homr-Abgleich'].fp, 0, 'Referenz als homr → keine Fehlalarme');
    assert.equal(c.eval['homr → Schiedsrichter'].flagged, c.eval['homr-Abgleich'].flagged);
    assert.ok(arbiterCalls.length > 0 && arbiterCalls[0].content[0].type === 'image');
    assert.ok(c.eval['KI gezielt (bestätigt)']);
    assert.ok(summary.budget.kiUsd > 0, 'Kosten aus Preisliste geschätzt');
    const broken = results.find((x) => x.slug === 'kaputt');
    assert.ok(broken.errors.some((e) => /Referenz/.test(e)));
    for (const f of ['bericht.md', 'bericht.html', 'ergebnis.json']) assert.ok(existsSync(join(outDir, f)), f);
    const md = await readFile(join(outDir, 'bericht.md'), 'utf8');
    assert.match(md, /Prüfungen auf A/);
    assert.match(md, /Demo-Lauf/);
    const json = JSON.parse(await readFile(join(outDir, 'ergebnis.json'), 'utf8'));
    assert.ok(json.results[0].c.A.eval.Regel);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
