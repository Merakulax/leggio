/**
 * Leggio – lokale Werkstatt-API (läuft im selben Node-Prozess wie tools/serve.mjs).
 *
 *   GET  /api/status            Was ist verfügbar? (Audiveris gefunden, Claude-Zugang eingerichtet)
 *   POST /api/config            Audiveris-Pfad, API-Schlüssel, Modell speichern (tools/config.mjs: außerhalb des Programmordners)
 *   POST /api/prescan           Seitenausschnitte → erkannte Merkmale + vorgeschlagene Audiveris-Schalter (Claude, Standard Haiku)
 *   POST /api/omr?switches=…    PDF (Rohbytes) → Audiveris-Auftrag starten → { job }; switches = JSON {smallHeads:true,…}
 *   POST /api/homr?seiten=1,2   Seitenbilder (je 4 Byte Länge, dann PNG) → homr-Auftrag für Scans → { job }; ohne=2: dort fand Leggio keine Notenlinien
 *   … &zeilen=<n>               bei /api/homr: Die letzten n Byte sind JSON, je Seite die Notenzeilen im Bild. Fehlt dort ein Takt, liest homr die Zeile einzeln nach
 *   … &auftrag=<id>             bei /api/omr und /api/homr: nebenbei einlesen. Der Auftrag wartet, bis er dran ist (AT_ONCE);
 *                               dieselbe id noch einmal startet nichts Neues, solange der alte Auftrag läuft oder fertig daliegt
 *   GET  /api/omr/<job>         Fortschritt/Ergebnis { state: waiting | running | done | error, log, musicxml? }
 *   DELETE /api/omr/<job>       abbrechen; ist der Auftrag fertig, sein Ergebnis vergessen
 *   POST /api/validate          Ausschnitt + Overlay + erkannte Noten → Auffälligkeiten (Claude)
 *   POST /api/correct           Ein Takt (Ausschnitt, Overlay, jetzige Noten, Befunde) → Korrekturvorschlag (Claude)
 *   POST /api/transcribe        Ausschnitt → Noten als JSON (Claude; für handschriftliche Lead Sheets)
 *   POST /api/song              Kopierte Zeilen eines Songtexts → was jede Zeile ist (Claude Haiku), nie der Text selbst
 *   POST /api/chords            Noten eines Stücks als Text → Akkordnamen je Takt (Claude Sonnet, ein Aufruf)
 *   GET  /api/library           Noten-Ordner auflisten (tools/library.mjs)
 *   GET  /api/library/file?path Datei aus dem Noten-Ordner
 *   POST /api/library/score?pdf MusicXML als <name>.musicxml neben die PDF legen
 *   POST /api/library/file?ordner&name  neue Datei (PDF, MusicXML, MIDI) hineinlegen, überschreibt nie → { path }
 *   GET  /api/library/hashes    Pfad → SHA-256 jeder PDF im Ordner
 *   POST /api/library/move      { path, folder?, name? } umbenennen, in einen Unterordner legen → { path }
 *   POST /api/library/trash     { path } in den Papierkorb → Eintrag; { restore: id } zurück → { path }; { purge: id } endgültig
 *   POST /api/library/reveal    Noten-Ordner im Explorer öffnen, mit { path } bei dieser Datei
 *   …    /api/tablet…           Freigabe fürs Tablet (tools/tablet.mjs, eigener Port im Heimnetz)
 *
 * Schutz: Server lauscht nur auf 127.0.0.1 und beantwortet nur Host localhost/127.0.0.1/[::1]
 * (gegen DNS-Rebinding, geprüft in serve.mjs). Jede API-Anfrage braucht den Kopf `X-Leggio: 1`
 * und – falls der Browser einen Origin mitschickt – unseren eigenen Origin. Fremde Webseiten
 * können so weder Einstellungen ändern noch API-Kosten auslösen.
 *
 * Der API-Schlüssel verlässt den Rechner nur Richtung api.anthropic.com. Er liegt im Klartext in
 * der Einstellungsdatei des Benutzers (Rechte 600, außerhalb des Programmordners) – oder gar nicht,
 * wenn ANTHROPIC_API_KEY gesetzt ist bzw. `ant auth login` benutzt wurde.
 */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { findAudiveris as findAud, runAudiveris as runAud, collectOutput, checkAudiverisPath } from './audiveris.mjs';
