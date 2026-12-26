/**
 * Leggio – Tests für die Sprachen: Jeder Text der Oberfläche hat eine englische Fassung, und Platzhalter, Zahlen
 * und fertige Meldungen kommen in beiden Sprachen richtig an.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, unwrapped } from '../tools/texte.mjs';
import { inLanguage, VALIDATE_SCHEMA, CORRECT_SCHEMA, CORRECT_SYSTEM, TRANSCRIBE_SCHEMA, validatePrompt, correctPrompt, transcribePrompt } from '../tools/prompts.mjs';
import { PRESCAN_SCHEMA, PRESCAN_SYSTEM } from '../tools/prescan.mjs';

test('Jeder Text ist übersetzt, keine Übersetzung ist übrig („node tools/texte.mjs“ zeigt die Stellen)', () => {
  const { missing, unused, uneven } = check();
  assert.deepEqual(missing, [], 'fehlt in src/i18n.en.js');
  assert.deepEqual(unused, [], 'steht nur noch in src/i18n.en.js');
  assert.deepEqual(uneven, [], 'andere Platzhalter als im Deutschen');
});

test('Kein deutscher Text geht an tr vorbei', () => assert.deepEqual(unwrapped(), []));

test('Auch Texte im Stylesheet haben eine englische Fassung', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const rules = [...css.matchAll(/^([^{}\n]+)\{[^{}]*content: "[^"]*[a-zäöüß]{2}[^"]*"/gim)].map((m) => m[1].trim());
  const german = rules.filter((r) => !r.startsWith('html[lang="en"] '));
  assert.ok(german.length);
  for (const r of german) assert.ok(rules.includes(`html[lang="en"] ${r}`), r);
});

test('Kein Text steht doppelt im Wörterbuch', () => {
  const keys = [...readFileSync(new URL('../src/i18n.en.js', import.meta.url), 'utf8').matchAll(/^ {2}('(?:\\.|[^'\\])*'):/gm)].map((m) => m[1]);
  assert.ok(keys.length > 1000);
  assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), []);
});

test('Ohne Seite (Server, Worker) ist alles deutsch', async () => {
  const { lang, tr, said, num } = await import('../src/i18n.js');
  const n = 3;
  assert.equal(lang(), 'de');
  assert.equal(tr`Takt ${n} gibt es nicht.`, 'Takt 3 gibt es nicht.');
  assert.equal(said('Keine PDF-Datei'), 'Keine PDF-Datei');
  assert.equal(num(92.5), '92,5');
});

test('Umschalten: Texte, Zahlen und fertige Meldungen wechseln mit', async () => {
  globalThis.document = { documentElement: {} }; // so viel Seite, wie i18n.js zum Starten braucht
  try {
    const { lang, setLang, onLang, tr, said, num } = await import('../src/i18n.js?mit-seite');
    let calls = 0;
    onLang(() => { calls++; });
    setLang('en'); calls = 0;
    const n = 3;
    assert.equal(tr`Takt ${n} gibt es nicht.`, 'There is no bar 3.');
    assert.equal(tr('Fertig'), 'Done');
    assert.equal(tr('kommt nicht vor'), 'kommt nicht vor');
    assert.equal(num(92.5), '92.5');
    // Meldungen vom Server und aus den Lesern: Platzhalter werden wiedergefunden und selbst übersetzt
    assert.equal(said(new Error('Keine PDF-Datei')), 'Not a PDF file');
    assert.equal(said('PDF konnte nicht geladen werden: Keine PDF-Datei'), 'The PDF could not be loaded: Not a PDF file');
    assert.equal(said('Zeile 1, Stimme 2, Note 3: Akkordton nach einer Pause.'), 'Staff 1, voice 2, note 3: chord tone after a rest.');
    assert.equal(said('ENOENT: no such file'), 'ENOENT: no such file');
    setLang('fr');
    assert.equal(lang(), 'en');
    setLang('de');
    assert.equal(calls, 1);
    assert.equal(tr`Takt ${n} gibt es nicht.`, 'Takt 3 gibt es nicht.');
  } finally { delete globalThis.document; }
});

test('Claude antwortet in der Sprache der Oberfläche', () => {
  const args = { style: 'engraved', pageInfo: 'page 1, system 1', recognized: 'Zeile 1: C4/4', measureNumbers: ['1'], extra: '' };
  const all = [VALIDATE_SCHEMA, CORRECT_SCHEMA, CORRECT_SYSTEM, TRANSCRIBE_SCHEMA, PRESCAN_SCHEMA, PRESCAN_SYSTEM, validatePrompt(args), correctPrompt({ ...args, number: '1', findings: [], reading: 'Zeile 1: C4/4', timeSig: [4, 4] }), transcribePrompt(args)];
  for (const x of all) {
    assert.equal(inLanguage('de', x), x);
    assert.doesNotMatch(JSON.stringify(inLanguage('en', x)), /\b(in )?German\b(?! H)/, JSON.stringify(x).slice(0, 80));
  }
});

test('Was in der PDF steht, bekommt Claude als feste Vorgabe; bei Scans steht davon nichts im Auftrag', () => {
  const args = { style: 'engraved', number: '1', current: 'Zeile 1, Stimme 1: C4/4', timeSig: [4, 4] }, printed = 'Staff 1: 20% C#5 eighth stem up';
  assert.ok(correctPrompt({ ...args, printed }).includes(printed));
  assert.doesNotMatch(correctPrompt(args), /printed notehead|PDF file|undefined/);
});
