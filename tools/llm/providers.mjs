/**
 * Leggio – dünne Provider-Schicht für Vision-Prüfungen (Bild + Text + JSON-Schema → JSON).
 * Damit kann ein Benchmark-Skript dieselbe Prüfung wahlweise mit Claude, OpenAI oder Gemini fahren.
 *
 *   const p = createProvider('claude-sonnet-5-6');            // oder 'openai:gpt-6.3-astra', 'gemini:gemini-3.8-flash'
 *   const { data, usage, costUsd, model } = await p.ask({ system, content, schema });
 *
 * content: [{ type: 'text', text }, { type: 'image', mediaType: 'image/png'|'image/jpeg', data: <Base64 ohne data:-Präfix> }]
 *
 * Fehler: immer Error mit deutscher Meldung und `status` – 401 Schlüssel fehlt/ungültig, 429 zu viele Anfragen,
 * 400 Anfrage abgelehnt, 422 Ablehnung durch das Modell oder kein JSON, 502 sonstiger API-/Netzwerkfehler,
 * 503 SDK fehlt.
 *
 * Belegte API-Formen (Stand Dezember 2026, über Context7 bzw. die offiziellen Seiten nachgeschlagen):
 *  - Anthropic: wie askClaude in tools/api.mjs (messages.stream(...).finalMessage(), output_config.effort/format).
 *  - OpenAI: Responses API, POST {base}/responses mit text.format = { type: 'json_schema', name, schema, strict: true },
 *    Bilder als { type: 'input_image', image_url: 'data:<mime>;base64,…' }, reasoning.effort (none … max, je Modell
 *    verschieden; „reasoning_effort is not supported for non-reasoning models“). Antwort: output[].content[] mit
 *    output_text bzw. refusal, status/incomplete_details, usage.input_tokens/output_tokens.
 *    Quellen: developers.openai.com/api/docs/guides/structured-outputs, …/guides/images-vision, …/guides/reasoning,
 *    …/api/reference/resources/responses/methods/create.
 *  - Gemini: POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent, Kopf x-goog-api-key,
 *    system_instruction, Bilder als inline_data { mime_type, data }, strukturierte Ausgabe über
 *    generationConfig.responseFormat.text = { mimeType: 'APPLICATION_JSON', schema } (responseSchema und
 *    _responseJsonSchema sind laut Referenz „Deprecated. Use responseFormat instead.“), Effort über
 *    generationConfig.thinkingConfig.thinkingLevel (MINIMAL/LOW/MEDIUM/HIGH; nur Gemini 3 und neuer, bei älteren
 *    Modellen laut Referenz ein Fehler). Antwort: candidates[].content.parts[].text, finishReason,
 *    promptFeedback.blockReason, usageMetadata.promptTokenCount/candidatesTokenCount/thoughtsTokenCount, modelVersion.
 *    Quellen: ai.google.dev/api/generate-content (GenerationConfig, ResponseFormatConfig, TextResponseFormat, MimeType,
 *    ThinkingConfig, FinishReason, UsageMetadata), ai.google.dev/gemini-api/docs/structured-output,
 *    …/docs/generate-content/thinking, …/docs/generate-content/image-understanding.
 *
 * ACHTUNG: OpenAI und Gemini sind nur gegen Mocks getestet (test/providers.test.mjs) – wir haben keine Schlüssel,
 * und api.openai.com ist aus der Entwicklungsumgebung gesperrt. Der erste echte Lauf kann also noch Feldnamen-
 * oder Formatfehler aufdecken.
 */

/** $ je 1 Mio Token [Eingabe, Ausgabe]. Nur Preise, die in offizieller Doku belegt sind (Standard-Tarif, kurzer Kontext). */
export const PRICES = {
  'claude-sonnet-5-6': [2, 10],
  'claude-opus-5-6': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-opus-5-5': [4, 20],
  // developers.openai.com/api/docs/models/gpt-6.3-astra (bis 272k Eingabe-Token; darüber teurer)
  'gpt-6.3-astra': [8, 40],
  // developers.openai.com/api/docs/changelog, 29.09.2026 (bis 272k Eingabe-Token)
  'gpt-6.1-sol': [2, 10],
  // ai.google.dev/gemini-api/docs/pricing: Einführungspreis bis 31.12.2026, ab 01.01.2027 [1.5, 7.5]
  'gemini-3.8-flash': [0.75, 3.75],
  // ai.google.dev/gemini-api/docs/generate-content/latest-model: ab 01.12.2026
  'gemini-4-argon': [4, 20],
};

