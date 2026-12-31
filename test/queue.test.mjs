// Tests für das Einlesen nebenbei: die Liste im Browser und die Warteschlange im Server (mit einem falschen Audiveris).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../tools/serve.mjs';
import { saveConfig } from '../tools/config.mjs';
import { dropQueued, enqueue, isOpen, loadQueue, nextTask } from '../src/omr/queue.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const put = (store, states) => store.setItem('leggio.nebenbei', JSON.stringify(Object.entries(states).map(([key, state]) => ({ key, name: `${key}.pdf`, state }))));
const states = (store) => Object.fromEntries(loadQueue(store).map((i) => [i.key, i.state]));

test('Liste: Wartendes bleibt, Gescheitertes kommt neu dran, Doppeltes zählt einmal', () => {
  const store = memory();
  assert.equal(enqueue([{ key: 'a', name: 'a.pdf', path: 'a.pdf' }, { key: 'a', name: 'kopie.pdf' }, { key: 'b', name: 'b.pdf', stored: 'b' }], store), 2);
  put(store, { a: 'read', b: 'error', c: 'done' });
  assert.equal(enqueue([{ key: 'a', name: 'a.pdf' }, { key: 'b', name: 'b.pdf' }], store), 1);
  assert.deepEqual(states(store), { a: 'read', c: 'done', b: 'new' });
  dropQueued(['a', 'b'], store);
  enqueue([{ key: 'd', name: 'd.pdf' }], store);
  assert.deepEqual(states(store), { d: 'new' }, 'neue Runde: Fertiges zählt nicht mehr mit');
  store.setItem('leggio.nebenbei', '{kaputt');
  assert.deepEqual(loadQueue(store), []);
});

test('Liste: Fertig Gelesenes wird vor neuen Aufträgen abgeglichen', () => {
  const store = memory();
  put(store, { a: 'read', b: 'new', c: 'ready', d: 'look' });
  assert.equal(nextTask(loadQueue(store)).key, 'c');
  assert.equal(nextTask(loadQueue(store), false).key, 'b', 'solange jemand spielt, nur kurze Arbeiten');
  dropQueued(['c'], store);
  assert.equal(nextTask(loadQueue(store)).key, 'b');
  dropQueued(['b'], store);
  assert.equal(nextTask(loadQueue(store)), null);
  assert.deepEqual(loadQueue(store).filter(isOpen).map((i) => i.key), ['a']);
});

test('HTTP: Aufträge warten, bis Platz ist; eine Erkennung von Hand kommt trotzdem gleich dran', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-neben-'));
  // Ein Audiveris, das so lange liest, bis im Ordner die Datei „weiter“ liegt
  await writeFile(join(dir, 'falsch.mjs'), `import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const out = process.argv[process.argv.indexOf('-output') + 1];
writeFileSync(join(${JSON.stringify(dir)}, 'start-' + process.pid), '');
const t = setInterval(() => { if (!existsSync(join(${JSON.stringify(dir)}, 'weiter'))) return; clearInterval(t); writeFileSync(join(out, 'input.musicxml'), '<score-partwise/>'); }, 20);`);
  const win = process.platform === 'win32', exe = join(dir, win ? 'audiveris.cmd' : 'audiveris');
  await writeFile(exe, win ? `@"${process.execPath}" "%~dp0falsch.mjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'falsch.mjs')}" "$@"\n`);
  await chmod(exe, 0o755);
  const cfgDir = await mkdtemp(join(tmpdir(), 'leggio-cfg-'));
  await saveConfig(cfgDir, { audiverisPath: exe });
  const free = await new Promise((r) => { const s = createNetServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const srv = createServer(resolve(fileURLToPath(new URL('..', import.meta.url))), free, { cfgDir });
  await new Promise((r) => srv.listen(free, '127.0.0.1', r));
  t.after(async () => { await writeFile(join(dir, 'weiter'), ''); srv.close(); });
  const call = async (path, method = 'GET') => { const r = await fetch(`http://localhost:${free}${path}`, { method, headers: { 'X-Leggio': '1' }, body: method === 'POST' ? '%PDF-1.4' : undefined }); return { status: r.status, ...(await r.json()) }; };
  const state = async (job) => (await call(`/api/omr/${job}`)).state;
  const until = async (ok) => { for (let i = 0; i < 200 && !await ok(); i++) await new Promise((r) => setTimeout(r, 25)); assert.ok(await ok()); };

  const jobs = [];
  for (const id of ['a', 'b', 'c', 'd']) jobs.push((await call(`/api/omr?auftrag=${id}`, 'POST')).job);
  const places = totalmem() < 12e9 ? 1 : 2;
  assert.deepEqual(await Promise.all(jobs.map(state)), jobs.map((_, i) => (i < places ? 'running' : 'waiting')));
  assert.equal((await call('/api/omr?auftrag=c', 'POST')).job, jobs[2], 'dieselbe Kennung startet nichts Neues');

  const hand = await call('/api/omr', 'POST');
  assert.equal(await state(hand.job), 'running');
  assert.equal((await call('/api/omr', 'POST')).status, 409);

  await call(`/api/omr/${jobs[3]}`, 'DELETE');
  assert.equal((await call(`/api/omr/${jobs[3]}`)).status, 404, 'Wartendes verschwindet beim Abbrechen');

  await writeFile(join(dir, 'weiter'), '');
  await until(async () => (await Promise.all([...jobs.slice(0, 3), hand.job].map(state))).every((s) => s === 'done'));
  assert.equal((await readdir(dir)).filter((f) => f.startsWith('start-')).length, 4, 'abgebrochen: nie gestartet');
  await call(`/api/omr/${jobs[0]}`, 'DELETE');
  assert.equal((await call(`/api/omr/${jobs[0]}`)).status, 404, 'abgeholt: vergessen');
});
