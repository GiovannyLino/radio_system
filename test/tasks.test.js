import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTask } from '../supabase/functions/_shared/analyze-task.js';
import { serveTask, authorized } from '../supabase/functions/_shared/http.js';
import { PROMPT_VERSION } from '../supabase/functions/_shared/analysis.js';

const realFetch = globalThis.fetch;
let calls;

function mockFetch(routes) {
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method ?? 'GET';
    calls.push({ method, url: u, body: init.body ? JSON.parse(init.body) : undefined });
    for (const [match, reply] of routes) {
      if (match(method, u)) {
        const r = typeof reply === 'function' ? reply(init) : reply;
        return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status ?? 200 });
      }
    }
    throw new Error(`fetch não esperado: ${method} ${u}`);
  };
}

beforeEach(() => {
  calls = [];
  process.env.SUPABASE_URL = 'https://proj.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-jwt';
  process.env.GEMINI_API_KEY = 'gkey';
  process.env.RADAR_CRON_SECRET = 's3cr3t';
  delete process.env.EVAL_SPEECH;
});
afterEach(() => { globalThis.fetch = realFetch; });

const chunkRow = {
  id: 7, station_id: 'mix', audio_start: '2026-12-07T18:00:00.000Z', audio_s: 140, mime: 'audio/aac',
  gemini_file: 'files/abc', gemini_uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', attempts: 0,
  stations: { name: 'Mix FM', web_delay_s: 0 },
};
const geminiOk = {
  candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ trechos: [{ trecho: 1, eventos: [{
    categoria: 'sorteio_radio', programa: 'Mix Tudo', premio: 'par de ingressos', tempo: { tipo: 'relativo', expressao: 'daqui a duas horas', minutos: 120, dia: null, periodo: null, horario: null, gatilho: null },
    como_participar: { canal: 'whatsapp', contato: null, palavra_chave: 'MIX', instrucao: null }, prazo_inscricao: null, regras_citadas: null,
    evidencia: 'daqui a duas horas vamos sortear', inicio: '00:42', confianca: 0.9 }] }] }) }] } }],
  usageMetadata: { promptTokenCount: 4000, candidatesTokenCount: 300, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 3500 }] },
};

const isRest = (table, method) => (m, u) => m === method && u.startsWith(`https://proj.supabase.co/rest/v1/${table}`);

test('analyze: grava chamada, detecção com hora real, marca analisado e apaga o arquivo no Google', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes(':generateContent'), { body: geminiOk }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m, u) => m === 'DELETE' && u.endsWith('/v1beta/files/abc'), { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.deepEqual(r, { ok: true, analyzed: 1, detections: 1, consolidated: 0, model: 'gemini-3.5-flash-lite' });
  const det = calls.find((c) => c.url.includes('/detections')).body[0];
  assert.equal(det.spoken_at, '2026-12-07T18:00:42.000Z');
  assert.equal(det.station_id, 'mix');
  const llm = calls.find((c) => c.url.includes('/rest/v1/llm_calls')).body[0];
  assert.equal(llm.audio_tokens, 3500);
  assert.equal(llm.status, 'ok');
  const gen = calls.find((c) => c.url.includes(':generateContent')).body;
  assert.equal(gen.contents[0].parts[1].fileData.fileUri, chunkRow.gemini_uri);
  assert.ok(calls.some((c) => c.method === 'DELETE'));
  const patches = calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
  assert.equal(patches[0].status, 'analyzed');
  assert.ok(patches[1].gemini_deleted_at);
});

test('analyze: cota esgotada no 1º modelo → usa o 2º', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes('gemini-3.5-flash-lite:generateContent'), { status: 429, body: { error: { message: 'Quota exceeded per day' } } }],
    [(m, u) => u.includes('gemini-3.1-flash-lite:generateContent'), { body: geminiOk }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.model, 'gemini-3.1-flash-lite');
  const llm = calls.find((c) => c.url.includes('/rest/v1/llm_calls')).body[0];
  assert.equal(llm.skipped[0].model, 'gemini-3.5-flash-lite');
  // cota do DIA: o modelo sai da fila até a meia-noite do Pacífico; os dois pedidos contam
  assert.deepEqual(llm.exhausted, ['gemini-3.5-flash-lite']);
  assert.deepEqual(llm.requests, { 'gemini-3.5-flash-lite': 1, 'gemini-3.1-flash-lite': 1 });
});