const PROVIDERS = { anthropic: 'anthropic', claude: 'anthropic', openai: 'openai', gemini: 'gemini', google: 'gemini' };

/** 'claude-sonnet-5-6' → { provider: 'anthropic', model }; 'openai:gpt-…', 'gemini:gemini-…', 'anthropic:…'. */
export function parseModelSpec(spec) {
  const s = String(spec ?? '').trim();
  if (!s) throw httpError(400, 'Modell fehlt (z. B. „claude-sonnet-5-6“, „openai:gpt-6.3-astra“ oder „gemini:gemini-3.8-flash“).');
  const i = s.indexOf(':');
  if (i >= 0) {
    const prefix = s.slice(0, i).toLowerCase();
    const model = s.slice(i + 1).trim();
    const provider = PROVIDERS[prefix];
    if (!provider) throw httpError(400, `Unbekannter Anbieter „${s.slice(0, i)}“ – erlaubt sind anthropic:, openai: und gemini:.`);
    if (!model) throw httpError(400, `Modellname fehlt nach „${s.slice(0, i)}:“.`);
    return { provider, model };
  }
  // Ohne Präfix am Namen erkennen
  if (/^claude-/i.test(s)) return { provider: 'anthropic', model: s };
  if (/^(gpt-|o\d)/i.test(s)) return { provider: 'openai', model: s };
  if (/^gemini-/i.test(s)) return { provider: 'gemini', model: s };
  throw httpError(400, `Anbieter für „${s}“ unbekannt – bitte mit Präfix angeben, z. B. „openai:${s}“ oder „gemini:${s}“.`);
}

/**
 * @returns {{ provider: string, model: string, ask: (o: { system?: string, content: any[], schema: object, maxTokens?: number, effort?: string|null }) => Promise<{ data: any, usage: { input: number, output: number }, costUsd: number|null, model: string }> }}
 */
export function createProvider(spec, { apiKey, env = process.env, fetchImpl = globalThis.fetch, anthropicClient } = {}) {
  const { provider, model } = parseModelSpec(spec);
  const make = { anthropic: anthropicProvider, openai: openaiProvider, gemini: geminiProvider }[provider];
  const ask = make({ model, apiKey, env, fetchImpl, anthropicClient });
  return { provider, model, ask };
}

// ---------------------------------------------------------------------------------------------
// Anthropic

