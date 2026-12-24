// Tests für den Hill-Climb (tools/hillclimb.mjs, tools/bench/{rezept,llmcache,operator,pipeline,annahme,hcdemo}.mjs)
// – ohne Audiveris, ohne homr, ohne Netz, ohne KI-Kosten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { priceOf } from '../tools/bench/detectors.mjs';
import { START_REZEPT, katalog, applyChanges, checkValue, normalize, hashOf, diffRezept, llmSchritte } from '../tools/bench/rezept.mjs';
import { cachedProvider, limiter, requestKey } from '../tools/bench/llmcache.mjs';
import { askOperator, operatorPrompt, operatorSchema } from '../tools/bench/operator.mjs';
import { bewerte, summiere } from '../tools/bench/pipeline.mjs';
import { runHillclimb, makeEnv, estimateCost, schaetzung, basisOf, priceFor, countTail, isAuthError } from '../tools/hillclimb.mjs';
import { mindestWerke, teileTraining } from '../tools/bench/annahme.mjs';
import { readingFromMeasure } from '../tools/bench/takt.mjs';
import { loadSwitches } from '../tools/bench/audiveris-run.mjs';
import { renderAvailable } from '../tools/bench/render.mjs';
import { parseXML } from '../src/score/musicxml.js';
import { serializeXML } from '../src/omr/edit.js';
import { extractNotes } from '../src/omr/notes.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const kat = katalog({ schalter: ['smallHeads', 'smallBeams'] });

