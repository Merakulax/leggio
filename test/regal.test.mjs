/**
 * Leggio – Tests für die Stücke im Regal: eine PDF bleibt nach Umbenennen dasselbe Stück, Gelöschtes taucht nicht wieder
 * auf, und Hineingezogenes kommt einmal und vollständig in den Noten-Ordner.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { listPieces, storeFiles } from '../src/library.js';

const pdf = (path, hash, beside = []) => ({ path, name: path.split('/').pop(), kind: 'pdf', mtime: 1, size: 3, hash, beside, score: beside[0] || null });
const xml = (path) => ({ path, name: path.split('/').pop(), kind: 'musicxml', mtime: 1, size: 3 });
const names = (list) => list.filter((p) => !p.demo).map((p) => p.name);

test('Im Explorer umbenannt: ein Stück, mit Noten, Zeit und offenen Stellen', () => {
  const stored = [{ hash: 'h1', name: 'Alt.pdf', hasPdf: true, xmlSize: 9, updated: 5, review: { open: 2 } }];
  const recent = [{ name: 'Alt.pdf', libPath: 'Alt.pdf', hash: 'h1', at: 7 }];
  const [p, ...more] = listPieces([pdf('Bach/Neu.pdf', 'h1')], stored, recent).filter((x) => !x.demo);
  assert.deepEqual([p.name, p.folder, p.at, p.notes, p.open, p.hash], ['Neu', 'Bach', 7, true, 2, 'h1']);
  assert.equal(more.length, 0);
  // Solange der Hash fehlt, steht es wenigstens nicht doppelt da
  assert.deepEqual(names(listPieces([pdf('Neu.pdf', null)], stored, recent)), ['Neu']);
});

test('Andere PDF unter altem Namen erbt nichts', () => {
  const [p] = listPieces([pdf('A.pdf', 'neu')], [{ hash: 'alt', name: 'A.pdf', hasPdf: true, xmlSize: 9 }], [{ libPath: 'A.pdf', hash: 'alt', at: 7 }]);
  assert.deepEqual([p.name, p.hash, p.at, p.notes], ['A', 'neu', 0, false]);
});

test('Nur im Browser: bleibt stehen, außer es ist gelöscht oder lag im Noten-Ordner', () => {
  const s = (hash, more) => ({ hash, name: `${hash}.pdf`, hasPdf: true, xmlSize: 0, updated: 1, ...more });
  const stored = [s('frei'), s('gone'), s('server'), s('ordner', { libPath: 'x.pdf' }), s('zuletzt')];
  const recent = [{ hash: 'zuletzt', libPath: 'z.pdf', at: 1 }], bin = { trash: [{ hash: 'server' }], gone: { gone: 5 } };
  assert.deepEqual(names(listPieces([], stored, recent, bin)), ['frei']);
  assert.deepEqual(names(listPieces(null, stored, recent)).sort(), ['frei', 'gone', 'ordner', 'server', 'zuletzt']); // ohne Server gibt es nur den Browser
});

test('MusicXML neben der PDF ist kein eigenes Stück', () => {
  assert.deepEqual(names(listPieces([pdf('A.pdf', 'h', ['A.musicxml', 'A.mxl']), xml('A.musicxml'), xml('A.mxl'), xml('B.musicxml')], [], [])), ['A', 'B']);
});

test('Hineinziehen: Paare bleiben zusammen, Bekanntes wird nicht verdoppelt', async () => {
  const bytes = (t) => new TextEncoder().encode(t);
  const run = async (items, files = []) => {
    const saved = [];
    const save = async (folder, name) => { const path = [folder, name].filter(Boolean).join('/'); saved.push(path); return path; };
    const out = await storeFiles(items, files, async (b) => new TextDecoder().decode(b), { save, load: async () => new Blob(['abc']), hashes: async (f) => f });
    return { saved, out };
  };
  const P = (name, t = name) => ({ kind: 'pdf', name, bytes: bytes(t) }), X = (name, t = name, kind = 'xml') => ({ kind, name, bytes: bytes(t) });
  let r = await run([X('noten.xml'), P('Lied.pdf')]); // allein zu zweit: gehören zusammen, auch mit anderem Namen
  assert.deepEqual(r.saved, ['Lied.pdf', 'Lied.musicxml']);
  assert.deepEqual([r.out.length, r.out[0].score], [1, 'Lied.musicxml']);
  r = await run([P('A.pdf'), P('B.pdf'), X('b.mxl', 'x', 'mxl'), X('C.mid', 'm', 'midi')]);
  assert.deepEqual(r.saved, ['A.pdf', 'B.pdf', 'B.mxl', 'C.mid']);
  assert.equal(r.out.length, 3);
  r = await run([P('Kopie.pdf', 'h'), X('Kopie.xml')], [pdf('Bach/Lied.pdf', 'h')]);
  assert.deepEqual([r.saved, r.out[0].path, r.out[0].known], [['Bach/Lied.musicxml'], 'Bach/Lied.pdf', true]);
  r = await run([P('Kopie.pdf', 'h'), X('Kopie.xml')], [pdf('Lied.pdf', 'h', ['Lied.musicxml'])]);
  assert.deepEqual([r.saved, r.out[0].kept, r.out[0].score], [[], true, 'Lied.musicxml']);
  r = await run([X('neu.xml', 'abc'), X('anders.xml', 'abd')], [xml('Da.musicxml')]);
  assert.deepEqual([r.saved, r.out.map((p) => p.known)], [['anders.xml'], [true, false]]);
});