import { homrCommand, mergePages, runHomr } from './homr.mjs';
import { rereadLines } from './reread.mjs';
import { configDir, loadConfig as readConfig, saveConfig } from './config.mjs';
import { defaultLibraryDir, listLibrary, readLibraryFile, writeScoreBeside, revealLibrary, validLibraryDir, writeNewFile, libraryHashes, movePiece, trashPiece, listTrash, restorePiece, purgePiece, revealPiece, dropAnnotations, listAnnotations, readAnnotations, writeAnnotations } from './library.mjs';
import { VALIDATE_SCHEMA, CORRECT_SCHEMA, CORRECT_SYSTEM, TRANSCRIBE_SCHEMA, validatePrompt, correctPrompt, transcribePrompt, inLanguage, STYLE_HINTS, SONG_SYSTEM, SONG_SCHEMA, songPrompt } from './prompts.mjs';
import { CHORDS_SYSTEM, CHORDS_SCHEMA, chordsPrompt } from './akkordfrage.mjs';
import { marked, tr } from '../src/i18n.js';
import { PRESCAN_SCHEMA, PRESCAN_SYSTEM, prescanPrompt, switchesFromFeatures, sanitizeSwitches, SWITCHES } from './prescan.mjs';

export const MODELS = marked({
  'claude-opus-5-6': 'Opus 5.6 (stärker, doppelter Preis)',
  'claude-sonnet-5-6': 'Sonnet 5.6 (Standard)',
  'claude-haiku-5-5': 'Haiku 5.5 (sehr günstig, schwächer beim Lesen)',
});
// Prüfen und Korrigieren sind getrennt wählbar; Standard ist für beides Sonnet.
const DEFAULT_MODEL = 'claude-sonnet-5-6';
const DEFAULT_CORRECT_MODEL = 'claude-sonnet-5-6';
/** Gründlichkeit (effort) für Prüfung, Korrektur und Abschrift; der Vorabscan bleibt fest auf „medium“. */
export const EFFORTS = marked({ medium: 'mittel (Standard)', low: 'niedrig (schneller, günstiger)' });
const DEFAULT_EFFORT = 'medium';
const effortOf = (e) => (typeof e === 'string' && Object.hasOwn(EFFORTS, e) ? e : DEFAULT_EFFORT);
// Der Vorabscan fragt nur „kommt X vor?“ – dafür reicht das kleinste Modell meist (siehe docs/WERKSTATT.md).
const DEFAULT_PRESCAN_MODEL = 'claude-haiku-5-5';
const PRESCAN_MAX_IMAGES = 16;
// Zeilen sortieren ist leicht und soll sofort da sein: immer das kleinste Modell, wenig Nachdenken
const SONG_MODEL = 'claude-haiku-5-5';
const SONG_MAX = { lines: 2000, chars: 80000 };
// Akkorde bestimmen: mit Sonnet ausprobiert (Messwerte in docs/ARCHITECTURE.md), deshalb nicht wählbar
const CHORDS_MODEL = 'claude-sonnet-5-6';
const CHORDS_MAX = { lines: 1500, chars: 150000 };
const isModel = (m) => typeof m === 'string' && Object.hasOwn(MODELS, m);
const OMR_TIMEOUT_MS = 30 * 60e3;
/** So viele Stücke liest Leggio nebenbei gleichzeitig. Audiveris braucht bei langen Stücken einige GB. */
const AT_ONCE = totalmem() < 12e9 ? 1 : 2;
const KEEP_MS = 3600e3, KEEP_ASIDE_MS = 7 * 24 * 3600e3; // nebenbei Gelesenes wartet, bis Leggio wieder offen ist

