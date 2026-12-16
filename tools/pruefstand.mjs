/**
 * Leggio – Prüfstand mit geprüften Referenznoten (MirrorMind Public Shelf).
 *
 *   node tools/pruefstand.mjs holen [--komponist <ordner>] [--max N]
 *       lädt geprüfte MusicXML-Referenzen nach .leggio/pruefstand/referenz/ (nicht ins Repo!)
 *       und ergänzt quellen.csv um den IMSLP-Link der gedruckten Vorlage, wo bekannt
 *   node tools/pruefstand.mjs regeln [ordner]
 *       Taktlängen-Prüfung über alle Referenzen: Wie viele Fehlalarme gibt es bei korrekten Noten?
 *   node tools/pruefstand.mjs selbsttest [ordner] [--fehler N] [--seed S]
 *       baut in jede Referenz N zufällige Rhythmusfehler je Art ein (Notenwert doppelt/halb, Punkt
 *       dazu/weg, Note weg) und zählt, wie viele die Taktlängen-Prüfung findet
 *   node tools/pruefstand.mjs vergleich [kandidaten-ordner] [referenz-ordner] [--json datei]
 *       vergleicht erkannte Noten (z. B. Audiveris-Ausgabe <slug>.musicxml oder .mxl) mit der
 *       Referenz gleichen Namens: Takte, Noten (Tonhöhe + Einsatz), Taktlängen-Meldungen
 *
 * Optionen gehen als `--name wert` oder `--name=wert`.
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
import { join, basename, extname, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRhythm } from '../src/score/rhythmcheck.js';
import { compareScores } from '../src/score/compare.js';
import { parseXML, extractMxl } from '../src/score/musicxml.js';
import { serializeXML } from '../src/omr/edit.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = join(ROOT, '.leggio', 'pruefstand');
const REF = join(BASE, 'referenz');
const PDF = join(BASE, 'pdf');
const RAW = 'https://raw.githubusercontent.com/AICoevolution/mirrormind-public-shelf/main';
const FETCH_TIMEOUT_MS = 30000;

// ---------------------------------------------------------------------------------------------
// Kommandozeile

/** Argumente in Befehl, Positionsargumente und Optionen zerlegen (`--x wert`, `--x=wert`). */
export function parseArgs(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) { opts[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { opts[a.slice(2)] = next; i++; } else opts[a.slice(2)] = true;
    } else positional.push(a);
  }
  return { cmd: positional[0], positional: positional.slice(1), opts };
}

function numOpt(opts, name, def, { min = 0 } = {}) {
  if (!(name in opts)) return def;
  const v = Number(opts[name]);
  if (opts[name] === true || !Number.isInteger(v) || v < min) throw new Error(`--${name} braucht eine ganze Zahl ≥ ${min} (bekommen: ${opts[name] === true ? 'nichts' : opts[name]})`);
  return v;
}

const pct = (x) => `${(100 * x).toFixed(1)} %`;
const pct2 = (x) => `${(100 * x).toFixed(2)} %`;

// ---------------------------------------------------------------------------------------------
// Pfade und Dateien

const SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/i;

/** Slug aus dem (fremden) Katalog prüfen und die Zieldatei sicher im Ordner `dir` bilden. */
export function safeTarget(dir, slug, ext) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || slug.includes('..')) throw new Error(`ungültiger Slug: ${JSON.stringify(slug)}`);
  const target = resolve(dir, `${slug}${ext}`);
  if (!target.startsWith(resolve(dir) + sep)) throw new Error(`Pfad verlässt den Zielordner: ${slug}`);
  return target;
}

/** Relativen Pfad aus dem Katalog für eine URL zusammensetzen: keine leeren, `.`/`..`-Segmente. */
export function safeUrlPath(path) {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\')) throw new Error(`ungültiger Pfad: ${JSON.stringify(path)}`);
  const segs = path.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) throw new Error(`ungültiger Pfad: ${JSON.stringify(path)}`);
  return segs.map(encodeURIComponent).join('/');
}

