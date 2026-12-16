/**
 * Leggio – Prüfstand mit geprüften Referenznoten (MirrorMind Public Shelf).
 *
 *   node tools/pruefstand.mjs holen [--komponist <ordner>] [--max N]
 *       lädt geprüfte MusicXML-Referenzen nach .leggio/pruefstand/referenz/ (nicht ins Repo!)
 *       und schreibt quellen.csv mit dem IMSLP-Link der gedruckten Vorlage, wo bekannt
 *   node tools/pruefstand.mjs regeln [ordner]
 *       Taktlängen-Prüfung über alle Referenzen: Wie viele Fehlalarme gibt es bei korrekten Noten?
 *   node tools/pruefstand.mjs selbsttest [ordner] [--fehler N] [--seed S]
 *       baut in jede Referenz N zufällige Rhythmusfehler ein (Notenwert doppelt/halb, Punkt dazu/weg,
 *       Note weg) und zählt, wie viele die Taktlängen-Prüfung findet
 *   node tools/pruefstand.mjs vergleich [kandidaten-ordner] [referenz-ordner] [--json datei]
 *       vergleicht erkannte Noten (z. B. Audiveris-Ausgabe <slug>.musicxml) mit der Referenz
 *       gleichen Namens: Takte, Noten (Tonhöhe + Einsatz), Taktlängen-Meldungen
 *
 * Ablauf für einen echten OMR-Test:
 *   1. holen   2. PDFs laut quellen.csv von IMSLP laden, auf die Seiten des Stücks kürzen und als
 *   .leggio/pruefstand/pdf/<slug>.pdf ablegen   3. node tools/omr-batch.mjs .leggio/pruefstand/pdf
 *   4. vergleich
 *
 * Lizenz: Die Referenzen gehören AICoevolution (Repo ohne Lizenzdatei, Bitte um Nennung). Sie werden
 * nur lokal als Testdaten genutzt und nicht mit Leggio weitergegeben.
 */

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, basename, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { compareScores } from '../src/score/compare.js';
import { parseXML } from '../src/score/musicxml.js';
import { serializeXML } from '../src/omr/edit.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = join(ROOT, '.leggio', 'pruefstand');
const REF = join(BASE, 'referenz');
const PDF = join(BASE, 'pdf');
const RAW = 'https://raw.githubusercontent.com/AICoevolution/mirrormind-public-shelf/main';

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name, d) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && all[i - 1].startsWith('--')));
const pct = (x) => `${(100 * x).toFixed(1)} %`;
const pct2 = (x) => `${(100 * x).toFixed(2)} %`;

async function listXml(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listXml(p)));
    else if (/\.(musicxml|xml)$/i.test(e.name)) out.push(p);
  }
  return out.sort();
}

// ---------------------------------------------------------------------------------------------
async function holen() {
  const res = await fetch(`${RAW}/CATALOG.json`);
  if (!res.ok) throw new Error(`Katalog nicht erreichbar (${res.status})`);
  const cat = await res.json();
  let scores = cat.scores;
  const comp = opt('--komponist');
  if (comp) scores = scores.filter((s) => s.composer_folder === comp);
  const max = Number(opt('--max', 0));
  if (max > 0) scores = scores.slice(0, max);
  await mkdir(REF, { recursive: true });
  await mkdir(PDF, { recursive: true });
  const rows = [['slug', 'titel', 'komponist', 'sammlung', 'imslp', 'nennung']];
  let n = 0;
  for (const s of scores) {
    const target = join(REF, `${s.slug}.musicxml`);
    if (!existsSync(target)) {
      const r = await fetch(`${RAW}/${s.score_path.split('/').map(encodeURIComponent).join('/')}`);
      if (!r.ok) { console.log(`✗ ${s.slug}: ${r.status}`); continue; }
      await writeFile(target, Buffer.from(await r.arrayBuffer()));
    }
    let imslp = '';
    // Quelle steht oft in der MusicXML selbst (<identification><source>)
    const src = /<source>\s*([^<]+?)\s*<\/source>/.exec(await readFile(target, 'utf8'));
    if (src && /^https?:/.test(src[1])) imslp = src[1];
    if (!imslp && s.verification_path) {
      const r = await fetch(`${RAW}/${s.verification_path}/SHELF_RECORD.json`);
      if (r.ok) { try { const rec = await r.json(); imslp = rec.namecard?.pdf || rec.namecard?.shelf_master?.original_pdf || ''; } catch { /* ohne Link */ } }
    }
    rows.push([s.slug, s.title, s.composer, s.collection || '', imslp, s.attribution || '']);
    n++;
    if (n % 10 === 0) console.log(`${n}/${scores.length} …`);
  }
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\n');
  await writeFile(join(BASE, 'quellen.csv'), '﻿' + csv);
  await writeFile(join(BASE, 'NENNUNG.txt'), 'Referenznoten: AICoevolution Public Shelf, https://www.aicoevolution.com/shelf\n'
    + 'MusicXML digitised and verified against the printed source by AICoevolution.\n'
    + 'Nur lokale Testdaten für Leggio. Nicht weitergeben oder ins Repository legen.\n');
  console.log(`${n} Referenzen in ${REF}\nQuellen (IMSLP-Links, ${rows.filter((r) => r[4]).length - 1} bekannt): ${join(BASE, 'quellen.csv')}`);
}

