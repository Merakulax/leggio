// Eintragungen im Noten-Ordner sichern (src/annot/backup.js, tools/library.mjs), mit echtem Ordner und nachgestelltem Browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dropAnnotations, listAnnotations, listLibrary, readAnnotations, writeAnnotations } from '../tools/library.mjs';

const H = 'a'.repeat(64), H2 = 'b'.repeat(64);
let mem = new Map();
globalThis.localStorage = {
  getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); },
  key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; },
};
const S = await import('../src/annot/storage.js');
const { createBackup } = await import('../src/annot/backup.js');

const folder = () => mkdtemp(join(tmpdir(), 'leggio-sich-'));
const item = (id, value = '1') => ({ id, kind: 'finger', value, anchor: { page: 1, x: 0.1, y: 0.2 } });
const docOf = (items, more = {}, hash = H) => ({ ...S.emptyAnnotationDoc({ name: 'Menuett.pdf', hash }), items, ...more });
const ids = (hash = H) => S.loadAnnotationDoc(hash).items.map((i) => i.id).sort();

/** Ein Browser mit eigenem Speicher am Ordner `dir`. */
function browser(dir, more = {}) {
  const own = new Map(), failed = [], changed = [], state = { open: null };
  const io = {
    sums: () => listAnnotations(dir), get: (h) => readAnnotations(dir, h), del: (h) => dropAnnotations(dir, h),
    put: async (h, text, was) => { const sum = await writeAnnotations(dir, h, text, was || ''); if (!sum) throw Object.assign(new Error('anders'), { status: 409 }); return { sum }; },
    ...more,
  };
  const b = createBackup({
    load: S.storedAnnotationDoc, save: S.saveAnnotationDoc, hashes: S.annotatedHashes, normalize: S.normalizeDoc,
    current: () => state.open, changed: (c) => changed.push(c), failed: (e) => failed.push(e.message),
  }, io);
  return { b, failed, changed, state, on() { mem = own; }, wipe() { own.clear(); } };
}

test('Sicherung: alte Eintragungen nachholen, nach gelöschten Browserdaten wiederherstellen', async () => {
  const dir = await folder(), a = browser(dir);
  a.on();
  S.saveAnnotationDoc(docOf([item('x'), item('y', '3')], { tempo: { bpm: 90, beatUnit: 'quarter', dots: 0 } }));
  S.saveAnnotationDoc(docOf([item('z')], {}, H2));
  await a.b.syncAll();
  assert.deepEqual((await readdir(join(dir, '.leggio', 'eintragungen'))).sort(), [`${H}.json`, `${H2}.json`]);
  assert.deepEqual((await listLibrary(dir)).files, [], 'steht nicht im Regal');
  assert.equal(await a.b.sync(H), 'same');

  a.wipe();
  assert.equal(await a.b.sync(H), 'restored');
  assert.deepEqual(ids(), ['x', 'y']);
  assert.equal(S.loadAnnotationDoc(H).tempo.bpm, 90);
  assert.equal(await a.b.sync(H), 'same');
  assert.deepEqual(a.failed, []);
});

test('Sicherung: zwei Browser, auch gelöschte Einträge kommen an; bei Widerspruch geht nichts verloren', async () => {
  const dir = await folder(), a = browser(dir), b = browser(dir);
  a.on(); S.saveAnnotationDoc(docOf([item('x'), item('y')])); assert.equal(await a.b.sync(H), 'saved');
  b.on(); assert.equal(await b.b.sync(H), 'restored');
  S.saveAnnotationDoc(docOf([item('y', '5')])); assert.equal(await b.b.sync(H), 'saved');
  a.on(); assert.equal(await a.b.sync(H), 'taken');
  assert.deepEqual(S.loadAnnotationDoc(H).items.map((i) => i.id + i.value), ['y5']);

  // beide ändern, ohne voneinander zu wissen
  S.saveAnnotationDoc(docOf([item('y', '5'), item('a')])); assert.equal(await a.b.sync(H), 'saved');
  b.on(); S.saveAnnotationDoc(docOf([item('y', '4'), item('b')])); assert.equal(await b.b.sync(H), 'merged');
  assert.deepEqual(ids(), ['a', 'b', 'y']);
  assert.equal(S.loadAnnotationDoc(H).items.find((i) => i.id === 'y').value, '4');
  a.on(); assert.equal(await a.b.sync(H), 'taken');
  assert.deepEqual(ids(), ['a', 'b', 'y']);
});

