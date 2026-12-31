import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homrCommand, homrSpawnSpec, mergePages, runHomr } from '../tools/homr.mjs';
import { parseXML, parseMusicXML } from '../src/score/musicxml.js';
import { compareScores } from '../src/score/compare.js';

// --- kleine Seiten wie von homr: ein Part, zwei Systeme (staves 2), Takte ab 1 ----------------
const ATTR = (div, fifths = 1, beats = 3) => `<attributes><divisions>${div}</divisions><key><fifths>${fifths}</fifths></key>`
  + `<time><beats>${beats}</beats><beat-type>4</beat-type></time><staves>2</staves>`
  + `<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>`;
const N = (step, oct, dur, staff = 1, extra = '') => `<note>${extra}<pitch><step>${step}</step><octave>${oct}</octave></pitch>`
  + `<duration>${dur}</duration><voice>${staff === 1 ? 1 : 5}</voice><type>quarter</type><staff>${staff}</staff><!-- imgpos: 1, 2 --></note>`;
const page = (title, measures, parts = 1) => `<?xml version='1.0' encoding='utf-8'?>
<score-partwise version="4.0"><work><work-title>${title}</work-title></work><part-list>`
  + Array.from({ length: parts }, (_, i) => `<score-part id="P${i + 1}"><part-name>Piano</part-name></score-part>`).join('')
  + `</part-list>` + Array.from({ length: parts }, (_, i) => `<part id="P${i + 1}">${measures(i)}</part>`).join('') + `</score-partwise>`;

// Seite 1: divisions 2, Takte 1–2 (3/4); Seite 2: divisions 3, wiederholt alle Attribute
const P1 = page('Menuett', () =>
  `<measure number="1">${ATTR(2)}${N('B', 4, 2)}${N('D', 5, 2)}${N('G', 5, 2)}<backup><duration>6</duration></backup>${N('G', 3, 6, 2)}</measure>`
  + `<measure number="2">${N('A', 4, 4)}${N('C', 5, 2)}<backup><duration>6</duration></backup>${N('D', 3, 6, 2)}</measure>`);
const P2 = page('Seite zwei', () =>
  `<measure number="1">${ATTR(3)}${N('E', 5, 3)}${N('C', 5, 3)}${N('A', 4, 3)}<backup><duration>9</duration></backup>${N('C', 3, 9, 2)}</measure>`
  + `<measure number="2"><print new-system="yes"/>${N('B', 4, 6)}${N('G', 4, 3)}<backup><duration>9</duration></backup>${N('G', 2, 9, 2)}</measure>`);

const root = (xml) => { const r = parseXML(xml); return r.name === '#document' ? r.children.find((c) => c.name === 'score-partwise') : r; };
const kids = (n, name) => n.children.filter((c) => c.name === name);
const kid = (n, name) => n.children.find((c) => c.name === name);

test('mergePages: Takte fortlaufend, ein gemeinsames divisions, Attribute nicht wiederholt', () => {
  const xml = mergePages([P1, P2]);
  const r = root(xml);
  assert.equal(kid(kid(r, 'work'), 'work-title').text, 'Menuett');
  const parts = kids(r, 'part');
  assert.equal(parts.length, 1);
  const ms = kids(parts[0], 'measure');
  assert.deepEqual(ms.map((m) => m.attrs.number), ['1', '2', '3', '4']);
  // nur Takt 1 hat <attributes>; kgV(2,3) = 6
  assert.deepEqual(ms.map((m) => kids(m, 'attributes').length), [1, 0, 0, 0]);
  assert.equal(kid(kids(ms[0], 'attributes')[0], 'divisions').text, '6');
  // Dauern umgerechnet: Viertel = 6 auf beiden Seiten, Backup = 18
  const durs = (m) => m.children.filter((c) => c.name === 'note' || c.name === 'backup').map((c) => Number(kid(c, 'duration').text));
  assert.deepEqual(durs(ms[0]), [6, 6, 6, 18, 18]);
  assert.deepEqual(durs(ms[2]), [6, 6, 6, 18, 18]);
  assert.deepEqual(durs(ms[3]), [12, 6, 18, 18]);
  // Seitenwechsel markiert, vorhandenes <print> erhalten
  assert.equal(kid(ms[2], 'print').attrs['new-page'], 'yes');
  assert.equal(kid(ms[3], 'print').attrs['new-system'], 'yes');
  // musikalisch dasselbe wie die Seiten einzeln: Einsätze in Vierteln
  const s = parseMusicXML(xml);
  assert.equal(s.measures.length, 4);
  const beats = s.events.filter((e) => e.measureIndex === 2).map((e) => e.beatInMeasure);
  assert.deepEqual(beats, [0, 1, 2]);
  assert.equal(s.events.filter((e) => e.measureIndex === 3)[1].beatInMeasure, 2);
});

