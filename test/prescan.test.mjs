// Tests für den Vorabscan: Merkmale → Audiveris-Schalter → Kommandozeile (ohne echtes Claude).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { SWITCHES, FEATURES, PRESCAN_SCHEMA, switchesFromFeatures, sanitizeSwitches, switchArgs, SWITCH_PREFIX } from '../tools/prescan.mjs';
import { runAudiveris } from '../tools/audiveris.mjs';
import { pickPages, planBands, limitBands, effectiveSwitches } from '../src/omr/prescan.js';

const absent = () => Object.fromEntries(Object.keys(FEATURES).map((k) => [k, { present: false, confidence: 'high', evidence: '' }]));

test('jeder Schalter verweist auf ein bekanntes Merkmal, Schema verlangt alle Merkmale', () => {
  for (const [k, sw] of Object.entries(SWITCHES)) assert.ok(!sw.feature || Object.hasOwn(FEATURES, sw.feature), k);
  assert.deepEqual(PRESCAN_SCHEMA.properties.features.required.sort(), Object.keys(FEATURES).sort());
});

test('nichts gefunden → Audiveris-Standardwerte', () => {
  const { switches } = switchesFromFeatures(absent());
  for (const [k, sw] of Object.entries(SWITCHES)) assert.equal(switches[k], sw.audiveris, k);
});

test('Vorschlagsnoten mit Balken → kleine Köpfe und kleine Balken an', () => {
  const f = absent();
  f.small_beams = { present: true, confidence: 'high', evidence: 'Bild 1, Takt 3' };
  const { switches, reasons } = switchesFromFeatures(f);
  assert.equal(switches.smallBeams, true);
  assert.equal(switches.smallHeads, true, 'kleine Balken ziehen kleine Köpfe mit');
  assert.match(reasons.smallBeams, /Takt 3/);
});

test('unsicherer Fund schaltet nicht ein, steht aber in der Begründung', () => {
  const f = absent();
  f.fingerings = { present: true, confidence: 'low', evidence: 'vielleicht eine 3' };
  const { switches, reasons } = switchesFromFeatures(f);
  assert.equal(switches.fingerings, false);
  assert.match(reasons.fingerings, /unsicher/);
});

test('Liedtext kann abgeschaltet bleiben/werden: Standard an, ohne Fund bleibt an', () => {
  const { switches } = switchesFromFeatures(absent());
  assert.equal(switches.lyrics, true);
});

test('Schalter aus der Oberfläche werden gefiltert', () => {
  assert.deepEqual(sanitizeSwitches({ smallHeads: true, evil: true, fingerings: 'ja', tremolos: false }), { smallHeads: true, tremolos: false });
  assert.deepEqual(sanitizeSwitches(null), {});
  assert.deepEqual(sanitizeSwitches(['smallHeads']), {});
});

test('Kommandozeile: alle verwalteten Schalter ausdrücklich, keine ohne Angabe', () => {
  assert.deepEqual(switchArgs({}), []);
  const a = switchArgs({ smallHeads: true });
  assert.equal(a.length, 2 * Object.keys(SWITCHES).length);
  assert.ok(a.includes(`${SWITCH_PREFIX}smallHeads=true`));
  assert.ok(a.includes(`${SWITCH_PREFIX}smallBeams=false`));
  assert.ok(a.includes(`${SWITCH_PREFIX}lyrics=true`));
  for (let i = 0; i < a.length; i += 2) assert.equal(a[i], '-constant');
});

test('runAudiveris übergibt die Schalter vor „--“', { skip: process.platform === 'win32' }, async () => {
  const d = await mkdtemp(join(tmpdir(), 'leggio-aud-'));
  const exe = join(d, 'audiveris');
  const argsFile = join(d, 'args.txt');
  await writeFile(exe, `#!/bin/sh\nfor a in "$@"; do echo "$a"; done > "${argsFile}"\n`);
  await chmod(exe, 0o755);
  await mkdir(join(d, 'out'));
  await runAudiveris({ pdfPath: join(d, 'in.pdf'), outDir: join(d, 'out'), exe, switches: { smallHeads: true, smallBeams: true } });
  const args = (await readFile(argsFile, 'utf8')).trim().split('\n');
  const dd = args.indexOf('--');
  assert.ok(dd > 0);
  const i = args.indexOf(`${SWITCH_PREFIX}smallHeads=true`);
  assert.ok(i > 0 && i < dd && args[i - 1] === '-constant');
  assert.ok(args.includes(`${SWITCH_PREFIX}smallBeams=true`));
  assert.equal(args[dd + 1], join(d, 'in.pdf'));
});

