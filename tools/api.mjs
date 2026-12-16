/**
 * Leggio – lokale Werkstatt-API (läuft im selben Node-Prozess wie tools/serve.mjs).
 *
 *   GET  /api/status            Was ist verfügbar? (Audiveris gefunden, Claude-Zugang eingerichtet)
 *   POST /api/config            Audiveris-Pfad, API-Schlüssel, Modell speichern (.leggio/config.json)
 *   POST /api/omr               PDF (Rohbytes) → Audiveris-Auftrag starten → { job }
 *   GET  /api/omr/<job>         Fortschritt/Ergebnis { state, log, musicxml? }
 *   POST /api/validate          Ausschnitt + Overlay + erkannte Noten → Auffälligkeiten (Claude)
 *   POST /api/transcribe        Ausschnitt → Noten als JSON (Claude; für handschriftliche Lead Sheets)
 *
 * Schutz: Server lauscht nur auf 127.0.0.1. Jede Anfrage braucht den Kopf `X-Leggio: 1`; fremde
 * Webseiten können ihn ohne CORS-Freigabe nicht setzen (wir geben keine), also auch keine
 * API-Kosten auslösen.
 *
 * Der API-Schlüssel verlässt den Rechner nur Richtung api.anthropic.com. Er wird im Klartext in
 * .leggio/config.json abgelegt (gitignored) – oder gar nicht, wenn ANTHROPIC_API_KEY gesetzt ist
 * bzw. `ant auth login` benutzt wurde.
 */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { findAudiveris as findAud, runAudiveris as runAud, collectOutput } from './audiveris.mjs';
import { VALIDATE_SCHEMA, TRANSCRIBE_SCHEMA, validatePrompt, transcribePrompt, STYLE_HINTS } from './prompts.mjs';

export const MODELS = {
  'claude-sonnet-5-5': 'Sonnet 5.5 (Standard, gut und günstig)',
  'claude-haiku-5-5': 'Haiku 5.5 (sehr günstig, schwächer beim Lesen)',
  'claude-opus-5-5': 'Opus 5.5 (genauer, teurer)',
};
const DEFAULT_MODEL = 'claude-sonnet-5-5';

