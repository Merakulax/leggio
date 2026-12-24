/**
 * Leggio – Tests für die Verdrahtung der Oberfläche: Der Code greift nur auf Elemente zu, die es gibt, und jede Zeile
 * in „Wo ist was?“ führt irgendwohin. Fehlt ein Element, bricht app.js beim Laden ab und die Seite bleibt leer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ORTE } from '../src/ui/wo.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const html = read('index.html');
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);

test('Jedes angesprochene Element steht genau einmal in index.html', () => {
  assert.equal(new Set(ids).size, ids.length, `doppelt: ${ids.filter((id, i) => ids.indexOf(id) !== i)}`);
  for (const file of ['src/app.js', 'src/ui/pult.js', 'src/remote/host.js']) {
    const used = [...read(file).matchAll(/\$\(\s*'#([\w-]+)/g)].map((m) => m[1]);
    assert.ok(used.length > 5, file);
    assert.deepEqual([...new Set(used)].filter((id) => !ids.includes(id)), [], file);
  }
});

test('„Wo ist was?“: jede Zeile ist vollständig, Themen und Werkzeuge gibt es', () => {
  const app = read('src/app.js');
  for (const [group, rows] of ORTE) {
    for (const row of rows) {
      assert.equal(row.length, 6, `${group}: ${row[0]}`);
      const [name, place, , action, is] = row;
      assert.ok(name && place, name);
      for (const x of is.split(' ')) assert.ok(['', 'piece', 'pdf', 'score', 'host', 'server'].includes(x), `${name}: ${x}`);
      const [what, a, b] = action.split(':');
      if (what === 'topic') assert.match(html, new RegExp(`data-part="${a}"[\\s\\S]*data-topic="${b}"`), name);
      else if (what === 'tool') assert.match(app, new RegExp(`(WRITING|HELPERS) = new Set\\([^)]*'${a}'`), name);
      else if (what) assert.match(app, new RegExp(`\\b${what}: |what === '${what}'`), `${name}: ${what}`);
    }
  }
});

test('Alle Symbole und Schriften liegen bei', () => {
  const symbols = [...html.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]);
  const code = html + read('src/app.js') + read('src/library.js');
  assert.deepEqual([...new Set([...code.matchAll(/href="#(i-[\w-]+)"/g)].map((m) => m[1]))].filter((id) => !symbols.includes(id)), []);
  for (const [, path] of read('styles.css').matchAll(/url\("(vendor\/[^"]+)"\)/g)) assert.ok(readFileSync(new URL(`../${path}`, import.meta.url)).length > 1000, path);
});
