/**
 * Korpus-Quelle „Craig Sapp: Joplin und Mozart (Humdrum + Original-Scans)“ – Klavier, gescannte Vorlage.
 *
 * Craig Stuart Sapp hat Scott Joplins Klavierwerke und Mozarts Klaviersonaten im Humdrum-Format (**kern)
 * kodiert und gegen genau die Ausgabe Korrektur gelesen, deren Scan im selben Repo liegt
 * (reference-edition/<name>.pdf: Joplin-Erstdrucke, Alte Mozart-Ausgabe 1878; bei Mozart je Satz
 * zugeschnitten). Der Adapter
 *   1. lädt index.hmd beider Repos (raw.githubusercontent.com) in ctx.cache,
 *   2. geht die Stücke nach Slug sortiert durch (nur „available = Y“, Scan ≤ MAX_SEITEN Seiten),
 *   3. lädt .krn + Scan-PDF und wandelt **kern mit music21 (Python) in MusicXML (partwise),
 *   4. prüft die Umwandlung: Tonhöhen-Anschläge je Takt aus dem **kern selbst gezählt müssen zur
 *      MusicXML passen (sonst wird das Stück verworfen).
 *
 * Lizenz: CC BY-NC-SA 4.0 (LICENSE.txt beider Repos, in jeder Datei !!!YEM) – nicht kommerziell,
 * Weitergabe nur unter gleicher Lizenz. Darum standard: false; nur lokal als Testdaten nutzen.
 * Beethoven-Sonaten (craigsapp/beethoven-piano-sonatas, ebenfalls mit Scans) haben keine Lizenzangabe
 * und sind deshalb nicht dabei.
 *
 * Werkzeug: Python mit music21 (pip install music21). Umgebungsvariable MUSIC21_PYTHON = Pfad zur
 * python(.exe) dieser Umgebung; sonst python3/python aus PATH, falls dort music21 installiert ist.
 * Python läuft mit -I (isoliert), das Umwandlungsskript wird als -c übergeben, die .krn als Argument.
 */

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { parseMusicXML, parseXML } from '../../../src/score/musicxml.js';

const RAW = 'https://raw.githubusercontent.com/craigsapp';

export const quelle = {
  id: 'craigsapp-klavier',
  titel: 'Craig Sapp: Joplin + Mozart-Sonaten (Humdrum, Original-Scans)',
  kurz: 'Sapp-Referenzausgabe',
  url: 'https://github.com/craigsapp/joplin',
  lizenz: 'CC-BY-NC-SA-4.0',
  lizenzUrl: 'https://github.com/craigsapp/mozart-piano-sonatas/blob/master/LICENSE.txt',
  lizenzGeprueft: '17.12.2026: LICENSE.txt in craigsapp/joplin und craigsapp/mozart-piano-sonatas („Licensed with Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0)“), dazu !!!YEM in jeder .krn',
  standard: false,
  stil: 'scan',
  hinweis: 'Klavier: Joplin-Rags/-Walzer (Erstdrucke) und Mozart-Sonatensätze (Alte Mozart-Ausgabe), '
    + 'Referenz aus Craig Sapps **kern per music21 nach MusicXML, Bild = Scan der Vorlage aus dem Repo. '
    + 'Braucht Python mit music21 (Umgebungsvariable MUSIC21_PYTHON). Lizenz nicht kommerziell (CC BY-NC-SA 4.0): nur lokal nutzen.',
};

export const REPOS = [
  { repo: 'joplin', kurz: 'joplin', komponist: 'Scott Joplin' },
  { repo: 'mozart-piano-sonatas', kurz: 'mozart', komponist: 'Wolfgang Amadeus Mozart' },
];

export const MAX_SEITEN = 4;
const MAX_BYTES = 30 * 1024 * 1024;
const TIMEOUT_MS = 3 * 60e3;

// ---------------------------------------------------------------------------------------------
// Verzeichnis
// ---------------------------------------------------------------------------------------------

