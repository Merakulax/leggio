import test from 'node:test';
import assert from 'node:assert/strict';
import { PRICES, parseModelSpec, createProvider, toGeminiSchema } from '../tools/llm/providers.mjs';
import { VALIDATE_SCHEMA, TRANSCRIBE_SCHEMA } from '../tools/prompts.mjs';

// --- Hilfen ----------------------------------------------------------------------------------
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const CONTENT = [
  { type: 'text', text: 'Bild 1:' },
  { type: 'image', mediaType: 'image/png', data: PNG },
  { type: 'text', text: 'Prüfe die Noten.' },
];
const ANSWER = { overall: 'ok', summary: 'Alles stimmt.', issues: [] };
const ask = (p, more = {}) => p.ask({ system: 'Du bist Notenstecher.', content: CONTENT, schema: VALIDATE_SCHEMA, ...more });

/** Fake-Anthropic-Client: zeichnet Parameter auf, liefert `reply` oder wirft `error`. */
function fakeAnthropic(reply, error) {
  const calls = [];
  return {
    calls,
    messages: {
      stream(params) {
        calls.push(params);
        return { finalMessage: async () => { if (error) throw error; return reply; } };
      },
    },
  };
}
const claudeReply = (text, more = {}) => ({
  model: 'claude-sonnet-5-5', stop_reason: 'end_turn',
  content: [{ type: 'text', text }], usage: { input_tokens: 1000, output_tokens: 200 }, ...more,
});