test('Rezept: gültige Änderungen, Katalog-Prüfung, Hash unabhängig von der Schlüsselreihenfolge', () => {
  const r0 = normalize(START_REZEPT);
  const { rezept, fehler, geaendert } = applyChanges(r0, [
    { pfad: 'korrektur.an', wert: 'true' },
    { pfad: 'korrektur.modell', wert: '"claude-opus-5-6"' },
    { pfad: 'korrektur.maxTakteProStueck', wert: '12' },
    { pfad: 'erkennung.liste', wert: '["smallHeads","smallHeads"]' },
    { pfad: 'korrektur.promptZusatz', wert: 'Watch dotted rhythms.' },
  ], kat);
  assert.deepEqual(fehler, []);
  assert.equal(geaendert.length, 5);
  assert.equal(rezept.korrektur.modell, 'claude-opus-5-6');
  assert.deepEqual(rezept.erkennung.liste, ['smallHeads']);
  assert.equal(r0.korrektur.an, false, 'Original bleibt unverändert');
  assert.deepEqual(diffRezept(r0, rezept, kat).length, 5);
  const bad = applyChanges(r0, [
    { pfad: 'korrektur.gibtEsNicht', wert: '1' },
    { pfad: 'korrektur.modell', wert: '"gpt-irgendwas"' },
    { pfad: 'korrektur.maxTakteProStueck', wert: '0' },
    { pfad: 'erkennung.liste', wert: '["unbekannt"]' },
    { pfad: 'korrektur.an', wert: 'vielleicht' },
    { pfad: 'korrektur.effort', wert: '"high"' }, // Pipeline-Schritte nur auf low oder medium
    { pfad: 'basis', wert: 'audiveris' }, // unverändert → keine Änderung, kein Fehler
  ], kat);
  assert.equal(bad.fehler.length, 6);
  assert.equal(bad.geaendert.length, 0);
  assert.throws(() => checkValue(kat['schiedsrichter.promptZusatz'], 'x'.repeat(2000)), /zu lang/);
  assert.equal(checkValue(kat['konsens.modus'], 'regel'), 'regel', 'enum auch ohne JSON-Anführungszeichen');
  assert.equal(hashOf({ a: 1, b: { c: 2, d: 3 } }), hashOf({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(hashOf(r0), hashOf(rezept));
  assert.deepEqual(llmSchritte(rezept).map((s) => s.schritt), ['korrektur']);
  // int: Wahrheitswerte/Listen rutschen nicht als 1 durch
  assert.throws(() => checkValue(kat['korrektur.minQuellen'], 'true'), /ganze Zahl/);
  assert.throws(() => checkValue(kat['korrektur.minQuellen'], '[1]'), /ganze Zahl/);
  assert.equal(checkValue(kat['korrektur.minQuellen'], '2'), 2);
  // normalize teilt keine Arrays mit dem Eingang
  const n1 = normalize(START_REZEPT);
  n1.erkennung.liste.push('smallHeads');
  assert.deepEqual(START_REZEPT.erkennung.liste, []);
  // ältere Zustände ohne neue Felder werden aufgefüllt
  const alt = normalize({ korrektur: { an: true } });
  assert.equal(alt.korrektur.an, true);
  assert.equal(alt.autofix.nurOhneKopf, true);
});

test('KI-Zwischenspeicher: Treffer kosten nichts, gleichzeitige gleiche Anfragen nur einmal, meta trennt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-cache-'));
  try {
    let calls = 0;
    const base = { model: 'm', async ask(req) { calls++; await new Promise((r) => setTimeout(r, 20)); return { data: { echo: req.content[0].text }, usage: { input: 100, output: 10 }, costUsd: 0.5, model: 'm' }; } };
    const stats = { hits: 0, misses: 0, savedUsd: 0 };
    const p = cachedProvider(base, dir, { stats });
    const req = { system: 's', content: [{ type: 'text', text: 'hallo' }], schema: {}, effort: 'low' };
    const [a, b] = await Promise.all([p.ask(req), p.ask(req)]);
    assert.equal(calls, 1, 'gleichzeitige gleiche Anfrage nur einmal gestellt');
    assert.equal(a.costUsd + b.costUsd, 0.5);
    const c = await p.ask(req);
    assert.equal(c.cached, true);
    assert.equal(c.costUsd, 0);
    assert.deepEqual(c.data, { echo: 'hallo' });
    // von der Platte (neuer Provider, gleicher Ordner)
    const p2 = cachedProvider(base, dir, {});
    assert.equal((await p2.ask(req)).cached, true);
    assert.equal(calls, 1);
    await p.ask({ ...req, meta: { slug: 'x' } });
    await p.ask({ ...req, effort: 'high' });
    assert.equal(calls, 3);
    assert.equal(stats.hits, 2);
    assert.equal(stats.savedUsd, 1);
    // Bilder gehen als Hash in den Schlüssel
    const img = (d) => ({ type: 'image', mediaType: 'image/png', data: d });
    assert.notEqual(requestKey('m', { content: [img('AAAA')] }), requestKey('m', { content: [img('AAAB')] }));
    // Schreibfehler auf der Platte: Antwort trotzdem zurückgeben (bezahlt ist bezahlt)
    const blocker = join(dir, 'datei-statt-ordner');
    await (await import('node:fs/promises')).writeFile(blocker, 'x');
    const p3 = cachedProvider(base, blocker, {});
    const r3 = await p3.ask({ ...req, meta: 'schreibfehler' });
    assert.deepEqual(r3.data, { echo: 'hallo' });
    assert.equal((await p3.ask({ ...req, meta: 'schreibfehler' })).cached, true, 'im Speicher trotzdem gemerkt');
    // Begrenzer (0 würde sonst nie etwas starten)
    assert.equal(await limiter(0)(async () => 7), 7);
    const lim = limiter(2);
    let active = 0, peak = 0;
    await Promise.all(Array.from({ length: 6 }, () => lim(async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; })));
    assert.equal(peak, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Operator: Ersatzmodell bei 404/403/Ablehnung, nicht bei Überlast', async () => {
  const mk = (failFor) => async (spec) => ({ model: spec, async ask() { if (failFor[spec]) throw new Error(failFor[spec]); return { data: { ok: spec }, usage: {}, costUsd: 0, model: spec }; } });
  const log = [];
  let r = await askOperator(mk({ 'claude-fable-5-2': 'Claude-API-Fehler 404: model: claude-fable-5-2 not_found_error' }), 'claude-fable-5-2', 'claude-opus-5-6', {}, (s) => log.push(s));
  assert.equal(r.data.ok, 'claude-opus-5-6');
  assert.match(r.ersatz, /fable.*→.*opus/);
  r = await askOperator(mk({ 'claude-fable-5-2': 'Kein Zugriff auf claude-fable-5-2 mit diesem Claude-Schlüssel (403 permission_error): x' }), 'claude-fable-5-2', 'claude-opus-5-6', {});
  assert.equal(r.data.ok, 'claude-opus-5-6');
  r = await askOperator(mk({ 'claude-fable-5-2': 'Claude hat die Anfrage abgelehnt.' }), 'claude-fable-5-2', 'claude-opus-5-6', {});
  assert.equal(r.data.ok, 'claude-opus-5-6');
  // das Ersatzmodell bekommt seinen eigenen Effort
  const efforts = [];
  const mitEffort = async (spec) => ({ model: spec, async ask(req) { efforts.push(req.effort); if (/fable/.test(spec)) throw new Error('404 not_found_error'); return { data: {}, model: spec }; } });
  await askOperator(mitEffort, 'claude-fable-5-2', 'claude-opus-5-6', { effort: 'high' }, () => {}, { ersatzEffort: 'medium' });
  assert.deepEqual(efforts, ['high', 'medium']);
  await assert.rejects(askOperator(mk({ 'claude-fable-5-2': 'Zu viele Anfragen an Claude' }), 'claude-fable-5-2', 'claude-opus-5-6', {}), /Zu viele/);
  r = await askOperator(mk({}), 'claude-fable-5-2', 'claude-opus-5-6', {});
  assert.equal(r.data.ok, 'claude-fable-5-2');
  assert.equal(r.ersatz, undefined);
  // Prompt/Schema: nur Katalog-Pfade, keine Holdout-Angaben
  const schema = operatorSchema(Object.keys(kat));
  assert.deepEqual(schema.properties.aenderungen.items.properties.pfad.enum, Object.keys(kat));
  const text = operatorPrompt({ rezept: START_REZEPT, kat, stand: { taktGenau: 0.9, korrekt: 90, nenner: 100, notenF1: 0.95, stufen: { erkennung: { korrekt: 90, nenner: 100 } } }, beispiele: [], historie: [], fokus: 'F', kostenGrenzeProStueck: 0.5, runde: 1 });
  assert.match(text, /90 von 100 Takten richtig \(Ausgangsstand\)/);
  assert.doesNotMatch(text, /holdout/i);
});

// --- Schleife mit simulierter Erkennung (ohne Rendering: Konsens wirkt, KI-Stufen brauchen Bilder) ---

const SAMPLES = ['demo-minuet', 'demo-rondo', 'demo-wiegenlied'];
const piece = (slug, split) => ({ slug, pdf: join(ROOT, 'samples', `${slug}.musicxml`), ref: join(ROOT, 'samples', `${slug}.musicxml`), meta: { kategorie: 'Test', stil: 'engraved', split } });

/** „Audiveris“: jeder 5. Takt doppelt so lange erste Note; „homr“: Referenz (liest diese Takte richtig). */
function fakeRecognize() {
  const calls = { audiveris: 0, homr: 0 };
  const fn = async (ctx, { kind }) => {
    calls[kind]++;
    const ref = await ctx.refText();
    if (kind === 'homr') return ref;
    const root = parseXML(ref);
    for (const part of root.children.filter((c) => c.name === 'part')) {
      part.children.filter((c) => c.name === 'measure').forEach((m, mi) => {
        if (mi % 5 !== 2) return;
        const n = m.children.find((c) => c.name === 'note' && !c.children.some((x) => ['grace', 'chord', 'rest'].includes(x.name)));
        const d = n?.children.find((c) => c.name === 'duration');
        if (d) d.text = String(Number(d.text) * 2);
      });
    }
    return serializeXML(root);
  };
  fn.calls = calls;
  return fn;
}

function scriptedOperator(plan) {
  const seen = [];
  const fn = async ({ runde, k }) => {
    seen.push(`${runde}.${k}`);
    const v = plan[runde - 1]?.[k];
    return { data: { hypothese: 'Test', aenderungen: v ? [v] : [], erwartung: '', risiko: '' }, model: 'test-operator', costUsd: 0 };
  };
  fn.seen = seen;
  return fn;
}

async function loop(opts, extra = {}) {
  const dir = extra.dir || await mkdtemp(join(tmpdir(), 'leggio-hc-'));
  const train = extra.train || [piece('demo-minuet', 'train'), piece('demo-rondo', 'train')];
  const sets = { train: train.map((p) => ({ dir, piece: p })), holdout: [{ dir, piece: piece('demo-wiegenlied', 'holdout') }], trainDir: dir, holdDir: null, hinweis: 'Test' };
  const logs = [];
  const res = await runHillclimb({ kandidaten: 2, runden: 2, geduld: 2, ...opts }, {
    sets, laufDir: join(dir, 'lauf'), cacheDir: join(dir, 'cache'), canRender: false, config: {}, sw: await loadSwitches(), homr: null, audiverisExe: null,
    recognize: extra.recognize || fakeRecognize(), operatorFactory: extra.operator, log: (s) => logs.push(s),
    providerFactory: extra.providerFactory || (async (spec) => ({ provider: 'test', model: spec, async ask() { throw new Error('keine KI im Test'); } })),
  });
  return { ...res, dir, logs };
}

test('Schleife: Konsens wird angenommen, Holdout gemessen, ungültige Vorschläge und Dubletten verworfen', async () => {
  const op = scriptedOperator([
    [{ pfad: 'konsens.modus', wert: '"regel"' }, { pfad: 'korrektur.gibtEsNicht', wert: '1' }],
    [{ pfad: 'konsens.modus', wert: '"regel"' }, { pfad: 'verdacht.pixel', wert: 'false' }],
  ]);
  const { state, laufDir, dir, logs } = await loop({}, { operator: op });
  try {
    assert.ok(state.start.train.korrekt < state.start.train.nenner, 'Start hat Fehler');
    const ang = state.historie.filter((h) => h.angenommen);
    assert.equal(ang.length, 1);
    assert.match(ang[0].aenderung, /konsens\.modus="regel"/);
    // homr repariert alle Rhythmusfehler, außer im Schlusstakt (dort meldet die Taktlängen-Regel „zu lang“ nur schwach)
    assert.equal(state.aktuell.train.korrekt, state.aktuell.train.nenner - 1);
    assert.equal(ang[0].holdout, undefined, 'Holdout nicht nach jeder Annahme');
    assert.equal(state.aktuell.holdout.rezeptHash, state.aktuell.hash, 'aber am Ende gemessen');
    // zwei Trainingswerke reichen nicht für den Prüf-Teil: einfache Regel, aber unübersehbar gemeldet
    assert.equal(state.annahme.modus, 'einfach');
    assert.ok(logs.some((l) => /ACHTUNG: Annahme ohne Absicherung/.test(l)));
    assert.ok(state.hinweise.some((h) => /zu wenige für einen verdeckten Prüf-Teil/.test(h)));
    assert.equal(state.aktuell.holdout.korrekt, state.aktuell.holdout.nenner - 1);
    assert.ok(state.start.holdout.korrekt < state.start.holdout.nenner);
    assert.ok(state.historie.some((h) => /ungültig: Pfad/.test(h.grund)));
    assert.ok(state.historie.some((h) => h.grund === 'schon gemessen' || h.ergebnisText === 'Dublette' || /keine wirksame/.test(h.aenderung)), 'zweimal derselbe Vorschlag wird nicht neu gemessen');
    assert.equal(state.kosten.gesamtUsd, 0);
    for (const f of ['bericht.md', 'bericht.html', '_state.json', 'bestes-rezept.json']) assert.ok(existsSync(join(laufDir, f)), f);
    const md = await readFile(join(laufDir, 'bericht.md'), 'utf8');
    assert.match(md, /Holdout \(vom Operator nie gesehen\)/);
    assert.match(md, /konsens\.modus: "aus" → "regel"/);
    // Der Operator sieht keine Holdout-Stücke
    const prompts = (await readdir(join(laufDir, 'runde-01'))).filter((f) => f.startsWith('operator-'));
    for (const f of prompts) assert.doesNotMatch(await readFile(join(laufDir, 'runde-01', f), 'utf8'), /wiegenlied/i);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Schleife: Kostenbremse hält vor einer teuren Runde an, --ja setzt mit denselben Vorschlägen fort', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hc-'));
  try {
    const plan = [[{ pfad: 'korrektur.an', wert: 'true' }, { pfad: 'konsens.modus', wert: '"regel"' }]];
    const op1 = scriptedOperator(plan);
    const r1 = await loop({ 'frage-ab': 0.000001, runden: 1 }, { dir, operator: op1 });
    assert.equal(r1.wartet, true);
    assert.ok(r1.schaetzungUsd > 0);
    assert.match(r1.state.status, /wartet auf Freigabe/);
    assert.equal(r1.state.runde, 0, 'Runde zählt nicht');
    assert.equal(r1.state.historie.length, 0);
    assert.equal(r1.state.offeneSchaetzung.kandidaten.length, 2);
    const op2 = scriptedOperator(plan);
    const r2 = await loop({ 'frage-ab': 0.000001, runden: 1, ja: true }, { dir, operator: op2 });
    assert.equal(r2.wartet, undefined);
    assert.equal(r2.state.runde, 1);
    assert.deepEqual(op2.seen, ['1.0', '1.1']);
    assert.ok(r2.logs.some((l) => /Lauf wird fortgesetzt/.test(l)));
    assert.equal(r2.state.historie.filter((h) => h.angenommen).length, 1);
    assert.equal(r2.state.offeneSchaetzung, undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Schleife: geänderte Stückauswahl beim Fortsetzen wird abgelehnt; Plateau beendet', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hc-'));
  try {
    const op = scriptedOperator([[{ pfad: 'verdacht.pixel', wert: 'false' }], [{ pfad: 'verdacht.homr', wert: 'false' }], [{ pfad: 'basis', wert: '"homr"' }]]);
    const r = await loop({ kandidaten: 1, runden: 5, geduld: 2 }, { dir, operator: op });
    assert.match(r.state.status, /Plateau/);
    assert.equal(r.state.runde, 2);
    const sets2 = { train: [{ dir, piece: piece('demo-minuet', 'train') }], holdout: [], trainDir: dir, holdDir: null, hinweis: 'x' };
    await assert.rejects(runHillclimb({}, { sets: sets2, laufDir: join(dir, 'lauf'), cacheDir: null, canRender: false, config: {}, sw: await loadSwitches(), homr: null, audiverisExe: null, recognize: fakeRecognize(), operatorFactory: op, log: () => {}, providerFactory: async () => ({}) }), /Stückauswahl/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// --- Annahme gegen Zufallstreffer: Zeige-/Prüf-Teil ---

/** Zwölf „Werke“ (Kopien des Wiegenlieds), dazu der Schnitt, den der Hill-Climb bei zwei Kandidaten macht. */
const WERKE = Array.from({ length: 12 }, (_, i) => ({ ...piece('demo-wiegenlied', 'train'), slug: `stueck-${i}`, meta: { kategorie: 'Test', stil: 'engraved', split: 'train', werk: `werk-${i}` } }));
const SCHNITT = teileTraining(WERKE.map((p) => ({ werk: p.meta.werk, kategorie: 'Test' })), { mindestens: mindestWerke(2, 0.05) });
/** Erkennung, bei der homr nur in den genannten Stücken hilft (sonst macht es dieselben Fehler wie Audiveris). */
const hilftNurBei = (slugs) => {
  const fake = fakeRecognize();
  return async (ctx, o) => fake(ctx, { kind: o.kind === 'homr' && !slugs.has(ctx.slug) ? 'audiveris' : o.kind });
};

test('Annahme: Gewinn in allen Werken wird angenommen, der Operator sieht nur den Zeige-Teil', async () => {
  const op = scriptedOperator([[{ pfad: 'konsens.modus', wert: '"regel"' }, { pfad: 'verdacht.pixel', wert: 'false' }]]);
  const { state, laufDir, dir } = await loop({ runden: 1, 'holdout-modus': 'jede' }, { operator: op, train: WERKE });
  try {
    assert.equal(state.annahme.modus, 'pruefteil');
    assert.deepEqual(state.annahme.werke, { zeige: 6, pruef: 6 });
    const [a, b] = state.historie;
    assert.equal(a.angenommen, true);
    assert.equal(a.entscheid.besser, 6);
    assert.equal(a.entscheid.risiko, 1 / 64, 'nur ein Kandidat kam bis zum Prüf-Teil');
    assert.equal(a.bestaetigung, undefined, 'ohne KI-Schritte keine Wiederholung nötig');
    assert.equal(a.holdout.rezeptHash, a.rezeptHash, '--holdout-modus jede misst nach der Annahme');
    assert.equal(b.entscheid, undefined, 'ohne Gewinn im Zeige-Teil keine Messung auf dem Prüf-Teil');
    assert.equal(state.aktuell.train.nenner, state.aktuell.zeige.nenner + state.aktuell.pruef.nenner);
    const prompt = await readFile(join(laufDir, 'runde-01', 'operator-0.json'), 'utf8');
    for (const p of WERKE) assert.equal(new RegExp(`\\b${p.slug}\\b`).test(prompt), SCHNITT.zeige.has(p.meta.werk), `${p.slug} im Prompt`);
    assert.match(await readFile(join(laufDir, 'bericht.md'), 'utf8'), /Prüf-Teil des Trainings/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Annahme: Gewinn, der im Prüf-Teil nur an wenigen Werken hängt, wird verworfen; der Operator erfährt nur das Urteil', async () => {
  const wenige = [...SCHNITT.pruef].slice(0, 3);
  const slugs = new Set(WERKE.filter((p) => SCHNITT.zeige.has(p.meta.werk) || wenige.includes(p.meta.werk)).map((p) => p.slug));
  const op = scriptedOperator([[{ pfad: 'konsens.modus', wert: '"regel"' }]]);
  const { state, laufDir, dir } = await loop({}, { operator: op, train: WERKE, recognize: hilftNurBei(slugs) });
  try {
    const h = state.historie.find((x) => x.zeige);
    assert.ok(h.entscheid.delta >= state.minGewinn, 'in der Summe hätte die alte Regel ihn angenommen');
    assert.deepEqual([h.entscheid.besser, h.entscheid.schlechter, h.entscheid.risiko], [3, 0, 1 / 8]);
    assert.equal(h.angenommen, false);
    assert.equal(h.grund, 'Gewinn nicht belegt, kann Zufall sein');
    assert.equal(state.aktuell.hash, state.start.hash);
    assert.equal(h.ergebnisText, `+${h.delta} Takte, KI 0,0000 $ → verworfen (auf den verdeckten Prüfstücken nicht belegt)`);
    const { prompt } = JSON.parse(await readFile(join(laufDir, 'runde-02', 'operator-0.json'), 'utf8'));
    assert.ok(prompt.includes(h.ergebnisText));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Schleife: Ohne Geld, Zugang oder erreichbaren Operator zählt eine Runde nicht fürs Plateau', async () => {
  const wirft = (fehler) => async (spec) => ({ provider: 'test', model: spec, async ask() { throw fehler(); } });
  const faelle = [
    // [Name, Optionen, Provider, Status, Runden]
    ['Zugang', {}, wirft(() => Object.assign(new Error('Claude-API-Schlüssel ungültig oder fehlt'), { status: 401 })), /^KI-Zugang fehlt/, 1],
    ['Überlast', {}, wirft(() => Object.assign(new Error('Zu viele Anfragen an Claude'), { status: 429 })), /^beendet nach Runde 3/, 3],
    // Der erste Operator verbraucht das ganze Budget mit einem wirkungslosen Vorschlag, der zweite kommt nicht mehr dran
    ['Geld', { 'max-kosten': 1, 'ki-parallel': 1 }, async (spec) => ({ provider: 'test', model: spec, async ask() { return { data: { aenderungen: [] }, usage: null, costUsd: 2, model: spec }; } }), /^Kostengrenze erreicht/, 1],
  ];
  for (const [name, opts, providerFactory, status, runden] of faelle) {
    const { state, dir } = await loop({ runden: 3, geduld: 1, ...opts }, { providerFactory });
    try {
      assert.match(state.status, status, name);
      assert.equal(state.runde, runden, name);
      assert.ok(state.historie.some((h) => h.ergebnisText === 'Operator-Fehler' && h.unvollstaendig), name);
      assert.equal(countTail(state), 0, `${name}: auch beim Fortsetzen kein Plateau`);
      assert.ok(state.hinweise.some((h) => /kein Vorschlag, nicht gewertet/.test(h)), name);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test('Annahme: Lauf einer älteren Fassung wird nicht fortgesetzt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hc-'));
  try {
    await mkdir(join(dir, 'lauf'));
    await writeFile(join(dir, 'lauf', '_state.json'), JSON.stringify({ version: 1, runde: 3, aktuell: { hash: 'x' } }));
    await assert.rejects(loop({}, { dir }), /älteren Fassung.*--lauf/);
    await assert.rejects(loop({ alpha: 5 }, { dir: join(dir, 'neu') }), /--alpha braucht eine Zahl zwischen 0 und 1/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Wiederholung: KI-Anfragen werden einmal neu gestellt und dann ebenfalls zwischengespeichert', async () => {
  let n = 0;
  const env = await makeEnv({}, { config: {}, sw: await loadSwitches(), homr: null, audiverisExe: null, cacheDir: null, log: () => {},
    providerFactory: async (spec) => ({ provider: 'test', model: spec, async ask() { n++; return { data: { n }, usage: null, costUsd: 0.01, model: spec }; } }) });
  const req = { content: [{ type: 'text', text: 'x' }] };
  assert.equal((await env.ask('m', req)).data.n, 1);
  assert.equal((await env.ask('m', req)).data.n, 1);
  assert.equal((await env.wiederholung().ask('m', req)).data.n, 2);
  assert.equal((await env.wiederholung().ask('m', req)).data.n, 2);
  assert.equal((await env.ask('m', req)).data.n, 1);
  assert.equal(env.budget.spentUsd, 0.02, 'gemeinsames Budget');
});

test('Bewertung und Schätzung: Summen, Pipeline-Fehler zählen als 0 richtig, Kosten je Variante', async () => {
  const ref = await readFile(join(ROOT, 'samples', 'demo-minuet.musicxml'), 'utf8');
  const b = bewerte(ref, ref);
  assert.equal(b.korrekt, b.nenner);
  const s = summiere([{ korrekt: 8, nenner: 10, fehlend: 0, extra: 0, notenF1: 1, stufen: [{ name: 'erkennung', korrekt: 6, nenner: 10, geaendert: 0 }, { name: 'konsens', korrekt: 8, nenner: 10, geaendert: 3, repariert: 2, verschlechtert: 0, falschGeblieben: 1 }] }, { fehler: 'kaputt', nennerFallback: 10, kostenUsd: 0.2 }]);
  assert.equal(s.korrekt, 8);
  assert.equal(s.nenner, 20);
  assert.equal(s.fehlerhafteLaeufe, 1);
  assert.equal(s.stufen.konsens.repariert, 2);
  assert.equal(s.stufen.erkennung.korrekt, 6);
  const prices = { 'claude-sonnet-5-6': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-6': [4, 20], 'claude-fable-5-2': [8, 40] };
  const bew = [{ profil: { systeme: 10, verdachtAb: [12, 5, 1, 0], widersprueche: 6 } }];
  const kor = normalize({ korrektur: { an: true } });
  const e = estimateCost(kor, bew, prices);
  assert.equal(e.calls, 12);
  assert.ok(e.usd > 0.3 && e.usd < 1, `Sonnet-Korrektur von 12 Takten ≈ 0,5 $ (war ${e.usd})`);
  assert.equal(estimateCost(normalize(START_REZEPT), bew, prices).usd, 0, 'Start-Rezept kostet nichts');
  const sz = schaetzung(normalize(START_REZEPT), bew, prices, { operatorSpec: 'claude-fable-5-2', K: 3, runden: 4 });
  assert.ok(sz.operatorUsd > 0.3 && sz.operatorUsd < 0.5, `Fable-Vorschlag ≈ 0,35 $ (war ${sz.operatorUsd})`);
  assert.equal(sz.varianten.length, 5);
  assert.ok(sz.laufMaxUsd > sz.rundeMaxUsd);
  const mitWdh = schaetzung(normalize(START_REZEPT), bew, prices, { operatorSpec: 'claude-fable-5-2', K: 3, runden: 4, wiederholShare: 0.5 });
  assert.ok(mitWdh.rundeMaxUsd > sz.rundeMaxUsd, 'Bestätigungsmessung ist in der Obergrenze enthalten');
  // Modelle mit Anbieter-Präfix haben denselben Preis
  assert.deepEqual(priceFor('anthropic:claude-opus-5-6', prices), [4, 20]);
  assert.deepEqual(priceFor('claude-opus-5-6', prices), [4, 20]);
  const mitPraefix = estimateCost(normalize({ korrektur: { an: true, modell: 'anthropic:claude-sonnet-5-6' } }), bew, prices);
  assert.equal(mitPraefix.usd, e.usd, 'Präfix hebelt die Kostenschätzung nicht aus');
  assert.ok(schaetzung(normalize(START_REZEPT), bew, prices, { operatorSpec: 'anthropic:claude-fable-5-2' }).operatorUsd > 0.3);
  // Modell ohne Preis: als 0 $ gerechnet, aber gemeldet (Kandidaten damit warten auf --ja)
  const fremd = estimateCost(normalize({ korrektur: { an: true, modell: 'openai:gpt-x' } }), bew, prices);
  assert.deepEqual(fremd.unbekannt, ['openai:gpt-x']);
  assert.deepEqual(e.unbekannt, []);
  // Preis auch mit Anbieter-Präfix, aus der Preisliste wie aus dem Rückfall
  assert.deepEqual(priceOf('anthropic:claude-sonnet-5-6'), [2, 10]);
  assert.deepEqual(priceOf('openai:gpt-x', { 'gpt-x': [1, 2] }), [1, 2]);
  // 401 stoppt alles, 403 (Modell nicht freigeschaltet) nicht
  assert.equal(isAuthError(Object.assign(new Error('x'), { status: 401 })), true);
  assert.equal(isAuthError(Object.assign(new Error('Kein Zugriff auf claude-fable-5-2 mit diesem Claude-Schlüssel (403 permission_error)'), { status: 403 })), false);
  assert.equal(isAuthError(new Error('Could not resolve authentication method.')), true);
  // Plateau-Zählung: an der Kostengrenze abgebrochene Runden zählen nicht
  assert.equal(countTail({ historie: [{ runde: 1, angenommen: true }, { runde: 2 }, { runde: 3, unvollstaendig: true }, { runde: 4 }] }), 2);
  assert.equal(basisOf({ slug: 'menuett-druck-scan', meta: {} }), 'menuett');
  assert.equal(basisOf({ slug: 'x', meta: { basis: 'lied-7' } }), 'lied-7');
});

const demoSkip = !(await renderAvailable()) ? 'pdfjs-dist/@napi-rs/canvas nicht installiert' : false;
test('Demo Ende zu Ende: echte PDFs, simulierte Erkennung/KI/Operator, eine Runde', { skip: demoSkip, timeout: 180000 }, async () => {
  const { runDemo } = await import('../tools/bench/hcdemo.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hcdemo-'));
  try {
    const { state, laufDir } = await runDemo({ runden: 1, kandidaten: 3 }, { log: () => {}, dir });
    assert.equal(state.demo, true);
    assert.equal(state.split.train.length, 9);
    assert.equal(state.split.holdout.length, 3);
    assert.equal(state.historie.length, 3);
    assert.deepEqual(state.annahme.werke, { zeige: 3, pruef: 6 });
    // die KI-Korrektur gewinnt und musste dafür zweimal bestehen
    const ang = state.historie.find((h) => h.angenommen);
    assert.match(ang.aenderung, /korrektur\.an/);
    assert.ok(ang.entscheid.risiko <= 0.05 && ang.bestaetigung.risiko <= 0.05);
    assert.notEqual(ang.entscheid.delta, ang.bestaetigung.delta, 'Wiederholung mit neuen Antworten');
    assert.equal(state.aktuell.basis.messungen.length, 2);
    assert.ok(state.aktuell.train.korrekt > state.start.train.korrekt, 'mindestens ein Kandidat verbessert');
    assert.ok(state.kosten.cacheHits >= 0);
    const md = await readFile(join(laufDir, 'bericht.md'), 'utf8');
    assert.match(md, /Demo-Lauf/);
    assert.match(md, /simuliert/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

/**
 * Acht Werke mit PDF und eine „KI“, die jede Anfrage zählt: antwort(mi, mal) sagt, ob sie Takt mi beim mal-ten
 * Mal richtig liest (1 = erster, 2 = zweiter Satz Antworten); sonst ändert sie nichts.
 */
async function mitKi(opts, { antwort, operator, dir, ask = null, costUsd = 0.001, holdout = [] }) {
  const pdf = (p) => ({ ...p, pdf: join(ROOT, 'samples', 'demo-wiegenlied.pdf') });
  const mk = (p) => ({ dir, piece: pdf(p) });
  const ref = await readFile(WERKE[0].ref, 'utf8');
  const takte = extractNotes(ref).measures;
  const gestellt = new Map();
  const providerFactory = async (spec) => ({ provider: 'test', model: spec, async ask(req) {
    const key = requestKey(spec, req), mal = (gestellt.get(key) || 0) + 1;
    gestellt.set(key, mal);
    const text = req.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const nr = /measure (\S+)\) of a piano score/.exec(text)[1];
    const mi = takte.findIndex((m) => String(m.number) === nr); // Auftakt: Nummer ≠ Index
    return { data: { unchanged: !antwort(mi, mal), confidence: 'high', reading: readingFromMeasure(ref, mi), note: '' }, usage: null, costUsd, model: spec };
  } });
  const logs = [];
  const res = await runHillclimb({ kandidaten: 1, runden: 1, ja: true, ...opts }, {
    sets: { train: WERKE.slice(0, 8).map(mk), holdout: holdout.map(mk), trainDir: dir, holdDir: null, hinweis: 'Test' },
    laufDir: join(dir, 'lauf'), cacheDir: join(dir, 'cache'), config: {}, sw: await loadSwitches(), homr: null, audiverisExe: null, log: (s) => logs.push(s),
    recognize: fakeRecognize(), operatorFactory: operator, providerFactory,
    ask: (real) => async (spec, req, ctx) => { ask?.(ctx, logs); return real(spec, { ...req, meta: { slug: ctx.slug } }, ctx); },
  });
  return { ...res, logs };
}
const KORREKTUR_AN = [[{ pfad: 'korrektur.an', wert: 'true' }]];

test('Annahme: Glück mit den KI-Antworten hält der Wiederholung nicht stand', { skip: demoSkip, timeout: 180000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hcglueck-'));
  try {
    // Beim ersten Mal liest die „KI“ jeden Takt richtig, bei der Wiederholung ändert sie nichts.
    const { state } = await mitKi({}, { dir, antwort: (mi, mal) => mal === 1, operator: scriptedOperator(KORREKTUR_AN) });
    const h = state.historie[0];
    assert.equal(state.annahme.modus, 'pruefteil');
    assert.ok(h.entscheid.delta > 0 && h.entscheid.risiko <= 0.05, 'erste Messung sieht überzeugend aus');
    assert.equal(h.bestaetigung.delta, 0);
    assert.equal(h.angenommen, false);
    assert.match(h.grund, /nicht bestätigt/);
    assert.equal(state.aktuell.hash, state.start.hash);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Annahme: Pipeline-Fehler nur in der Wiederholung verhindert die Annahme', { skip: demoSkip, timeout: 180000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hcfehler-'));
  let opfer = null; // das erste Stück, das in der Wiederholung an die Reihe kommt
  const ask = (ctx, logs) => {
    if (logs.some((l) => /Bestätigung mit/.test(l)) && (opfer ??= ctx.slug) === ctx.slug) throw new Error('Stück kaputt');
  };
  try {
    const { state } = await mitKi({}, { dir, antwort: () => true, ask, operator: scriptedOperator(KORREKTUR_AN) });
    const h = state.historie[0];
    assert.ok(opfer, 'Wiederholung lief');
    assert.ok(h.entscheid.delta > 0 && h.entscheid.risiko <= 0.05);
    assert.equal(h.angenommen, false);
    assert.equal(h.grund, 'mehr Pipeline-Fehler');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Annahme: Ein Kandidat ohne KI muss auch die zweite Messung des bisherigen Rezepts schlagen; der Grund sagt das so', { skip: demoSkip, timeout: 180000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hcohneki-'));
  const plan = [
    [{ pfad: 'korrektur.an', wert: 'true' }],
    [{ pfad: 'korrektur.an', wert: 'false' }, { pfad: 'konsens.modus', wert: '"regel"' }],
  ];
  const operator = async ({ runde }) => ({ data: { hypothese: 'Test', aenderungen: plan[runde - 1], erwartung: '', risiko: '' }, model: 'test-operator', costUsd: 0 });
  try {
    // Erster Satz Antworten: nur ein Takt richtig; zweiter Satz: alle. Der Konsens schlägt also nur die erste Messung.
    const { state, logs, laufDir } = await mitKi({ runden: 2 }, { dir, antwort: (mi, mal) => mal > 1 || mi === 2, operator });
    const [a, b] = state.historie;
    assert.equal(a.angenommen, true);
    assert.equal(a.bestaetigung.neu, true);
    assert.ok(b.entscheid.delta > 0 && b.entscheid.risiko <= 0.05, 'gegen die erste Messung klar besser');
    assert.equal(b.angenommen, false);
    assert.equal(b.bestaetigung.neu, false);
    assert.match(b.grund, /^gegen die zweite Messung des bisherigen Rezepts nicht belegt/);
    assert.equal(logs.filter((l) => /Bestätigung mit einem zweiten Satz KI-Antworten messen/.test(l)).length, 1, 'für den Kandidaten ohne KI lief keine Wiederholung');
    const zeile = (await readFile(join(laufDir, 'bericht.md'), 'utf8')).split('\n').find((l) => l.startsWith('| 2.0 '));
    assert.doesNotMatch(zeile, /Wiederholung/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Runde 0: Eine an Geld oder Zugang gescheiterte Start-Messung wird nicht festgeschrieben', { skip: demoSkip, timeout: 180000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hcstart-'));
  const start = join(dir, 'start.json'), stateFile = join(dir, 'lauf', '_state.json');
  await writeFile(start, JSON.stringify({ korrektur: { an: true } }));
  const o = { dir, antwort: () => true, operator: scriptedOperator([]) };
  try {
    await assert.rejects(mitKi({ start, runden: 0, 'max-kosten': 0.002 }, o), /Start-Messung unvollständig \(Kostengrenze erreicht\).*--max-kosten/);
    assert.equal(existsSync(stateFile), false);
    // 401 schon bei der ersten Anfrage, danach wird nichts mehr gefragt
    const ohneZugang = { ...o, antwort: () => { throw Object.assign(new Error('Schlüssel ungültig'), { status: 401 }); } };
    await assert.rejects(mitKi({ start, runden: 0 }, ohneZugang), /Start-Messung unvollständig \(KI-Zugang fehlt/);
    assert.equal(existsSync(stateFile), false);
    const { state } = await mitKi({ start, runden: 0 }, o);
    assert.equal(state.start.train.korrekt, state.start.train.nenner);
    assert.ok(state.kosten.cacheHits > 0, 'bezahlte Antworten werden weiterverwendet');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Takt-Lesart: Pause mit <chord/> (Stichnote/OMR-Fehler) wird übersprungen statt die Lesart zu zerstören', () => {
  const xml = '<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>K</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>'
    + '<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>'
    + '<note><chord/><rest/><duration>1</duration><voice>1</voice><type>quarter</type></note>'
    + '<note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note></measure></part></score-partwise>';
  const r = readingFromMeasure(xml, 0);
  const noten = r.staves.flatMap((st) => st.voices.flat());
  assert.deepEqual(noten.map((n) => n.pitch), ['C4', 'D4']);
});

test('Demo: Abbruch an der Kostengrenze wird nicht gewertet, Fortsetzen misst dieselben Kandidaten neu', { skip: demoSkip, timeout: 180000 }, async () => {
  const { runDemo } = await import('../tools/bench/hcdemo.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'leggio-hcdemo-'));
  const op = () => async ({ k }) => ({ data: { hypothese: 'Test', aenderungen: [k === 0 ? { pfad: 'korrektur.an', wert: 'true' } : { pfad: 'konsens.modus', wert: '"regel"' }], erwartung: '', risiko: '' }, model: 'test-operator', costUsd: 0 });
  try {
    const r1 = await runDemo({ runden: 1, kandidaten: 2, 'max-kosten': 0.2 }, { log: () => {}, dir, kopien: 1, operatorFactory: op() });
    assert.equal(r1.state.historie.length, 2);
    assert.ok(r1.state.historie.every((h) => h.unvollstaendig && !h.angenommen), 'Runde wegen Kostengrenze nicht gewertet');
    assert.ok(r1.state.hinweise.some((h) => /Kostengrenze erreicht, Messungen unvollständig/.test(h)));
    assert.equal(countTail(r1.state), 0);
    const r2 = await runDemo({ runden: 1, kandidaten: 2, 'max-kosten': 50 }, { log: () => {}, dir, frisch: false, operatorFactory: op() });
    const runde2 = r2.state.historie.filter((h) => h.runde === 2);
    assert.equal(runde2.length, 2);
    assert.ok(runde2.every((h) => h.ergebnisText !== 'Dublette'), 'unvollständig gemessene Rezepte werden neu gemessen');
    assert.equal(runde2.filter((h) => h.angenommen).length, 1);
    assert.equal(r2.state.aktuell.holdout.rezeptHash, r2.state.aktuell.hash, 'Holdout zum aktuellen Rezept gemessen');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