test('mergePages: geänderte Attribute auf der Folgeseite bleiben stehen, nur die geänderten', () => {
  const P2b = P2.replace('<fifths>1</fifths>', '<fifths>-1</fifths>');
  const ms = kids(kids(root(mergePages([P1, P2b])), 'part')[0], 'measure');
  const a = kids(ms[2], 'attributes');
  assert.equal(a.length, 1);
  assert.deepEqual(a[0].children.map((c) => c.name), ['key']);
  assert.equal(kid(kid(a[0], 'key'), 'fifths').text, '-1');
});

test('mergePages: gleiche divisions bleiben unverändert, Takt 3 behält Seite-2-Dauern', () => {
  const P2same = P2.replace(/<duration>(\d+)<\/duration>/g, (_, d) => `<duration>${(d / 3) * 2}</duration>`).replace('<divisions>3</divisions>', '<divisions>2</divisions>');
  const xml = mergePages([P1, P2same]);
  const ms = kids(kids(root(xml), 'part')[0], 'measure');
  assert.equal(kid(kids(ms[0], 'attributes')[0], 'divisions').text, '2');
  assert.equal(kid(kid(ms[2], 'note'), 'duration').text, '2');
  // inhaltlich gleich mit der Fassung aus unterschiedlichen divisions
  const c = compareScores(mergePages([P1, P2]), xml);
  assert.equal(c.notes.f1, 1);
});

test('mergePages: riesiges kgV → divisions je Seite bleiben stehen', () => {
  const A = P1.replace(/<duration>(\d+)<\/duration>/g, (_, d) => `<duration>${(d / 2) * 1009}</duration>`).replace('<divisions>2</divisions>', '<divisions>1009</divisions>');
  const B = P2.replace(/<duration>(\d+)<\/duration>/g, (_, d) => `<duration>${(d / 3) * 997}</duration>`).replace('<divisions>3</divisions>', '<divisions>997</divisions>');
  const xml = mergePages([A, B]);
  const ms = kids(kids(root(xml), 'part')[0], 'measure');
  const a3 = kids(ms[2], 'attributes');
  assert.equal(a3.length, 1);
  assert.deepEqual(a3[0].children.map((c) => c.name), ['divisions']);
  assert.equal(kid(a3[0], 'divisions').text, '997');
  assert.equal(compareScores(mergePages([P1, P2]), xml).notes.f1, 1);
});

test('mergePages: fehlender Part auf einer Seite wird mit leeren Takten aufgefüllt', () => {
  const two = page('Duo', (i) => `<measure number="1">${ATTR(2)}${N(i ? 'C' : 'E', 4, 6)}</measure>`, 2);
  const one = page('Duo', () => `<measure number="1">${ATTR(2)}${N('F', 4, 6)}</measure><measure number="2">${N('G', 4, 6)}</measure>`, 1);
  const third = page('Duo', (i) => `<measure number="1">${ATTR(2)}${N(i ? 'D' : 'A', 4, 6)}</measure>`, 2);
  const r = root(mergePages([two, one, third]));
  const parts = kids(r, 'part');
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map((p) => kids(p, 'measure').length), [4, 4]);
  assert.equal(kids(kids(parts[1], 'measure')[1], 'note').length, 0);
  // Takt 4 von Part 2 ist wieder sein eigener (D4)
  assert.equal(kid(kid(kid(kids(parts[1], 'measure')[3], 'note'), 'pitch'), 'step').text, 'D');
});

