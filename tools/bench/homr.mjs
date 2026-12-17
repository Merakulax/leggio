/**
 * Leggio – homr (Open-Source-Notenerkennung, Python, Vision-Transformer) finden und seitenweise aufrufen.
 * Zweites, anders gebautes OMR neben Audiveris für den Benchmark: Wo beide in einem Takt
 * auseinanderliegen, entscheidet später ein Vision-LLM.
 *
 * Aufruf laut README (github.com/liebharc/homr):  homr [--no-title] <bild.png>
 * Ergebnis: <bild>.musicxml im selben Ordner wie das Bild (dazu <bild>_teaser.png).
 * Beim ersten Start lädt homr seine ONNX-Modelle (~230 MB) von github.com/liebharc/homr/releases
 * in den eigenen Paketordner (site-packages/homr/...); der muss also beschreibbar sein.
 */

import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { parseXML } from '../../src/score/musicxml.js';
import { serializeXML } from '../../src/omr/edit.js';
import { spawnSpec } from '../audiveris.mjs';

/** Was über homr belegt ist (README, pyproject, PyPI-JSON und ein echter Lauf am 17.12.2026). */
export const HOMR_INFO = {
  version: '1.0.0', // PyPI, hochgeladen am 10.12.2026
  install: 'pip install "homr[cpu]"',
  installGpu: 'pip install "homr[cuda]"  (NVIDIA, CUDA 12)',
  python: '>=3.11,<3.16 (pyproject); README nennt 3.11 oder 3.12, getestet mit 3.13',
  license: 'Code AGPL-3.0 (homr/ mit Zusatzerlaubnis für Closed-Source-Apps, LICENSE_EXCEPTION.md); Modellgewichte CC BY-SA 4.0',
  hinweise: [
    'Eingabe: Bild einer Seite (PNG/JPG) oder PDF (homr rendert selbst mit 300 dpi). Mehrere Bilder/PDF-Seiten fügt homr selbst zu <erstes Bild>.musicxml zusammen (README sagt merged_…, 1.0.0 schreibt ohne Präfix).',
    'Ausgabe: <bild>.musicxml neben dem Bild (MusicXML 4.0, unkomprimiert), dazu <bild>_teaser.png.',
    'Pro Seite ein Part (Klavier: <staves>2</staves>), Taktnummern beginnen auf jeder Seite bei 1, jede Seite hat vollständige <attributes>.',
    'Erster Start lädt 6 ONNX-Modelle (~230 MB) von github.com in site-packages/homr; Vorabladen mit „homr --init“.',
    'CPU reicht (onnxruntime); GPU wird automatisch genutzt, wenn CUDA/ROCm da ist. Im Test ca. 8 s pro Seite auf 4 CPU-Kernen.',
    'Fehler: Exitcode 2 = keine Notenzeilen gefunden; Exitcode 1 = sonstiger Fehler (Meldung steht vorher im Log).',
    'Notenpositionen stehen als Kommentar <!-- imgpos: x, y --> in jeder Note (gehen beim Zusammenfügen verloren).',
    'Grenzen laut IDEAS_FOR_CONTRIBUTORS.md: keine Oktavierungslinien, keine Oktav-Schlüssel, keine Glissandi; Mehrtaktpausen höchstens 10 Takte.',
    'Tempoangaben (Metronom) werden nicht ausgegeben.',
  ],
};

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Startbefehl, wenn der Pfad auf eine Python-Programmdatei zeigt: über „python -m homr.main“. */
function pythonCommand(p) {
  return { file: p, args: ['-m', 'homr.main'] };
}

/** In einem venv-Ordner das homr-Programm suchen (Windows: Scripts\homr.exe, sonst bin/homr). */
function inVenv(dir, platform) {
  const names = platform === 'win32'
    ? [join(dir, 'Scripts', 'homr.exe'), join(dir, 'homr.exe')]
    : [join(dir, 'bin', 'homr'), join(dir, 'homr')];
  return names.find(isFile) || null;
}

/**
 * homr finden (nicht ausführen). Reihenfolge:
 *  1. env.HOMR – Pfad zu homr / homr.exe / homr.cmd, zur python(.exe) einer venv mit homr
 *     (dann „python -m homr.main“) oder zum venv-Ordner selbst.
 *  2. homr im PATH (Windows: homr.exe, homr.cmd, homr.bat).
 *  3. Übliche Orte von pip --user, pipx und „uv tool install“.
 * @returns {{file:string, args:string[]}|null}
 */
