// Cliente mínimo da Gemini API (REST) com saída JSON por schema e Files API.
// Sem SDK para rodar igual no Deno (Edge Functions) e no Node (testes).

import { env } from './env.js';

const API = 'https://generativelanguage.googleapis.com';

export class QuotaError extends Error {
  constructor(message, retryAfterMs, model) {
    super(message);
    this.name = 'QuotaError';
    this.retryAfterMs = retryAfterMs;
    this.model = model;
  }
}

const key = (apiKey) => {
  const k = apiKey ?? env('GEMINI_API_KEY');
  if (!k) throw new Error('GEMINI_API_KEY ausente');
  return k;
};

function retryDelayMs(errBody) {
  const info = errBody?.error?.details?.find((d) => d['@type']?.includes('RetryInfo'));
  const m = info?.retryDelay?.match(/^([\d.]+)s$/);
  return m ? Math.ceil(Number(m[1]) * 1000) : null;
}

/**
 * 429 do Google. A mensagem ("You exceeded your current quota...") é a mesma para todo limite; o tipo vem em
 * error.details (QuotaFailure.violations[].quotaId), por exemplo GenerateRequestsPerDayPerProjectPerModel-FreeTier
 * ou GenerateContentInputTokensPerModelPerMinute-FreeTier. Os ids vão no começo da mensagem para não serem cortados.
 */