/** Fake-fetch: zeichnet Anfragen auf und antwortet mit status/json. */
function fakeFetch(status, json) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const text = typeof json === 'string' ? json : JSON.stringify(json);
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };
  f.calls = calls;
  return f;
}
const openaiReply = (text, more = {}) => ({
  id: 'resp_1', model: 'gpt-6.3-astra-2026-11-20', status: 'completed',
  output: [
    { type: 'reasoning', summary: [] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
  ],
  usage: { input_tokens: 1000, output_tokens: 200, output_tokens_details: { reasoning_tokens: 150 } },
  ...more,
});
const geminiReply = (text, more = {}) => ({
  candidates: [{ content: { role: 'model', parts: [{ text: 'nachdenken…', thought: true }, { text }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 300, totalTokenCount: 1500 },
  modelVersion: 'gemini-3.8-flash',
  ...more,
});
const env = { OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'g-test' };
async function rejectsWith(promise, status, re) {
  await assert.rejects(promise, (e) => { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return true; });
}

// --- parseModelSpec --------------------------------------------------------------------------
test('parseModelSpec: Präfixe, Erkennung am Namen und deutsche Fehler', () => {
  assert.deepEqual(parseModelSpec('claude-sonnet-5-5'), { provider: 'anthropic', model: 'claude-sonnet-5-5' });
  assert.deepEqual(parseModelSpec('anthropic:claude-opus-5-5'), { provider: 'anthropic', model: 'claude-opus-5-5' });
  assert.deepEqual(parseModelSpec('openai:gpt-6.3-astra'), { provider: 'openai', model: 'gpt-6.3-astra' });
  assert.deepEqual(parseModelSpec('gemini:gemini-3.8-flash'), { provider: 'gemini', model: 'gemini-3.8-flash' });
  assert.deepEqual(parseModelSpec('gpt-6.1-sol'), { provider: 'openai', model: 'gpt-6.1-sol' });
  assert.deepEqual(parseModelSpec('gemini-4-argon'), { provider: 'gemini', model: 'gemini-4-argon' });
  // nur der erste Doppelpunkt trennt (z. B. feinjustierte OpenAI-Modelle)
  assert.deepEqual(parseModelSpec('openai:ft:gpt-x:org:1'), { provider: 'openai', model: 'ft:gpt-x:org:1' });
  assert.throws(() => parseModelSpec('mistral:large'), (e) => e.status === 400 && /Unbekannter Anbieter „mistral“/.test(e.message));
  assert.throws(() => parseModelSpec('llama-4'), /Anbieter für „llama-4“ unbekannt/);
  assert.throws(() => parseModelSpec(''), /Modell fehlt/);
  assert.throws(() => parseModelSpec('openai:'), /Modellname fehlt/);
});

test('createProvider liefert provider und model', () => {
  const p = createProvider('gemini:gemini-3.8-flash', { env, fetchImpl: fakeFetch(200, {}) });
  assert.equal(p.provider, 'gemini');
  assert.equal(p.model, 'gemini-3.8-flash');
  assert.equal(typeof p.ask, 'function');
});

// --- Anthropic -------------------------------------------------------------------------------
test('Anthropic: Anfrageformat, JSON, usage und Kosten', async () => {
  const client = fakeAnthropic(claudeReply(JSON.stringify(ANSWER)));
  const p = createProvider('claude-sonnet-5-5', { anthropicClient: client });
  const r = await ask(p);
  const params = client.calls[0];
  assert.equal(params.model, 'claude-sonnet-5-5');
  assert.equal(params.max_tokens, 16000);
  assert.equal(params.system, 'Du bist Notenstecher.');
  assert.deepEqual(params.output_config, { effort: 'medium', format: { type: 'json_schema', schema: VALIDATE_SCHEMA } });
  assert.deepEqual(params.messages[0].content, [
    { type: 'text', text: 'Bild 1:' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
    { type: 'text', text: 'Prüfe die Noten.' },
  ]);
  assert.deepEqual(r.data, ANSWER);
  assert.deepEqual(r.usage, { input: 1000, output: 200 });
  assert.equal(r.model, 'claude-sonnet-5-5');
  assert.ok(Math.abs(r.costUsd - (1000 * 2 + 200 * 10) / 1e6) < 1e-12);
});

test('Anthropic: Effort und maxTokens werden durchgereicht, effort null lässt ihn weg', async () => {
  const client = fakeAnthropic(claudeReply('{}'));
  const p = createProvider('claude-opus-5-5', { anthropicClient: client });
  await ask(p, { effort: 'high', maxTokens: 32000 });
  await ask(p, { effort: null });
  assert.equal(client.calls[0].output_config.effort, 'high');
  assert.equal(client.calls[0].max_tokens, 32000);
  assert.equal('effort' in client.calls[1].output_config, false);
});

test('Anthropic: nach serverseitigem Fallback zählt nur der Text hinter dem fallback-Block', async () => {
  const reply = claudeReply('', { content: [{ type: 'text', text: '{"kaputt' }, { type: 'fallback' }, { type: 'text', text: JSON.stringify(ANSWER) }] });
  const r = await ask(createProvider('claude-sonnet-5-5', { anthropicClient: fakeAnthropic(reply) }));
  assert.deepEqual(r.data, ANSWER);
});

test('Anthropic: unbekannter Preis → costUsd null', async () => {
  const reply = claudeReply('{}', { model: 'claude-test-9' });
  const r = await ask(createProvider('anthropic:claude-test-9', { anthropicClient: fakeAnthropic(reply) }));
  assert.equal(r.costUsd, null);
  assert.equal(r.model, 'claude-test-9');
});

test('Anthropic: Fehlerabbildung', async () => {
  const err = (status, message = 'x') => Object.assign(new Error(message), { status });
  const mk = (reply, error) => createProvider('claude-sonnet-5-5', { anthropicClient: fakeAnthropic(reply, error) });
  await rejectsWith(ask(mk(null, err(401))), 401, /Schlüssel/);
  await rejectsWith(ask(mk(null, err(403, 'model not enabled'))), 403, /Kein Zugriff auf claude-sonnet-5-5.*403/);
  await rejectsWith(ask(mk(null, err(429))), 429, /Zu viele Anfragen/);
  await rejectsWith(ask(mk(null, err(400, 'schema zu groß'))), 400, /schema zu groß/);
  await rejectsWith(ask(mk(null, err(529, 'overloaded'))), 502, /Claude-API-Fehler 529/);
  await rejectsWith(ask(mk(null, new Error('Could not resolve authentication method.'))), 401, /Kein Claude-Zugang/);
  await rejectsWith(ask(mk(claudeReply('', { stop_reason: 'refusal', content: [] }))), 422, /abgelehnt/);
  await rejectsWith(ask(mk(claudeReply('das ist kein JSON'))), 422, /kein gültiges JSON/);
  await rejectsWith(ask(mk(claudeReply('{"a', { stop_reason: 'max_tokens' }))), 502, /abgeschnitten/);
  await rejectsWith(ask(mk(claudeReply(JSON.stringify(ANSWER), { stop_reason: 'schema_enforcement_failed' }))), 502, /JSON-Schema/);
});

// --- OpenAI ----------------------------------------------------------------------------------
test('OpenAI: Responses-Anfrage mit Bild, Text und striktem Schema', async () => {
  const f = fakeFetch(200, openaiReply(JSON.stringify(ANSWER)));
  const p = createProvider('openai:gpt-6.3-astra', { env, fetchImpl: f });
  const r = await ask(p, { effort: 'low' });
  const { url, init, body } = f.calls[0];
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer sk-test');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(body.model, 'gpt-6.3-astra');
  assert.deepEqual(body.input, [
    { role: 'system', content: 'Du bist Notenstecher.' },
    { role: 'user', content: [
      { type: 'input_text', text: 'Bild 1:' },
      { type: 'input_image', image_url: `data:image/png;base64,${PNG}` },
      { type: 'input_text', text: 'Prüfe die Noten.' },
    ] },
  ]);
  assert.deepEqual(body.text, { format: { type: 'json_schema', name: 'antwort', schema: VALIDATE_SCHEMA, strict: true } });
  assert.equal(body.max_output_tokens, 16000);
  assert.deepEqual(body.reasoning, { effort: 'low' });
  assert.deepEqual(r.data, ANSWER);
  assert.deepEqual(r.usage, { input: 1000, output: 200 });
  assert.equal(r.model, 'gpt-6.3-astra-2026-11-20');
  assert.ok(Math.abs(r.costUsd - (1000 * 8 + 200 * 40) / 1e6) < 1e-12);
});

test('OpenAI: Effort nur, wenn ausdrücklich gesetzt und das Modell Reasoning kann', async () => {
  const f = fakeFetch(200, openaiReply('{}'));
  await ask(createProvider('openai:gpt-6.3-astra', { env, fetchImpl: f }));
  await ask(createProvider('openai:gpt-4.1', { env, fetchImpl: f }), { effort: 'high' });
  await ask(createProvider('openai:gpt-6.3-astra', { env, fetchImpl: f }), { effort: null });
  for (const c of f.calls) assert.equal('reasoning' in c.body, false);
});

test('OpenAI: Schlüssel aus Parameter, Basis-URL aus OPENAI_BASE_URL, unbekannter Preis → null', async () => {
  const f = fakeFetch(200, openaiReply('{"x":1}', { model: 'local-vision' }));
  const p = createProvider('openai:local-vision', { apiKey: 'k2', env: { OPENAI_BASE_URL: 'http://127.0.0.1:8080/v1/' }, fetchImpl: f });
  const r = await ask(p);
  assert.equal(f.calls[0].url, 'http://127.0.0.1:8080/v1/responses');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer k2');
  assert.equal(r.costUsd, null);
  assert.deepEqual(r.data, { x: 1 });
});

test('OpenAI: Fehlerabbildung', async () => {
  const mk = (status, json, e = env) => createProvider('openai:gpt-6.3-astra', { env: e, fetchImpl: fakeFetch(status, json) });
  await rejectsWith(ask(mk(200, openaiReply('{}'), {})), 401, /OPENAI_API_KEY/);
  await rejectsWith(ask(mk(401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } })), 401, /Incorrect API key/);
  await rejectsWith(ask(mk(429, { error: { message: 'Rate limit reached' } })), 429, /Zu viele Anfragen an OpenAI/);
  await rejectsWith(ask(mk(400, { error: { message: "Invalid schema for response_format 'antwort'" } })), 400, /Invalid schema/);
  await rejectsWith(ask(mk(500, 'Internal Server Error')), 502, /OpenAI-API-Fehler 500/);
  const refusal = openaiReply('', { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Dabei kann ich nicht helfen.' }] }] });
  await rejectsWith(ask(mk(200, refusal)), 422, /abgelehnt: Dabei kann ich nicht helfen/);
  await rejectsWith(ask(mk(200, openaiReply('kein JSON'))), 422, /kein gültiges JSON/);
  await rejectsWith(ask(mk(200, openaiReply('', { output: [] }))), 422, /keinen Text/);
  await rejectsWith(ask(mk(200, openaiReply('{"a', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }))), 502, /unvollständig \(max_output_tokens\)/);
  await rejectsWith(ask(mk(200, openaiReply('', { status: 'incomplete', incomplete_details: { reason: 'content_filter' } }))), 422, /gefiltert/);
  // Netzwerkfehler
  const down = createProvider('openai:gpt-6.3-astra', { env, fetchImpl: async () => { throw new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') }); } });
  await rejectsWith(ask(down), 502, /nicht erreichbar: ECONNREFUSED/);
});

// --- Gemini ----------------------------------------------------------------------------------
test('Gemini: generateContent mit inline_data, responseFormat und thinkingLevel', async () => {
  const f = fakeFetch(200, geminiReply(JSON.stringify(ANSWER)));
  const p = createProvider('gemini:gemini-3.8-flash', { env, fetchImpl: f });
  const r = await ask(p, { maxTokens: 8000 });
  const { url, init, body } = f.calls[0];
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');
  assert.equal(init.headers['x-goog-api-key'], 'g-test');
  assert.ok(!url.includes('g-test'), 'Schlüssel gehört in den Kopf, nicht in die URL');
  assert.deepEqual(body.system_instruction, { parts: [{ text: 'Du bist Notenstecher.' }] });
  assert.deepEqual(body.contents, [{ role: 'user', parts: [
    { text: 'Bild 1:' },
    { inline_data: { mime_type: 'image/png', data: PNG } },
    { text: 'Prüfe die Noten.' },
  ] }]);
  assert.deepEqual(body.generationConfig, {
    maxOutputTokens: 8000,
    responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: toGeminiSchema(VALIDATE_SCHEMA) } },
    thinkingConfig: { thinkingLevel: 'MEDIUM' },
  });
  assert.deepEqual(r.data, ANSWER);
  // Denk-Token zählen als Ausgabe
  assert.deepEqual(r.usage, { input: 1000, output: 500 });
  assert.equal(r.model, 'gemini-3.8-flash');
  assert.ok(Math.abs(r.costUsd - (1000 * 0.75 + 500 * 3.75) / 1e6) < 1e-12);
});

test('Gemini: thinkingLevel-Abbildung, nicht bei Gemini 2, Schlüssel aus GOOGLE_API_KEY', async () => {
  const f = fakeFetch(200, geminiReply('{}'));
  await ask(createProvider('gemini:gemini-4-argon', { env, fetchImpl: f }), { effort: 'xhigh' });
  await ask(createProvider('gemini:gemini-3.8-flash', { env, fetchImpl: f }), { effort: 'low' });
  await ask(createProvider('gemini:gemini-2.5-flash', { env, fetchImpl: f }), { effort: 'high' });
  await ask(createProvider('gemini:gemini-3.8-flash', { env: { GOOGLE_API_KEY: 'g2' }, fetchImpl: f }), { effort: null });
  assert.deepEqual(f.calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH' });
  assert.deepEqual(f.calls[1].body.generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
  assert.equal('thinkingConfig' in f.calls[2].body.generationConfig, false);
  assert.equal('thinkingConfig' in f.calls[3].body.generationConfig, false);
  assert.equal(f.calls[3].init.headers['x-goog-api-key'], 'g2');
});

test('Gemini: unbekannter Preis → costUsd null', async () => {
  const r = await ask(createProvider('gemini:gemini-9-test', { env, fetchImpl: fakeFetch(200, geminiReply('{}', { modelVersion: 'gemini-9-test-001' })) }));
  assert.equal(r.costUsd, null);
  assert.equal(r.model, 'gemini-9-test-001');
});

test('Gemini: Fehlerabbildung', async () => {
  const mk = (status, json, e = env) => createProvider('gemini:gemini-3.8-flash', { env: e, fetchImpl: fakeFetch(status, json) });
  await rejectsWith(ask(mk(200, geminiReply('{}'), {})), 401, /GEMINI_API_KEY/);
  // Google meldet einen ungültigen Schlüssel als 400 mit reason API_KEY_INVALID
  const badKey = { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } };
  await rejectsWith(ask(mk(400, badKey)), 401, /Gemini-API-Schlüssel ungültig/);
  await rejectsWith(ask(mk(403, { error: { code: 403, message: 'Permission denied', status: 'PERMISSION_DENIED' } })), 401);
  await rejectsWith(ask(mk(429, { error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } })), 429, /Zu viele Anfragen an Gemini/);
  await rejectsWith(ask(mk(400, { error: { code: 400, message: 'Invalid JSON payload', status: 'INVALID_ARGUMENT' } })), 400, /Invalid JSON payload/);
  await rejectsWith(ask(mk(503, { error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } })), 502, /Gemini-API-Fehler 503/);
  await rejectsWith(ask(mk(200, { promptFeedback: { blockReason: 'SAFETY' } })), 422, /blockiert \(SAFETY\)/);
  await rejectsWith(ask(mk(200, geminiReply('', { candidates: [{ finishReason: 'PROHIBITED_CONTENT' }] }))), 422, /verweigert/);
  await rejectsWith(ask(mk(200, geminiReply('nicht json'))), 422, /kein gültiges JSON/);
  await rejectsWith(ask(mk(200, geminiReply('{"a', { candidates: [{ content: { parts: [{ text: '{"a' }] }, finishReason: 'MAX_TOKENS' }] }))), 502, /abgeschnitten/);
});

// --- toGeminiSchema --------------------------------------------------------------------------
test('toGeminiSchema: behält additionalProperties, enum, integer; entfernt Unbekanntes; rein', () => {
  const before = JSON.stringify(TRANSCRIBE_SCHEMA);
  const g = toGeminiSchema(TRANSCRIBE_SCHEMA);
  assert.equal(JSON.stringify(TRANSCRIBE_SCHEMA), before, 'Eingabe darf nicht verändert werden');
  // Unsere Schemas nutzen nur unterstützte Schlüssel → unverändert
  assert.deepEqual(g, TRANSCRIBE_SCHEMA);
  assert.deepEqual(toGeminiSchema(VALIDATE_SCHEMA), VALIDATE_SCHEMA);

  const s = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object', additionalProperties: false, required: ['a', 'b', 'c'],
    properties: {
      a: { type: 'integer', minimum: 0, multipleOf: 2, default: 4 },
      b: { type: 'string', pattern: '^x', minLength: 1, const: 'x' },
      c: { type: 'array', items: { type: 'boolean', enum: [true] }, uniqueItems: true, maxItems: 3 },
      d: { anyOf: [{ type: 'string', enum: ['p', 'q'] }, { type: 'null' }] },
    },
  };
  assert.deepEqual(toGeminiSchema(s), {
    type: 'object', additionalProperties: false, required: ['a', 'b', 'c'],
    properties: {
      a: { type: 'integer', minimum: 0 },
      b: { type: 'string', enum: ['x'] },
      c: { type: 'array', items: { type: 'boolean' }, maxItems: 3 },
      d: { anyOf: [{ type: 'string', enum: ['p', 'q'] }, { type: 'null' }] },
    },
  });
});

test('PRICES: Claude-Preise wie vorgegeben, Einträge sind [Eingabe, Ausgabe]', () => {
  assert.deepEqual(PRICES['claude-sonnet-5-6'], [2, 10]);
  assert.deepEqual(PRICES['claude-opus-5-6'], [4, 20]);
  assert.deepEqual(PRICES['claude-sonnet-5-5'], [2, 10]);
  assert.deepEqual(PRICES['claude-haiku-5-5'], [0.1, 0.5]);
  assert.deepEqual(PRICES['claude-opus-5-5'], [4, 20]);
  for (const [m, p] of Object.entries(PRICES)) assert.ok(Array.isArray(p) && p.length === 2 && p.every((x) => x > 0), m);
});