export function createApi(root, { cfgDir = configDir(), tablet = null, anthropicClient = null } = {}) {
  let config = {};
  const jobs = new Map();
  let client = null, clientKey = undefined, sdk = undefined;

  const ready = readConfig(cfgDir, root).then((c) => { config = c; });

  async function getSdk() {
    if (sdk === undefined) {
      try { sdk = (await import('@anthropic-ai/sdk')).default; } catch { sdk = null; }
    }
    return sdk;
  }

  async function getClient() {
    const Anthropic = await getSdk();
    if (anthropicClient) return { client: anthropicClient, Anthropic }; // Tests, auch ohne installiertes SDK
    if (!Anthropic) throw httpError(503, 'Das Paket @anthropic-ai/sdk fehlt. Einmal „npm install“ im Leggio-Ordner ausführen (start.bat macht das automatisch).');
    const key = config.apiKey || undefined;
    if (!client || clientKey !== key) {
      // Ohne Schlüssel greift die SDK-Kette: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, `ant auth login`-Profil
      client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
      clientKey = key;
    }
    return { client, Anthropic };
  }
  // Ein Client mit kaputten Zugangsdaten soll nicht bis zum Neustart hängen bleiben.
  const dropClient = () => { client = null; clientKey = undefined; };

  function claudeSource() {
    if (config.apiKey) return marked('Einstellungen');
    if (process.env.ANTHROPIC_API_KEY) return marked('Umgebungsvariable ANTHROPIC_API_KEY');
    if (process.env.ANTHROPIC_AUTH_TOKEN) return marked('Umgebungsvariable ANTHROPIC_AUTH_TOKEN');
    if (antConfigDirs().some((d) => existsSync(d))) return marked('ant auth login (vermutlich)');
    return null;
  }

  // ------------------------------------------------------------------------------------------
  // Audiveris

  const findAudiveris = () => findAud(config.audiverisPath);
  const runAudiveris = (job, pdfPath, outDir, style) => runAud({ pdfPath, outDir, font: Object.hasOwn(STYLE_HINTS, style) ? STYLE_HINTS[style].audiverisFont : null, switches: job.switches, exe: findAudiveris(), log: job.log, onKill: (k) => { job.kill = k; }, onSheet: (n) => { job.sheet = n; } });

  /** Läuft schon eine Erkennung, auf die jemand wartet? Was nebenbei läuft, hält sie nicht auf. */
  const running = () => [...jobs.values()].some((j) => j.state === 'running' && !j.aside);
  const sameJob = (aside) => aside && [...jobs.values()].find((j) => j.aside === aside && j.state !== 'error' && !j.cancelled);
  /** Wartende Aufträge der Reihe nach starten. Eine Erkennung, auf die jemand wartet, belegt auch einen Platz. */
  function startWaiting() {
    let free = AT_ONCE - [...jobs.values()].filter((j) => j.state === 'running').length;
    for (const j of jobs.values()) if (free > 0 && j.state === 'waiting') { free--; j.run(); }
  }

  /**
   * @param {object} props  name …; aside: Kennung eines Stücks, das nebenbei gelesen wird
   * @param {(job:object, dir:string) => Promise<Array<{name:string, musicxml:string}>>} work liest die Noten; dir ist ein eigener Ordner, der danach verschwindet
   */
  function startJob(props, work) {
    const id = randomUUID();
    const job = { id, state: 'waiting', log: [], started: Date.now(), ...props };
    jobs.set(id, job);
    job.run = async () => {
      job.state = 'running'; job.started = Date.now(); job.run = null;
      let dir = null, timer = null;
      try {
        dir = await mkdtemp(join(tmpdir(), 'leggio-omr-'));
        timer = setTimeout(() => { job.timedOut = true; job.kill?.(); }, OMR_TIMEOUT_MS);
        const results = job.results = await work(job, dir);
        if (job.cancelled) throw new Error('Abgebrochen');
        if (results.length > 1) job.log.push(tr`Hinweis: ${results.length} Sätze gefunden, sie werden zu einer Partitur zusammengefügt.`);
        job.state = 'done';
      } catch (e) {
        job.state = 'error';
        job.error = job.cancelled ? tr('Abgebrochen') : job.timedOut ? tr`Zeitlimit (${OMR_TIMEOUT_MS / 60e3} min) überschritten` : e.message;
      } finally {
        clearTimeout(timer);
        job.kill = null;
        job.finished = Date.now();
        if (dir) rm(dir, { recursive: true, force: true }).catch(() => {});
        // alte Aufträge nach einer Stunde vergessen
        for (const [k, j] of jobs) if (j.finished && Date.now() - j.finished > (j.aside ? KEEP_ASIDE_MS : KEEP_MS)) jobs.delete(k);
        startWaiting();
      }
    };
    if (job.aside) startWaiting(); else job.run();
    return job;
  }

  const startOmr = (bytes, name, style, switches = {}, aside = null) => startJob({ name, style, switches, aside }, async (job, dir) => {
    // Fester, harmloser Dateiname: der echte Name kann Leer- und Sonderzeichen enthalten.
    const pdfPath = join(dir, 'input.pdf');
    await writeFile(pdfPath, bytes);
    const outDir = join(dir, 'out');
    await mkdir(outDir);
    await runAudiveris(job, pdfPath, outDir, style);
    const results = await collectOutput(outDir);
    if (!results.length && !job.cancelled) throw new Error('Audiveris hat keine MusicXML exportiert (Seite nicht erkannt? Auflösung zu gering?). Details im Protokoll.');
    return results;
  });

  /** homr liest Seite für Seite. Ohne Noten darf nur eine Seite bleiben, auf der auch Leggio keine Notenlinien fand (Titelblatt). */
  const startHomr = (pages, name, aside = null, lines = []) => startJob({ name, aside }, async (job, dir) => {
    const cmd = homrCommand(), texts = [];
    for (const [i, { num, empty, png }] of pages.entries()) {
      if (job.cancelled || job.timedOut) throw new Error('Abgebrochen');
      job.sheet = num;
      const imagePath = join(dir, `seite-${num}.png`);
      await writeFile(imagePath, png);
      const outDir = join(dir, String(num));
      const read = (image, out) => runHomr({ imagePath: image, outDir: out, cmd, log: job.log, timeoutMs: OMR_TIMEOUT_MS, onKill: (k) => { job.kill = k; } });
      let text;
      try { text = await read(imagePath, outDir); } catch (e) {
        if (!empty) throw new Error(tr`Seite ${num}: ${e.message}`);
        job.log.push(tr`Seite ${num}: ${e.message}`);
        continue;
      }
      try {
        const r = await rereadLines({ xml: text, png, systems: lines[i] || [], dir: outDir, read: (image, part) => read(image, join(outDir, part)), stop: () => job.cancelled || job.timedOut });
        text = r.xml;
        if (r.asked) job.log.push(tr`Seite ${num}: auffällige Zeilen einzeln nachgelesen (${r.asked}), davon berichtigt: ${r.fixed}.`);
      } catch (e) { job.log.push(tr`Seite ${num}: ${e.message}`); } // Nachlesen ist eine Zugabe, die Seite steht schon
      texts.push(text);
    }
    if (!texts.length) throw new Error('homr hat auf keiner Seite Noten gefunden.');
    return [{ name: 'homr', musicxml: mergePages(texts) }];
  });

  // ------------------------------------------------------------------------------------------
  // Claude

  async function askClaude({ model, lang, system, content, schema, maxTokens = 16000, effort = 'medium' }) {
    const { client: c, Anthropic } = await getClient();
    const m = isModel(model) ? model : (isModel(config.model) ? config.model : DEFAULT_MODEL);
    const params = {
      model: m,
      max_tokens: maxTokens,
      system: inLanguage(lang, system),
      messages: [{ role: 'user', content: inLanguage(lang, content) }],
      // Effort ausdrücklich setzen; Denken selbst lässt sich bei den 5.6-Modellen nicht abschalten.
      output_config: { effort, format: { type: 'json_schema', schema: inLanguage(lang, schema) } },
    };
    let res;
    const ask = () => {
      // Streaming + finalMessage: große max_tokens laufen so nicht in HTTP-Zeitlimits.
      if (m === 'claude-haiku-5-5') {
        return c.messages.stream(params).finalMessage();
      } else {
        // Bei einer (hier unwahrscheinlichen) Ablehnung übernimmt serverseitig ein Ersatzmodell
        return c.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }).finalMessage();
      }
    };
    const usage = { input_tokens: 0, output_tokens: 0 };
    const count = () => { usage.input_tokens += res.usage?.input_tokens || 0; usage.output_tokens += res.usage?.output_tokens || 0; };
    try {
      res = await ask(); count();
      // 5.6-Modelle können enden, ohne das Schema zu treffen (HTTP 200): Antwort verwerfen, einmal neu fragen
      if (res.stop_reason === 'schema_enforcement_failed') { res = await ask(); count(); }
    } catch (e) {
      const isA = (name) => !!Anthropic && e instanceof Anthropic[name];
      if (isA('AuthenticationError') || /credential/i.test(String(e?.name))) dropClient();
      if (isA('AuthenticationError')) throw httpError(401, 'API-Schlüssel ungültig oder fehlt. Unter „Noten einlesen“ → Einstellungen eintragen (console.anthropic.com → API Keys).');
      if (isA('RateLimitError')) throw httpError(429, 'Zu viele Anfragen – kurz warten und erneut versuchen.');
      if (isA('BadRequestError')) throw httpError(400, `Anfrage abgelehnt: ${e.message}`);
      if (isA('APIError')) throw httpError(502, `Claude-API-Fehler ${e.status ?? ''}: ${e.message}`);
      if (/credential|api key|apiKey|authentication/i.test(String(e?.message))) dropClient();
      if (/credential|api key|apiKey|authentication/i.test(String(e?.message))) throw httpError(401, 'Kein Claude-Zugang eingerichtet. API-Schlüssel unter „Noten einlesen“ → Einstellungen eintragen oder „ant auth login“ ausführen.');
      throw e;
    }
    if (res.stop_reason === 'refusal') throw httpError(422, 'Das Modell hat die Anfrage abgelehnt.');
    if (res.stop_reason === 'max_tokens') throw httpError(502, 'Antwort abgeschnitten (zu lang). Kleineren Ausschnitt prüfen.');
    if (res.stop_reason === 'schema_enforcement_failed') throw httpError(502, 'Claude hat zweimal keine Antwort im verlangten Format geliefert. Noch einmal versuchen.');
    const text = finalText(res.content);
    let data;
    try { data = JSON.parse(text); } catch { throw httpError(502, 'Antwort war kein gültiges JSON.'); }
    return { data, usage, model: res.model };
  }

  async function validate(body) {
    const { image, overlay, text, style = 'engraved', model, effort, pageInfo, facts = [] } = body;
    if (!image) throw httpError(400, 'Bild fehlt');
    if (!Array.isArray(facts)) throw httpError(400, 'Ungültige Angaben zum Takt');
    const content = [
      { type: 'text', text: 'Bild 1 – Original-Ausschnitt aus der PDF:' },
      imageBlock(image),
    ];
    if (overlay) {
      content.push({ type: 'text', text: 'Bild 2 – derselbe Ausschnitt mit eingeblendeter Erkennung (farbige Punkte = erkannte Notenköpfe, kleine Felder mit Pausenzeichen = erkannte Pausen, große Kästen = erkannte Takte):' });
      content.push(imageBlock(overlay));
    }
    content.push({ type: 'text', text: validatePrompt({ text, style, pageInfo, facts }) });
    return askClaude({ model, lang: body.lang, effort: effortOf(effort), system: STYLE_HINTS.system, content, schema: VALIDATE_SCHEMA });
  }

  /** Ein Takt: Claude liest ihn neu. Eingesetzt wird nichts – das entscheidet der Mensch in der Prüfliste. */
  async function correct(body) {
    const { image, overlay, line, current, model, effort } = body;
    if (!image) throw httpError(400, 'Bild fehlt');
    if (typeof current !== 'string') throw httpError(400, 'Jetzige Noten fehlen');
    if (['clefs', 'findings', 'timeSig', 'questions', 'signs'].some((k) => body[k] !== undefined && !Array.isArray(body[k]))) throw httpError(400, 'Ungültige Angaben zum Takt');
    if (body.printed !== undefined && typeof body.printed !== 'string') throw httpError(400, 'Ungültige Angaben zum Takt');
    const content = [{ type: 'text', text: 'Image 1:' }, imageBlock(image)];
    if (overlay) content.push({ type: 'text', text: 'Image 2:' }, imageBlock(overlay));
    if (line) content.push({ type: 'text', text: 'Line image:' }, imageBlock(line));
    content.push({ type: 'text', text: correctPrompt({ ...body, overlay: !!overlay, line: !!line }) });
    return askClaude({ model: isModel(model) ? model : DEFAULT_CORRECT_MODEL, lang: body.lang, effort: effortOf(effort), system: CORRECT_SYSTEM, content, schema: CORRECT_SCHEMA });
  }

  async function prescan(body) {
    const { images, model } = body;
    if (!Array.isArray(images) || !images.length) throw httpError(400, 'Bilder fehlen');
    if (images.length > PRESCAN_MAX_IMAGES) throw httpError(400, `Höchstens ${PRESCAN_MAX_IMAGES} Bilder`);
    const content = [];
    images.forEach((img, i) => { content.push({ type: 'text', text: `Image ${i + 1}:` }, imageBlock(img)); });
    content.push({ type: 'text', text: prescanPrompt({ images: images.length }) });
    const m = isModel(model) ? model : (isModel(config.prescanModel) ? config.prescanModel : DEFAULT_PRESCAN_MODEL);
    // Effort „medium“: gemessen an 12 Testseiten (docs/WERKSTATT.md) ohne Aussetzer, „low“ verpasste einmal
    // seltenen Fingersatz. Mit Haiku trotzdem rund 0,1 Cent je PDF.
    const r = await askClaude({ model: m, lang: body.lang, system: PRESCAN_SYSTEM, content, schema: PRESCAN_SCHEMA, maxTokens: 6000, effort: 'medium' });
    const { switches, reasons } = switchesFromFeatures(r.data.features);
    return { ...r, switches, reasons };
  }

  async function transcribe(body) {
    const { image, style = 'jazz', model, effort, hints } = body;
    if (!image) throw httpError(400, 'Bild fehlt');
    const content = [
      imageBlock(image),
      { type: 'text', text: transcribePrompt({ style, hints }) },
    ];
    return askClaude({ model, lang: body.lang, effort: effortOf(effort), system: STYLE_HINTS.system, content, schema: TRANSCRIBE_SCHEMA, maxTokens: 32000 });
  }

  async function song({ lines, lang }) {
    if (!Array.isArray(lines) || !lines.every((l) => typeof l === 'string') || !lines.some((l) => l.trim())) throw httpError(400, 'Text fehlt');
    if (lines.length > SONG_MAX.lines || lines.join('').length > SONG_MAX.chars) throw httpError(413, 'Der Text ist zu lang für ein Lied. Kopiere nur den Teil mit dem Lied.');
    return askClaude({ model: SONG_MODEL, lang, effort: 'low', system: SONG_SYSTEM, content: [{ type: 'text', text: songPrompt(lines) }], schema: SONG_SCHEMA, maxTokens: 12000 });
  }

  async function chords({ lines, lang }) {
    if (!Array.isArray(lines) || !lines.length || !lines.every((l) => typeof l === 'string')) throw httpError(400, 'Noten fehlen');
    if (lines.length > CHORDS_MAX.lines || lines.join('').length > CHORDS_MAX.chars) throw httpError(413, 'Das Stück ist zu lang, um die Akkorde in einem Aufruf zu bestimmen.');
    return askClaude({ model: CHORDS_MODEL, lang, effort: 'medium', system: CHORDS_SYSTEM, content: [{ type: 'text', text: chordsPrompt(lines) }], schema: CHORDS_SCHEMA, maxTokens: 16000 + lines.length * 40 });
  }

  // ------------------------------------------------------------------------------------------
  // HTTP

  /** @returns {Promise<boolean>} true, wenn die Anfrage eine API-Anfrage war (beantwortet). */
  return async function handle(req, res, { originOk = true } = {}) {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return false;
    await ready;
    try {
      if (req.headers['x-leggio'] !== '1') throw httpError(403, 'Kopf X-Leggio fehlt');
      if (!originOk) throw httpError(403, 'Fremder Origin');
      const p = url.pathname;
      if (req.method === 'GET' && p === '/api/status') {
        const exe = findAudiveris();
        return sendJson(res, 200, {
          audiveris: { found: !!exe, path: exe, configured: config.audiverisPath || null },
          homr: { found: !!homrCommand() },
          library: { dir: config.libraryDir || defaultLibraryDir() },
          claude: { configured: !!claudeSource(), source: claudeSource(), sdk: !!(await getSdk()), model: isModel(config.model) ? config.model : DEFAULT_MODEL, correctModel: DEFAULT_CORRECT_MODEL, prescanModel: isModel(config.prescanModel) ? config.prescanModel : DEFAULT_PRESCAN_MODEL },
          switches: Object.fromEntries(Object.entries(SWITCHES).map(([k, v]) => [k, { label: v.label, audiveris: v.audiveris }])),
          models: MODELS,
          efforts: EFFORTS,
          styles: Object.fromEntries(Object.entries(STYLE_HINTS).filter(([k]) => k !== 'system').map(([k, v]) => [k, v.label])),
        });
      }
      if (req.method === 'POST' && p === '/api/config') {
        // Nur Felder ändern, die mitgeschickt werden. Leerer String = Feld löschen.
        const body = await readJson(req);
        const next = { ...config };
        if (typeof body.apiKey === 'string') next.apiKey = body.apiKey.trim() || undefined;
        if (body.clearApiKey === true) next.apiKey = undefined;
        if (typeof body.audiverisPath === 'string') {
          const pth = body.audiverisPath.trim();
          if (pth) {
            const err = checkAudiverisPath(pth);
            if (err) throw httpError(400, err);
          }
          next.audiverisPath = pth || undefined;
        }
        if (isModel(body.model)) next.model = body.model;
        if (isModel(body.prescanModel)) next.prescanModel = body.prescanModel;
        if (typeof body.libraryDir === 'string') {
          let d = body.libraryDir.trim();
          if (d === '~' || d.startsWith('~/') || d.startsWith('~\\')) d = join(homedir(), d.slice(1));
          if (d && !validLibraryDir(d)) throw httpError(400, 'Bitte einen vollständigen Ordnerpfad angeben, z. B. C:\\Users\\…\\Documents\\Leggio');
          next.libraryDir = d || undefined;
        }
        await saveConfig(cfgDir, next);
        config = next;
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && p === '/api/omr') {
        const bytes = await readBody(req, 200e6);
        if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) throw httpError(400, 'Keine PDF-Datei');
        const aside = url.searchParams.get('auftrag'), same = sameJob(aside);
        if (same) return sendJson(res, 202, { job: same.id });
        if (!aside && running()) throw httpError(409, 'Es läuft bereits eine Erkennung. Bitte warten oder abbrechen.');
        if (!findAudiveris()) throw httpError(503, 'Audiveris wurde nicht gefunden. Installieren (github.com/Audiveris/audiveris/releases) oder den Pfad unter „Noten einlesen“ → Einstellungen eintragen.');
        let switches = {};
        if (url.searchParams.has('switches')) {
          try { switches = sanitizeSwitches(JSON.parse(url.searchParams.get('switches'))); } catch { throw httpError(400, 'Ungültige Schalter'); }
        }
        const job = startOmr(bytes, url.searchParams.get('name') || 'noten.pdf', url.searchParams.get('style') || 'engraved', switches, aside);
        return sendJson(res, 202, { job: job.id });
      }
      if (req.method === 'POST' && p === '/api/homr') {
        const nums = (k) => (url.searchParams.get(k) || '').split(',').filter(Boolean).map(Number);
        const body = await readBody(req, 500e6), extra = Number(url.searchParams.get('zeilen')) || 0;
        const pages = splitPages(extra ? body.subarray(0, -extra) : body, nums('seiten'), new Set(nums('ohne')));
        const lines = extra ? readLines(body.subarray(-extra), pages.length) : [];
        const aside = url.searchParams.get('auftrag'), same = sameJob(aside);
        if (same) return sendJson(res, 202, { job: same.id });
        if (!aside && running()) throw httpError(409, 'Es läuft bereits eine Erkennung. Bitte warten oder abbrechen.');
        if (!homrCommand()) throw httpError(503, 'homr wurde nicht gefunden. So richtest du es ein: docs/TESTEN.md.');
        return sendJson(res, 202, { job: startHomr(pages, url.searchParams.get('name') || 'noten.pdf', aside, lines).id });
      }
      const jm = /^\/api\/omr\/([\w-]+)$/.exec(p);
      if (jm) {
        const job = jobs.get(jm[1]);
        if (!job) throw httpError(404, 'Auftrag unbekannt');
        if (req.method === 'DELETE') {
          if (job.state === 'running') { job.cancelled = true; job.kill?.(); } else if (job.aside || job.state === 'waiting') jobs.delete(job.id);
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 200, {
          state: job.state, log: job.log.slice(-60), error: job.error, sheet: job.sheet, seconds: Math.round(((job.finished || Date.now()) - job.started) / 1000),
          switches: job.switches, results: job.state === 'done' ? job.results : undefined,
        });
      }
      if (tablet && (p === '/api/tablet' || p.startsWith('/api/tablet/'))) return await tablet.handleLocal(req, res, url, sendJson);
      const libDir = config.libraryDir || defaultLibraryDir();
      if (req.method === 'GET' && p === '/api/library') return sendJson(res, 200, { ...await listLibrary(libDir), trash: await listTrash(libDir) });
      if (req.method === 'GET' && p === '/api/library/file') {
        const bytes = await readLibraryFile(libDir, url.searchParams.get('path'));
        if (!bytes) throw httpError(404, 'Datei nicht im Noten-Ordner');
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(bytes);
        return true;
      }
      if (req.method === 'POST' && p === '/api/library/score') {
        const text = (await readBody(req, 50e6)).toString('utf8');
        if (!/<score-(partwise|timewise)/.test(text)) throw httpError(400, 'Keine MusicXML');
        const path = await writeScoreBeside(libDir, url.searchParams.get('pdf'), text);
        if (!path) throw httpError(404, 'PDF nicht im Noten-Ordner');
        return sendJson(res, 200, { path });
      }
      if (req.method === 'POST' && p === '/api/library/file') {
        const bytes = await readBody(req, 200e6);
        const name = url.searchParams.get('name') || '';
        if (/\.pdf$/i.test(name) && bytes.subarray(0, 4).toString('latin1') !== '%PDF') throw httpError(400, 'Keine PDF-Datei');
        const path = await writeNewFile(libDir, url.searchParams.get('ordner'), name, bytes);
        if (!path) throw httpError(400, 'Ungültiger Ordner oder Name');
        return sendJson(res, 200, { path });
      }
      if (req.method === 'GET' && p === '/api/library/hashes') return sendJson(res, 200, await libraryHashes(libDir));
      if (req.method === 'POST' && (p === '/api/library/move' || p === '/api/library/trash')) {
        const body = await readJson(req);
        let out;
        try {
          if (p.endsWith('move')) out = await movePiece(libDir, body.path, { folder: body.folder, name: body.name }).then((path) => path && { path });
          else if (body.restore) out = await restorePiece(libDir, body.restore).then((path) => path && { path });
          else if (body.purge) out = await purgePiece(libDir, body.purge) && { ok: true };
          else out = await trashPiece(libDir, body.path);
        } catch (e) {
          if (/^(EBUSY|EPERM|EACCES)$/.test(e.code)) throw httpError(409, 'Die Datei ist gerade gesperrt. Ist sie in einem anderen Programm offen?');
          throw e;
        }
        if (!out) throw httpError(400, 'Das geht nicht: Die Datei fehlt, oder der Name ist ungültig.');
        return sendJson(res, 200, out);
      }
      if (p === '/api/library/annotations') {
        const hash = url.searchParams.get('hash');
        if (req.method === 'GET' && !hash) return sendJson(res, 200, await listAnnotations(libDir));
        const cur = await readAnnotations(libDir, hash);
        if (!cur) throw httpError(400, 'Ungültiger Hash');
        if (req.method === 'GET') return sendJson(res, 200, cur);
        if (req.method === 'DELETE') { await dropAnnotations(libDir, hash); return sendJson(res, 200, { ok: true }); }
        if (req.method === 'PUT') {
          const text = (await readBody(req)).toString('utf8');
          let doc = null;
          try { doc = JSON.parse(text); } catch { /* unten */ }
          if (!Array.isArray(doc?.items)) throw httpError(400, 'Keine Eintragungen');
          const sum = await writeAnnotations(libDir, hash, text, url.searchParams.get('was') || '');
          if (!sum) throw httpError(409, 'Die Eintragungen im Noten-Ordner haben sich inzwischen geändert.');
          return sendJson(res, 200, { sum });
        }
      }
      if (req.method === 'POST' && p === '/api/library/reveal') {
        const { path } = await readJson(req);
        if (!path) await revealLibrary(libDir);
        else if (!await revealPiece(libDir, path)) throw httpError(404, 'Datei nicht im Noten-Ordner');
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && p === '/api/validate') return sendJson(res, 200, await validate(await readJson(req)));
      if (req.method === 'POST' && p === '/api/correct') return sendJson(res, 200, await correct(await readJson(req)));
      if (req.method === 'POST' && p === '/api/prescan') return sendJson(res, 200, await prescan(await readJson(req)));
      if (req.method === 'POST' && p === '/api/chords') return sendJson(res, 200, await chords(await readJson(req)));
      if (req.method === 'POST' && p === '/api/song') return sendJson(res, 200, await song(await readJson(req)));
      if (req.method === 'POST' && p === '/api/transcribe') return sendJson(res, 200, await transcribe(await readJson(req)));
      throw httpError(404, 'Unbekannter Endpunkt');
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500 && status !== 502 && status !== 503) console.error(e);
      if (!res.headersSent) sendJson(res, status, { error: e.message || String(e) });
    }
    return true;
  };
}