/** Git-Ref aus CRAIGSAPP_REF (Standard master). */
export function sappRef(env = process.env) {
  const r = env.CRAIGSAPP_REF || 'master';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(r) || r.includes('..')) throw new Error(`CRAIGSAPP_REF ungültig: ${JSON.stringify(r)}`);
  return r;
}

export function rawUrl(repo, ref, rel) {
  if (!/^[a-z0-9-]+$/.test(repo)) throw new Error(`ungültiges Repo: ${repo}`);
  const segs = String(rel).split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) throw new Error(`ungültiger Pfad: ${JSON.stringify(rel)}`);
  return `${RAW}/${repo}/${encodeURIComponent(ref)}/${segs.map(encodeURIComponent).join('/')}`;
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

/**
 * index.hmd lesen: Zeilen „kern/<name>.krn \t <sort> \t <Y|.> \t <pdf> \t <beschreibung>“.
 * @returns {{name:string, pdf:string, beschreibung:string}[]} nur verfügbare Stücke mit Scan
 */
export function parseIndex(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const f = line.split('\t');
    const m = /^kern\/([^/\\]+)\.krn$/.exec(f[0] || '');
    if (!m || f[2] !== 'Y' || !NAME_RE.test(m[1]) || !NAME_RE.test(f[3] || '')) continue;
    const beschreibung = (f[4] || '').replace(/<[^>]*>/g, '').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
    out.push({ name: m[1], pdf: f[3], beschreibung });
  }
  return out;
}

/** Humdrum-Referenzzeilen (!!!KEY: wert). */
export function kernMeta(text) {
  const meta = {};
  for (const m of String(text).matchAll(/^!!!([A-Za-z0-9-]+)[^:]*:\s*(.*)$/gm)) if (!(m[1] in meta)) meta[m[1]] = m[2].trim();
  return meta;
}