test('analyze: 503 (alta demanda) → passa direto para o outro modelo, sem repetir no mesmo; conta os 2 pedidos', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes('gemini-3.5-flash-lite:generateContent'), { status: 503, body: { error: { code: 503, message: 'This model is currently experiencing high demand.' } } }],
    [(m, u) => u.includes('gemini-3.1-flash-lite:generateContent'), { body: geminiOk }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.ok, true);
  assert.equal(r.model, 'gemini-3.1-flash-lite');
  const llm = calls.find((c) => c.url.includes('/rest/v1/llm_calls')).body[0];
  assert.equal(llm.status, 'ok');
  assert.deepEqual(llm.requests, { 'gemini-3.5-flash-lite': 1, 'gemini-3.1-flash-lite': 1 });
  assert.equal(llm.exhausted, null); // sobrecarga não é falta de cota
});

test('analyze: 503 em todos os modelos → erro (trecho volta para nova tentativa), com os pedidos contados', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [{ ...chunkRow, audio_start: new Date().toISOString() }] }],
    [(m, u) => u.includes(':generateContent'), { status: 503, body: { error: { code: 503, message: 'high demand' } } }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.ok, false);
  const llm = calls.find((c) => c.url.includes('/rest/v1/llm_calls')).body[0];
  assert.equal(llm.status, 'error');
  assert.equal(llm.model, 'gemini-3.1-flash-lite');
  assert.deepEqual(llm.requests, { 'gemini-3.5-flash-lite': 1, 'gemini-3.1-flash-lite': 1 });
  assert.equal(calls.find((c) => c.method === 'PATCH').body.status, 'uploaded');
});

test('analyze: sobrecarga ou falta de cota não descarta o trecho depois de 3 tentativas; só depois de 50 min', async () => {
  // 10/12: 262 trechos apagados sem análise porque o Google ficou em 503 por mais de 6 min
  const recente = { ...chunkRow, id: 7, attempts: 5, audio_start: new Date(Date.now() - 20 * 60_000).toISOString() };
  const velho = { ...chunkRow, id: 8, attempts: 1, gemini_file: 'files/old', audio_start: new Date(Date.now() - 55 * 60_000).toISOString() };
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [recente, velho] }],
    [(m, u) => u.includes(':generateContent'), { status: 503, body: { error: { code: 503, message: 'high demand' } } }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [{}] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7, 8] });
  assert.equal(r.ok, false);
  const patches = calls.filter((c) => c.method === 'PATCH').map((c) => [decodeURIComponent(c.url).match(/id=in\.\(([\d,]+)\)/)[1], c.body.status]);
  assert.deepEqual(patches.slice(0, 2), [['7', 'uploaded'], ['8', 'failed']]);
  // só o arquivo do trecho velho é apagado no Google
  assert.deepEqual(calls.filter((c) => c.method === 'DELETE').map((c) => c.url.split('/').pop()), ['old']);
  // a seleção traz os trechos em ordem de rádio e hora (2 rodadas no mesmo pedido)
  assert.match(calls.find((c) => c.method === 'GET' && c.url.includes('/capture_chunks')).url, /order=station_id,audio_start/);
});

test('analyze: sem modelo com cota (contagem local) também espera, sem gastar pedido', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [{ model: 'gemini-3.5-flash-lite', calls: 1000000 }, { model: 'gemini-3.1-flash-lite', calls: 1000000 }] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [{ ...chunkRow, attempts: 4, audio_start: new Date().toISOString() }] }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [{}] }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.ok, false);
  assert.ok(!calls.some((c) => c.url.includes(':generateContent')));
  assert.equal(calls.find((c) => c.method === 'PATCH').body.status, 'uploaded');
});

test('analyze: erro do próprio pedido (400) desiste depois de 3 tentativas, mesmo com trecho novo', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [{ ...chunkRow, attempts: 2, audio_start: new Date().toISOString() }] }],
    [(m, u) => u.includes(':generateContent'), { status: 400, body: { error: { message: 'malformed' } } }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [{}] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  await analyzeTask({ chunk_ids: [7] });
  assert.equal(calls.find((c) => c.method === 'PATCH').body.status, 'failed');
  assert.ok(calls.some((c) => c.method === 'DELETE'));
});

test('analyze: erro do Gemini devolve o trecho para nova tentativa (attempts+1)', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes(':generateContent'), { status: 400, body: { error: { message: 'bad' } } }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.ok, false);
  const patch = calls.find((c) => c.method === 'PATCH').body;
  assert.equal(patch.status, 'uploaded');
  assert.equal(patch.attempts, 1);
  assert.ok(!calls.some((c) => c.method === 'DELETE'));
});

