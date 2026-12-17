/**
 * Korpus-Quelle „OpenScore Lieder“ (CC0): Lieder mit Klavier, Referenz-MusicXML + PDF aus MuseScore.
 *
 * Das GitHub-Spiegelarchiv github.com/OpenScore/Lieder enthält rund 1 350 Lieder als MuseScore-3-Dateien
 * (.mscx), jede nach einem IMSLP-Scan abgeschrieben und von einem Korrektur-Team geprüft. Zeilen- und
 * Seitenumbrüche der Vorlage sind in den Dateien eingetragen. Dieser Adapter
 *   1. lädt das Verzeichnis (data/corpus_conversion.json) und die Metadaten (data/scores.yaml) von
 *      raw.githubusercontent.com in ctx.cache,
 *   2. geht die Lieder nach Slug sortiert durch und nimmt nur Sätze mit Klavier, die höchstens
 *      MAX_SEITEN Seiten lang sind,
 *   3. lädt je Lied die .mscx und lässt MuseScore daraus MusicXML (partwise), PDF und die
 *      Taktpositionen (.mpos) erzeugen – ein MuseScore-Aufruf je Lied (Stapelauftrag „-j“).
 * Ergebnisse liegen danach im Cache (je MuseScore-Version getrennt); ein zweiter Lauf braucht weder
 * Netz noch MuseScore.
 *
 * MuseScore finden: Umgebungsvariable MSCORE (Pfad zu MuseScore4.exe / MuseScore3.exe / mscore /
 * AppRun einer entpackten AppImage), sonst die üblichen Installationsorte. Fehlt MuseScore, liefert der
 * Adapter nichts und sagt, was zu tun ist.
 *
 * Empfehlung: MuseScore 3.6.2 – damit wurden die Dateien gesetzt; die Seiten entsprechen dann der
 * Seitenaufteilung der IMSLP-Vorlage. MuseScore 4 geht auch, setzt aber neu (meist mehr Seiten).
 *
 * Linux ohne Bildschirm: MuseScore 4 läuft mit QT_QPA_PLATFORM=offscreen + MU_QT_QPA_PLATFORM=offscreen
 * (setzt der Adapter selbst), die 3.6.2-AppImage kennt nur xcb und braucht xvfb-run (wird genutzt, wenn
 * vorhanden). AppImages ohne FUSE vorher einmal entpacken: „./MuseScore….AppImage --appimage-extract“,
 * dann MSCORE=…/squashfs-root/AppRun.
 *
 * Heruntergeladene Dateien gelten als nicht vertrauenswürdig: Pfade aus dem Verzeichnis werden
 * geprüft, Dateinamen im Cache bestehen nur aus der numerischen Score-ID, MuseScore bekommt Kopien
 * mit festen ASCII-Namen in einem eigenen Arbeitsordner.
 */

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { extractMxl, parseMusicXML } from '../../../src/score/musicxml.js';

const REPO = 'OpenScore/Lieder';
const RAW = `https://raw.githubusercontent.com/${REPO}`;

export const quelle = {
  id: 'openscore-lieder',
  titel: 'OpenScore Lieder',
  kurz: 'OpenScore Lieder, MuseScore',
  url: 'https://github.com/OpenScore/Lieder',
  lizenz: 'CC0-1.0',
  lizenzUrl: 'https://github.com/OpenScore/Lieder/blob/main/LICENSE.txt',
  lizenzGeprueft: '17.12.2026: LICENSE.txt im Repo (CC0 1.0 Universal), README „released under Creative Commons Zero (CC0)“, metaTag copyright „OpenScore (CC0)“ in den .mscx',
  standard: true,
  stil: 'engraved',
  hinweis: 'Lieder (Gesang + Klavier) aus dem OpenScore-Lieder-Korpus, nach IMSLP-Scans abgeschrieben und '
    + 'korrekturgelesen; MusicXML + PDF werden lokal mit MuseScore erzeugt (Umgebungsvariable MSCORE, '
    + 'empfohlen MuseScore 3.6.2 für die Seitenaufteilung der Vorlage). Nur Sätze mit Klavier, höchstens 4 Seiten. '
    + 'Der Original-Scan steht unter „imslp“.',
};

/** Höchstzahl Seiten je Stück (ctx.maxSeiten überschreibt). */
export const MAX_SEITEN = 4;
/** Größte akzeptierte Download-Größe (Bytes). */
const MAX_BYTES = 30 * 1024 * 1024;
/** Zeitlimit je MuseScore-Aufruf. */
const MSCORE_TIMEOUT_MS = 3 * 60e3;

// ---------------------------------------------------------------------------------------------
// Verzeichnis und Metadaten
// ---------------------------------------------------------------------------------------------