function anthropicProvider({ model, apiKey, env, anthropicClient }) {
  let client = anthropicClient || null;
  async function getClient() {
    if (client) return client;
    let Anthropic;
    try { Anthropic = (await import('@anthropic-ai/sdk')).default; } catch { throw httpError(503, 'Das Paket @anthropic-ai/sdk fehlt. Einmal „npm install“ im Leggio-Ordner ausführen.'); }
    const key = apiKey || env.ANTHROPIC_API_KEY || undefined;
    // Ohne Schlüssel greift die SDK-Kette: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, `ant auth login`-Profil
    client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
    return client;
  }

  return async function ask({ system, content, schema, maxTokens = 16000, effort = 'medium' }) {
    const c = await getClient();
    const params = {
      model,
      max_tokens: maxTokens,
      ...(system ? { system } : {}),
      messages: [{ role: 'user', content: content.map(anthropicBlock) }],
      // Effort ausdrücklich setzen: Der Standard ist je Modell verschieden (Sonnet 5.5 „high“, die 5.6-Modelle „medium“).
      output_config: { ...(effort ? { effort } : {}), format: { type: 'json_schema', schema } },
    };
    let res;
    try {
      // Streaming + finalMessage: große max_tokens laufen so nicht in HTTP-Zeitlimits.
      res = await c.messages.stream(params).finalMessage();
    } catch (e) {
      // 403 heißt meist: Schlüssel gültig, aber kein Zugriff auf dieses Modell (z. B. nicht für die Organisation freigeschaltet)
      if (e?.status === 403) throw httpError(403, `Kein Zugriff auf ${model} mit diesem Claude-Schlüssel (403 permission_error): ${e.message}`);
      if (e?.status === 401) { client = anthropicClient || null; throw httpError(401, 'Claude-API-Schlüssel ungültig oder fehlt (console.anthropic.com → API Keys).'); }
      if (e?.status === 429) throw httpError(429, 'Zu viele Anfragen an Claude – kurz warten und erneut versuchen.');
      if (e?.status === 400) throw httpError(400, `Anfrage von Claude abgelehnt: ${e.message}`);
      if (/credential|api key|apiKey|authentication/i.test(`${e?.name} ${e?.message}`)) {
        client = anthropicClient || null;
        throw httpError(401, 'Kein Claude-Zugang eingerichtet. ANTHROPIC_API_KEY setzen oder „ant auth login“ ausführen.');
      }
      throw httpError(502, `Claude-API-Fehler${e?.status ? ` ${e.status}` : ''}: ${e?.message ?? e}`);
    }
    if (res.stop_reason === 'refusal') throw httpError(422, 'Claude hat die Anfrage abgelehnt.');
    if (res.stop_reason === 'max_tokens') throw httpError(502, 'Antwort von Claude abgeschnitten (max_tokens erreicht).');
    // Neu bei den 5.6-Modellen: Die Ausgabe hat das Schema nie erfüllt. Die Antwort ist unbrauchbar (oft halbes JSON).
    if (res.stop_reason === 'schema_enforcement_failed') throw httpError(502, 'Antwort von Claude passt nicht zum JSON-Schema (schema_enforcement_failed) – eine neue Anfrage kann gelingen.');
    const data = parseJson(finalText(res.content), 'Claude');
    const usage = { input: res.usage?.input_tokens ?? 0, output: res.usage?.output_tokens ?? 0 };
    return { data, usage, costUsd: cost(usage, model, res.model), model: res.model ?? model };
  };
}

function anthropicBlock(b) {
  if (b.type === 'text') return { type: 'text', text: b.text };
  if (b.type === 'image') return { type: 'image', source: { type: 'base64', media_type: b.mediaType, data: b.data } };
  throw httpError(400, `Unbekannter Inhaltstyp „${b?.type}“`);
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

// ---------------------------------------------------------------------------------------------
// OpenAI (Responses API; über OPENAI_BASE_URL auch kompatible Anbieter, sofern sie /responses können)

// Modelle ohne Reasoning: dort führt reasoning.effort zu HTTP 400 („not supported for non-reasoning models“).
const OPENAI_NO_REASONING = /^(gpt-4o|gpt-4\.1|gpt-4-|gpt-4$|gpt-3\.5|chatgpt-)/i;

function openaiProvider({ model, apiKey, env, fetchImpl }) {
  const base = String(env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  return async function ask(opts) {
    const { system, content, schema, maxTokens = 16000 } = opts;
    const key = apiKey || env.OPENAI_API_KEY;
    if (!key) throw httpError(401, 'Kein OpenAI-Schlüssel: Umgebungsvariable OPENAI_API_KEY setzen.');
    const body = {
      model,
      input: [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: content.map(openaiBlock) },
      ],
      text: { format: { type: 'json_schema', name: 'antwort', schema, strict: true } },
      max_output_tokens: maxTokens,
      store: false,
    };
    // Effort nur senden, wenn er ausdrücklich gesetzt ist (Standard der Modelle ist ohnehin „medium“) und das
    // Modell Reasoning kann – sonst antwortet die API mit 400. effort: null schaltet es immer ab.
    if (opts.effort != null && !OPENAI_NO_REASONING.test(model)) body.reasoning = { effort: opts.effort };

    const res = await postJson(fetchImpl, `${base}/responses`, { Authorization: `Bearer ${key}` }, body, 'OpenAI');
    if (res.error) throw httpError(502, `OpenAI-API-Fehler: ${res.error.message ?? JSON.stringify(res.error)}`);
    const parts = (res.output || []).filter((o) => o?.type === 'message').flatMap((o) => o.content || []);
    const refusal = parts.find((p) => p?.type === 'refusal');
    if (refusal) throw httpError(422, `OpenAI hat die Anfrage abgelehnt${refusal.refusal ? `: ${refusal.refusal}` : '.'}`);
    if (res.status === 'incomplete') {
      const why = res.incomplete_details?.reason;
      if (why === 'content_filter') throw httpError(422, 'OpenAI hat die Antwort gefiltert (content_filter).');
      throw httpError(502, `Antwort von OpenAI unvollständig (${why || 'unbekannter Grund'}).`);
    }
    if (res.status && res.status !== 'completed') throw httpError(502, `OpenAI-Antwort mit Status „${res.status}“.`);
    const text = parts.filter((p) => p?.type === 'output_text').map((p) => p.text).join('');
    const data = parseJson(text, 'OpenAI');
    const usage = { input: res.usage?.input_tokens ?? 0, output: res.usage?.output_tokens ?? 0 };
    return { data, usage, costUsd: cost(usage, model, res.model), model: res.model ?? model };
  };
}

function openaiBlock(b) {
  if (b.type === 'text') return { type: 'input_text', text: b.text };
  if (b.type === 'image') return { type: 'input_image', image_url: `data:${b.mediaType};base64,${b.data}` };
  throw httpError(400, `Unbekannter Inhaltstyp „${b?.type}“`);
}

// ---------------------------------------------------------------------------------------------
// Gemini (REST generateContent)

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_LEVELS = { none: 'MINIMAL', minimal: 'MINIMAL', low: 'LOW', medium: 'MEDIUM', high: 'HIGH', xhigh: 'HIGH', max: 'HIGH' };
// Diese finishReasons bedeuten: Inhalt wurde blockiert bzw. verweigert.
const GEMINI_BLOCKED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'LANGUAGE']);