// ---------------------------------------------------------------------------------------------
async function regeln() {
  const dir = positional[0] || REF;
  const files = await listXml(dir);
  if (!files.length) { console.log(`Keine MusicXML in ${dir}. Erst „holen“.`); return; }
  const tot = { measures: 0, over: 0, short: 0, voice: 0, gaps: 0, explained: 0 };
  const hits = [];
  for (const f of files) {
    const r = checkRhythm(await readFile(f, 'utf8'));
    for (const k of Object.keys(tot)) tot[k] += r.summary[k];
    for (const i of r.issues) hits.push(`  ${basename(f)}: ${i.title} [${i.severity}]`);
  }
  console.log(`${files.length} Dateien, ${tot.measures} Takte`);
  console.log(`Meldungen: ${tot.over} zu lang, ${tot.short} zu kurz, ${tot.voice} Stimme zu kurz, ${tot.gaps} Lücken; ${tot.explained} Teiltakte erklärt`);
  console.log(`Fehlalarm-Quote (Taktlängen-Meldungen je Takt, bei geprüften Noten): ${pct2((tot.over + tot.short + tot.voice) / Math.max(1, tot.measures))}`);
  if (hits.length) console.log(hits.join('\n'));
}

// ---------------------------------------------------------------------------------------------
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

const MUTATIONS = {
  doppelt: 'Notenwert doppelt',
  halb: 'Notenwert halb',
  punktDazu: 'Punkt dazu',
  punktWeg: 'Punkt weg',
  noteWeg: 'Note fehlt',
};

/** Eine Note (kein Akkordton, keine Vorschlagsnote) rhythmisch verfälschen. Gibt Taktindex zurück. */
function mutate(root, rand, kind) {
  const part = root.children.find((c) => c.name === 'part');
  if (!part) return null;
  const measures = part.children.filter((c) => c.name === 'measure');
  const cands = [];
  measures.forEach((m, mi) => m.children.forEach((n, k) => {
    if (n.name !== 'note') return;
    if (n.children.some((c) => c.name === 'grace' || c.name === 'chord' || c.name === 'cue')) return;
    const dur = n.children.find((c) => c.name === 'duration');
    if (!dur || !(Number(dur.text) > 0)) return;
    // Note, deren Akkordtöne folgen, nur ganz entfernen, wenn keine folgen (sonst rutscht <chord/> auf)
    const nextIsChord = m.children[k + 1]?.name === 'note' && m.children[k + 1].children.some((c) => c.name === 'chord');
    const dots = n.children.filter((c) => c.name === 'dot').length;
    if (kind === 'punktWeg' && !dots) return;
    if (kind === 'halb' && Number(dur.text) % 2) return;
    if (kind === 'punktDazu' && Number(dur.text) % 2) return;
    if (kind === 'punktWeg' && Number(dur.text) % 3) return;
    if (kind === 'noteWeg' && nextIsChord) return;
    cands.push({ m, mi, n, k, dur });
  }));
  if (!cands.length) return null;
  const c = cands[Math.floor(rand() * cands.length)];
  const d = Number(c.dur.text);
  if (kind === 'doppelt') c.dur.text = String(d * 2);
  else if (kind === 'halb') c.dur.text = String(d / 2);
  else if (kind === 'punktDazu') c.dur.text = String(d * 1.5);
  else if (kind === 'punktWeg') c.dur.text = String((d * 2) / 3);
  else if (kind === 'noteWeg') c.m.children.splice(c.k, 1);
  return c.mi;
}