test('analyze: respeita a cota diária contada no banco (pula modelo que já gastou 490+)', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [{ model: 'gemini-3.5-flash-lite', calls: 495 }] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes('gemini-3.1-flash-lite:generateContent'), { body: geminiOk }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.model, 'gemini-3.1-flash-lite');
  assert.ok(!calls.some((c) => c.url.includes('gemini-3.5-flash-lite')));
});

test('analyze: Google sobrecarregado há pouco → espera sem gastar pedido; trecho com mais de 50 min desiste', async () => {
  // 16/12: reenviar a cada 2 min durante a sobrecarga gastou 839 pedidos para 53 análises e esgotou a cota do dia
  const recente = { ...chunkRow, id: 7, attempts: 3, audio_start: new Date(Date.now() - 10 * 60_000).toISOString() };
  const velho = { ...chunkRow, id: 8, gemini_file: 'files/old', audio_start: new Date(Date.now() - 55 * 60_000).toISOString() };
  mockFetch([
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 120 }],
    [isRest('capture_chunks', 'GET'), { body: [recente, velho] }],
    [isRest('capture_chunks', 'PATCH'), { body: [{}] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7, 8] });
  assert.equal(r.ok, false);
  assert.equal(r.paused, 120);
  assert.ok(!calls.some((c) => c.url.includes(':generateContent') || c.url.includes('/rest/v1/llm_calls')));
  const patches = calls.filter((c) => c.method === 'PATCH').map((c) => [decodeURIComponent(c.url).match(/id=in\.\(([\d,]+)\)/)[1], c.body]);
  // o recente volta para a fila sem contar tentativa; o velho desiste e apaga o arquivo no Google
  assert.deepEqual(patches[0], ['7', { status: 'uploaded' }]);
  assert.equal(patches[1][0], '8');
  assert.equal(patches[1][1].status, 'failed');
  assert.deepEqual(calls.filter((c) => c.method === 'DELETE').map((c) => c.url.split('/').pop()), ['old']);
});

test('analyze: pergunta a pausa com os minutos configurados (GEMINI_PAUSE_MIN)', async () => {
  process.env.GEMINI_PAUSE_MIN = '6';
  try {
    mockFetch([
      [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
      [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
      [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
      [(m, u) => u.includes(':generateContent'), { body: geminiOk }],
      [isRest('llm_calls', 'POST'), { status: 201 }],
      [isRest('detections', 'POST'), { status: 201 }],
      [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
      [(m) => m === 'DELETE', { body: {} }],
    ]);
    const r = await analyzeTask({ chunk_ids: [7] });
    assert.equal(r.ok, true);
    assert.deepEqual(calls.find((c) => c.url.includes('rpc/analysis_pause_s')).body, { p_minutes: 6 });
  } finally { delete process.env.GEMINI_PAUSE_MIN; }
});

test('analyze: 429 por MINUTO (quotaId do Google) pula o modelo sem marcar "sem cota hoje"; por DIA marca', async () => {
  const q = (id) => ({ status: 429, body: { error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details.',
    details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'm', quotaId: id }] }] } } });
  mockFetch([
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes('gemini-3.5-flash-lite:generateContent'), q('GenerateContentInputTokensPerModelPerMinute-FreeTier')],
    [(m, u) => u.includes('gemini-3.1-flash-lite:generateContent'), q('GenerateRequestsPerDayPerProjectPerModel-FreeTier')],
    [(m, u) => u.includes('gemini-3.1-flash-lite-preview:generateContent'), { body: geminiOk }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), { status: 201 }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.1-flash-lite-preview';
  try {
    const r = await analyzeTask({ chunk_ids: [7] });
    assert.equal(r.model, 'gemini-3.1-flash-lite-preview');
    const llm = calls.find((c) => c.url.includes('/rest/v1/llm_calls')).body[0];
    assert.deepEqual(llm.exhausted, ['gemini-3.1-flash-lite']);
    // o tipo do limite fica gravado no começo do erro, sem ser cortado
    assert.match(llm.skipped[0].error, /^\[GenerateContentInputTokensPerModelPerMinute-FreeTier\] You exceeded/);
  } finally { delete process.env.GEMINI_MODELS; }
});