/** CSV-Zelle für Excel: Formeln entschärfen, Anführungszeichen verdoppeln. */
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const isHttpUrl = (u) => typeof u === 'string' && /^https?:\/\/[^\s"<>]+$/i.test(u);

async function fetchOk(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${res.status} für ${url}`);
  return res;
}

async function listScores(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listScores(p)));
    else if (/\.(musicxml|xml|mxl)$/i.test(e.name)) out.push(p);
  }
  return out.sort();
}

/** MusicXML-Text einer Datei; komprimiertes .mxl wird entpackt. */
async function readScore(file) {
  const bytes = await readFile(file);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return extractMxl(new Uint8Array(bytes));
  return bytes.toString('utf8');
}

const stem = (f) => basename(f, extname(f));

// ---------------------------------------------------------------------------------------------
async function holen(args) {
  const cat = await (await fetchOk(`${RAW}/CATALOG.json`)).json();
  let scores = Array.isArray(cat.scores) ? cat.scores : [];
  const comp = args.opts.komponist;
  if (comp !== undefined) {
    if (comp === true) throw new Error('--komponist braucht einen Ordnernamen, z. B. f-burgm-ller');
    scores = scores.filter((s) => s.composer_folder === comp);
  }
  const max = numOpt(args.opts, 'max', 0);
  if (max > 0) scores = scores.slice(0, max);
  await mkdir(REF, { recursive: true });
  await mkdir(PDF, { recursive: true });

  // vorhandene quellen.csv weiterführen: ein gefilterter Lauf ergänzt, statt zu überschreiben
  const csvPath = join(BASE, 'quellen.csv');
  const header = ['slug', 'titel', 'komponist', 'sammlung', 'imslp', 'nennung'];
  const rows = new Map();
  if (existsSync(csvPath)) {
    const old = (await readFile(csvPath, 'utf8')).replace(/^﻿/, '').split('\n').slice(1);
    for (const line of old) {
      const cells = [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"').replace(/^'(?=[=+\-@\t\r])/, ''));
      if (cells.length === header.length && SLUG_RE.test(cells[0])) rows.set(cells[0], cells);
    }
  }
  const writeCsv = async () => {
    const lines = [header, ...[...rows.values()]].map((r) => r.map(csvCell).join(';'));
    await writeFile(csvPath, '﻿' + lines.join('\n'));
  };
  await writeFile(join(BASE, 'NENNUNG.txt'), 'Referenznoten: AICoevolution Public Shelf, https://www.aicoevolution.com/shelf\n'
    + 'MusicXML digitised and verified against the printed source by AICoevolution.\n'
    + 'Nur lokale Testdaten für Leggio. Nicht weitergeben oder ins Repository legen.\n');

  let n = 0, failed = 0;
  try {
    for (const s of scores) {
      try {
        const target = safeTarget(REF, s.slug, '.musicxml');
        if (!existsSync(target)) {
          const res = await fetchOk(`${RAW}/${safeUrlPath(s.score_path)}`);
          await writeFile(target, Buffer.from(await res.arrayBuffer()));
        }
        let imslp = '';
        // Quelle steht oft in der MusicXML selbst (<identification><source>); Entities dekodiert der Parser
        try {
          const root = parseXML(await readFile(target, 'utf8'));
          const ident = root.children.find((c) => c.name === 'identification');
          const src = ident?.children.find((c) => c.name === 'source')?.text.trim();
          if (isHttpUrl(src)) imslp = src;
        } catch { /* ohne Link */ }
        if (!imslp && s.verification_path) {
          try {
            const rec = await (await fetchOk(`${RAW}/${safeUrlPath(s.verification_path)}/SHELF_RECORD.json`)).json();
            const u = rec?.namecard?.pdf || rec?.namecard?.shelf_master?.original_pdf;
            if (isHttpUrl(u)) imslp = u;
          } catch { /* ohne Link */ }
        }
        rows.set(s.slug, [s.slug, s.title, s.composer, s.collection || '', imslp, s.attribution || '']);
        n++;
        if (n % 10 === 0) { console.log(`${n}/${scores.length} …`); await writeCsv(); }
      } catch (e) {
        failed++;
        console.log(`✗ ${s?.slug}: ${e.message}`);
      }
    }
  } finally {
    await writeCsv();
  }
  const links = [...rows.values()].filter((r) => r[4]).length;
  console.log(`${n} Referenzen in ${REF}${failed ? `, ${failed} fehlgeschlagen` : ''}\nQuellen (${rows.size} Stücke, ${links} mit IMSLP-Link): ${csvPath}`);
}

// ---------------------------------------------------------------------------------------------
async function regeln(args) {
  const dir = args.positional[0] || REF;
  const files = await listScores(dir);
  if (!files.length) { console.log(`Keine MusicXML in ${dir}. Erst „holen“.`); return; }
  const tot = { measures: 0, over: 0, short: 0, voice: 0, empty: 0, gaps: 0, explained: 0 };
  const hits = [];
  let broken = 0;
  for (const f of files) {
    let r;
    try { r = checkRhythm(await readScore(f)); } catch (e) { broken++; console.log(`✗ ${basename(f)}: ${e.message}`); continue; }
    for (const k of Object.keys(tot)) tot[k] += r.summary[k];
    for (const i of r.issues) hits.push(`  ${basename(f)}: ${i.title} [${i.severity}]`);
  }
  console.log(`${files.length - broken} Dateien, ${tot.measures} Takte${broken ? ` (${broken} nicht lesbar)` : ''}`);
  console.log(`Meldungen: ${tot.over} zu lang, ${tot.short} zu kurz, ${tot.voice} Stimme zu kurz, ${tot.empty} leer, ${tot.gaps} Lücken; ${tot.explained} Teiltakte erklärt`);
  console.log(`Fehlalarm-Quote (Taktlängen-Meldungen je Takt, bei geprüften Noten): ${pct2((tot.over + tot.short + tot.voice + tot.empty) / Math.max(1, tot.measures))}`);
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

/**
 * Eine Note (keine Pause, kein Akkordton, keine Vorschlagsnote) rhythmisch verfälschen, in einem
 * beliebigen Part, aber nicht in Takten, die schon vorher eine Meldung hatten. Gibt Taktindex zurück.
 */
export function mutate(root, rand, kind, skipMeasures = new Set()) {
  const has = (n, name) => n.children.some((c) => c.name === name);
  const cands = [];
  for (const part of root.children.filter((c) => c.name === 'part')) {
    part.children.filter((c) => c.name === 'measure').forEach((m, mi) => {
      if (skipMeasures.has(mi)) return;
      m.children.forEach((n, k) => {
        if (n.name !== 'note' || has(n, 'grace') || has(n, 'chord') || has(n, 'rest') || has(n, 'cue')) return;
        const dur = n.children.find((c) => c.name === 'duration');
        const d = Number(dur?.text);
        if (!(d > 0)) return;
        const dots = n.children.filter((c) => c.name === 'dot').length;
        // Note, der Akkordtöne folgen, nicht entfernen (sonst rutscht <chord/> auf die nächste)
        const nextIsChord = m.children[k + 1]?.name === 'note' && has(m.children[k + 1], 'chord');
        if (kind === 'halb' && d % 2) return;
        if (kind === 'punktDazu' && (dots !== 0 || d % 2)) return;
        if (kind === 'punktWeg' && (dots !== 1 || d % 3)) return;
        if (kind === 'noteWeg' && nextIsChord) return;
        cands.push({ m, mi, k, dur, d });
      });
    });
  }
  if (!cands.length) return null;
  const c = cands[Math.floor(rand() * cands.length)];
  if (kind === 'doppelt') c.dur.text = String(c.d * 2);
  else if (kind === 'halb') c.dur.text = String(c.d / 2);
  else if (kind === 'punktDazu') c.dur.text = String(c.d * 1.5);
  else if (kind === 'punktWeg') c.dur.text = String((c.d * 2) / 3);
  else if (kind === 'noteWeg') c.m.children.splice(c.k, 1);
  return c.mi;
}

async function selbsttest(args) {
  const dir = args.positional[0] || REF;
  const perFile = numOpt(args.opts, 'fehler', 3, { min: 1 });
  const rand = rng(numOpt(args.opts, 'seed', 1));
  const files = await listScores(dir);
  if (!files.length) { console.log(`Keine MusicXML in ${dir}. Erst „holen“.`); return; }
  const stat = Object.fromEntries(Object.keys(MUTATIONS).map((k) => [k, { n: 0, found: 0 }]));
  let broken = 0;
  for (const f of files) {
    let text, baseline;
    try {
      text = await readScore(f);
      // Takte mit Meldung schon im Original werden nicht verfälscht (dort wäre kein Treffer zählbar)
      baseline = new Set(checkRhythm(text).issues.map((i) => i.measureIndex));
    } catch (e) { broken++; console.log(`✗ ${basename(f)}: ${e.message}`); continue; }
    for (let t = 0; t < perFile; t++) {
      for (const kind of Object.keys(MUTATIONS)) {
        const root = parseXML(text);
        const mi = mutate(root, rand, kind, baseline);
        if (mi === null) continue;
        const r = checkRhythm(serializeXML(root));
        stat[kind].n++;
        if (r.issues.some((i) => i.kind === 'Taktlänge' && i.measureIndex === mi)) stat[kind].found++;
      }
    }
  }
  console.log(`${files.length - broken} Dateien, je Fehlerart bis zu ${perFile} Versuche pro Datei:`);
  let n = 0, found = 0;
  for (const [k, s] of Object.entries(stat)) {
    n += s.n; found += s.found;
    console.log(`  ${MUTATIONS[k].padEnd(18)} ${String(s.found).padStart(5)} / ${String(s.n).padEnd(5)} gefunden (${pct(s.found / Math.max(1, s.n))})`);
  }
  console.log(`  ${'gesamt'.padEnd(18)} ${String(found).padStart(5)} / ${String(n).padEnd(5)} gefunden (${pct(found / Math.max(1, n))})`);
  console.log('Nicht findbar sind Fehler, die sich im Takt ausgleichen oder in einer Nebenstimme stecken, die oft kürzer ist als der Takt.');
}

// ---------------------------------------------------------------------------------------------
async function vergleich(args) {
  const candDir = args.positional[0] || PDF;
  const refDir = args.positional[1] || REF;
  const refs = new Map((await listScores(refDir)).map((f) => [stem(f), f]));
  const cands = await listScores(candDir);
  const rows = [];
  for (const c of cands) {
    const slug = stem(c);
    const ref = refs.get(slug);
    if (!ref || resolve(ref) === resolve(c)) continue;
    let candText, cmp;
    try { candText = await readScore(c); cmp = compareScores(await readScore(ref), candText); }
    catch (e) { console.log(`✗ ${slug}: ${e.message}`); continue; }
    let rh = null, rhErr = '';
    try { rh = checkRhythm(candText).summary; } catch (e) { rhErr = e.message; }
    rows.push({ slug, ...cmp, rhythm: rh });
    console.log(`${slug}\n  Takte: Referenz ${cmp.measures.ref}, erkannt ${cmp.measures.cand} (${cmp.measures.missing} fehlen, ${cmp.measures.extra} zusätzlich)`
      + `\n  Noten: ${pct(cmp.notes.recall)} gefunden, ${pct(cmp.notes.precision)} richtig, F1 ${cmp.notes.f1.toFixed(3)}; Tonhöhe allein ${pct(cmp.notes.pitchRecall)}`
      + `\n  Taktlängen-Meldungen im Kandidaten: ${rh ? `${rh.over} zu lang, ${rh.short} zu kurz, ${rh.voice} Stimme zu kurz` : `nicht prüfbar (${rhErr})`}`
      + (cmp.worst.length ? `\n  schwächste Takte: ${cmp.worst.slice(0, 5).map((w) => `${w.ref ?? '–'}/${w.cand ?? '–'} (${w.note || w.f1.toFixed(2)})`).join(', ')}` : ''));
  }
  if (!rows.length) { console.log(`Keine Paare gefunden: Kandidaten in ${candDir} müssen wie die Referenz heißen (<slug>.musicxml oder .mxl).`); return; }
  const mean = (f) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  console.log(`\n${rows.length} Stücke: Ø gefunden ${pct(mean((r) => r.notes.recall))}, Ø richtig ${pct(mean((r) => r.notes.precision))}, Ø F1 ${mean((r) => r.notes.f1).toFixed(3)}`);
  const out = args.opts.json;
  if (out) {
    if (out === true) throw new Error('--json braucht einen Dateinamen');
    await writeFile(out, JSON.stringify(rows.map(({ perMeasure, ...r }) => r), null, 2));
    console.log(`Bericht: ${out}`);
  }
}

// ---------------------------------------------------------------------------------------------
const COMMANDS = { holen, regeln, selbsttest, vergleich };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.cmd || !Object.hasOwn(COMMANDS, args.cmd)) {
    console.log('Aufruf: node tools/pruefstand.mjs holen | regeln | selbsttest | vergleich  (Details im Kopf der Datei)');
    process.exit(1);
  }
  COMMANDS[args.cmd](args).catch((e) => { console.error(e.message || e); process.exit(1); });
}
