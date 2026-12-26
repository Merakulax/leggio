// Tests für lokalen Server, Werkstatt-API und Audiveris-Aufruf (ohne echtes Audiveris/Claude).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, writeFile, stat, readFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer as createNetServer } from 'node:net';
import { get as httpGet } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, hostAllowed, originAllowed, resolveStatic } from '../tools/serve.mjs';
import { _test as apiT, splitPages } from '../tools/api.mjs';
import { spawnSpec, cmdQuote, checkAudiverisPath, collectOutput } from '../tools/audiveris.mjs';
import { configDir, loadConfig, saveConfig } from '../tools/config.mjs';

test('Host- und Origin-Prüfung', () => {
  assert.ok(hostAllowed('localhost:8765', 8765));
  assert.ok(hostAllowed('127.0.0.1:8765', 8765));
  assert.ok(hostAllowed('[::1]:8765', 8765));
  assert.ok(!hostAllowed('evil.com:8765', 8765));
  assert.ok(!hostAllowed('localhost:9999', 8765));
  assert.ok(!hostAllowed(undefined, 8765));
  assert.ok(originAllowed(undefined, 8765));
  assert.ok(originAllowed('http://localhost:8765', 8765));
  assert.ok(!originAllowed('http://evil.com:8765', 8765));
  assert.ok(!originAllowed('null', 8765));
});

test('statische Pfade: versteckte Ordner, Groß-/Kleinschreibung, Präfix-Ausbruch, Symlinks', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'leggio-srv-'))); // unter Windows sonst als RUNNER~1
  const root = join(base, 'leggio');
  await mkdir(join(root, '.leggio'), { recursive: true });
  await mkdir(join(base, 'leggio-andere'), { recursive: true });
  await writeFile(join(root, 'index.html'), 'hi');
  await writeFile(join(root, '.leggio', 'config.json'), '{}');
  await writeFile(join(base, 'leggio-andere', 'secret.txt'), 'x');
  await writeFile(join(base, 'outside.txt'), 'x');
  await symlink(join(base, 'outside.txt'), join(root, 'link.txt')).catch(() => {});
  assert.equal(await resolveStatic(root, '/'), join(root, 'index.html'));
  for (const p of ['/.leggio/config.json', '/.LEGGIO/config.json', '/.Leggio/config.json', '/.git/config',
    '/..%2fleggio-andere/secret.txt', '/%2e%2e/leggio-andere/secret.txt', '/x/..%5c..%5cleggio-andere/secret.txt', '/C:/x', '/link.txt']) {
    const r = await resolveStatic(root, p);
    assert.ok(r === null || r === undefined, `${p} → ${r}`);
  }
});