test('serveTask: exige o segredo interno', async () => {
  const handler = serveTask(async () => ({ ok: true }));
  const bad = await handler(new Request('https://x/f', { method: 'POST', headers: { 'x-radar-secret': 'errado' }, body: '{}' }));
  assert.equal(bad.status, 403);
  const good = await handler(new Request('https://x/f', { method: 'POST', headers: { 'x-radar-secret': 's3cr3t' }, body: '{}' }));
  assert.equal(good.status, 200);
  assert.deepEqual(await good.json(), { ok: true });
  assert.equal(authorized(new Request('https://x', { headers: {} })), false);
});

test('analyze: detecção nova vira sorteio consolidado com janela resolvida', async () => {
  const inserted = [];
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes(':generateContent'), { body: geminiOk }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), (init) => ({ status: 201, body: JSON.parse(init.body).map((d, i) => ({ id: 100 + i, ...d })) })],
    [isRest('giveaways', 'GET'), { body: [] }],
    [isRest('programs', 'GET'), { body: [] }],
    [isRest('giveaways', 'POST'), (init) => { const row = JSON.parse(init.body)[0]; inserted.push(row); return { status: 201, body: [{ id: 9, ...row }] }; }],
    [isRest('detections', 'PATCH'), { body: [{}] }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.consolidated, 1);
  assert.equal(inserted[0].station_id, 'mix');
  assert.equal(inserted[0].start_at, '2026-12-07T19:50:42.000Z'); // 18:00:42 + 120 min − 10 min
  assert.equal(inserted[0].precision, 'exata');
  const link = calls.find((c) => c.method === 'PATCH' && c.url.includes('/detections')).body;
  assert.equal(link.giveaway_id, 9);
  assert.match(link.consolidation, /^insert/);
});

test('analyze: resultado com ganhador encerra o sorteio e grava o vencedor ligado a ele', async () => {
  const ativo = {
    id: 9, station_id: 'mix', kind: 'radio', status: 'ativo', premio: 'par de ingressos do J Quest', programa: null, precision: 'desconhecida',
    start_at: null, end_at: null, first_seen_at: '2026-12-07T17:00:00.000Z', last_seen_at: '2026-12-07T17:30:00.000Z', mentions: 1, confidence: 0.9,
  };
  const resultado = {
    categoria: 'resultado_ou_passado', programa: 'Mix Tudo', premio: 'ingressos do J Quest',
    tempo: { tipo: 'nao_dito', expressao: null, minutos: null, dia: null, periodo: null, horario: null, gatilho: null },
    como_participar: { canal: null, contato: null, palavra_chave: null, instrucao: null }, prazo_inscricao: null, regras_citadas: null,
    ganhadores: [{ nome: 'Carlos Henrique', local: 'Vila Mariana', detalhe: 'ligou pelo WhatsApp' }],
    evidencia: 'parabéns ao Carlos Henrique, da Vila Mariana, que ganhou os ingressos do J Quest', inicio: '00:10', confianca: 0.95,
  };
  const gemini = structuredClone(geminiOk);
  gemini.candidates[0].content.parts[0].text = JSON.stringify({ trechos: [{ trecho: 1, eventos: [resultado] }] });
  const saved = [];
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes(':generateContent'), { body: gemini }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), (init) => ({ status: 201, body: JSON.parse(init.body).map((d, i) => ({ id: 200 + i, ...d })) })],
    [isRest('giveaways', 'GET'), { body: [ativo] }],
    [isRest('programs', 'GET'), { body: [] }],
    [isRest('winners', 'GET'), { body: [] }],
    [isRest('giveaways', 'PATCH'), (init) => ({ body: [{ ...ativo, ...JSON.parse(init.body) }] })],
    [isRest('winners', 'POST'), (init) => { const row = JSON.parse(init.body)[0]; saved.push(row); return { status: 201, body: [{ id: 1, ...row }] }; }],
    [isRest('detections', 'PATCH'), { body: [{}] }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.ok, true);
  const det = calls.find((c) => c.method === 'POST' && c.url.includes('/detections')).body[0];
  assert.equal(det.prompt_version, PROMPT_VERSION);
  assert.deepEqual(det.ganhadores, resultado.ganhadores);
  const closed = calls.find((c) => c.method === 'PATCH' && c.url.includes('/giveaways')).body;
  assert.equal(closed.status, 'encerrado');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].nome, 'Carlos Henrique');
  assert.equal(saved[0].local, 'Vila Mariana');
  assert.equal(saved[0].premio, 'ingressos do J Quest');
  assert.equal(saved[0].station_id, 'mix');
  assert.equal(saved[0].giveaway_id, 9);
  assert.equal(saved[0].detection_id, 200);
  assert.equal(saved[0].announced_at, '2026-12-07T18:00:10.000Z');
});

