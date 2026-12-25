// Tests für den Noten-Ordner (tools/library.mjs): Auflisten, Lesen, Schreiben nur innerhalb des Ordners.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listLibrary, readLibraryFile, writeNewFile, writeScoreBeside, resolveInLibrary, validLibraryDir } from '../tools/library.mjs';
import { readdir, realpath } from 'node:fs/promises';
import { parse, relative } from 'node:path';

test('Noten-Ordner: Liste, MusicXML neben PDF, kein Ausbruch', async () => {
  const base = await mkdtemp(join(tmpdir(), 'leggio-lib-'));
  const dir = join(base, 'Noten');
  await mkdir(join(dir, 'Chopin'), { recursive: true });
  await mkdir(join(dir, '.versteckt'), { recursive: true });
  await writeFile(join(dir, 'Chopin', 'Nocturne.pdf'), '%PDF-1.4');
  await writeFile(join(dir, 'Bach.pdf'), '%PDF-1.4');
  await writeFile(join(dir, 'Bach.musicxml'), '<score-partwise/>');
  await writeFile(join(dir, 'Lied.mid'), 'MThd');
  await writeFile(join(dir, 'notiz.txt'), 'x');
  await writeFile(join(dir, '.versteckt', 'x.pdf'), '%PDF');
  await writeFile(join(base, 'geheim.pdf'), '%PDF');
  await symlink(join(base, 'geheim.pdf'), join(dir, 'link.pdf')).catch(() => {});

  const lib = await listLibrary(dir);
  const paths = lib.files.map((f) => f.path).sort();
  assert.deepEqual(paths.filter((p) => p !== 'link.pdf'), ['Bach.musicxml', 'Bach.pdf', 'Chopin/Nocturne.pdf', 'Lied.mid']);
  assert.equal(lib.files.find((f) => f.path === 'Bach.pdf').score, 'Bach.musicxml');
  assert.equal(lib.files.find((f) => f.path === 'Chopin/Nocturne.pdf').score, null);

  assert.equal((await readLibraryFile(dir, 'Chopin/Nocturne.pdf')).toString(), '%PDF-1.4');
  for (const bad of ['../geheim.pdf', '..\\geheim.pdf', 'notiz.txt', '.versteckt/x.pdf', 'C:/x.pdf', '', 'link.pdf']) {
    assert.equal(await readLibraryFile(dir, bad), null, bad);
  }
  assert.equal(await resolveInLibrary(dir, 'Chopin/../../geheim.pdf'), null);

  assert.equal(await writeScoreBeside(dir, 'Chopin/Nocturne.pdf', '<score-partwise/>'), 'Chopin/Nocturne.musicxml');
  assert.equal(await readFile(join(dir, 'Chopin', 'Nocturne.musicxml'), 'utf8'), '<score-partwise/>');
  assert.equal(await writeScoreBeside(dir, '../geheim.pdf', 'x'), null);
  assert.equal(await writeScoreBeside(dir, 'Lied.mid', 'x'), null);
});

test('Noten-Ordner: .musicxml vor .mxl/.xml, Links werden nie beschrieben, Pfadprüfung', async () => {
  const base = await mkdtemp(join(tmpdir(), 'leggio-lib2-'));
  const dir = join(base, 'Noten');
  await mkdir(dir, { recursive: true });
  for (const f of ['Bach.pdf', 'Bach.mxl', 'Bach.xml', 'Bach.musicxml', 'Link.pdf']) await writeFile(join(dir, f), 'x');
  const lib = await listLibrary(dir);
  assert.equal(lib.files.find((f) => f.path === 'Bach.pdf').score, 'Bach.musicxml');

  // Link als Ziel oder als alter Temp-Name: Datei außerhalb bleibt unverändert
  await writeFile(join(base, 'draussen.txt'), 'ORIGINAL');
  await symlink(join(base, 'draussen.txt'), join(dir, 'Link.musicxml'));
  await symlink(join(base, 'draussen.txt'), join(dir, 'Bach.musicxml.tmp'));
  assert.equal(await writeScoreBeside(dir, 'Link.pdf', 'NEU'), null);
  assert.equal(await writeScoreBeside(dir, 'Bach.pdf', 'NEU'), 'Bach.musicxml');
  assert.equal(await readFile(join(base, 'draussen.txt'), 'utf8'), 'ORIGINAL');
  assert.ok(!(await readdir(dir)).some((f) => /^\..*\.tmp$/.test(f)), 'keine Temp-Reste');

  // Laufwerkswurzel als Ordner: Dateien darin werden gefunden
  const realBase = await realpath(base);
  const root = parse(realBase).root;
  assert.equal(await resolveInLibrary(root, relative(root, join(realBase, 'draussen.txt'))), join(realBase, 'draussen.txt'));

  assert.ok(validLibraryDir('C:\\Users\\x\\Noten', 'win32'));
  assert.ok(validLibraryDir('\\\\nas\\noten', 'win32'));
  assert.ok(!validLibraryDir('/root,C:\\', 'win32'));
  assert.ok(!validLibraryDir('/select,x', 'win32'));
  assert.ok(!validLibraryDir('Noten', 'win32'));
  assert.ok(validLibraryDir('/home/x/Noten', 'linux'));
  assert.ok(!validLibraryDir('Noten', 'linux'));
});

test('Noten-Ordner: neue Datei in einen Unterordner, überschreibt nie, bleibt im Ordner', async () => {
  const base = await mkdtemp(join(tmpdir(), 'leggio-lib3-'));
  const dir = join(base, 'Noten'); // gibt es noch nicht
  const put = (folder, name) => writeNewFile(dir, folder, name, Buffer.from(`%PDF ${name}`));
  assert.equal(await put('Album', 'Im Regen.pdf'), 'Album/Im Regen.pdf');
  assert.equal(await put('Album', 'im regen.PDF'), 'Album/im regen (2).pdf');
  assert.equal(await readFile(join(dir, 'Album', 'Im Regen.pdf'), 'utf8'), '%PDF Im Regen.pdf');
  assert.equal(await put('', 'Prélude Nr. 4: "Largo"/?.pdf'), 'Prélude Nr. 4 Largo.pdf');
  assert.equal(await put('', 'CON.pdf'), '_CON.pdf');
  assert.equal(await put('a/b/c/d', 'x.pdf'), 'a/b/c/x.pdf'); // tiefer schaut das Regal nicht
  // Eine fremde MusicXML darf nicht zur neuen PDF gehören; zu einer PDF legen darf man sie
  await writeFile(join(dir, 'Lied.musicxml'), '<score-partwise/>');
  assert.equal(await put('', 'Lied.pdf'), 'Lied (2).pdf');
  assert.equal(await put('Album', 'Im Regen.musicxml'), 'Album/Im Regen.musicxml');
  for (const [folder, name] of [['..', 'x.pdf'], ['a/../..', 'x.pdf'], ['', 'x.exe'], ['', 'x'], ['', '.pdf'], ['', '???.pdf'], ['', null]]) assert.equal(await put(folder, name), null, `${folder}/${name}`);
  await mkdir(join(base, 'draussen'));
  await symlink(join(base, 'draussen'), join(dir, 'Link'));
  assert.equal(await put('Link', 'x.pdf'), null);
  assert.deepEqual(await readdir(join(base, 'draussen')), []);
});