async function selbsttest() {
  const dir = positional[0] || REF;
  const perFile = Number(opt('--fehler', 3));
  const rand = rng(Number(opt('--seed', 1)));
  const files = await listXml(dir);
  if (!files.length) { console.log(`Keine MusicXML in ${dir}. Erst „holen“.`); return; }
  const stat = Object.fromEntries(Object.keys(MUTATIONS).map((k) => [k, { n: 0, found: 0 }]));
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    const baseline = new Set(checkRhythm(text).issues.filter((i) => i.kind === 'Taktlänge').map((i) => i.measureIndex));
    for (let t = 0; t < perFile; t++) {
      for (const kind of Object.keys(MUTATIONS)) {
        const root = parseXML(text);
        const score = root.children.find((c) => c.name === 'score-partwise');
        const mi = mutate(score || root, rand, kind);
        if (mi === null) continue;
        const r = checkRhythm(serializeXML(root));
        stat[kind].n++;
        if (r.issues.some((i) => i.kind === 'Taktlänge' && i.measureIndex === mi && !baseline.has(mi))) stat[kind].found++;
      }
    }
  }
  console.log(`${files.length} Dateien, je Fehlerart bis zu ${perFile} Versuche pro Datei:`);
  let n = 0, found = 0;
  for (const [k, s] of Object.entries(stat)) {
    n += s.n; found += s.found;
    console.log(`  ${MUTATIONS[k].padEnd(18)} ${String(s.found).padStart(5)} / ${String(s.n).padEnd(5)} gefunden (${pct(s.found / Math.max(1, s.n))})`);
  }
  console.log(`  ${'gesamt'.padEnd(18)} ${String(found).padStart(5)} / ${String(n).padEnd(5)} gefunden (${pct(found / Math.max(1, n))})`);
  console.log('Nicht findbar sind Fehler, die sich im Takt ausgleichen oder in einer Nebenstimme stecken, die kürzer ist als der Takt.');
}

// ---------------------------------------------------------------------------------------------
async function vergleich() {
  const candDir = positional[0] || PDF;
  const refDir = positional[1] || REF;
  const refs = new Map((await listXml(refDir)).map((f) => [basename(f, extname(f)), f]));
  const cands = await listXml(candDir);
  const rows = [];
  for (const c of cands) {
    const slug = basename(c, extname(c));
    const ref = refs.get(slug);
    if (!ref) continue;
    const candText = await readFile(c, 'utf8');
    let cmp, rh;
    try { cmp = compareScores(await readFile(ref, 'utf8'), candText); rh = checkRhythm(candText); }
    catch (e) { console.log(`✗ ${slug}: ${e.message}`); continue; }
    rows.push({ slug, ...cmp, rhythm: rh.summary });
    console.log(`${slug}\n  Takte: Referenz ${cmp.measures.ref}, erkannt ${cmp.measures.cand} (${cmp.measures.missing} fehlen, ${cmp.measures.extra} zusätzlich)`
      + `\n  Noten: ${pct(cmp.notes.recall)} gefunden, ${pct(cmp.notes.precision)} richtig, F1 ${cmp.notes.f1.toFixed(3)}; Tonhöhe allein ${pct(cmp.notes.pitchRecall)}`
      + `\n  Taktlängen-Meldungen im Kandidaten: ${rh.summary.over} zu lang, ${rh.summary.short} zu kurz, ${rh.summary.voice} Stimme zu kurz`
      + (cmp.worst.length ? `\n  schwächste Takte: ${cmp.worst.slice(0, 5).map((w) => `${w.ref ?? '–'}/${w.cand ?? '–'} (${w.note || w.f1.toFixed(2)})`).join(', ')}` : ''));
  }
  if (!rows.length) { console.log(`Keine Paare gefunden: Kandidaten in ${candDir} müssen wie die Referenz heißen (<slug>.musicxml).`); return; }
  const mean = (f) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  console.log(`\n${rows.length} Stücke: Ø gefunden ${pct(mean((r) => r.notes.recall))}, Ø richtig ${pct(mean((r) => r.notes.precision))}, Ø F1 ${mean((r) => r.notes.f1).toFixed(3)}`);
  const out = opt('--json');
  if (out) {
    await writeFile(out, JSON.stringify(rows.map(({ perMeasure, ...r }) => r), null, 2));
    console.log(`Bericht: ${out}`);
  }
}

const COMMANDS = { holen, regeln, selbsttest, vergleich };
if (!COMMANDS[cmd]) {
  console.log('Aufruf: node tools/pruefstand.mjs holen | regeln | selbsttest | vergleich  (Details im Kopf der Datei)');
  process.exit(1);
}
COMMANDS[cmd]().catch((e) => { console.error(e.message || e); process.exit(1); });