export function homrCommand({ env = process.env, platform = process.platform } = {}) {
  const win = platform === 'win32';
  const configured = env.HOMR;
  if (configured) {
    if (isDir(configured)) {
      const exe = inVenv(configured, platform);
      if (exe) return { file: exe, args: [] };
    } else if (isFile(configured)) {
      if (/^python(\d+(\.\d+)?)?(w)?(\.exe)?$/i.test(basename(configured))) return pythonCommand(configured);
      return { file: configured, args: [] };
    }
    // falsch eingetragener Pfad: weiter suchen statt aufgeben
  }
  const names = win ? ['homr.exe', 'homr.cmd', 'homr.bat'] : ['homr'];
  const pathVar = env.PATH ?? env.Path ?? '';
  const dirs = pathVar.split(win ? ';' : ':').filter(Boolean);
  const home = win ? env.USERPROFILE : env.HOME;
  if (home) dirs.push(join(home, '.local', 'bin')); // pipx, uv tool install, pip --user (Linux)
  if (win && env.APPDATA) {
    // pip install --user: %APPDATA%\Python\Python3xx\Scripts (neueste Version zuerst)
    const base = join(env.APPDATA, 'Python');
    let vers = [];
    try { vers = readdirSync(base).filter((n) => /^python3\d+$/i.test(n)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })); } catch { /* kein pip --user */ }
    for (const v of vers) dirs.push(join(base, v, 'Scripts'));
  }
  for (const dir of dirs) {
    for (const n of names) {
      const p = join(dir, n);
      if (isFile(p)) return { file: p, args: [] };
    }
  }
  return null;
}

/**
 * Startbefehl für eine Seite: homr [--no-title] <bild>. .bat/.cmd laufen über cmd.exe (spawnSpec).
 * @param {{file:string, args:string[]}} cmd
 */
export function homrSpawnSpec(cmd, imagePath, { title = false, platform = process.platform } = {}) {
  const args = [...cmd.args];
  if (!title) args.push('--no-title');
  args.push(imagePath);
  return spawnSpec(cmd.file, args, platform);
}

/** Prozess samt Kindern beenden (unter Windows kann homr.exe einen python.exe-Kindprozess haben). */
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
  } else {
    child.kill('SIGKILL');
  }
}

/** Aus dem Log einen verständlichen Grund ableiten. */
function explain(code, log) {
  const text = log.join('\n');
  if (/Failed to download file|Error downloading file/i.test(text))
    return 'homr konnte seine Modelle nicht herunterladen (github.com erreichbar? Einmal „homr --init“ mit Internet ausführen).';
  if (code === 2 || /No staff|NoStaffDetected|Skipping empty page/i.test(text))
    return 'homr hat auf der Seite keine Notenzeilen gefunden.';
  if (/Permission denied|PermissionError/i.test(text))
    return 'homr darf nicht in seinen Ordner schreiben (Modelle liegen im Python-Paketordner; homr in eine eigene venv installieren).';
  if (/ModuleNotFoundError|No module named/i.test(text))
    return 'homr ist unvollständig installiert (pip install "homr[cpu]").';
  const last = [...log].reverse().find((l) => /error|exception/i.test(l));
  return `homr endete mit Code ${code}${last ? `: ${last}` : ''}`;
}

/**
 * Eine Seite (PNG) erkennen. Das Bild wird nach outDir kopiert, weil homr neben das Bild schreibt.
 * @param {{imagePath:string, outDir:string, cmd:{file:string,args:string[]}|null, log?:string[], timeoutMs?:number, title?:boolean}} o
 * @returns {Promise<string>} MusicXML-Text
 */