test('mergePages: eine Seite allein und Fehlerfälle', () => {
  const ms = kids(kids(root(mergePages([P2])), 'part')[0], 'measure');
  assert.deepEqual(ms.map((m) => m.attrs.number), ['1', '2']);
  assert.throws(() => mergePages([]), /keine Seiten/);
  assert.throws(() => mergePages(['<score-timewise/>']), /score-partwise/);
});

// --- homrCommand ------------------------------------------------------------------------------
function tmp() { return mkdtempSync(join(tmpdir(), 'leggio-homr-')); }
function touch(p) { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, ''); return p; }

test('homrCommand: HOMR als Programm, als venv-Python und als venv-Ordner', () => {
  const d = tmp();
  try {
    const exe = touch(join(d, 'venv', 'bin', 'homr'));
    const py = touch(join(d, 'venv', 'bin', 'python3'));
    assert.deepEqual(homrCommand({ env: { HOMR: exe }, platform: 'linux' }), { file: exe, args: [] });
    assert.deepEqual(homrCommand({ env: { HOMR: py }, platform: 'linux' }), { file: py, args: ['-m', 'homr.main'] });
    assert.deepEqual(homrCommand({ env: { HOMR: join(d, 'venv') }, platform: 'linux' }), { file: exe, args: [] });
    // Windows-venv: Scripts\homr.exe, python.exe
    const wexe = touch(join(d, 'wvenv', 'Scripts', 'homr.exe'));
    const wpy = touch(join(d, 'wvenv', 'Scripts', 'python.exe'));
    assert.deepEqual(homrCommand({ env: { HOMR: join(d, 'wvenv') }, platform: 'win32' }), { file: wexe, args: [] });
    assert.deepEqual(homrCommand({ env: { HOMR: wpy }, platform: 'win32' }), { file: wpy, args: ['-m', 'homr.main'] });
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('homrCommand: PATH (Linux mit „:“, Windows mit „;“ und homr.exe), sonst null', () => {
  const d = tmp();
  try {
    const a = join(d, 'a'), b = join(d, 'b');
    mkdirSync(a); mkdirSync(b);
    const lin = touch(join(b, 'homr'));
    const win = touch(join(b, 'homr.exe'));
    if (process.platform !== 'win32') assert.deepEqual(homrCommand({ env: { PATH: `${a}:${b}` }, platform: 'linux' }), { file: lin, args: [] }); // „C:“ zerfiele am Doppelpunkt
    assert.deepEqual(homrCommand({ env: { Path: `${a};${b}` }, platform: 'win32' }), { file: win, args: [] });
    // falsch eingetragenes HOMR → weiter im PATH suchen
    assert.deepEqual(homrCommand({ env: { HOMR: join(d, 'gibtsnicht'), Path: b }, platform: 'win32' }), { file: win, args: [] });
    assert.equal(homrCommand({ env: { PATH: a }, platform: 'linux' }), null);
    assert.equal(homrCommand({ env: {}, platform: 'win32' }), null);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('homrCommand: pip --user unter Windows (%APPDATA%\\Python\\Python3xx\\Scripts) und ~/.local/bin', () => {
  const d = tmp();
  try {
    touch(join(d, 'AppData', 'Python', 'Python311', 'Scripts', 'homr.exe'));
    const neu = touch(join(d, 'AppData', 'Python', 'Python312', 'Scripts', 'homr.exe'));
    assert.deepEqual(homrCommand({ env: { APPDATA: join(d, 'AppData') }, platform: 'win32' }), { file: neu, args: [] });
    const local = touch(join(d, 'home', '.local', 'bin', 'homr'));
    assert.deepEqual(homrCommand({ env: { HOME: join(d, 'home') }, platform: 'linux' }), { file: local, args: [] });
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('homrCommand: venv „homr-venv“ im Benutzerordner und unter %LOCALAPPDATA%', () => {
  const d = tmp();
  try {
    for (const p of ['homr-venv/Scripts', 'lokal/homr-venv/Scripts', 'heim/homr-venv/bin']) mkdirSync(join(d, p), { recursive: true });
    const local = touch(join(d, 'lokal', 'homr-venv', 'Scripts', 'homr.exe'));
    assert.equal(homrCommand({ env: { USERPROFILE: d, LOCALAPPDATA: join(d, 'lokal') }, platform: 'win32' }).file, local);
    const home = touch(join(d, 'homr-venv', 'Scripts', 'homr.exe'));
    assert.equal(homrCommand({ env: { USERPROFILE: d, LOCALAPPDATA: join(d, 'lokal') }, platform: 'win32' }).file, home);
    const lin = touch(join(d, 'heim', 'homr-venv', 'bin', 'homr'));
    assert.equal(homrCommand({ env: { HOME: join(d, 'heim') }, platform: 'linux' }).file, lin);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('homrSpawnSpec: ohne Shell; .cmd unter Windows über cmd.exe, vollständig gequotet', () => {
  assert.deepEqual(homrSpawnSpec({ file: '/v/bin/homr', args: [] }, '/x/s 1.png', { platform: 'linux' }),
    { file: '/v/bin/homr', args: ['--no-title', '/x/s 1.png'], options: {} });
  assert.deepEqual(homrSpawnSpec({ file: 'C:\\v\\python.exe', args: ['-m', 'homr.main'] }, 'C:\\x\\s.png', { platform: 'win32', title: true }).args,
    ['-m', 'homr.main', 'C:\\x\\s.png']);
  const spec = homrSpawnSpec({ file: 'C:\\Tools\\homr.cmd', args: [] }, 'C:\\Noten\\Seite 1.png', { platform: 'win32' });
  assert.match(spec.file, /cmd(\.exe)?$/i);
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(spec.args[3], '""C:\\Tools\\homr.cmd" "--no-title" "C:\\Noten\\Seite 1.png""');
  assert.equal(spec.options.windowsVerbatimArguments, true);
  assert.throws(() => homrSpawnSpec({ file: 'C:\\homr.cmd', args: [] }, 'C:\\100%.png', { platform: 'win32' }), /nicht sicher/);
});

// --- runHomr mit Fake-homr ----------------------------------------------------------------------
// Verhält sich wie homr 1.0.0: schreibt <bild>.musicxml neben das Bild, Meldungen auf stderr.
const FAKE = `
import { writeFileSync } from 'node:fs';
const img = process.argv.at(-1);
const mode = process.env.FAKE_HOMR_MODE || 'ok';
console.error('Processing ' + img);
if (mode === 'nostaff') { console.error('No staffs found on any page'); process.exit(2); }
if (mode === 'download') { console.error('Error downloading file https://github.com/x: boom. Retrying 0/3...'); process.exit(1); }
if (mode === 'silent') process.exit(0);
if (mode === 'hang') setTimeout(() => {}, 60000);
else {
  writeFileSync(img.replace(/\\.[^.\\\\/]+$/, '.musicxml'), ${JSON.stringify(P1)});
  console.error('Args ' + process.argv.slice(2).join(' '));
  console.error('Result was written to ' + img);
}
`;

function fakeSetup() {
  const d = tmp();
  const script = join(d, 'fake-homr.mjs');
  writeFileSync(script, FAKE);
  const imgDir = join(d, 'in');
  mkdirSync(imgDir);
  const img = join(imgDir, 'seite-1.png');
  writeFileSync(img, 'PNG');
  return { d, img, cmd: { file: process.execPath, args: [script] } };
}

async function withMode(mode, fn) {
  const old = process.env.FAKE_HOMR_MODE;
  process.env.FAKE_HOMR_MODE = mode;
  try { return await fn(); } finally { if (old === undefined) delete process.env.FAKE_HOMR_MODE; else process.env.FAKE_HOMR_MODE = old; }
}

test('runHomr: kopiert das Bild in outDir, ruft homr --no-title auf, liefert die MusicXML', async () => {
  const { d, img, cmd } = fakeSetup();
  try {
    const log = [];
    const out = join(d, 'out');
    const xml = await withMode('ok', () => runHomr({ imagePath: img, outDir: out, cmd, log }));
    assert.equal(xml, P1);
    assert.ok(existsSync(join(out, 'seite-1.png')));
    assert.ok(existsSync(join(out, 'seite-1.musicxml')));
    assert.ok(!existsSync(join(d, 'in', 'seite-1.musicxml')), 'nichts neben das Original schreiben');
    assert.match(log[0], /^\$ .*--no-title .*seite-1\.png$/);
    assert.ok(log.some((l) => /^Args --no-title .*seite-1\.png$/.test(l)));
    assert.match(log.at(-1), /seite-1\.musicxml/);
    // mit Titelerkennung: kein --no-title
    const log2 = [];
    await withMode('ok', () => runHomr({ imagePath: img, outDir: join(d, 'out2'), cmd, log: log2, title: true }));
    assert.ok(log2.some((l) => /^Args .*seite-1\.png$/.test(l) && !/--no-title/.test(l)));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('runHomr: deutsche Fehler für fehlendes homr, leere Seite, Download, fehlende Ausgabe, Zeitüberschreitung', async () => {
  const { d, img, cmd } = fakeSetup();
  try {
    await assert.rejects(runHomr({ imagePath: img, outDir: join(d, 'o0'), cmd: null }), (e) => /nicht gefunden/.test(e.message) && e.status === 503);
    await assert.rejects(runHomr({ imagePath: join(d, 'fehlt.png'), outDir: join(d, 'o0'), cmd }), /Bild nicht gefunden/);
    await assert.rejects(runHomr({ imagePath: img, outDir: join(d, 'o0'), cmd: { file: join(d, 'gibtsnicht'), args: [] } }), /ließ sich nicht starten/);
    await withMode('nostaff', () => assert.rejects(runHomr({ imagePath: img, outDir: join(d, 'o1'), cmd }), /keine Notenzeilen/));
    await withMode('download', () => assert.rejects(runHomr({ imagePath: img, outDir: join(d, 'o2'), cmd }), /Modelle nicht herunterladen/));
    await withMode('silent', () => assert.rejects(runHomr({ imagePath: img, outDir: join(d, 'o3'), cmd }), /keine MusicXML-Datei/));
    const t = Date.now();
    await withMode('hang', () => assert.rejects(runHomr({ imagePath: img, outDir: join(d, 'o4'), cmd, timeoutMs: 300 }), /abgebrochen/));
    assert.ok(Date.now() - t < 10000);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('runHomr: Shell-Skript als homr (POSIX), Ausgabe neben dem Bild', { skip: process.platform === 'win32' }, async () => {
  const d = tmp();
  try {
    const sh = join(d, 'homr');
    writeFileSync(sh, `#!/bin/sh\nfor a; do last="$a"; done\nprintf '%s' '<score-partwise version="4.0"><part id="P1"/></score-partwise>' > "\${last%.*}.musicxml"\n`);
    chmodSync(sh, 0o755);
    const img = join(d, 'p.png');
    writeFileSync(img, 'PNG');
    const xml = await runHomr({ imagePath: img, outDir: d, cmd: homrCommand({ env: { HOMR: sh }, platform: 'linux' }) });
    assert.match(xml, /<score-partwise/);
    assert.equal(readFileSync(join(d, 'p.musicxml'), 'utf8'), xml);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