export function createApi(root) {
  const cfgDir = join(root, '.leggio');
  const cfgFile = join(cfgDir, 'config.json');
  let config = {};
  const jobs = new Map();
  let client = null, clientKey = undefined, sdk = undefined;

  async function loadConfig() {
    try { config = JSON.parse(await readFile(cfgFile, 'utf8')); } catch { config = {}; }
  }
  const ready = loadConfig();

  async function getSdk() {
    if (sdk === undefined) {
      try { sdk = (await import('@anthropic-ai/sdk')).default; } catch { sdk = null; }
    }
    return sdk;
  }

  async function getClient() {
    const Anthropic = await getSdk();
    if (!Anthropic) throw httpError(503, 'Das Paket @anthropic-ai/sdk fehlt. Einmal „npm install“ im Leggio-Ordner ausführen (start.bat macht das automatisch).');
    const key = config.apiKey || undefined;
    if (!client || clientKey !== key) {
      // Ohne Schlüssel greift die SDK-Kette: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, `ant auth login`-Profil
      client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
      clientKey = key;
    }
    return { client, Anthropic };
  }

  function claudeSource() {
    if (config.apiKey) return 'Einstellungen';
    if (process.env.ANTHROPIC_API_KEY) return 'Umgebungsvariable ANTHROPIC_API_KEY';
    if (process.env.ANTHROPIC_AUTH_TOKEN) return 'Umgebungsvariable ANTHROPIC_AUTH_TOKEN';
    if (existsSync(join(process.env.HOME || process.env.USERPROFILE || '', '.config', 'anthropic'))) return 'ant auth login (vermutlich)';
    return null;
  }

  // ------------------------------------------------------------------------------------------
  // Audiveris

  const findAudiveris = () => findAud(config.audiverisPath);
  const runAudiveris = (job, pdfPath, outDir, style) => runAud({ pdfPath, outDir, font: STYLE_HINTS[style]?.audiverisFont, exe: findAudiveris(), log: job.log, onChild: (c) => { job.child = c; }, onSheet: (n) => { job.sheet = n; } });

  async function startOmr(bytes, name, style) {
    const id = randomUUID();
    const job = { id, state: 'running', log: [], started: Date.now(), name, style };
    jobs.set(id, job);
    (async () => {
      const dir = await mkdtemp(join(tmpdir(), 'leggio-omr-'));
      try {
        const safe = (name || 'noten.pdf').replace(/[^\w.\- äöüÄÖÜß]+/g, '_').replace(/^\.+/, '') || 'noten.pdf';
        const pdfPath = join(dir, safe.toLowerCase().endsWith('.pdf') ? safe : safe + '.pdf');
        await writeFile(pdfPath, bytes);
        const outDir = join(dir, 'out');
        await mkdir(outDir);
        await runAudiveris(job, pdfPath, outDir, style);
        const results = await collectOutput(outDir);
        if (!results.length) throw new Error('Audiveris hat keine MusicXML exportiert (Seite nicht erkannt? Auflösung zu gering?). Details im Protokoll.');
        job.results = results;
        if (results.length > 1) job.log.push(`Hinweis: ${results.length} Sätze/Teile exportiert, der erste wird verwendet.`);
        job.state = 'done';
      } catch (e) {
        job.state = 'error';
        job.error = e.message;
      } finally {
        job.child = null;
        job.finished = Date.now();
        rm(dir, { recursive: true, force: true }).catch(() => {});
        // alte Aufträge nach einer Stunde vergessen
        for (const [k, j] of jobs) if (j.finished && Date.now() - j.finished > 3600e3) jobs.delete(k);
      }
    })();
    return job;
  }

  // ------------------------------------------------------------------------------------------
  // Claude

  async function askClaude({ model, system, content, schema, maxTokens = 8000 }) {
    const { client: c, Anthropic } = await getClient();
    const m = MODELS[model] ? model : (config.model && MODELS[config.model] ? config.model : DEFAULT_MODEL);
    const params = {
      model: m,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content }],
      output_config: { format: { type: 'json_schema', schema } },
    };
    let res;
    try {
      if (m === 'claude-haiku-5-5') {
        res = await c.messages.create(params);
      } else {
        // Bei einer (hier unwahrscheinlichen) Ablehnung übernimmt serverseitig ein Ersatzmodell
        res = await c.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
      }
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw httpError(401, 'API-Schlüssel ungültig oder fehlt. In den Werkstatt-Einstellungen eintragen (console.anthropic.com → API Keys).');
      if (e instanceof Anthropic.RateLimitError) throw httpError(429, 'Zu viele Anfragen – kurz warten und erneut versuchen.');
      if (e instanceof Anthropic.BadRequestError) throw httpError(400, `Anfrage abgelehnt: ${e.message}`);
      if (e instanceof Anthropic.APIError) throw httpError(502, `Claude-API-Fehler ${e.status ?? ''}: ${e.message}`);
      if (/credential|api key|apiKey|authentication/i.test(String(e?.message))) throw httpError(401, 'Kein Claude-Zugang eingerichtet. API-Schlüssel in den Werkstatt-Einstellungen eintragen oder „ant auth login“ ausführen.');
      throw e;
    }
    if (res.stop_reason === 'refusal') throw httpError(422, 'Das Modell hat die Anfrage abgelehnt.');
    if (res.stop_reason === 'max_tokens') throw httpError(502, 'Antwort abgeschnitten (zu lang). Kleineren Ausschnitt prüfen.');
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    let data;
    try { data = JSON.parse(text); } catch { throw httpError(502, 'Antwort war kein gültiges JSON.'); }
    return { data, usage: res.usage, model: res.model };
  }

  async function validate(body) {
    const { image, overlay, text, style = 'engraved', model, pageInfo } = body;
    if (!image) throw httpError(400, 'Bild fehlt');
    const content = [
      { type: 'text', text: 'Bild 1 – Original-Ausschnitt aus der PDF:' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: stripDataUrl(image) } },
    ];
    if (overlay) {
      content.push({ type: 'text', text: 'Bild 2 – derselbe Ausschnitt mit eingeblendeter Erkennung (farbige Punkte = erkannte Notenköpfe, Kästen = erkannte Takte):' });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: stripDataUrl(overlay) } });
    }
    content.push({ type: 'text', text: validatePrompt({ text, style, pageInfo }) });
    return askClaude({ model, system: STYLE_HINTS.system, content, schema: VALIDATE_SCHEMA });
  }

  async function transcribe(body) {
    const { image, style = 'jazz', model, hints } = body;
    if (!image) throw httpError(400, 'Bild fehlt');
    const content = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: stripDataUrl(image) } },
      { type: 'text', text: transcribePrompt({ style, hints }) },
    ];
    return askClaude({ model, system: STYLE_HINTS.system, content, schema: TRANSCRIBE_SCHEMA, maxTokens: 16000 });
  }

  // ------------------------------------------------------------------------------------------
  // HTTP

  /** @returns {Promise<boolean>} true, wenn die Anfrage eine API-Anfrage war (beantwortet). */
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/api/')) return false;
    await ready;
    try {
      if (req.headers['x-leggio'] !== '1') throw httpError(403, 'Kopf X-Leggio fehlt');
      const p = url.pathname;
      if (req.method === 'GET' && p === '/api/status') {
        const exe = findAudiveris();
        return sendJson(res, 200, {
          audiveris: { found: !!exe, path: exe },
          claude: { configured: !!claudeSource(), source: claudeSource(), sdk: !!(await getSdk()), model: config.model || DEFAULT_MODEL },
          models: MODELS,
          styles: Object.fromEntries(Object.entries(STYLE_HINTS).filter(([k]) => k !== 'system').map(([k, v]) => [k, v.label])),
        });
      }
      if (req.method === 'POST' && p === '/api/config') {
        const body = await readJson(req);
        if (typeof body.apiKey === 'string') config.apiKey = body.apiKey.trim() || undefined;
        if (typeof body.audiverisPath === 'string') config.audiverisPath = body.audiverisPath.trim() || undefined;
        if (typeof body.model === 'string' && MODELS[body.model]) config.model = body.model;
        await mkdir(cfgDir, { recursive: true });
        await writeFile(cfgFile, JSON.stringify(config, null, 2));
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && p === '/api/omr') {
        const bytes = await readBody(req, 200e6);
        if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) throw httpError(400, 'Keine PDF-Datei');
        if (!findAudiveris()) throw httpError(503, 'Audiveris wurde nicht gefunden. Installieren (github.com/Audiveris/audiveris/releases) oder den Pfad in den Werkstatt-Einstellungen eintragen.');
        const job = await startOmr(bytes, url.searchParams.get('name') || 'noten.pdf', url.searchParams.get('style') || 'engraved');
        return sendJson(res, 202, { job: job.id });
      }
      const jm = /^\/api\/omr\/([\w-]+)$/.exec(p);
      if (jm) {
        const job = jobs.get(jm[1]);
        if (!job) throw httpError(404, 'Auftrag unbekannt');
        if (req.method === 'DELETE') { job.child?.kill(); job.state = 'error'; job.error = 'Abgebrochen'; return sendJson(res, 200, { ok: true }); }
        return sendJson(res, 200, {
          state: job.state, log: job.log.slice(-60), error: job.error, sheet: job.sheet, seconds: Math.round(((job.finished || Date.now()) - job.started) / 1000),
          results: job.state === 'done' ? job.results : undefined,
        });
      }
      if (req.method === 'POST' && p === '/api/validate') return sendJson(res, 200, await validate(await readJson(req)));
      if (req.method === 'POST' && p === '/api/transcribe') return sendJson(res, 200, await transcribe(await readJson(req)));
      throw httpError(404, 'Unbekannter Endpunkt');
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500 && status !== 502 && status !== 503) console.error(e);
      sendJson(res, status, { error: e.message || String(e) });
    }
    return true;
  };
}

function stripDataUrl(s) { return String(s).replace(/^data:image\/\w+;base64,/, ''); }
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
  return true;
}
function readBody(req, limit = 30e6) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(httpError(413, 'Datei zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolveBody(new Uint8Array(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const b = await readBody(req);
  try { return JSON.parse(new TextDecoder().decode(b) || '{}'); } catch { throw httpError(400, 'Ungültiges JSON'); }
}

export const _test = { stripDataUrl, resolve };