export async function runHomr({ imagePath, outDir, cmd, log = [], timeoutMs = 10 * 60e3, title = false }) {
  if (!cmd) throw Object.assign(new Error('homr wurde nicht gefunden. Installieren (pip install "homr[cpu]") oder den Pfad in HOMR eintragen.'), { status: 503 });
  if (!isFile(imagePath)) throw new Error(`Bild nicht gefunden: ${imagePath}`);
  await mkdir(outDir, { recursive: true });
  const src = resolve(imagePath);
  let img = resolve(outDir, basename(imagePath));
  if (img !== src) await copyFile(src, img);
  const expected = join(outDir, basename(img, extname(img)) + '.musicxml');
  const started = Date.now();

  const spec = homrSpawnSpec(cmd, img, { title });
  log.push(`$ ${basename(cmd.file)} ${[...cmd.args, ...(title ? [] : ['--no-title']), img].join(' ')}`);
  const code = await new Promise((res, rej) => {
    const child = spawn(spec.file, spec.args, {
      ...spec.options, shell: false, windowsHide: true, cwd: outDir,
      // Python soll UTF-8 schreiben (Titel mit Umlauten), auch in eine Windows-Pipe
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const onData = (d) => {
      for (const line of String(d).split(/\r?\n/)) {
        if (!line.trim()) continue;
        log.push(line.length > 400 ? line.slice(0, 400) + '…' : line);
        if (log.length > 400) log.splice(1, log.length - 400);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => {
      clearTimeout(timer);
      rej(e.code === 'ENOENT' ? new Error(`homr ließ sich nicht starten (${cmd.file} nicht gefunden).`) : e);
    });
    child.on('close', (c) => {
      clearTimeout(timer);
      if (timedOut) rej(new Error(`homr hat nach ${Math.round(timeoutMs / 1000)} s nicht geantwortet und wurde abgebrochen.`));
      else res(c);
    });
  });
  if (code !== 0) throw new Error(explain(code, log));

  let file = isFile(expected) ? expected : null;
  if (!file) {
    // Fallback: jüngste .musicxml im Ausgabeordner, die während des Laufs entstand
    let best = null;
    for (const n of await readdir(outDir)) {
      if (!/\.musicxml$/i.test(n)) continue;
      const s = await stat(join(outDir, n));
      if (s.mtimeMs >= started - 1000 && (!best || s.mtimeMs > best.t)) best = { p: join(outDir, n), t: s.mtimeMs };
    }
    file = best?.p || null;
  }
  if (!file) throw new Error(`homr meldete Erfolg, aber es gibt keine MusicXML-Datei (erwartet: ${expected}).`);
  const text = await readFile(file, 'utf8');
  if (!/<score-(partwise|timewise)[\s>]/.test(text)) throw new Error(`homr-Ausgabe ist keine MusicXML: ${file}`);
  log.push(`→ ${basename(file)} (${Math.round((Date.now() - started) / 100) / 10} s)`);
  return text;
}

// ---------------------------------------------------------------------------------------------
// Seiten zusammenfügen
// ---------------------------------------------------------------------------------------------

const kids = (n, name) => n.children.filter((c) => c.name === name);
const kid = (n, name) => n.children.find((c) => c.name === name) || null;
const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });

/** Vergleichbare Textform eines Teilbaums (Reihenfolge der Attribute egal). */
function canon(n) {
  const a = Object.keys(n.attrs).sort().map((k) => `${k}=${n.attrs[k]}`).join(',');
  return `<${n.name} ${a}>${n.text.trim()}${n.children.map(canon).join('')}</${n.name}>`;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => (a / gcd(a, b)) * b;

/** Elemente, deren Wert in divisions gezählt wird (Kinder von note/backup/forward/direction/harmony/…). */
const DIV_ELEMENTS = new Set(['duration', 'offset']);
/** Kinder von <attributes>, die nur gelten, bis sie ersetzt werden – Wiederholungen sind überflüssig. */
const STATEFUL = new Set(['key', 'time', 'staves', 'part-symbol', 'instruments', 'clef', 'staff-details', 'transpose', 'divisions']);
const stateKey = (c) => `${c.name}#${c.attrs.number || ''}`;

function scoreRoot(text, i) {
  const doc = parseXML(text);
  const root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (!root || root.name !== 'score-partwise') throw new Error(`Seite ${i + 1}: keine MusicXML (score-partwise) – homr schreibt immer partwise.`);
  return root;
}

/** Alle <divisions>-Werte einer Seite (um ein gemeinsames Vielfaches zu finden). */
function divisionsOf(root) {
  const out = [];
  for (const p of kids(root, 'part')) for (const m of kids(p, 'measure')) for (const a of kids(m, 'attributes')) {
    const d = Number(kid(a, 'divisions')?.text);
    if (Number.isInteger(d) && d > 0) out.push(d);
  }
  return out;
}

/** Dauerwerte in einem Teilbaum mit f multiplizieren. */
function scaleDurations(n, f) {
  for (const c of n.children) {
    if (DIV_ELEMENTS.has(c.name) && !c.children.length) {
      const v = Number(c.text);
      if (Number.isFinite(v)) c.text = String(Math.round(v * f * 1e6) / 1e6);
    } else if (c.children.length) scaleDurations(c, f);
  }
}

/**
 * MusicXML mehrerer Seiten (homr: eine Datei pro Seite) zu einem Stück verbinden.
 * - Parts werden nach Reihenfolge zugeordnet (Part 1 von Seite 2 → Part 1 von Seite 1 usw.);
 *   fehlt ein Part auf einer Seite, bekommt er dort leere Takte, damit alle Parts gleich lang bleiben.
 * - Taktnummern laufen durch (ab der ersten Nummer von Seite 1, sonst 1).
 * - Alle Dauern werden auf ein gemeinsames divisions (kgV aller Seiten) umgerechnet; nur der erste
 *   Takt behält <divisions>. Ist das kgV unvernünftig groß, bleiben die divisions je Seite stehen.
 * - <attributes> am Anfang einer Folgeseite bleiben nur, soweit sie etwas ändern (Schlüssel, Tonart,
 *   Takt, staves …); leere <attributes> fallen weg. Kopf (Titel, part-list) kommt von Seite 1.
 * @param {string[]} xmlTexts
 * @returns {string} serialisierte MusicXML
 */
export function mergePages(xmlTexts) {
  if (!Array.isArray(xmlTexts) || !xmlTexts.length) throw new Error('mergePages: keine Seiten übergeben.');
  const roots = xmlTexts.map(scoreRoot);
  const base = roots[0];

  // gemeinsames divisions
  const all = roots.flatMap(divisionsOf);
  let common = all.length ? all.reduce(lcm) : null;
  if (common !== null && common > 100000) common = null; // Ausweichweg: divisions je Seite behalten

  // Part-Liste: Seite 1, ergänzt um Parts, die erst später auftauchen
  let partList = kid(base, 'part-list');
  if (!partList) { partList = el('part-list'); base.children.unshift(partList); }
  const baseParts = kids(base, 'part');
  const nParts = Math.max(...roots.map((r) => kids(r, 'part').length));
  const usedIds = new Set(baseParts.map((p) => p.attrs.id));
  for (let pi = baseParts.length; pi < nParts; pi++) {
    const r = roots.find((x) => kids(x, 'part')[pi]);
    const src = kids(r, 'part')[pi];
    const sp = kids(kid(r, 'part-list') || el('part-list'), 'score-part').find((s) => s.attrs.id === src.attrs.id);
    let id = src.attrs.id || `P${pi + 1}`;
    while (usedIds.has(id)) id += 'x';
    usedIds.add(id);
    partList.children.push(sp ? { ...sp, attrs: { ...sp.attrs, id } } : el('score-part', { id }, [el('part-name', {}, [], `Part ${pi + 1}`)]));
    const np = el('part', { id });
    base.children.push(np);
    baseParts.push(np);
  }

  // Takte je Part sammeln, Seite für Seite
  const merged = baseParts.map(() => []);
  const state = baseParts.map(() => new Map()); // stateKey → canon
  const curDiv = baseParts.map(() => 1);
  let firstNumber = null;

  roots.forEach((root, page) => {
    const parts = kids(root, 'part');
    const len = Math.max(0, ...parts.map((p) => kids(p, 'measure').length));
    for (let pi = 0; pi < nParts; pi++) {
      const measures = parts[pi] ? kids(parts[pi], 'measure') : [];
      for (let mi = 0; mi < len; mi++) {
        const m = measures[mi] || el('measure'); // fehlender Part/Takt: leerer Takt
        if (firstNumber === null && pi === 0 && page === 0 && /^-?\d+$/.test(m.attrs.number ?? '')) firstNumber = Number(m.attrs.number);
        const out = [];
        for (const c of m.children) {
          if (c.name === 'attributes') {
            const d = Number(kid(c, 'divisions')?.text);
            if (Number.isInteger(d) && d > 0) curDiv[pi] = d;
            if (common !== null) {
              const dn = kid(c, 'divisions');
              if (dn) dn.text = String(common);
            }
            // Wiederholungen nur am Seitenanfang entfernen (dort setzt homr alles neu)
            const pageStart = page > 0 && mi === 0;
            c.children = c.children.filter((a) => {
              if (!STATEFUL.has(a.name)) return true;
              const k = stateKey(a), v = canon(a);
              const same = state[pi].get(k) === v;
              state[pi].set(k, v);
              return !(pageStart && same);
            });
            if (!c.children.length) continue;
          } else if (common !== null && curDiv[pi] !== common) {
            scaleDurations(c, common / curDiv[pi]);
          }
          out.push(c);
        }
        // Seitenwechsel im Notensatz markieren
        if (page > 0 && mi === 0) {
          const pr = out.find((c) => c.name === 'print');
          if (pr) pr.attrs = { ...pr.attrs, 'new-page': 'yes' };
          else out.unshift(el('print', { 'new-page': 'yes' }));
        }
        merged[pi].push({ ...m, children: out });
      }
    }
  });

  // nur ein <divisions> (im ersten Takt) beim gemeinsamen Wert
  if (common !== null) {
    merged.forEach((ms) => {
      let seen = false;
      for (const m of ms) for (const a of kids(m, 'attributes')) {
        const dn = kid(a, 'divisions');
        if (!dn) continue;
        if (seen) a.children.splice(a.children.indexOf(dn), 1);
        seen = true;
      }
      for (const m of ms) m.children = m.children.filter((c) => c.name !== 'attributes' || c.children.length);
    });
  }

  const start = firstNumber ?? 1;
  baseParts.forEach((p, pi) => {
    merged[pi].forEach((m, i) => { m.attrs = { ...m.attrs, number: String(start + i) }; });
    p.children = [...p.children.filter((c) => c.name !== 'measure'), ...merged[pi]];
  });
  return serializeXML(base);
}