function geminiProvider({ model, apiKey, env, fetchImpl }) {
  const major = Number(/^gemini-(\d+)/i.exec(model)?.[1] ?? 0);
  return async function ask({ system, content, schema, maxTokens = 16000, effort = 'medium' }) {
    const key = apiKey || env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
    if (!key) throw httpError(401, 'Kein Gemini-Schlüssel: Umgebungsvariable GEMINI_API_KEY (oder GOOGLE_API_KEY) setzen.');
    const generationConfig = {
      maxOutputTokens: maxTokens,
      responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: toGeminiSchema(schema) } },
    };
    // thinkingLevel gibt es erst ab Gemini 3; bei älteren Modellen wäre es ein Fehler → dort weglassen.
    const level = effort ? GEMINI_LEVELS[String(effort).toLowerCase()] : undefined;
    if (level && major >= 3) generationConfig.thinkingConfig = { thinkingLevel: level };
    const body = {
      ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
      contents: [{ role: 'user', parts: content.map(geminiPart) }],
      generationConfig,
    };
    const url = `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`;
    const res = await postJson(fetchImpl, url, { 'x-goog-api-key': key }, body, 'Gemini');
    const block = res.promptFeedback?.blockReason;
    if (block) throw httpError(422, `Gemini hat die Anfrage blockiert (${block}).`);
    const cand = res.candidates?.[0];
    if (!cand) throw httpError(422, 'Gemini hat keine Antwort geliefert.');
    if (GEMINI_BLOCKED.has(cand.finishReason)) throw httpError(422, `Gemini hat die Antwort verweigert (${cand.finishReason}).`);
    if (cand.finishReason === 'MAX_TOKENS') throw httpError(502, 'Antwort von Gemini abgeschnitten (maxOutputTokens erreicht).');
    // Gedanken-Teile (thought: true) gehören nicht zur Antwort.
    const text = (cand.content?.parts || []).filter((p) => typeof p?.text === 'string' && !p.thought).map((p) => p.text).join('');
    const data = parseJson(text, 'Gemini');
    const u = res.usageMetadata || {};
    // Denk-Token werden wie Ausgabe-Token berechnet.
    const usage = { input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
    return { data, usage, costUsd: cost(usage, model, res.modelVersion), model: res.modelVersion ?? model };
  };
}