/** Git-Ref (Branch, Tag oder Commit) aus OPENSCORE_LIEDER_REF, Standard „main“. */
export function liedRef(env = process.env) {
  const r = env.OPENSCORE_LIEDER_REF || 'main';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(r) || r.includes('..')) throw new Error(`OPENSCORE_LIEDER_REF ungültig: ${JSON.stringify(r)}`);
  return r;
}

/** Relativen Repo-Pfad zu einer raw-URL machen (jedes Segment kodiert, keine ./..-Segmente). */
export function rawUrl(ref, relPath) {
  const segs = String(relPath).split('/');
  if (!segs.length || segs.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) throw new Error(`ungültiger Pfad: ${JSON.stringify(relPath)}`);
  return `${RAW}/${encodeURIComponent(ref)}/${segs.map(encodeURIComponent).join('/')}`;
}

/**
 * data/corpus_conversion.json lesen: [{in: "../scores/<Komponist>/<Satz>/<Lied>/lc<id>.mscx", …}].
 * Ungültige Einträge werden übersprungen.
 * @returns {{id:string, pfad:string, komponist:string, satz:string, lied:string}[]}
 */
export function parseCorpusList(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error('corpus_conversion.json: Liste erwartet');
  const out = [];
  const seen = new Set();
  for (const e of list) {
    const m = typeof e?.in === 'string' && /^\.\.\/scores\/([^/\\]+)\/([^/\\]+)\/([^/\\]+)\/lc(\d{1,12})\.mscx$/.exec(e.in);
    if (!m) continue;
    const [, komponist, satz, lied, id] = m;
    if ([komponist, satz, lied].some((s) => s === '.' || s === '..') || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, pfad: `scores/${komponist}/${satz}/${lied}/lc${id}.mscx`, komponist, satz, lied });
  }
  return out;
}

/**
 * Mögliche Repo-Pfade eines Lieds. Das Verzeichnis (corpus_conversion.json) ist nicht ganz aktuell:
 * einige Ordner wurden umbenannt (z. B. „Hensel,_Fanny_(Mendelssohn)“ → „Hensel,_Fanny“,
 * „…_-_aka_Claribel“ weggefallen). Darum: Pfad laut Verzeichnis, laut scores.yaml, dann mit
 * gekürztem Komponisten-Ordner.
 * @returns {string[]}
 */
export function kandidatenPfade(e, yamlPath) {
  const out = [e.pfad];
  if (typeof yamlPath === 'string' && /^[^/\\]+\/[^/\\]+\/[^/\\]+$/.test(yamlPath)) out.push(`scores/${yamlPath}/lc${e.id}.mscx`);
  const kurz = (k) => k.replace(/_\([^)]*\)$/, '').replace(/_-_aka_.*$/, '');
  for (const p of [...out]) {
    const [, komp, ...rest] = p.split('/');
    const k = kurz(komp);
    if (k && k !== komp) out.push(['scores', k, ...rest].join('/'));
  }
  return [...new Set(out)].filter((p) => p.split('/').every((seg) => seg && seg !== '.' && seg !== '..'));
}

/** YAML-Skalar aus scores.yaml (nur 'einfach', "doppelt" oder roh). */
function yamlScalar(v) {
  v = v.trim();
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  return v;
}

/**
 * data/scores.yaml lesen (flache Struktur: „<id>:“ und darunter „  schlüssel: wert“).
 * @returns {Map<string, Record<string,string>>}
 */