test('analyze: ganhador anunciado como publicidade (Kiss, 10/12) vira vencedor em vez de menção do sorteio', async () => {
  const kit = {
    id: 2258, station_id: 'mix', kind: 'publicidade', status: 'ativo', premio: 'kit da Kiss', programa: null, precision: 'desconhecida',
    start_at: null, end_at: null, first_seen_at: '2026-12-07T17:00:00.000Z', last_seen_at: '2026-12-07T17:30:00.000Z', mentions: 1, confidence: 0.9,
  };
  const anuncio = {
    categoria: 'publicidade_com_sorteio', programa: null, premio: 'Kit da Kiss',
    tempo: { tipo: 'nao_dito', expressao: null, minutos: null, dia: null, periodo: null, horario: null, gatilho: null },
    como_participar: { canal: null, contato: null, palavra_chave: null, instrucao: null }, prazo_inscricao: null, regras_citadas: null,
    ganhadores: [{ nome: 'Helena Campos', local: null, detalhe: null }],
    evidencia: 'Kit da Kiss ficou para Helena Campos. A partir de amanhã, Helena, você tem cinco dias úteis para passar aqui', inicio: '00:04', confianca: 1,
  };
  const gemini = structuredClone(geminiOk);
  gemini.candidates[0].content.parts[0].text = JSON.stringify({ trechos: [{ trecho: 1, eventos: [anuncio] }] });
  const saved = [];
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes(':generateContent'), { body: gemini }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), (init) => ({ status: 201, body: JSON.parse(init.body).map((d, i) => ({ id: 3049 + i, ...d })) })],
    [isRest('giveaways', 'GET'), { body: [kit] }],
    [isRest('programs', 'GET'), { body: [] }],
    [isRest('winners', 'GET'), { body: [] }],
    [isRest('winners', 'POST'), (init) => { const row = JSON.parse(init.body)[0]; saved.push(row); return { status: 201, body: [{ id: 1, ...row }] }; }],
    [isRest('detections', 'PATCH'), { body: [{}] }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const r = await analyzeTask({ chunk_ids: [7] });
  assert.equal(r.ok, true);
  const det = calls.find((c) => c.method === 'POST' && c.url.includes('/detections')).body[0];
  assert.equal(det.categoria, 'resultado_ou_passado');
  // não reforça o sorteio como se fosse mais uma chamada
  assert.ok(!calls.some((c) => c.method === 'PATCH' && c.url.includes('/giveaways')));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].nome, 'Helena Campos');
  assert.equal(saved[0].premio, 'Kit da Kiss');
  assert.equal(saved[0].detection_id, 3049);
});

test('analyze: falha ao gravar o vencedor não trava a rodada', async () => {
  const gemini = structuredClone(geminiOk);
  const ev = JSON.parse(gemini.candidates[0].content.parts[0].text);
  ev.trechos[0].eventos[0] = { ...ev.trechos[0].eventos[0], categoria: 'resultado_ou_passado', ganhadores: [{ nome: 'Ana', local: null, detalhe: null }] };
  gemini.candidates[0].content.parts[0].text = JSON.stringify(ev);
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
    [isRest('rpc/analysis_pause_s', 'POST'), { body: 0 }],
    [isRest('capture_chunks', 'GET'), { body: [chunkRow] }],
    [(m, u) => u.includes(':generateContent'), { body: gemini }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
    [isRest('detections', 'POST'), (init) => ({ status: 201, body: JSON.parse(init.body).map((d, i) => ({ id: 300 + i, ...d })) })],
    [isRest('giveaways', 'GET'), { body: [] }],
    [isRest('programs', 'GET'), { body: [] }],
    [isRest('winners', 'GET'), { status: 404, body: { message: 'relation "winners" does not exist' } }],
    [isRest('winners', 'POST'), { status: 404, body: { message: 'relation "winners" does not exist' } }],
    [isRest('detections', 'PATCH'), { body: [{}] }],
    [isRest('capture_chunks', 'PATCH'), { body: [chunkRow] }],
    [(m) => m === 'DELETE', { body: {} }],
  ]);
  const realError = console.error;
  console.error = () => {};
  try {
    const r = await analyzeTask({ chunk_ids: [7] });
    assert.equal(r.ok, true);
    assert.equal(calls.filter((c) => c.method === 'PATCH' && c.url.includes('/capture_chunks'))[0].body.status, 'analyzed');
    assert.ok(calls.some((c) => c.method === 'DELETE'));
  } finally {
    console.error = realError;
  }
});