const ENT = { auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', amp: '&', eacute: 'é', egrave: 'è' };
const entities = (s) => String(s ?? '').replace(/&([A-Za-z]+);/g, (x, n) => ENT[n] ?? x).replace(/<[^>]*>/g, '');

export function slugTeil(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// ---------------------------------------------------------------------------------------------
// Prüfung der Umwandlung: Anschläge je Takt aus **kern zählen (spine-genau)
// ---------------------------------------------------------------------------------------------

/**
 * Tonhöhen-Anschläge (ohne Pausen, ohne Haltebogen-Fortsetzungen) je Takt in den **kern-Spuren.
 * Spine-Teilungen (*^, *v, *+, *-) werden mitgeführt. Takt-Trenner: Zeilen, die mit „=“ beginnen.
 * @returns {number[]}
 */
export function kernAnschlaege(text) {
  let kern = null;
  const per = [];
  let cur = 0, seen = false;
  for (const l of String(text).split(/\r?\n/)) {
    if (!l || l.startsWith('!')) continue;
    const f = l.split('\t');
    if (l.startsWith('**')) { kern = f.map((x) => x === '**kern'); continue; }
    if (!kern) continue;
    if (l.startsWith('*')) {
      const next = [];
      for (let i = 0; i < f.length; i++) {
        if (f[i] === '*^') next.push(kern[i], kern[i]);
        else if (f[i] === '*v') { next.push(kern[i]); while (f[i + 1] === '*v') i++; }
        else if (f[i] === '*-') { /* Spur endet */ }
        else if (f[i] === '*+') next.push(kern[i], false);
        else next.push(kern[i]);
      }
      kern = next;
      continue;
    }
    if (l.startsWith('=')) { if (seen || cur) per.push(cur); cur = 0; seen = true; continue; }
    f.forEach((tok, i) => {
      if (!kern[i] || tok === '.') return;
      for (const n of tok.split(' ')) if (/[a-gA-G]/.test(n) && !/r/.test(n) && !/[_\]]/.test(n)) cur++;
    });
  }
  if (cur) per.push(cur);
  return per;
}

/** Dasselbe aus MusicXML (alle Stimmen, Haltebogen-Enden nicht gezählt). */
export function xmlAnschlaege(text) {
  const root = parseXML(text);
  const score = root.name === 'score-partwise' ? root : root.children?.find((c) => c.name === 'score-partwise');
  const per = [];
  for (const p of (score?.children || []).filter((c) => c.name === 'part')) {
    p.children.filter((c) => c.name === 'measure').forEach((m, i) => {
      let n = 0;
      for (const note of m.children.filter((c) => c.name === 'note')) {
        if (!note.children.some((c) => c.name === 'pitch')) continue;
        const ties = note.children.filter((c) => c.name === 'tie').map((t) => t.attrs.type);
        if (ties.includes('stop')) continue;
        n++;
      }
      per[i] = (per[i] || 0) + n;
    });
  }
  return per.map((x) => x || 0);
}

/** Summen vergleichen; Takte können durch Auftakt-Behandlung verschoben sein. */
export function anschlaegeVergleich(kernPer, xmlPer) {
  const a = kernPer.reduce((s, x) => s + x, 0), b = xmlPer.reduce((s, x) => s + x, 0);
  let abweichend = 0;
  for (let i = 0; i < Math.max(kernPer.length, xmlPer.length); i++) if ((kernPer[i] || 0) !== (xmlPer[i] || 0)) abweichend++;
  return { kern: a, xml: b, abweichendeTakte: abweichend, ok: a > 0 && Math.abs(a - b) <= Math.max(2, a * 0.005) };
}

export function pdfSeiten(bytes) {
  const s = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  if (!s.startsWith('%PDF')) return 0;
  const n = (s.match(/\/Type\s*\/Page(?![A-Za-z])/g) || []).length;
  if (n) return n;
  const c = [...s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  return c.length ? Math.max(...c) : 0;
}

// ---------------------------------------------------------------------------------------------
// Python + music21
// ---------------------------------------------------------------------------------------------

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

/** Python-Kandidaten: MUSIC21_PYTHON, dann python3/python im PATH. */
export function pythonKandidaten(env = process.env, platform = process.platform) {
  const c = [];
  if (env.MUSIC21_PYTHON) c.push(env.MUSIC21_PYTHON);
  const names = platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) if (dir) for (const n of names) c.push(join(dir, n));
  return c;
}

function run(file, args, { timeoutMs = TIMEOUT_MS, env } = {}) {
  return new Promise((res, rej) => {
    const child = spawn(file, args, { shell: false, windowsHide: true, env: { ...(env || process.env), PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
      else child.kill('SIGKILL');
    }, timeoutMs);
    const onData = (d) => { if (out.length < 200_000) out += String(d); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { clearTimeout(timer); rej(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) rej(new Error(`music21 hat nach ${Math.round(timeoutMs / 1000)} s nicht geantwortet`));
      else res({ code, out });
    });
  });
}

const PY_VERSION = 'import music21,sys; print("music21", music21.__version__)';
const PY_CONVERT = [
  'import sys',
  'from music21 import converter',
  's = converter.parse(sys.argv[1], format="humdrum")',
  's.write("musicxml", fp=sys.argv[2])',
  'print("ok")',
].join('\n');

/**
 * Python mit music21 finden und eine Umwandlungsfunktion liefern, oder null (mit Grund in .fehler).
 * @returns {Promise<{version:string, python:string, umwandeln:(krnPath:string, xmlPath:string)=>Promise<void>}|{fehler:string}>}
 */
export async function music21Konverter(env = process.env, platform = process.platform) {
  if (env.MUSIC21_PYTHON && (!isAbsolute(env.MUSIC21_PYTHON) || !isFile(env.MUSIC21_PYTHON))) return { fehler: `MUSIC21_PYTHON zeigt auf keine Datei: ${env.MUSIC21_PYTHON}` };
  const tried = [];
  for (const py of pythonKandidaten(env, platform)) {
    if (!isFile(py)) continue;
    let r;
    try { r = await run(py, ['-I', '-c', PY_VERSION], { timeoutMs: 60e3, env }); } catch (e) { tried.push(`${py}: ${e.message}`); continue; }
    const m = /music21 (\S+)/.exec(r.out);
    if (r.code !== 0 || !m) { tried.push(`${py}: kein music21`); continue; }
    return {
      version: `music21 ${m[1]}`, python: py,
      async umwandeln(krnPath, xmlPath) {
        const res = await run(py, ['-I', '-c', PY_CONVERT, krnPath, xmlPath], { env });
        if (res.code !== 0 || !isFile(xmlPath)) {
          const last = res.out.trim().split(/\r?\n/).slice(-1)[0] || '';
          throw new Error(`music21 (Code ${res.code}): ${last.slice(0, 300)}`);
        }
      },
    };
  }
  return { fehler: `kein Python mit music21 gefunden${tried.length ? ` (${tried.join('; ')})` : ''}` };
}

export const HINWEIS = 'craigsapp-klavier liefert nichts: Python mit music21 fehlt. Einrichten (Windows): '
  + 'py -3.12 -m venv %LOCALAPPDATA%\\music21-venv && %LOCALAPPDATA%\\music21-venv\\Scripts\\pip install music21 && '
  + 'setx MUSIC21_PYTHON %LOCALAPPDATA%\\music21-venv\\Scripts\\python.exe (Linux: venv, pip install music21, MUSIC21_PYTHON=<venv>/bin/python).';

// ---------------------------------------------------------------------------------------------
// Laden
// ---------------------------------------------------------------------------------------------

async function atomicWrite(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

async function cached(path, fetchImpl, url) {
  if (isFile(path)) return readFile(path);
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(60e3), redirect: 'follow' });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} für ${url}`), { status: res.status });
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > MAX_BYTES) throw new Error(`zu groß: ${url}`);
  await atomicWrite(path, buf);
  return Buffer.from(buf);
}

export async function* holen(ctx) {
  const log = ctx.log || (() => {});
  const k = await music21Konverter();
  if (k.fehler) { log(`craigsapp-klavier: ${k.fehler}. ${HINWEIS}`); return; }
  log(`craigsapp-klavier: ${k.version} (${k.python})`);
  yield* holenMit(ctx, { konverter: k });
}

/**
 * @param {{cache:string, fetch?:Function, log?:Function, max?:number, maxSeiten?:number}} ctx
 * @param {{konverter:{version:string, umwandeln:(krn:string, xml:string)=>Promise<void>}, env?:object}} o
 */
export async function* holenMit(ctx, { konverter, env = process.env }) {
  const log = ctx.log || (() => {});
  const fetchImpl = ctx.fetch || globalThis.fetch;
  const max = Number.isFinite(ctx.max) && ctx.max > 0 ? Math.floor(ctx.max) : Infinity;
  const maxSeiten = Number.isFinite(ctx.maxSeiten) && ctx.maxSeiten > 0 ? ctx.maxSeiten : MAX_SEITEN;
  const ref = sappRef(env);
  const vdir = konverter.version.toLowerCase().replace(/[^a-z0-9.]+/g, '-');

  const reihe = [];
  for (const r of REPOS) {
    const dir = join(ctx.cache, ref, r.repo);
    for (const d of ['index', 'kern', 'pdf', join('export', vdir)]) await mkdir(join(dir, d), { recursive: true });
    let idx;
    try { idx = parseIndex((await cached(join(dir, 'index', 'index.hmd'), fetchImpl, rawUrl(r.repo, ref, 'index.hmd'))).toString('utf8')); } catch (e) {
      log(`craigsapp-klavier: Verzeichnis ${r.repo} nicht ladbar (${e.message})`); continue;
    }
    for (const e of idx) reihe.push({ ...e, r, dir, slug: `${r.kurz}-${slugTeil(e.name)}` });
  }
  reihe.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  log(`craigsapp-klavier: ${reihe.length} Stücke mit Scan, höchstens ${max === Infinity ? 'alle' : max}, ≤ ${maxSeiten} Seiten`);

  let geliefert = 0;
  const skip = { seiten: 0, fehler: 0 };
  for (const e of reihe) {
    if (geliefert >= max) break;
    const infoPath = join(e.dir, 'export', vdir, `${e.name}.json`);
    const xmlPath = join(e.dir, 'export', vdir, `${e.name}.musicxml`);
    const krnPath = join(e.dir, 'kern', `${e.name}.krn`);
    const kernUrl = rawUrl(e.r.repo, ref, `kern/${e.name}.krn`);
    let info = null;
    try { info = JSON.parse(await readFile(infoPath, 'utf8')); } catch { /* neu */ }
    let pdf;
    try { pdf = new Uint8Array(await cached(join(e.dir, 'pdf', `${e.pdf}.pdf`), fetchImpl, rawUrl(e.r.repo, ref, `reference-edition/${e.pdf}.pdf`))); } catch (err) {
      log(`✗ ${e.slug}: Scan nicht ladbar (${err.message})`); skip.fehler++; continue;
    }
    const seiten = pdfSeiten(pdf);
    if (seiten > maxSeiten) { skip.seiten++; continue; }
    if (!info) {
      let krn;
      try { krn = (await cached(krnPath, fetchImpl, kernUrl)).toString('utf8'); } catch (err) { log(`✗ ${e.slug}: ${err.message}`); skip.fehler++; continue; }
      const meta = kernMeta(krn);
      try { await konverter.umwandeln(krnPath, xmlPath); } catch (err) { log(`✗ ${e.slug}: ${err.message}`); skip.fehler++; continue; }
      const xml = await readFile(xmlPath, 'utf8');
      let takte = 0, cmp = null, grund = null;
      try {
        if (!/<score-partwise\b/.test(xml.slice(0, 5000))) throw new Error('kein partwise-MusicXML');
        takte = parseMusicXML(xml).measures.length;
        cmp = anschlaegeVergleich(kernAnschlaege(krn), xmlAnschlaege(xml));
        if (!cmp.ok) throw new Error(`Umwandlung unvollständig: ${cmp.kern} Anschläge im **kern, ${cmp.xml} in der MusicXML`);
      } catch (err) { grund = err.message; log(`✗ ${e.slug}: ${grund}`); }
      const satz = [meta.OMV && `Satz ${meta.OMV}`, entities(meta.OMD)].filter(Boolean).join(': ');
      info = {
        status: grund ? 'fehler' : 'ok', grund, slug: e.slug, werkzeug: konverter.version, takte, anschlaege: cmp,
        titel: [entities(meta.OTL) || e.beschreibung || e.name, satz].filter(Boolean).join(' – '),
        komponist: e.r.komponist, lizenz: meta.YEM || null, vorlage: entities(meta.YOR || meta.LOR || '') || null,
      };
      await atomicWrite(infoPath, JSON.stringify(info, null, 2) + '\n');
    }
    if (info.status !== 'ok') { skip.fehler++; continue; }
    let musicxml;
    try { musicxml = await readFile(xmlPath, 'utf8'); } catch { log(`✗ ${e.slug}: Cache unvollständig`); skip.fehler++; continue; }
    geliefert++;
    yield {
      basis: e.slug,
      variante: 'original-scan',
      titel: info.titel,
      komponist: info.komponist,
      url: kernUrl,
      musicxml,
      pdf,
      bilder: undefined,
      merkmale: undefined,
      imslp: undefined,
      werkzeug: info.werkzeug,
      seiten,
    };
  }
  log(`craigsapp-klavier: ${geliefert} geliefert; übersprungen: ${skip.seiten} zu lang, ${skip.fehler} Fehler`);
}
