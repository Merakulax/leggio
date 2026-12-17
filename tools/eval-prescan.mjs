#!/usr/bin/env node
/**
 * Leggio – Messstand für den Vorabscan: Wie zuverlässig erkennt ein Modell die Notationsmerkmale?
 *
 *   node tools/eval-prescan.mjs <ordner> [--model claude-haiku-5-5] [--effort medium] [--runs 1] [--only fall1,fall2]
 *
 * <ordner> enthält je Testfall Bilder `<fall>.<irgendwas>.jpg|png` (z. B. Seitenstreifen) und
 * `<fall>.expected.json` = Liste der Merkmale, die vorkommen (Namen wie in tools/prescan.mjs FEATURES),
 * z. B. ["small_noteheads","small_beams"]. Nicht genannte Merkmale gelten als „kommt nicht vor“.
 *
 * Zugang wie die Werkstatt: API-Schlüssel aus den Leggio-Einstellungen, sonst ANTHROPIC_API_KEY bzw.
 * `ant auth login`. Gezählt wird wie in der App: ein Merkmal gilt als erkannt bei present + Konfidenz
 * medium/high. Ausgabe: je Fall Treffer/Fehlalarme/Verpasste, je Merkmal die Summen, Kosten.
 */

import { readdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { configDir, loadConfig } from './config.mjs';
import { FEATURES, PRESCAN_SCHEMA, PRESCAN_SYSTEM, prescanPrompt, switchesFromFeatures } from './prescan.mjs';

const PRICES = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20] };

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}

const dir = process.argv[2];
if (!dir || dir.startsWith('--')) { console.error('Aufruf: node tools/eval-prescan.mjs <ordner> [--model …] [--effort low|medium|high] [--runs N] [--only fall1,fall2]'); process.exit(2); }
const model = arg('model', 'claude-haiku-5-5');
const effort = arg('effort', 'medium');
const runs = Number(arg('runs', 1));
const only = arg('only', null);

const Anthropic = (await import('@anthropic-ai/sdk')).default;
const cfg = await loadConfig(configDir());
const client = cfg.apiKey ? new Anthropic({ apiKey: cfg.apiKey }) : new Anthropic();

const files = (await readdir(dir)).sort();
const cases = {};
for (const f of files) {
  const m = /^([^.]+)\.(.+)$/.exec(f);
  if (!m) continue;
  const c = (cases[m[1]] ||= { images: [], expected: null });
  if (m[2] === 'expected.json') c.expected = JSON.parse(await readFile(join(dir, f), 'utf8'));
  else if (/\.(jpe?g|png)$/i.test(f)) c.images.push(f);
}

const FK = Object.keys(FEATURES);
const perFeature = Object.fromEntries(FK.map((k) => [k, { tp: 0, fp: 0, fn: 0, tn: 0, lowSeen: 0 }]));
let tin = 0, tout = 0, caseOk = 0, caseN = 0, switchOk = 0;
const t0 = Date.now();

for (const [name, c] of Object.entries(cases)) {
  if (only && !only.split(',').includes(name)) continue;
  if (!c.expected || !c.images.length) { console.warn(`übersprungen: ${name} (Bilder oder expected.json fehlen)`); continue; }
  for (let r = 0; r < runs; r++) {
    const content = [];
    for (const [i, f] of c.images.entries()) {
      const ext = extname(f).toLowerCase();
      content.push({ type: 'text', text: `Image ${i + 1}:` });
      content.push({ type: 'image', source: { type: 'base64', media_type: ext === '.png' ? 'image/png' : 'image/jpeg', data: (await readFile(join(dir, f))).toString('base64') } });
    }
    content.push({ type: 'text', text: prescanPrompt({ images: c.images.length }) });
    const res = await client.messages.stream({
      model, max_tokens: 6000, system: PRESCAN_SYSTEM,
      messages: [{ role: 'user', content }],
      output_config: { effort, format: { type: 'json_schema', schema: PRESCAN_SCHEMA } },
    }).finalMessage();
    tin += res.usage.input_tokens; tout += res.usage.output_tokens;
    if (res.stop_reason !== 'end_turn') { console.log(`${name}: stop_reason ${res.stop_reason}`); continue; }
    const data = JSON.parse(res.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
    const exp = new Set(c.expected);
    const got = new Set(FK.filter((k) => data.features[k]?.present && data.features[k].confidence !== 'low'));
    const miss = [...exp].filter((k) => !got.has(k)), extra = [...got].filter((k) => !exp.has(k));
    for (const k of FK) {
      const e = exp.has(k), g = got.has(k);
      perFeature[k][e && g ? 'tp' : !e && g ? 'fp' : e && !g ? 'fn' : 'tn']++;
      if (data.features[k]?.present && data.features[k].confidence === 'low') perFeature[k].lowSeen++;
    }
    // Zählt am Ende: stimmen die abgeleiteten Audiveris-Schalter?
    const want = switchesFromFeatures(Object.fromEntries(FK.map((k) => [k, { present: exp.has(k), confidence: 'high', evidence: '' }]))).switches;
    const have = switchesFromFeatures(data.features).switches;
    const swDiff = Object.keys(want).filter((k) => want[k] !== have[k]);
    caseN++;
    if (!miss.length && !extra.length) caseOk++;
    if (!swDiff.length) switchOk++;
    console.log(`${(!miss.length && !extra.length) ? 'OK  ' : 'FEHL'} ${name}${runs > 1 ? ` #${r + 1}` : ''}: erkannt [${[...got].join(', ')}]` +
      (miss.length ? `  verpasst [${miss.join(', ')}]` : '') + (extra.length ? `  Fehlalarm [${extra.join(', ')}]` : '') +
      (swDiff.length ? `  → Schalter falsch: ${swDiff.join(', ')}` : ''));
  }
}

console.log(`\nModell ${model}, effort ${effort}: ${caseOk}/${caseN} Fälle exakt, ${switchOk}/${caseN} mit richtigen Audiveris-Schaltern.`);
console.log('Merkmal                 Treffer  verpasst  Fehlalarm  (unsicher gesehen)');
for (const k of FK) {
  const p = perFeature[k];
  if (!p.tp && !p.fn && !p.fp && !p.lowSeen) continue;
  console.log(`${k.padEnd(22)} ${String(p.tp).padStart(7)} ${String(p.fn).padStart(9)} ${String(p.fp).padStart(10)}   ${p.lowSeen || ''}`);
}
const [pi, po] = PRICES[model] || [0, 0];
console.log(`\nToken: ${tin} rein, ${tout} raus · Kosten ≈ ${((tin * pi + tout * po) / 1e6).toFixed(4)} $ · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