export function parseScoresYaml(text) {
  const map = new Map();
  let cur = null;
  for (const line of String(text).split(/\r?\n/)) {
    let m = /^(\d{1,12}):\s*$/.exec(line);
    if (m) { cur = {}; map.set(m[1], cur); continue; }
    m = /^ {2}([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (m && cur) cur[m[1]] = yamlScalar(m[2]);
  }
  return map;
}

/** IMSLP-Dateinummer aus „#412044“ bzw. „IMSLP #10602“. */
export function imslpNummer(s) {
  const m = /#\s*(\d{2,8})\b/.exec(String(s ?? '')) || /ReverseLookup\/(\d{2,8})\b/.exec(String(s ?? ''));
  return m ? m[1] : null;
}

const UMLAUT = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', å: 'a' };

/** Text → slug-Teil [a-z0-9-]. */
export function slugTeil(s, maxLen = 60) {
  let t = String(s).replace(/[äöüÄÖÜßæœøå]/g, (c) => UMLAUT[c]);
  t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  t = t.replace(/[’'`´]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (t.length > maxLen) {
    t = t.slice(0, maxLen);
    const cut = t.lastIndexOf('-');
    if (cut > maxLen / 2) t = t.slice(0, cut);
    t = t.replace(/-+$/, '');
  }
  return t;
}

/** „Schubert,_Franz“ → { nach: 'schubert', name: 'Franz Schubert' } */
export function komponistName(ordner) {
  const [nach, ...vor] = String(ordner).replace(/_\([^)]*\)$/, '').replace(/_-_aka_.*$/, '').split(',');
  const clean = (x) => x.replace(/_/g, ' ').trim();
  return { nach: clean(nach), name: [clean(vor.join(',')), clean(nach)].filter(Boolean).join(' ') };
}

/** Ordnername → lesbarer Titel („05_Der_Lindenbaum“ → „05 Der Lindenbaum“). */
const ordnerTitel = (s) => String(s).replace(/_/g, ' ').trim();

/**
 * Basis-Slugs für alle Einträge, eindeutig über den ganzen Korpus (unabhängig von ctx.max):
 * „lieder-<nachname>-<lied>“, bei Gleichstand mit Satz, danach mit ID.
 * @returns {Map<string,string>} id → slug
 */
export function liedSlugs(eintraege) {
  const kurz = (e) => `lieder-${slugTeil(komponistName(e.komponist).nach, 24)}-${slugTeil(e.lied, 50)}`;
  const mitSatz = (e) => e.satz === '_' ? kurz(e) : `lieder-${slugTeil(komponistName(e.komponist).nach, 24)}-${slugTeil(e.satz, 30)}-${slugTeil(e.lied, 40)}`;
  const zaehle = (f) => { const c = new Map(); for (const e of eintraege) c.set(f(e), (c.get(f(e)) || 0) + 1); return c; };
  const c1 = zaehle(kurz), c2 = zaehle(mitSatz);
  const out = new Map();
  for (const e of eintraege) {
    let s = kurz(e);
    if (c1.get(s) > 1) s = mitSatz(e);
    if (c1.get(kurz(e)) > 1 && c2.get(s) > 1) s = `${s}-${e.id}`;
    out.set(e.id, s.replace(/-+/g, '-'));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// .mscx ansehen (ohne MuseScore)
// ---------------------------------------------------------------------------------------------

const xmlText = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

/**
 * Das Nötigste aus einer MuseScore-Datei: Klavier dabei? Wie viele Seitenumbrüche (aus der Vorlage)?
 * @returns {{klavier:boolean, instrumente:string[], seitenumbrueche:number, zeilenumbrueche:number, meta:Record<string,string>}}
 */
export function mscxInfo(text) {
  const s = String(text);
  if (!/<museScore\b/.test(s.slice(0, 2000))) throw new Error('keine MuseScore-Datei');
  const instrumente = [...s.matchAll(/<instrumentId>([^<]{1,80})<\/instrumentId>/g)].map((m) => m[1].trim());
  const namen = [...s.matchAll(/<(?:trackName|longName)>([^<]{1,80})</g)].map((m) => m[1].trim());
  const klavier = instrumente.some((i) => /^keyboard\.piano\b|^keyboard\.grand-piano\b/.test(i))
    || /<Instrument id="(?:grand-)?piano"/.test(s)
    || namen.some((n) => /^(piano|pianoforte|klavier|pf\.?)$/i.test(n));
  const seitenumbrueche = (s.match(/<LayoutBreak>\s*<subtype>page<\/subtype>/g) || []).length;
  const zeilenumbrueche = (s.match(/<LayoutBreak>\s*<subtype>line<\/subtype>/g) || []).length;
  const meta = {};
  for (const m of s.matchAll(/<metaTag name="([A-Za-z]{1,40})">([^<]{0,500})<\/metaTag>/g)) meta[m[1]] = xmlText(m[2]);
  return { klavier, instrumente, seitenumbrueche, zeilenumbrueche, meta };
}

/** Seitenzahl einer PDF (Seitenobjekte zählen; MuseScore/Qt schreiben sie unkomprimiert). */
export function pdfSeiten(bytes) {
  const s = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  if (!s.startsWith('%PDF')) return 0;
  return (s.match(/\/Type\s*\/Page(?![A-Za-z])/g) || []).length;
}

/** MuseScore-Taktpositionen (.mpos): Takte und Seiten. */
export function mposInfo(text) {
  const pages = [...String(text).matchAll(/<element\b[^>]*\bpage="(\d+)"/g)].map((m) => Number(m[1]));
  return { takte: pages.length, seiten: pages.length ? Math.max(...pages) + 1 : 0 };
}

// ---------------------------------------------------------------------------------------------
// MuseScore finden und starten
// ---------------------------------------------------------------------------------------------

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

/** Kandidaten für MuseScore: MSCORE zuerst, dann übliche Orte. */
export function mscoreKandidaten(env = process.env, platform = process.platform) {
  const c = [];
  if (env.MSCORE) c.push(env.MSCORE);
  if (platform === 'win32') {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')].filter(Boolean)) {
      c.push(join(base, 'MuseScore 4', 'bin', 'MuseScore4.exe'), join(base, 'MuseScore 3', 'bin', 'MuseScore3.exe'));
    }
  } else if (platform === 'darwin') {
    c.push('/Applications/MuseScore 4.app/Contents/MacOS/mscore', '/Applications/MuseScore 3.app/Contents/MacOS/mscore');
  }
  const names = platform === 'win32' ? ['MuseScore4.exe', 'MuseScore3.exe'] : ['mscore', 'mscore4portable', 'mscore3', 'musescore', 'musescore4', 'musescore3', 'mscore-portable'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (dir) for (const n of names) c.push(join(dir, n));
  }
  return c;
}

/** MuseScore-Pfad oder null. Ein gesetztes MSCORE, das nicht existiert, ist ein Fehler (kein stilles Ausweichen). */
export function findMscore(env = process.env, platform = process.platform) {
  if (env.MSCORE) {
    if (!isAbsolute(env.MSCORE)) throw new Error(`MSCORE muss ein vollständiger Pfad sein (bekommen: ${env.MSCORE})`);
    if (!isFile(env.MSCORE)) throw new Error(`MSCORE zeigt auf keine Datei: ${env.MSCORE}`);
    return env.MSCORE;
  }
  return mscoreKandidaten(env, platform).find(isFile) || null;
}

function findInPath(name, env = process.env) {
  for (const dir of (env.PATH ?? '').split(delimiter)) if (dir && isFile(join(dir, name))) return join(dir, name);
  return null;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
  } else child.kill('SIGKILL');
}

/** Programm starten, Ausgabe sammeln. @returns {Promise<{code:number|null, out:string}>} */
function run(file, args, { env, cwd, timeoutMs = MSCORE_TIMEOUT_MS } = {}) {
  return new Promise((res, rej) => {
    const child = spawn(file, args, { shell: false, windowsHide: true, env, cwd });
    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const onData = (d) => { if (out.length < 200_000) out += String(d); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { clearTimeout(timer); rej(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) rej(new Error(`MuseScore hat nach ${Math.round(timeoutMs / 1000)} s nicht geantwortet und wurde abgebrochen`));
      else res({ code, out });
    });
  });
}

/**
 * Startvarianten für MuseScore. Unter Linux ohne Bildschirm zuerst „offscreen“ (MuseScore 4), dann
 * xvfb-run (MuseScore 3, dessen AppImage nur xcb kann).
 */
export function startVarianten(exe, env = process.env, platform = process.platform) {
  const base = { ...env };
  if (platform !== 'win32' && (!base.LANG || /^(C|POSIX)$/.test(base.LANG))) base.LANG = 'C.UTF-8';
  if (/\.AppImage$/i.test(exe) && !existsSync('/dev/fuse')) base.APPIMAGE_EXTRACT_AND_RUN = '1';
  const headless = platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
  if (!headless) return [{ name: 'direkt', file: exe, prefix: [], env: base }];
  const v = [{ name: 'offscreen', file: exe, prefix: [], env: { ...base, QT_QPA_PLATFORM: 'offscreen', MU_QT_QPA_PLATFORM: 'offscreen' } }];
  const xvfb = findInPath('xvfb-run', env);
  if (xvfb) v.push({ name: 'xvfb-run', file: xvfb, prefix: ['-a', exe], env: base });
  return v;
}

/**
 * MuseScore prüfen (Version lesen) und eine Umwandlungsfunktion liefern.
 * @returns {Promise<{version:string, exe:string, modus:string, umwandeln:(mscxPath:string, outBase:string)=>Promise<void>}>}
 */
export async function mscoreKonverter(exe, { env = process.env, platform = process.platform, log = () => {} } = {}) {
  const fehler = [];
  for (const v of startVarianten(exe, env, platform)) {
    let r;
    try { r = await run(v.file, [...v.prefix, '-v'], { env: v.env, timeoutMs: 60e3 }); } catch (e) { fehler.push(`${v.name}: ${e.message}`); continue; }
    const m = /MuseScore\s*(\d)\S*\s+(\d+\.\d+(?:\.\d+)?)/.exec(r.out);
    if (r.code !== 0) { fehler.push(`${v.name}: Code ${r.code}${r.out ? ` – ${r.out.trim().split(/\r?\n/).slice(-1)[0].slice(0, 200)}` : ''}`); continue; }
    // Ohne Versionszeile (z. B. Windows-GUI-Programm ohne Konsole) die Hauptversion aus dem Dateinamen raten
    const version = m ? `MuseScore ${m[2]}` : `MuseScore ${/MuseScore[ _-]?(\d)/i.exec(exe)?.[1] ?? 'unbekannt'}`;
    return {
      version, exe, modus: v.name,
      async umwandeln(mscxPath, outBase) {
        // Ein Stapelauftrag erzeugt alle drei Dateien mit einem Programmstart.
        const job = [{ in: mscxPath, out: [`${outBase}.musicxml`, `${outBase}.pdf`, `${outBase}.mpos`] }];
        const jobPath = `${outBase}.job.json`;
        await writeFile(jobPath, JSON.stringify(job));
        const res = await run(v.file, [...v.prefix, '-j', jobPath], { env: v.env });
        for (const ext of ['.musicxml', '.pdf', '.mpos']) {
          if (!isFile(outBase + ext)) {
            const last = res.out.trim().split(/\r?\n/).filter((l) => !/^\/lib|findlib|fallback|dbus|DBus|XDG_RUNTIME/.test(l)).slice(-2).join(' | ');
            throw new Error(`MuseScore (Code ${res.code}) hat ${ext} nicht erzeugt${last ? `: ${last.slice(0, 300)}` : ''}`);
          }
        }
      },
    };
  }
  throw new Error(`MuseScore unter ${exe} ließ sich nicht starten (${fehler.join('; ')})`);
}

export const MSCORE_HINWEIS = 'MuseScore nicht gefunden – openscore-lieder setzt keinen MuseScore-Druck. Für den Druck mit den Seitenumbrüchen der Vorlage: MuseScore installieren '
  + '(empfohlen 3.6.2: github.com/musescore/MuseScore/releases/tag/v3.6.2; MuseScore 4 geht auch) und die '
  + 'Umgebungsvariable MSCORE auf das Programm setzen, z. B. Windows: setx MSCORE "C:\\Program Files\\MuseScore 3\\bin\\MuseScore3.exe", '
  + 'Linux: AppImage mit --appimage-extract entpacken, MSCORE=<ordner>/squashfs-root/AppRun.';

// ---------------------------------------------------------------------------------------------
// Laden
// ---------------------------------------------------------------------------------------------

async function atomicWrite(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

async function download(fetchImpl, url) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(60e3), redirect: 'follow' });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} für ${url}`), { status: res.status });
  const len = Number(res.headers?.get?.('content-length') || 0);
  if (len > MAX_BYTES) throw new Error(`zu groß (${len} Bytes): ${url}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > MAX_BYTES) throw new Error(`zu groß (${buf.byteLength} Bytes): ${url}`);
  return buf;
}

