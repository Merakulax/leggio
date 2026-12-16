// Tests für den Noten-Ordner (tools/library.mjs): Auflisten, Lesen, Schreiben nur innerhalb des Ordners.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listLibrary, readLibraryFile, writeScoreBeside, resolveInLibrary } from '../tools/library.mjs';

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