test('cmd.exe-Aufruf wird gequotet, gefährliche Zeichen abgelehnt', () => {
  const s = spawnSpec('C:\\Program Files\\Audiveris\\bin\\Audiveris.bat', ['-output', 'C:\\Temp\\a b', '--', 'C:\\Temp\\a b\\input.pdf'], 'win32');
  assert.deepEqual(s.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(s.args[3], '""C:\\Program Files\\Audiveris\\bin\\Audiveris.bat" "-output" "C:\\Temp\\a b" "--" "C:\\Temp\\a b\\input.pdf""');
  assert.ok(s.options.windowsVerbatimArguments);
  assert.equal(cmdQuote('Simon & Garfunkel'), '"Simon & Garfunkel"');
  assert.throws(() => cmdQuote('a%PATH%'));
  assert.throws(() => cmdQuote('a"b'));
  assert.deepEqual(spawnSpec('/usr/bin/audiveris', ['x']).args, ['x']);
});

test('Audiveris-Pfad wird geprüft', async () => {
  const d = await mkdtemp(join(tmpdir(), 'leggio-aud-'));
  await writeFile(join(d, 'Audiveris.bat'), '');
  await writeFile(join(d, 'calc.exe'), '');
  assert.equal(checkAudiverisPath(join(d, 'Audiveris.bat')), null);
  assert.ok(checkAudiverisPath(join(d, 'calc.exe')));
  assert.ok(checkAudiverisPath('Audiveris.bat'));
  assert.ok(checkAudiverisPath(join(d, 'audiveris')));
});

test('Ausgabe wird natürlich sortiert', async () => {
  const d = await mkdtemp(join(tmpdir(), 'leggio-out-'));
  for (const n of ['mvt10', 'mvt2', 'mvt1']) await writeFile(join(d, `${n}.musicxml`), `<score-partwise>${n}</score-partwise>`);
  assert.deepEqual((await collectOutput(d)).map((r) => r.name), ['mvt1.musicxml', 'mvt2.musicxml', 'mvt10.musicxml']);
});

test('Claude-Antwort: nur Text nach dem letzten Fallback, Bildtyp aus Data-URL', () => {
  assert.equal(apiT.finalText([{ type: 'text', text: '{"a":' }, { type: 'fallback' }, { type: 'thinking' }, { type: 'text', text: '{"ok":1}' }]), '{"ok":1}');
  assert.equal(apiT.finalText([{ type: 'text', text: '{}' }]), '{}');
  assert.equal(apiT.imageBlock('data:image/jpeg;base64,AAAA').source.media_type, 'image/jpeg');
  assert.equal(apiT.imageBlock('AAAA').source.media_type, 'image/png');
  assert.ok(apiT.antConfigDirs({ APPDATA: 'C:\\U\\AppData\\Roaming', HOME: '/h' }).some((d) => d.includes('Anthropic')));
});

test('Einstellungen liegen außerhalb des Programmordners, Rechte 600, alte Datei wird übernommen', async () => {
  assert.ok(configDir({ APPDATA: 'C:\\X' }, 'win32').endsWith('Leggio'));
  assert.equal(configDir({ HOME: '/h' }, 'linux'), join('/h', '.config', 'leggio'));
  const root = await mkdtemp(join(tmpdir(), 'leggio-root-'));
  const dir = join(await mkdtemp(join(tmpdir(), 'leggio-cfg-')), 'leggio');
  await mkdir(join(root, '.leggio'));
  await writeFile(join(root, '.leggio', 'config.json'), '{"apiKey":"sk-alt"}');
  assert.deepEqual(await loadConfig(dir, root), { apiKey: 'sk-alt' });
  await assert.rejects(stat(join(root, '.leggio')));
  if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'config.json'))).mode & 0o777, 0o600);
  await saveConfig(dir, { model: 'x' });
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')), { model: 'x' });
});