function geminiPart(b) {
  if (b.type === 'text') return { text: b.text };
  if (b.type === 'image') return { inline_data: { mime_type: b.mediaType, data: b.data } };
  throw httpError(400, `Unbekannter Inhaltstyp „${b?.type}“`);
}

// Laut Referenz unterstützte JSON-Schema-Schlüssel; alles andere ignoriert der Server bestenfalls.
const GEMINI_KEYS = new Set(['$id', '$defs', '$ref', '$anchor', 'type', 'format', 'title', 'description', 'enum', 'items', 'prefixItems',
  'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf', 'oneOf', 'properties', 'additionalProperties', 'required', 'propertyOrdering']);

/**
 * JSON-Schema → von Gemini unterstützte Teilmenge (reine Funktion, verändert die Eingabe nicht).
 * Entfernt unbekannte Schlüssel, macht aus `const` ein einelementiges `enum` und lässt `enum` nur bei
 * Zeichenketten und Zahlen stehen. additionalProperties, enum und integer bleiben erhalten (alle belegt).
 */
export function toGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'const') { if (!('enum' in schema)) out.enum = [v]; continue; }
    if (!GEMINI_KEYS.has(k)) continue;
    if (k === 'properties' || k === '$defs') out[k] = Object.fromEntries(Object.entries(v || {}).map(([n, s]) => [n, toGeminiSchema(s)]));
    else if (k === 'items' || k === 'additionalProperties') out[k] = typeof v === 'object' ? toGeminiSchema(v) : v;
    else if (k === 'prefixItems' || k === 'anyOf' || k === 'oneOf') out[k] = v.map(toGeminiSchema);
    else if (Array.isArray(v)) out[k] = v.slice();
    else out[k] = v;
  }
  if (out.enum) {
    const types = [].concat(out.type ?? []);
    const ok = types.length === 0 ? out.enum.every((e) => typeof e === 'string' || typeof e === 'number')
      : types.every((t) => t === 'string' || t === 'number' || t === 'integer' || t === 'null');
    if (!ok) delete out.enum;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Gemeinsames

async function postJson(fetchImpl, url, headers, body, name) {
  if (typeof fetchImpl !== 'function') throw httpError(502, 'Kein fetch verfügbar (Node 18 oder neuer nötig).');
  let r;
  try {
    r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  } catch (e) {
    throw httpError(502, `${name} nicht erreichbar: ${e?.cause?.message || e?.message || e}`);
  }
  const raw = await r.text();
  let json = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { /* kein JSON */ }
  if (!r.ok) throw apiError(r.status, json, raw, name);
  if (!json || typeof json !== 'object') throw httpError(502, `${name}-API lieferte kein gültiges JSON.`);
  return json;
}

/** HTTP-Fehler eines Anbieters → einheitlicher Fehler. Gemini meldet ungültige Schlüssel als 400 API_KEY_INVALID. */
function apiError(status, json, raw, name) {
  const err = json?.error || {};
  const msg = err.message || String(raw || '').slice(0, 300) || `HTTP ${status}`;
  const keyInvalid = (err.details || []).some((d) => d?.reason === 'API_KEY_INVALID') || /api[ _-]?key not valid|invalid api key|incorrect api key/i.test(msg);
  if (status === 401 || status === 403 || keyInvalid) return httpError(401, `${name}-API-Schlüssel ungültig oder ohne Berechtigung: ${msg}`);
  if (status === 429) return httpError(429, `Zu viele Anfragen an ${name} (oder Kontingent erschöpft) – kurz warten und erneut versuchen: ${msg}`);
  if (status === 400 || status === 404 || status === 422) return httpError(400, `Anfrage von ${name} abgelehnt: ${msg}`);
  return httpError(502, `${name}-API-Fehler ${status}: ${msg}`);
}

function parseJson(text, name) {
  if (!text || !text.trim()) throw httpError(422, `${name} hat keinen Text geliefert.`);
  try { return JSON.parse(text); } catch { throw httpError(422, `Antwort von ${name} war kein gültiges JSON.`); }
}

function cost(usage, ...models) {
  const p = models.map((m) => m && PRICES[m]).find(Boolean);
  if (!p) return null;
  return (usage.input * p[0] + usage.output * p[1]) / 1e6;
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
