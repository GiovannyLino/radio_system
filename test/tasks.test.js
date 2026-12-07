import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTask } from '../supabase/functions/_shared/analyze-task.js';
import { serveTask, authorized } from '../supabase/functions/_shared/http.js';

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
});

test('analyze: erro do Gemini devolve o trecho para nova tentativa (attempts+1)', async () => {
  mockFetch([
    [isRest('rpc/llm_calls_today', 'POST'), { body: [] }],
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
