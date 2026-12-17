// Tests für die Korpus-Quelle craigsapp-klavier (tools/korpus/quellen/craigsapp-klavier.mjs) – ohne Netz, ohne Python.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  quelle, holen, holenMit, parseIndex, kernMeta, kernAnschlaege, xmlAnschlaege, anschlaegeVergleich, pdfSeiten, rawUrl, sappRef,
} from '../tools/korpus/quellen/craigsapp-klavier.mjs';

// Zwei Takte Klavier, im zweiten Takt teilt sich die rechte Hand in zwei Stimmen (*^ … *v *v)
const KERN = `!!!COM: Joplin, Scott
!!!OTL: Bethena
!!!OMD: Valse Tempo
!!!YEM: Licence: (CC BY-NC-SA 4.0) https://creativecommons.org/licenses/by-nc-sa/4.0
**kern\t**kern\t**dynam
*staff2\t*staff1\t*
=1-\t=1-\t=1-
4C\t4e 4g\tp
4r\t4f\t.
=2\t=2\t=2
*\t*^\t*
4C\t4cc\t4a\t.
4G\t4dd]\t4b\t.
*\t*v\t*v\t*
=3\t=3\t=3
4C_\t4e\t.
*-\t*-\t*-
`;
// passende MusicXML: Takt 1: C, e, g, f (4) – Takt 2: C, cc, a, G, b (dd] ist Haltebogen-Ende) (5) – Takt 3: e (1)
const note = (step, oct, tie) => `<note><pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>1</duration>${tie ? `<tie type="${tie}"/>` : ''}</note>`;
const XML = (m2extra = '') => `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"/></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions></attributes>${note('C', 3)}${note('E', 4)}${note('G', 4)}${note('F', 4)}</measure>
<measure number="2">${note('C', 3)}${note('C', 5)}${note('A', 4)}${note('G', 3)}${note('B', 4)}${note('D', 5, 'stop')}${m2extra}</measure>
<measure number="3">${note('C', 3, 'stop')}${note('E', 4)}</measure>
</part></score-partwise>`;

const INDEX = `!!!github:\thttps://github.com/craigsapp/joplin
**file\t**sort\t**available\t**pdf\t**description
kern/bethena.krn\tbethena\tY\tbethena\t<link><i>Bethena</i></link> (1905), Concert Waltz
kern/lang.krn\tlang\tY\tlang\tLang
kern/fehlt.krn\tfehlt\t.\tfehlt\tnicht verfügbar
kern/../x.krn\tx\tY\tx\tböse
`;
const pdf = (n) => `%PDF-1.4\n1 0 obj << /Type /Pages /Count ${n} >> endobj\n${Array.from({ length: n }, (_, i) => `${i + 2} 0 obj << /Type /Page >> endobj`).join('\n')}\n`;

function fakeFetch(files) {
  const calls = [];
  return {
    calls,
    fn: async (url) => {
      calls.push(url);
      const key = url.replace('https://raw.githubusercontent.com/craigsapp/', '');
      return key in files ? new Response(files[key], { status: 200 }) : new Response('404', { status: 404 });
    },
  };
}

test('Quellen-Beschreibung: nicht kommerziell, darum nicht Standard', () => {
  assert.match(quelle.id, /^[a-z0-9-]+$/);
  assert.equal(quelle.lizenz, 'CC-BY-NC-SA-4.0');
  assert.equal(quelle.standard, false);
  assert.equal(quelle.stil, 'scan');
});

test('index.hmd: nur verfügbare Stücke mit sicherem Namen', () => {
  assert.deepEqual(parseIndex(INDEX).map((e) => [e.name, e.pdf]), [['bethena', 'bethena'], ['lang', 'lang']]);
  assert.equal(parseIndex(INDEX)[0].beschreibung, 'Bethena (1905), Concert Waltz');
  assert.throws(() => rawUrl('joplin', 'master', 'kern/../x'), /ungültig/);
  assert.throws(() => rawUrl('../x', 'master', 'a'), /ungültig/);
  assert.throws(() => sappRef({ CRAIGSAPP_REF: 'a/../b' }), /ungültig/);
});

