/**
 * Leggio – Tests für src/annot/storage.js (localStorage-Schlüssel, Fallback auf PSheetHero-Schlüssel, Aufräumen).
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  constructor() { this.map = new Map(); this.quota = Infinity; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) {
    const others = [...this.map].filter(([key]) => key !== k).reduce((n, [, val]) => n + val.length, 0);
    if (others + String(v).length > this.quota) {
      const e = new Error('Quota'); e.name = 'QuotaExceededError'; throw e;
    }
    this.map.set(k, String(v));
  }
  removeItem(k) { this.map.delete(k); }
  keys() { return [...this.map.keys()].sort(); }
}

globalThis.localStorage = new MemoryStorage();
const { loadSettings, saveSettings, loadAnnotationDoc, saveAnnotationDoc, DEFAULT_SETTINGS } =
  await import('../src/annot/storage.js');

beforeEach(() => { globalThis.localStorage = new MemoryStorage(); });

const doc = (hash, items) => ({ version: 1, file: { name: 'a.pdf', hash }, pageMap: [], items });
const note = (id) => ({ id, kind: 'text', value: 'Notiz ' + id, anchor: { page: 1, x: 0.5, y: 0.5 } });

test('Einstellungen: Fallback auf psheethero.settings.v1', () => {
  localStorage.setItem('psheethero.settings.v1', JSON.stringify({ theme: 'dark' }));
  assert.equal(loadSettings().theme, 'dark');
});

test('Einstellungen: neuer Schlüssel hat Vorrang', () => {
  localStorage.setItem('psheethero.settings.v1', JSON.stringify({ theme: 'dark' }));
  localStorage.setItem('leggio.settings.v1', JSON.stringify({ theme: 'sepia' }));
  assert.equal(loadSettings().theme, 'sepia');
});

test('Einstellungen: Speichern schreibt leggio.* und entfernt den Legacy-Schlüssel', () => {
  localStorage.setItem('psheethero.settings.v1', JSON.stringify({ theme: 'dark' }));
  saveSettings({ ...loadSettings(), leadBeats: 3 });
  assert.deepEqual(localStorage.keys(), ['leggio.settings.v1']);
  assert.equal(loadSettings().theme, 'dark');
  assert.equal(loadSettings().leadBeats, 3);
});

test('Einstellungen: defektes JSON ergibt Standardwerte', () => {
  localStorage.setItem('leggio.settings.v1', '{kaputt');
  assert.deepEqual(loadSettings(), { ...DEFAULT_SETTINGS });
});

test('Annotationen: Fallback auf psheethero.annot.v1.<hash>', () => {
  localStorage.setItem('psheethero.annot.v1.abc', JSON.stringify(doc('abc', [note('n1')])));
  const d = loadAnnotationDoc('abc', 'a.pdf');
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0].id, 'n1');
});

test('Annotationen: "Alle löschen" (items: []) unter neuem Schlüssel schlägt alte Daten', () => {
  localStorage.setItem('psheethero.annot.v1.abc', JSON.stringify(doc('abc', [note('n1')])));
  localStorage.setItem('leggio.annot.v1.abc', JSON.stringify(doc('abc', [])));
  assert.equal(loadAnnotationDoc('abc').items.length, 0);
});

test('Annotationen: Speichern entfernt den Legacy-Schlüssel, gelöschte Notizen kehren nicht zurück', () => {
  localStorage.setItem('psheethero.annot.v1.abc', JSON.stringify(doc('abc', [note('n1')])));
  saveAnnotationDoc(doc('abc', []));
  assert.deepEqual(localStorage.keys(), ['leggio.annot.v1.abc']);
  assert.equal(loadAnnotationDoc('abc').items.length, 0);
});

test('Annotationen: bei vollem Speicher wird erst der Legacy-Schlüssel freigegeben', () => {
  const old = JSON.stringify(doc('abc', [note('n1'), note('n2')]));
  localStorage.setItem('psheethero.annot.v1.abc', old);
  localStorage.quota = old.length + 10; // neuer Eintrag passt nur, wenn der alte weg ist
  saveAnnotationDoc(doc('abc', [note('n1')]));
  assert.deepEqual(localStorage.keys(), ['leggio.annot.v1.abc']);
  assert.equal(loadAnnotationDoc('abc').items.length, 1);
});

test('Annotationen: andere Dateien bleiben beim Aufräumen unberührt', () => {
  localStorage.setItem('psheethero.annot.v1.xyz', JSON.stringify(doc('xyz', [note('n9')])));
  saveAnnotationDoc(doc('abc', [note('n1')]));
  assert.equal(loadAnnotationDoc('xyz').items.length, 1);
});

test('Annotationen: defektes JSON ergibt leeres Dokument', () => {
  localStorage.setItem('leggio.annot.v1.abc', '{kaputt');
  assert.equal(loadAnnotationDoc('abc').items.length, 0);
});