test('HTTP: Host, Kopf, Origin, JSON, Größenlimit, Einstellungen', async (t) => {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url))); // .pathname ergäbe unter Windows „/C:/…“
  const cfgDir = await mkdtemp(join(tmpdir(), 'leggio-cfg-'));
  await saveConfig(cfgDir, { audiverisPath: '/nicht/da/audiveris' });
  const free = await new Promise((r) => { const s = createNetServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const srv = createServer(root, free, { cfgDir });
  await new Promise((r) => srv.listen(free, '127.0.0.1', r));
  t.after(() => srv.close());
  const req = (path, opt = {}) => fetch(`http://localhost:${free}${path}`, opt);
  // fremder Host (DNS-Rebinding) wird abgewiesen
  const raw = await new Promise((r) => httpGet({ host: '127.0.0.1', port: free, path: '/', headers: { Host: `evil.com:${free}` } }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(raw, 421);
  assert.equal((await req('/index.html')).status, 200);
  assert.equal((await req('/.git/HEAD')).status, 403);
  assert.equal((await req('/api/status')).status, 403);
  const H = { 'X-Leggio': '1' };
  assert.equal((await req('/api/status', { headers: { ...H, Origin: 'http://evil.com' } })).status, 403);
  const st = await (await req('/api/status', { headers: H })).json();
  assert.equal(st.audiveris.configured, '/nicht/da/audiveris');
  assert.equal((await req('/api/config', { method: 'POST', headers: H, body: 'null' })).status, 400);
  assert.equal((await req('/api/config', { method: 'POST', headers: H, body: '{"audiverisPath":"/bin/sh"}' })).status, 400);
  // nur das Modell ändern lässt den Audiveris-Pfad stehen
  assert.equal((await req('/api/config', { method: 'POST', headers: H, body: '{"model":"claude-haiku-5-5"}' })).status, 200);
  assert.equal(JSON.parse(await readFile(join(cfgDir, 'config.json'), 'utf8')).audiverisPath, '/nicht/da/audiveris');
  assert.equal((await req('/api/validate', { method: 'POST', headers: H, body: 'x'.repeat(31e6) })).status, 413);
  // Vorabscan: Schalterliste im Status, Modell einstellbar, kaputte Anfragen abgewiesen
  assert.equal(st.switches.smallHeads.audiveris, false);
  assert.equal(st.claude.prescanModel, 'claude-haiku-5-5');
  assert.equal((await req('/api/config', { method: 'POST', headers: H, body: '{"prescanModel":"claude-sonnet-5-6"}' })).status, 200);
  assert.equal((await (await req('/api/status', { headers: H })).json()).claude.prescanModel, 'claude-sonnet-5-6');
  assert.equal((await req('/api/prescan', { method: 'POST', headers: H, body: '{"images":[]}' })).status, 400);
  assert.equal((await req('/api/prescan', { method: 'POST', headers: H, body: JSON.stringify({ images: Array(17).fill('data:image/jpeg;base64,AA==') }) })).status, 400);
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const framed = (...pngs) => Buffer.concat(pngs.flatMap((p) => { const n = Buffer.alloc(4); n.writeUInt32BE(p.length); return [n, p]; }));

test('Seitenbilder für homr: Länge, PNG und Seitenzahlen müssen zusammenpassen', () => {
  const two = framed(PNG, PNG);
  assert.deepEqual(splitPages(two, [1, 3], new Set([3])).map((p) => [p.num, p.empty, p.png.length]), [[1, false, 9], [3, true, 9]]);
  for (const [body, nums] of [[two, [1]], [two, [1, 2, 3]], [two, [1, 1]], [two, [0, 1]], [two.subarray(0, -1), [1, 2]], [framed(Buffer.from('kein PNG!')), [1]], [Buffer.alloc(0), []]]) {
    assert.throws(() => splitPages(body, nums), (e) => e.status === 400);
  }
});

test('HTTP: homr liest Seite für Seite, leere Seiten sind erlaubt, sonst nennt der Fehler die Seite', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-homr-'));
  // Verhält sich wie homr: Noten neben das Bild, auf Seite 2 findet es keine
  await writeFile(join(dir, 'falsch.mjs'), `import { writeFileSync } from 'node:fs';
const img = process.argv.at(-1);
if (/seite-2/.test(img)) { console.error('No staffs found on any page'); process.exit(2); }
writeFileSync(img.replace(/png$/, 'musicxml'), '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>');`);
  const exe = join(dir, process.platform === 'win32' ? 'homr.cmd' : 'homr');
  await writeFile(exe, process.platform === 'win32' ? `@"${process.execPath}" "%~dp0falsch.mjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'falsch.mjs')}" "$@"\n`);
  await chmod(exe, 0o755);
  const old = process.env.HOMR;
  process.env.HOMR = exe;
  t.after(() => { if (old === undefined) delete process.env.HOMR; else process.env.HOMR = old; });
  const free = await new Promise((r) => { const s = createNetServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const srv = createServer(resolve(fileURLToPath(new URL('..', import.meta.url))), free, { cfgDir: await mkdtemp(join(tmpdir(), 'leggio-cfg-')) });
  await new Promise((r) => srv.listen(free, '127.0.0.1', r));
  t.after(() => srv.close());
  const call = async (path, opt = {}) => { const r = await fetch(`http://localhost:${free}${path}`, { headers: { 'X-Leggio': '1' }, ...opt }); return { status: r.status, ...(await r.json()) }; };
  const read = async (query, body) => {
    const { job } = await call(`/api/homr?${query}`, { method: 'POST', body });
    for (;;) { const st = await call(`/api/omr/${job}`); if (st.state !== 'running') return st; await new Promise((r) => setTimeout(r, 50)); }
  };
  assert.equal((await call('/api/status')).homr.found, true);
  assert.equal((await call('/api/homr?seiten=1', { method: 'POST', body: Buffer.from('Unsinn') })).status, 400);
  const ok = await read('seiten=1,2,3&ohne=2', framed(PNG, PNG, PNG));
  assert.equal(ok.state, 'done', ok.error);
  assert.equal((ok.results[0].musicxml.match(/<measure /g) || []).length, 2);
  const bad = await read('seiten=1,2&ohne=', framed(PNG, PNG));
  assert.equal(bad.state, 'error');
  assert.match(bad.error, /^Seite 2: .*keine Notenzeilen/);
});