/** Datei aus dem Cache oder einmal laden. */
async function cached(path, fetchImpl, url) {
  if (isFile(path)) return readFile(path);
  const buf = await download(fetchImpl, url);
  await atomicWrite(path, buf);
  return Buffer.from(buf);
}

/** Ordnername für eine MuseScore-Version im Cache. */
const versionOrdner = (v) => v.toLowerCase().replace(/[^a-z0-9.]+/g, '-');

/**
 * Lieder liefern (siehe Kopf). ctx = { cache, tmp, fetch, log, max, maxSeiten? }
 */
export async function* holen(ctx) {
  const log = ctx.log || (() => {});
  let exe;
  try { exe = findMscore(); } catch (e) { log(`openscore-lieder: ${e.message}`); return; }
  if (!exe) {
    log(MSCORE_HINWEIS);
    log('openscore-lieder: ohne MuseScore – nehme die MusicXML-Exporte aus dem Repo (ohne PDF, nur gerenderte Verovio-Fassungen).');
    yield* holenRepoMxl(ctx);
    return;
  }
  let konverter;
  try { konverter = await mscoreKonverter(exe, { log }); } catch (e) {
    log(`openscore-lieder: ${e.message}. ${MSCORE_HINWEIS}`);
    log('openscore-lieder: weiche auf die MusicXML-Exporte aus dem Repo aus (ohne PDF, nur gerenderte Verovio-Fassungen).');
    yield* holenRepoMxl(ctx);
    return;
  }
  log(`openscore-lieder: ${konverter.version} (${konverter.modus}) – ${exe}`);
  if (!/^3\b/.test(konverter.version.replace(/^MuseScore\s*/, ''))) log('openscore-lieder: Hinweis – mit MuseScore 4 weicht die Seitenaufteilung von der Vorlage ab (3.6.2 hält sie ein).');
  yield* holenMit(ctx, { konverter });
}