test('Sicherung: geschätzte Seitenzuordnung verdrängt keine von Hand gesetzte', async () => {
  const dir = await folder(), a = browser(dir), b = browser(dir);
  a.on(); S.saveAnnotationDoc(docOf([item('x')], { pageMap: [{ page: 1, firstMeasureIndex: 7 }] })); await a.b.sync(H);
  b.on(); S.saveAnnotationDoc(docOf([], { pageMap: [{ page: 1, firstMeasureIndex: 0 }], pageMapAuto: true }));
  await b.b.sync(H);
  assert.equal(S.loadAnnotationDoc(H).pageMap[0].firstMeasureIndex, 7);
  assert.equal(S.loadAnnotationDoc(H).pageMapAuto, undefined);
});

test('Sicherung: offenes Stück wird an Ort und Stelle ergänzt, Schreiben während des Abgleichs bleibt', async () => {
  const dir = await folder(), a = browser(dir);
  let doc, first = true;
  const b = browser(dir, { get: async (h) => { const r = await readAnnotations(dir, h); if (first) { first = false; doc.items.push(item('neu')); } return r; } });
  a.on(); S.saveAnnotationDoc(docOf([item('x')])); await a.b.sync(H);
  b.on(); doc = docOf([item('y')]); b.state.open = doc;
  assert.equal(await b.b.sync(H), 'merged');
  assert.deepEqual(doc.items.map((i) => i.id).sort(), ['neu', 'x', 'y']);
  assert.equal(b.changed.length, 1);
  assert.deepEqual(ids(), ['neu', 'x', 'y']);
});

test('Sicherung: dazwischengekommenes Schreiben, unlesbare Datei, kein Server', async () => {
  const dir = await folder(), a = browser(dir);
  a.on(); S.saveAnnotationDoc(docOf([item('x')])); await a.b.sync(H);
  const { sum } = await readAnnotations(dir, H);
  assert.equal(await writeAnnotations(dir, H, '{"items":[]}', 'falsch'), null, 'nur auf dem erwarteten Stand');
  assert.equal((await readAnnotations(dir, H)).sum, sum);
  assert.equal(await writeAnnotations(dir, '../x', '{}'), null);
  assert.equal(await readAnnotations(dir, '../../x'), null);

  const file = join(dir, '.leggio', 'eintragungen', `${H}.json`);
  await writeFile(file, '{"items":[');
  assert.equal(await a.b.sync(H), 'failed');
  assert.equal(a.failed.length, 1);
  assert.equal(await readFile(file, 'utf8'), '{"items":[', 'nicht überschrieben');
  assert.deepEqual(ids(), ['x']);

  const off = browser(dir, { get: async () => { throw Object.assign(new Error('404'), { quiet: true }); } });
  off.on(); S.saveAnnotationDoc(docOf([item('q')]));
  assert.equal(await off.b.sync(H), 'failed');
  assert.deepEqual(off.failed, [], 'ohne Noten-Ordner keine Meldung');
});

test('Sicherung: endgültig gelöscht ist auch im Ordner weg; anderer Ordner wird neu befüllt', async () => {
  const dir = await folder(), a = browser(dir);
  a.on(); S.saveAnnotationDoc(docOf([item('x')])); await a.b.sync(H);
  S.deleteAnnotationDoc(H); await a.b.forget(H);
  assert.deepEqual(await listAnnotations(dir), {});
  assert.equal(await a.b.sync(H), 'none');

  // Im neuen Ordner liegt ein älterer Stand: nicht über den Browser legen
  S.saveAnnotationDoc(docOf([item('x'), item('y')])); await a.b.sync(H);
  await writeFile(join(dir, '.leggio', 'eintragungen', `${H}.json`), JSON.stringify(docOf([item('x')])));
  a.b.reset(); await a.b.syncAll();
  assert.deepEqual(ids(), ['x', 'y']);
  assert.deepEqual(JSON.parse((await readAnnotations(dir, H)).text).items.map((i) => i.id), ['x', 'y']);
});