/** Attrappe: der Lauf auf die PDF stürzt auf Seite 3 ab und hinterlässt ein Buch, der auf das Buch endet mit `second`. */
async function crashing(second, { book = true } = {}) {
  const d = await mkdtemp(join(tmpdir(), 'leggio-aud-')), out = join(d, 'out'), exe = join(d, 'audiveris');
  await mkdir(out);
  await writeFile(exe, `#!/bin/sh
for last in "$@"; do :; done
echo "$last" >> "${d}/laeufe.txt"
case "$last" in *.omr) ${second};; esac
${book ? `touch "${out}/in.omr"` : ''}
echo "WARN  [in#3]  Book 2044 | Error processing stub java.lang.RuntimeException: java.lang.IllegalArgumentException: no such edge in graph: Exclusion"
exit 1
`);
  await chmod(exe, 0o755);
  const log = [];
  const run = runAudiveris({ pdfPath: join(d, 'in.pdf'), outDir: out, exe, log });
  return { run, log, inputs: async () => (await readFile(join(d, 'laeufe.txt'), 'utf8')).trim().split('\n').map((p) => basename(p)) };
}

test('Stürzt Audiveris auf einer Seite ab, macht ein zweiter Lauf mit seinem Buch weiter', { skip: process.platform === 'win32' }, async () => {
  const { run, log, inputs } = await crashing('exit 0');
  await run;
  assert.deepEqual(await inputs(), ['in.pdf', 'in.omr']);
  assert.ok(log.some((l) => /Seite 3 abgestürzt/.test(l)));
});

test('Hilft der zweite Lauf nicht, nennt die Meldung Seite und Ursache', { skip: process.platform === 'win32' }, async () => {
  const twice = await crashing(':');
  await assert.rejects(twice.run, /Seite 3 abgestürzt: no such edge in graph: Exclusion/);
  assert.deepEqual(await twice.inputs(), ['in.pdf', 'in.omr']);
  const none = await crashing('exit 0', { book: false });
  await assert.rejects(none.run, /Seite 3 abgestürzt/);
  assert.deepEqual(await none.inputs(), ['in.pdf']);
});

test('Seitenauswahl: gleichmäßig, erste und letzte dabei', () => {
  assert.deepEqual(pickPages(3, 4), [1, 2, 3]);
  assert.deepEqual(pickPages(10, 4), [1, 4, 7, 10]);
  assert.deepEqual(pickPages(1, 4), [1]);
});

test('Streifen zerschneiden keine Systeme und bleiben unter der Höchsthöhe', () => {
  const systems = [100, 600, 1100, 1600, 2100].map((y) => ({ top: y, bottom: y + 300, spacing: 15 }));
  const bands = planBands(2546, systems, 1100);
  for (const s of systems) assert.ok(bands.some((b) => b.y0 <= s.top - 75 && b.y1 >= s.bottom + 75), `System ${s.top}`);
  for (const b of bands) assert.ok(b.y1 - b.y0 <= 1100);
  // ohne Systeme: gleichmäßige Streifen über die ganze Seite
  const plain = planBands(2546, [], 1100);
  assert.equal(plain[0].y0, 0); assert.equal(plain.at(-1).y1, 2546);
  // Riesensystem wird geteilt
  const big = planBands(3000, [{ top: 100, bottom: 2600, spacing: 10 }], 1100);
  assert.ok(big.length >= 3 && big.every((b) => b.y1 - b.y0 <= 1100));
});

test('Streifen begrenzen', () => {
  const perPage = [1, 2, 3, 4].map((page) => ({ page, bands: [{ y0: 0, y1: 1 }, { y0: 1, y1: 2 }, { y0: 2, y1: 3 }, { y0: 3, y1: 4 }] }));
  const l = limitBands(perPage, 12);
  assert.equal(l.length, 12);
  assert.deepEqual([...new Set(l.map((b) => b.page))], [1, 2, 3, 4]);
});

test('wirksame Schalter: Standard ← Claude ← von Hand', () => {
  const catalog = { smallHeads: { audiveris: false }, lyrics: { audiveris: true }, fingerings: { audiveris: false } };
  const e0 = effectiveSwitches(catalog, null, {});
  assert.deepEqual(e0.smallHeads, { value: false, source: 'standard' });
  const e1 = effectiveSwitches(catalog, { smallHeads: true, lyrics: true, fingerings: false }, {});
  assert.deepEqual(e1.smallHeads, { value: true, source: 'claude' });
  assert.equal(e1.lyrics.source, 'standard');
  const e2 = effectiveSwitches(catalog, { smallHeads: true }, { smallHeads: false, lyrics: false });
  assert.deepEqual(e2.smallHeads, { value: false, source: 'hand' });
  assert.deepEqual(e2.lyrics, { value: false, source: 'hand' });
});