const IMAGE_TYPES = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
function stripDataUrl(s) { return String(s).replace(/^data:image\/\w+;base64,/, ''); }
/** Data-URL oder Base64 → Bildblock mit passendem media_type. */
function imageBlock(s) {
  const m = /^data:image\/(\w+);base64,/.exec(String(s));
  const type = m ? IMAGE_TYPES[m[1].toLowerCase()] : 'image/png';
  if (!type) throw httpError(400, 'Bildformat nicht unterstützt');
  return { type: 'image', source: { type: 'base64', media_type: type, data: stripDataUrl(s) } };
}
/**
 * Text der endgültigen Antwort. Nach einem serverseitigen Fallback enthält content die Blöcke des
 * abgebrochenen Versuchs, einen Block vom Typ 'fallback' und danach die Antwort des Ersatzmodells.
 */
function finalText(content = []) {
  let start = 0;
  content.forEach((b, i) => { if (b?.type === 'fallback') start = i + 1; });
  return content.slice(start).filter((b) => b.type === 'text').map((b) => b.text).join('');
}
/** Wo `ant auth login` sein Profil ablegt (je nach System). */
function antConfigDirs(env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  return [env.ANTHROPIC_CONFIG_DIR, env.APPDATA && join(env.APPDATA, 'Anthropic'), env.XDG_CONFIG_HOME && join(env.XDG_CONFIG_HOME, 'anthropic'), join(home, '.config', 'anthropic')].filter(Boolean);
}
/** Seitenbilder aus einem Anfragekörper: je Seite 4 Byte Länge (big endian), dann das PNG. */
export function splitPages(body, nums, empty = new Set()) {
  const bad = () => httpError(400, 'Ungültige Seitenbilder');
  const pages = [];
  let at = 0;
  for (const num of nums) {
    if (!Number.isInteger(num) || num < 1 || at + 4 > body.length) throw bad();
    const len = body.readUInt32BE(at), png = body.subarray(at + 4, at + 4 + len);
    if (png.length !== len || len < 8 || png.readUInt32BE(0) !== 0x89504e47) throw bad();
    pages.push({ num, empty: empty.has(num), png });
    at += 4 + len;
  }
  if (!pages.length || at !== body.length || new Set(nums).size !== nums.length) throw bad();
  return pages;
}
/** Notenzeilen im Bild, je Seite eine Liste. */
export function readLines(bytes, count) {
  let pages;
  try { pages = JSON.parse(bytes.toString('utf8')); } catch { pages = null; }
  const whole = (s) => s && ['top', 'bottom', 'spacing', 'measures'].every((k) => Number.isFinite(s[k])) && s.spacing > 0 && s.bottom > s.top;
  if (!Array.isArray(pages) || pages.length !== count || !pages.every((l) => Array.isArray(l) && l.every(whole))) throw httpError(400, 'Ungültige Notenzeilen');
  return pages;
}
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
  return true;
}
export function readBody(req, limit = 30e6) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0, over = false;
    // Bei Übergröße nicht sofort abreißen (sonst kommt die 413-Antwort nie an), sondern den Rest verwerfen.
    req.on('data', (c) => { if (over) return; size += c.length; if (size > limit) { over = true; chunks.length = 0; reject(httpError(413, 'Datei zu groß')); } else chunks.push(c); });
    req.on('end', () => { if (!over) resolveBody(Buffer.concat(chunks, size)); });
    req.on('error', reject);
  });
}
async function readJson(req) {
  const b = await readBody(req);
  let v;
  try { v = JSON.parse(b.toString('utf8') || '{}'); } catch { throw httpError(400, 'Ungültiges JSON'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw httpError(400, 'JSON-Objekt erwartet');
  return v;
}

export const _test = { stripDataUrl, imageBlock, finalText, antConfigDirs };