export function quotaError(data, model, wait = retryDelayMs(data)) {
  const ids = (data?.error?.details ?? []).filter((d) => d['@type']?.includes('QuotaFailure'))
    .flatMap((d) => d.violations ?? []).map((v) => v.quotaId).filter(Boolean);
  const msg = data?.error?.message ?? 'cota esgotada';
  const e = new QuotaError(ids.length ? `[${[...new Set(ids)].join(', ')}] ${msg}` : msg, wait, model);
  e.quotaIds = [...new Set(ids)];
  return e;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Gera JSON validado por schema.
 * @param {object} o
 * @param {string} o.model
 * @param {string} o.system
 * @param {string|Array<object>} o.user   texto, ou lista de `parts` (text / fileData / inlineData)
 * @param {object} o.schema               JSON Schema da resposta
 * @param {number} [o.maxRetries=2]       retries em 429 curto (≤ 20 s)
 * @param {number} [o.serverRetries=1]    retries em 5xx e falha de rede (depois disso o roteador tenta outro modelo)
 * @param {() => void} [o.onRequest]      chamado a cada pedido enviado (o Google conta todos na cota, inclusive os que falham)
 */
export async function generateJson({ model, system, user, schema, apiKey, temperature, maxRetries = 2, serverRetries = 1, timeoutMs = 120_000, onRequest }) {
  const parts = typeof user === 'string' ? [{ text: user }] : user;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
      ...(temperature === undefined ? {} : { temperature }),
    },
  };
  let attempt = 0;
  let serverFails = 0;
  for (;;) {
    const t0 = Date.now();
    let res;
    onRequest?.();
    try {
      res = await fetch(`${API}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key(apiKey) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (serverFails++ >= serverRetries) throw transient(`sem resposta: ${err?.message ?? err}`, model);
      attempt++;
      await sleep(2 ** serverFails * 1000);
      continue;
    }
    const latencyMs = Date.now() - t0;
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (res.status === 429) {
      const wait = retryDelayMs(data);
      // cota diária ou espera longa: não adianta segurar a função; o roteador tenta outro modelo
      if (wait === null || wait > 20_000 || attempt++ >= maxRetries) {
        throw quotaError(data, model, wait);
      }
      await sleep(wait);
      continue;
    }
    if (res.status >= 500) {
      if (serverFails++ >= serverRetries) throw transient(`Gemini HTTP ${res.status}: ${text.slice(0, 300)}`, model);
      attempt++;
      await sleep(2 ** serverFails * 1000);
      continue;
    }
    if (!res.ok || !data) throw new Error(`Gemini HTTP ${res.status}: ${text.slice(0, 300)}`);
    const cand = data.candidates?.[0];
    const out = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
    let json;
    try { json = JSON.parse(out); } catch {
      throw new Error(`resposta não é JSON (finishReason=${cand?.finishReason}): ${out.slice(0, 200)}`);
    }
    const u = data.usageMetadata ?? {};
    return {
      json,
      latencyMs,
      finishReason: cand?.finishReason,
      usage: {
        input: u.promptTokenCount ?? 0,
        output: u.candidatesTokenCount ?? 0,
        thinking: u.thoughtsTokenCount ?? 0,
        cached: u.cachedContentTokenCount ?? 0,
        byModality: u.promptTokensDetails ?? null,
      },
      model,
      retries: attempt,
    };
  }
}

/** Servidor sobrecarregado (503 "high demand"), 5xx ou sem resposta: vale tentar outro modelo. */
function transient(message, model) {
  const e = new Error(message);
  e.transient = true;
  e.model = model;
  return e;
}

/** O Google recusou porque a cota do DIA acabou (não adianta tentar esse modelo de novo até a meia-noite do Pacífico). */
// Com o quotaId do Google, só o limite POR DIA tira o modelo da fila; o por minuto só pula para o próximo modelo
// (17/12: 429 "quota exceeded" num modelo que respondeu 17 s depois travou a análise por engano).
export const isDailyQuota = (err) => err instanceof QuotaError
  && (err.quotaIds?.length
    ? err.quotaIds.some((id) => /PerDay/i.test(id))
    : (err.retryAfterMs ?? 0) > 30 * 60_000 || /per ?day|perday|daily/i.test(err.message));

/**
 * Tenta os modelos em ordem; pula para o próximo quando um está sem cota ou sobrecarregado.
 * Devolve (e anexa aos erros) `requests` = pedidos enviados por modelo e `exhausted` = modelos sem cota hoje,
 * para o banco contar a cota como o Google conta.
 */
export async function generateJsonRouted({ models, ...o }) {
  const skipped = [];
  const requests = {};
  const exhausted = [];
  let lastTransient = null;
  const tag = (e) => Object.assign(e, { skipped, requests, exhausted });
  for (const model of models) {
    try {
      const r = await generateJson({ model, ...o, onRequest: () => { requests[model] = (requests[model] ?? 0) + 1; } });
      return { ...r, skipped, requests, exhausted };
    } catch (err) {
      if (err instanceof QuotaError || err.transient) {
        skipped.push({ model, error: String(err.message).slice(0, 400) });
        if (isDailyQuota(err)) exhausted.push(model);
        if (err.transient) lastTransient = err;
        continue;
      }
      err.model ??= model;
      throw tag(err);
    }
  }
  throw tag(lastTransient ?? new QuotaError(`cota esgotada em todos os modelos: ${models.join(', ')}`, null, null));
}

/** Modelo ocupado, fora do ar ou sem resposta: o roteador do chat passa para o próximo. */
export class UnavailableError extends Error {
  constructor(message, model) {
    super(message);
    this.name = 'UnavailableError';
    this.model = model;
  }
}

/**
 * Resposta em texto livre (chat), conversa com várias mensagens.
 * Gemma não aceita systemInstruction na API: as instruções vão no início da 1ª mensagem.
 * @param {Array<{role:'user'|'model', parts:Array<{text:string}>}>} o.contents
 */
export async function generateText({ model, system, contents, apiKey, temperature = 0.3, maxOutputTokens = 800, timeoutMs = 25_000 }) {
  const inline = model.startsWith('gemma-');
  const cs = contents.map((c) => ({ role: c.role, parts: c.parts.map((p) => ({ ...p })) }));
  if (inline && system) cs[0].parts.unshift({ text: `${system}\n\n---\n\n` });
  const body = {
    ...(inline || !system ? {} : { systemInstruction: { parts: [{ text: system }] } }),
    contents: cs,
    generationConfig: { temperature, maxOutputTokens },
  };
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(`${API}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key(apiKey) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new UnavailableError(`sem resposta: ${err?.message ?? err}`, model);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (res.status === 429) throw quotaError(data, model);
  if (!res.ok || !data) throw new UnavailableError(`HTTP ${res.status}: ${(data?.error?.message ?? text).slice(0, 200)}`, model);
  const cand = data.candidates?.[0];
  const out = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim();
  if (!out) throw new UnavailableError(`resposta vazia (finishReason=${cand?.finishReason})`, model);
  const u = data.usageMetadata ?? {};
  return {
    text: out, model, latencyMs: Date.now() - t0, finishReason: cand?.finishReason,
    usage: { input: u.promptTokenCount ?? 0, output: u.candidatesTokenCount ?? 0, thinking: u.thoughtsTokenCount ?? 0 },
  };
}

/**
 * Tenta os modelos em ordem; pula o que estiver sem cota, ocupado ou com erro.
 * budgetMs = tempo total máximo (a pessoa está esperando a resposta na tela).
 */
export async function generateTextRouted({ models, timeoutMs = 12_000, budgetMs = 30_000, ...o }) {
  const skipped = [];
  const requests = {};
  const exhausted = [];
  const t0 = Date.now();
  for (const model of models) {
    const left = budgetMs - (Date.now() - t0);
    if (left < 3000) { skipped.push({ model, error: 'sem tempo (limite da resposta)' }); continue; }
    requests[model] = (requests[model] ?? 0) + 1;
    try {
      const r = await generateText({ model, ...o, timeoutMs: Math.min(timeoutMs, left) });
      return { ...r, skipped, requests, exhausted };
    } catch (err) {
      skipped.push({ model, error: String(err?.message ?? err).slice(0, 400) });
      if (isDailyQuota(err)) exhausted.push(model);
    }
  }
  const e = new UnavailableError(`nenhum modelo respondeu: ${models.join(', ')}`, null);
  Object.assign(e, { skipped, requests, exhausted });
  throw e;
}

/**
 * Envia um arquivo para a Files API (protocolo resumable, em 2 passos).
 * Os arquivos ficam 48 h no Google e são apagados por nós logo após a análise.
 * @returns {Promise<{name:string, uri:string, mimeType:string, state:string, sizeBytes:string}>}
 */
export async function uploadFile({ bytes, mime, displayName, apiKey, timeoutMs = 60_000 }) {
  const start = await fetch(`${API}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': key(apiKey),
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.length),
      'X-Goog-Upload-Header-Content-Type': mime,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: displayName } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!start.ok || !uploadUrl) throw new Error(`Files API start HTTP ${start.status}: ${(await start.text()).slice(0, 300)}`);
  const up = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body: bytes,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await up.text();
  if (!up.ok) throw new Error(`Files API upload HTTP ${up.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text).file;
}

export async function getFile(name, { apiKey } = {}) {
  const r = await fetch(`${API}/v1beta/${name}`, { headers: { 'x-goog-api-key': key(apiKey) } });
  if (!r.ok) throw new Error(`Files API get HTTP ${r.status}`);
  return r.json();
}

/** Apaga o arquivo no Google. 404 conta como apagado (já expirou). */
export async function deleteFile(name, { apiKey } = {}) {
  const r = await fetch(`${API}/v1beta/${name}`, { method: 'DELETE', headers: { 'x-goog-api-key': key(apiKey) } });
  if (!r.ok && r.status !== 404) throw new Error(`Files API delete HTTP ${r.status}`);
  return true;
}