test('**kern: Anschläge je Takt mit Spine-Teilung, Pausen und Haltebögen', () => {
  assert.deepEqual(kernAnschlaege(KERN), [4, 5, 1]);
  assert.equal(kernMeta(KERN).OTL, 'Bethena');
  assert.deepEqual(xmlAnschlaege(XML()), [4, 5, 1]);
  assert.equal(anschlaegeVergleich([4, 5, 1], [4, 5, 1]).ok, true);
  assert.equal(anschlaegeVergleich([40, 50, 10], [40, 30, 10]).ok, false);
  assert.equal(pdfSeiten(new TextEncoder().encode(pdf(3))), 3);
});

test('holen(): Scan + geprüfte Umwandlung, Seitenlimit, Cache', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'leggio-sapp-'));
  try {
    const files = {
      'joplin/master/index.hmd': INDEX,
      'joplin/master/kern/bethena.krn': KERN,
      'joplin/master/reference-edition/bethena.pdf': pdf(2),
      'joplin/master/kern/lang.krn': KERN,
      'joplin/master/reference-edition/lang.pdf': pdf(7),
      'mozart-piano-sonatas/master/index.hmd': 'kern/sonata01-1.krn\t01-1\tY\tsonata01-1\t1. Allegro\n',
      'mozart-piano-sonatas/master/kern/sonata01-1.krn': KERN.replace('Bethena', 'Sonate'),
      'mozart-piano-sonatas/master/reference-edition/sonata01-1.pdf': pdf(4),
    };
    const f = fakeFetch(files);
    const calls = [];
    const konverter = {
      version: 'music21 9.9',
      async umwandeln(krn, xml) {
        calls.push(krn);
        // Mozart „verliert“ Noten → muss verworfen werden
        await writeFile(xml, /sonata/.test(krn) ? XML().replace(/<note>.*?<\/note>/, '').replace(/<note>.*?<\/note>/, '').replace(/<note>.*?<\/note>/, '') : XML());
      },
    };
    const logs = [];
    const got = [];
    for await (const s of holenMit({ cache, fetch: f.fn, log: (m) => logs.push(m), max: 5 }, { konverter, env: {} })) got.push(s);
    assert.deepEqual(got.map((s) => s.basis), ['joplin-bethena']);
    const [b] = got;
    assert.equal(b.variante, 'original-scan');
    assert.equal(b.titel, 'Bethena – Valse Tempo');
    assert.equal(b.komponist, 'Scott Joplin');
    assert.equal(b.url, 'https://raw.githubusercontent.com/craigsapp/joplin/master/kern/bethena.krn');
    assert.equal(pdfSeiten(b.pdf), 2);
    assert.match(b.musicxml, /score-partwise/);
    assert.ok(!f.calls.some((u) => u.endsWith('lang.krn')), 'zu langes Stück: kern nicht geladen');
    assert.ok(logs.some((l) => /mozart-sonata01-1: Umwandlung unvollständig/.test(l)), logs.join('\n'));
    assert.ok(logs.some((l) => /1 geliefert; übersprungen: 1 zu lang, 1 Fehler/.test(l)), logs.join('\n'));

    // zweiter Lauf: nichts laden, nichts umwandeln
    const f2 = fakeFetch({});
    calls.length = 0;
    const again = [];
    for await (const s of holenMit({ cache, fetch: f2.fn, max: 5 }, { konverter, env: {} })) again.push(s.basis);
    assert.deepEqual(again, ['joplin-bethena']);
    assert.equal(f2.calls.length, 0);
    assert.equal(calls.length, 0);
  } finally { await rm(cache, { recursive: true, force: true }); }
});

test('holen() ohne music21 liefert nichts und sagt warum', async () => {
  const saved = process.env.MUSIC21_PYTHON;
  const cache = await mkdtemp(join(tmpdir(), 'leggio-sapp-'));
  try {
    process.env.MUSIC21_PYTHON = join(cache, 'python-fehlt');
    const logs = [];
    const got = [];
    for await (const s of holen({ cache, fetch: () => { throw new Error('kein Netz'); }, log: (m) => logs.push(m) })) got.push(s);
    assert.equal(got.length, 0);
    assert.match(logs.join('\n'), /MUSIC21_PYTHON zeigt auf keine Datei/);
  } finally {
    if (saved === undefined) delete process.env.MUSIC21_PYTHON; else process.env.MUSIC21_PYTHON = saved;
    await rm(cache, { recursive: true, force: true });
  }
});