/**
 * Ein Lied ansehen und (wenn passend) mit MuseScore umwandeln. MusicXML + PDF landen bei Erfolg im Cache
 * (auch wenn das Stück für das aktuelle Seitenlimit zu lang ist), das Ergebnis steht in <base>.json.
 * @returns {Promise<object|null>} Info für <base>.json; null bei vorübergehendem Fehler (nicht merken)
 */
async function bearbeiten({ e, m, mscx, url, base, konverter, workRoot, maxSeiten, log }) {
  let mi;
  try { mi = mscxInfo(mscx); } catch (err) { log(`✗ ${e.slug}: ${err.message}`); return { status: 'fehler', grund: err.message, url }; }
  const seitenVorlage = mi.seitenumbrueche + 1;
  if (!mi.klavier) return { status: 'kein-klavier', slug: e.slug, url, instrumente: mi.instrumente };
  if (seitenVorlage > maxSeiten) return { status: 'zu-lang', slug: e.slug, url, seitenVorlage };
  const work = join(workRoot, e.id);
  await mkdir(work, { recursive: true });
  try {
    const inPath = join(work, 'in.mscx');
    await writeFile(inPath, mscx);
    const t0 = Date.now();
    try { await konverter.umwandeln(inPath, join(work, 'out')); } catch (err) { log(`✗ ${e.slug}: ${err.message}`); return null; }
    const sekunden = Math.round((Date.now() - t0) / 100) / 10;
    const xml = await readFile(join(work, 'out.musicxml'), 'utf8');
    const pdf = await readFile(join(work, 'out.pdf'));
    const mpos = mposInfo(await readFile(join(work, 'out.mpos'), 'utf8'));
    const seiten = pdfSeiten(pdf) || mpos.seiten;
    let takte = 0;
    try {
      if (!/<score-partwise\b/.test(xml.slice(0, 5000))) throw new Error('kein partwise-MusicXML');
      takte = parseMusicXML(xml).measures.length;
      if (!takte) throw new Error('MusicXML ohne Takte');
    } catch (err) {
      log(`✗ ${e.slug}: ${err.message}`);
      return { status: 'fehler', grund: err.message, url, werkzeug: konverter.version };
    }
    if (mpos.takte && takte !== mpos.takte) log(`! ${e.slug}: MusicXML hat ${takte} Takte, MuseScore-Satz ${mpos.takte}`);
    await atomicWrite(`${base}.musicxml`, xml);
    await atomicWrite(`${base}.pdf`, pdf);
    return {
      status: 'ok', url, id: e.id, slug: e.slug, werkzeug: konverter.version, sekunden,
      seiten, seitenVorlage, takte, taktePdf: mpos.takte,
      titel: e.satz === '_' ? ordnerTitel(e.lied) : `${ordnerTitel(e.satz)}: ${ordnerTitel(e.lied)}`,
      komponist: komponistName(e.komponist).name || mi.meta.composer,
      imslp: imslpNummer(m.imslp) || imslpNummer(mi.meta.arranger) || imslpNummer(mi.meta.source),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * Kern von holen(), mit austauschbarem Konverter (für Tests ohne MuseScore).
 * @param {{cache:string, tmp?:string, fetch?:Function, log?:Function, max?:number, maxSeiten?:number}} ctx
 * @param {{konverter:{version:string, umwandeln:(mscxPath:string, outBase:string)=>Promise<void>}, env?:object}} o
 */
export async function* holenMit(ctx, { konverter, env = process.env }) {
  const log = ctx.log || (() => {});
  const fetchImpl = ctx.fetch || globalThis.fetch;
  const max = Number.isFinite(ctx.max) && ctx.max > 0 ? Math.floor(ctx.max) : Infinity;
  const maxSeiten = Number.isFinite(ctx.maxSeiten) && ctx.maxSeiten > 0 ? ctx.maxSeiten : MAX_SEITEN;
  const ref = liedRef(env);
  const root = join(ctx.cache, ref);
  const dirIndex = join(root, 'index'), dirMscx = join(root, 'mscx'), dirOut = join(root, 'export', versionOrdner(konverter.version));
  for (const d of [dirIndex, dirMscx, dirOut]) await mkdir(d, { recursive: true });

  // 1. Verzeichnis + Metadaten (einmal laden, dann aus dem Cache; zum Aktualisieren den Cache löschen)
  let eintraege, meta;
  try {
    eintraege = parseCorpusList((await cached(join(dirIndex, 'corpus_conversion.json'), fetchImpl, rawUrl(ref, 'data/corpus_conversion.json'))).toString('utf8'));
  } catch (e) { log(`openscore-lieder: Verzeichnis nicht ladbar (${e.message})`); return; }
  try {
    meta = parseScoresYaml((await cached(join(dirIndex, 'scores.yaml'), fetchImpl, rawUrl(ref, 'data/scores.yaml'))).toString('utf8'));
  } catch (e) { log(`openscore-lieder: scores.yaml nicht ladbar (${e.message}), weiter ohne Metadaten`); meta = new Map(); }
  const slugs = liedSlugs(eintraege);
  const reihe = eintraege.map((e) => ({ ...e, slug: slugs.get(e.id) })).sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  log(`openscore-lieder: ${reihe.length} Lieder im Verzeichnis (Ref ${ref}), höchstens ${max === Infinity ? 'alle' : max}, ≤ ${maxSeiten} Seiten`);

  const tmpBase = ctx.tmp || join(root, 'tmp');
  await mkdir(tmpBase, { recursive: true });
  const workRoot = await mkdtemp(join(tmpBase, 'openscore-lieder-'));
  let geliefert = 0;
  const skip = { klavier: 0, seiten: 0, fehlt: 0, fehler: 0 };
  try {
    for (const e of reihe) {
      if (geliefert >= max) break;
      const m = meta.get(e.id) || {};
      // Vorfilter aus den Metadaten: Besetzung ohne Klavier gar nicht erst laden
      if (m.instruments && !/piano|pianoforte|klavier|keyboard/i.test(m.instruments)) { skip.klavier++; continue; }
      const base = join(dirOut, `lc${e.id}`);
      let info = null;
      try { info = JSON.parse(await readFile(`${base}.json`, 'utf8')); } catch { /* noch nicht bearbeitet */ }
      // Mit größerem Seitenlimit früher zu lange Vorlagen neu ansehen
      if (info?.status === 'zu-lang' && !info.seiten && info.seitenVorlage <= maxSeiten) info = null;

      if (!info) {
        let mscx = null, url = null, nur404 = true;
        for (const p of kandidatenPfade(e, m.path)) {
          url = rawUrl(ref, p);
          try { mscx = (await cached(join(dirMscx, `lc${e.id}.mscx`), fetchImpl, url)).toString('utf8'); break; } catch (err) {
            if (err.status === 404) continue;
            log(`✗ ${e.slug}: ${err.message}`); nur404 = false; break;
          }
        }
        if (mscx === null && !nur404) { skip.fehler++; continue; } // Netzfehler: nicht merken, nächstes Mal neu
        if (mscx === null) info = { status: 'fehlt', slug: e.slug, grund: 'nicht im Repo (404)', pfad: e.pfad };
        else info = await bearbeiten({ e, m, mscx, url, base, konverter, workRoot, maxSeiten, log });
        if (!info) { skip.fehler++; continue; }
        await atomicWrite(`${base}.json`, JSON.stringify(info, null, 2) + '\n');
      }

      if (info.status !== 'ok' || info.seiten > maxSeiten) {
        if (info.status === 'kein-klavier') skip.klavier++;
        else if (info.status === 'zu-lang' || info.status === 'ok') skip.seiten++;
        else if (info.status === 'fehlt') skip.fehlt++;
        else skip.fehler++;
        continue;
      }
      let musicxml, pdf;
      try {
        musicxml = await readFile(`${base}.musicxml`, 'utf8');
        pdf = new Uint8Array(await readFile(`${base}.pdf`));
      } catch { await rm(`${base}.json`, { force: true }); log(`✗ ${e.slug}: Cache unvollständig, beim nächsten Lauf neu`); continue; }
      geliefert++;
      yield {
        basis: e.slug,
        werk: `openscore-lieder-${e.id}`, // gleiche ID wie in OLiMPiC → gleicher Split
        variante: 'original-druck',
        titel: info.titel,
        komponist: info.komponist,
        url: info.url,
        musicxml,
        pdf,
        bilder: undefined,
        merkmale: undefined,
        imslp: info.imslp ? `https://imslp.org/wiki/Special:ReverseLookup/${info.imslp}` : undefined,
        werkzeug: info.werkzeug,
        seiten: info.seiten,
      };
    }
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }
  log(`openscore-lieder: ${geliefert} geliefert; übersprungen: ${skip.klavier} ohne Klavier, ${skip.seiten} zu lang, ${skip.fehlt} fehlen im Repo, ${skip.fehler} Fehler`);
}

/** Grobe Länge für den Weg ohne MuseScore: höchstens maxSeiten × so viele Takte. */
export const TAKTE_JE_SEITE = 30;

/** Steht in der MusicXML eine Klavierstimme? */
export function hatKlavier(xml) {
  return /<(part-name|instrument-name|part-abbreviation)\b[^>]*>[^<]*(piano|klavier|pianoforte|clavier)/i.test(xml)
    || /<instrument-sound>\s*keyboard\.piano/i.test(xml);
}

/**
 * Weg ohne MuseScore (z. B. Windows ohne Installation): Das OpenScore-Projekt legt neben jeder .mscx
 * eine mit MuseScore 3.6.2 exportierte .mxl ab (data/corpus_conversion.json, Feld „out“). Die wird
 * geladen und nur als Referenz geliefert – ohne PDF; tools/korpus.mjs setzt daraus die
 * Verovio-Fassungen. Länge grob über die Taktzahl begrenzt (maxSeiten × TAKTE_JE_SEITE).
 * @param {{cache:string, fetch?:Function, log?:Function, max?:number, maxSeiten?:number}} ctx
 */
export async function* holenRepoMxl(ctx, { env = process.env } = {}) {
  const log = ctx.log || (() => {});
  const fetchImpl = ctx.fetch || globalThis.fetch;
  const max = Number.isFinite(ctx.max) && ctx.max >= 0 ? Math.floor(ctx.max) : Infinity;
  if (max === 0) return;
  const maxSeiten = Number.isFinite(ctx.maxSeiten) && ctx.maxSeiten > 0 ? ctx.maxSeiten : MAX_SEITEN;
  const maxTakte = maxSeiten * TAKTE_JE_SEITE;
  const ref = liedRef(env);
  const root = join(ctx.cache, ref);
  const dirIndex = join(root, 'index'), dirMxl = join(root, 'mxl');
  for (const d of [dirIndex, dirMxl]) await mkdir(d, { recursive: true });
  let eintraege, meta;
  try {
    eintraege = parseCorpusList((await cached(join(dirIndex, 'corpus_conversion.json'), fetchImpl, rawUrl(ref, 'data/corpus_conversion.json'))).toString('utf8'));
  } catch (e) { log(`openscore-lieder: Verzeichnis nicht ladbar (${e.message})`); return; }
  try {
    meta = parseScoresYaml((await cached(join(dirIndex, 'scores.yaml'), fetchImpl, rawUrl(ref, 'data/scores.yaml'))).toString('utf8'));
  } catch (e) { log(`openscore-lieder: scores.yaml nicht ladbar (${e.message}), weiter ohne Metadaten`); meta = new Map(); }
  const slugs = liedSlugs(eintraege);
  const reihe = eintraege.map((e) => ({ ...e, slug: slugs.get(e.id) })).sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  let geliefert = 0;
  const skip = { klavier: 0, lang: 0, fehlt: 0, fehler: 0 };
  for (const e of reihe) {
    if (geliefert >= max) break;
    const m = meta.get(e.id) || {};
    if (m.instruments && !/piano|pianoforte|klavier|keyboard/i.test(m.instruments)) { skip.klavier++; continue; }
    let buf = null, url = null, netzfehler = false;
    for (const p of kandidatenPfade(e, m.path).map((x) => x.replace(/\.mscx$/, '.mxl'))) {
      url = rawUrl(ref, p);
      try { buf = await cached(join(dirMxl, `lc${e.id}.mxl`), fetchImpl, url); break; } catch (err) {
        if (err.status === 404) continue;
        log(`✗ ${e.slug}: ${err.message}`); netzfehler = true; break;
      }
    }
    if (!buf) { if (netzfehler) skip.fehler++; else skip.fehlt++; continue; }
    let xml, takte;
    try {
      xml = await extractMxl(new Uint8Array(buf));
      if (!/<score-partwise\b/.test(xml.slice(0, 5000))) throw new Error('kein partwise-MusicXML');
      takte = parseMusicXML(xml).measures.length;
      if (!takte) throw new Error('MusicXML ohne Takte');
    } catch (err) { skip.fehler++; log(`✗ ${e.slug}: ${err.message}`); continue; }
    if (!hatKlavier(xml)) { skip.klavier++; continue; }
    if (takte > maxTakte) { skip.lang++; continue; }
    geliefert++;
    const imslp = imslpNummer(m.imslp);
    yield {
      basis: e.slug,
      werk: `openscore-lieder-${e.id}`,
      variante: 'referenz',
      titel: e.satz === '_' ? ordnerTitel(e.lied) : `${ordnerTitel(e.satz)}: ${ordnerTitel(e.lied)}`,
      komponist: komponistName(e.komponist).name || '',
      url,
      musicxml: xml,
      pdf: undefined,
      bilder: undefined,
      merkmale: undefined,
      imslp: imslp ? `https://imslp.org/wiki/Special:ReverseLookup/${imslp}` : undefined,
      werkzeug: 'Repo-Export (MuseScore 3.6.2, OpenScore)',
      takte,
    };
  }
  log(`openscore-lieder (Repo-MusicXML): ${geliefert} geliefert; übersprungen: ${skip.klavier} ohne Klavier, ${skip.lang} > ${maxTakte} Takte, ${skip.fehlt} fehlen, ${skip.fehler} Fehler`);
}
