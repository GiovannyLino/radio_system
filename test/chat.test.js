import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chatTask, chatModels, sanitize, buildContext } from '../supabase/functions/_shared/chat-task.js';
import { serveApi } from '../supabase/functions/_shared/http.js';
import { getUser } from '../supabase/functions/_shared/auth.js';
import { mockFetch, setEnv, isRest, realFetch } from './helpers.js';

beforeEach(() => setEnv());
afterEach(() => { globalThis.fetch = realFetch; });

// 07/12/2026 18:00 em Brasília (21:00 UTC; 13:00 no Pacífico → faltam 11 h = 330 rodadas)
const NOW = Date.UTC(2026, 11, 7, 21, 0, 0);
const guest = { id: '11111111-1111-4111-8111-111111111111', guest: true, approved: false, canView: true };

const stations = [
  { id: 'mix', name: 'Mix FM', city: 'São Paulo', frequency: null, active: true, capture_enabled: true },
  { id: 'gazeta', name: 'Gazeta FM', city: 'São Paulo', frequency: null, active: false, capture_enabled: false },
  { id: 'alpha', name: 'Alpha FM', city: 'São Paulo', frequency: '101.7', active: true, capture_enabled: true },
];
const giveaways = [{
  id: 1, station_id: 'mix', kind: 'radio', status: 'ativo', premio: 'ingressos para o show do J Quest', programa: null,
  como_participar: { canal: 'whatsapp', contato: '11 99999-0000', palavra_chave: 'MIX', instrucao: null },
  prazo_inscricao: null, regras_citadas: null, start_at: '2026-12-08T19:52:00Z', end_at: '2026-12-08T20:12:00Z', precision: 'exata',
  condition: null, last_seen_at: '2026-12-07T20:02:00Z', mentions: 2, evidence: 'amanhã nesse mesmo horário a gente sorteia os ingressos',
}];

function dbRoutes({ used = [], recent = [], gs = giveaways, ws = [] } = {}) {
  return [
    [isRest('rpc/llm_calls_today', 'POST'), { body: used }],
    [isRest('winners', 'GET'), { body: ws }],
    [(m, u) => m === 'GET' && u.includes('/rest/v1/llm_calls?purpose=eq.chat'), { body: recent }],
    [isRest('stations', 'GET'), { body: stations }],
    [isRest('giveaways', 'GET'), { body: gs }],
    [isRest('capture_chunks', 'GET'), { body: [{ station_id: 'mix' }] }],
    [isRest('programs', 'GET'), { body: [] }],
    [isRest('llm_calls', 'POST'), { status: 201 }],
  ];
}
const answer = (text) => ({ body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'pensando...', thought: true }, { text }] } }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 40 } } });

test('chat: monta os DADOS com o que foi ouvido, em horário de Brasília', async () => {
  mockFetch(dbRoutes());
  const ctx = await buildContext(NOW);
  assert.match(ctx, /^AGORA: segunda-feira, 07\/12\/2026/);
  assert.match(ctx, /Mix FM: sendo ouvida agora/);
  assert.match(ctx, /Alpha FM \(FM 101\.7\): monitorada, sem áudio/);
  assert.match(ctx, /Gazeta FM: não monitorada/);
  assert.match(ctx, /ingressos para o show do J Quest \| quando: amanhã por volta das 17:02 \| como participar: WhatsApp 11 99999-0000 · palavra-chave MIX/);
  assert.match(ctx, /citado 2×/);
});

test('chat: "valendo agora" sem fim marcado continua valendo (e entra no resumo); depois de 6 h sem ouvir, "pode já ter acabado"', async () => {
  const base = { kind: 'radio', status: 'ativo', programa: null, como_participar: null, prazo_inscricao: null, regras_citadas: null, end_at: null, condition: null, mentions: 1, evidence: null };
  const ago = (min) => new Date(NOW - min * 60_000).toISOString();
  const gs = [
    { ...base, id: 76, station_id: 'alpha', premio: 'dois pares de ingresso para o show do Rodox', precision: 'em_andamento', start_at: ago(15), last_seen_at: ago(15) },
    { ...base, id: 50, station_id: 'mix', premio: 'kit de Natal', precision: 'em_andamento', start_at: ago(8 * 60), last_seen_at: ago(8 * 60) },
    { ...base, id: 51, station_id: 'mix', premio: 'panetone', precision: 'desconhecida', start_at: ago(30), last_seen_at: ago(30) },
    { ...base, id: 52, station_id: 'mix', premio: 'vouchers', precision: 'em_andamento', status: 'encerrado', start_at: ago(60), last_seen_at: ago(20) },
    { ...base, id: 53, station_id: 'alpha', kind: 'publicidade', premio: 'três Jeep Renegade', precision: 'desconhecida', start_at: ago(10), last_seen_at: ago(10) },
    ...giveaways,
  ];
  mockFetch(dbRoutes({ gs }));
  const ctx = await buildContext(NOW);
  const sec = (title) => ctx.split(`\n${title}`)[1].split('\n\n')[0];
  assert.match(sec('SORTEIOS VALENDO AGORA'), /Alpha FM: dois pares de ingresso para o show do Rodox \| quando: valendo agora/);
  assert.match(sec('RESUMO DE HOJE'), /Alpha FM: 1 valendo agora$/m);
  assert.match(sec('RESUMO DE HOJE'), /Mix FM: 2 anunciados hoje sem horário$/m); // panetone + kit (ouvido hoje às 10:00); J Quest é amanhã
  assert.match(sec('PRÓXIMOS SORTEIOS COM HORÁRIO'), /J Quest \| quando: amanhã por volta das 17:02/);
  assert.match(sec('SORTEIOS ANUNCIADOS SEM HORÁRIO'), /kit de Natal \| quando: estava valendo quando foi ouvido \(hoje 10:00\); pode já ter acabado/);
  assert.match(sec('SORTEIOS ENCERRADOS'), /Mix FM: vouchers/);
  assert.match(sec('COMERCIAIS COM SORTEIO'), /Alpha FM: três Jeep Renegade/);
  assert.doesNotMatch(sec('SORTEIOS VALENDO AGORA'), /Jeep|vouchers|kit de Natal/);
});

test('chat: Flash Lite responde primeiro, com as instruções e os DADOS no systemInstruction; grava só metadados', async () => {
  const calls = mockFetch([
    ...dbRoutes(),
    [(m, u) => u.includes('gemini-3.5-flash-lite:generateContent'), answer('Sim! Amanhã por volta das 17:02 a Mix FM sorteia ingressos do J Quest. **Mande** MIX no WhatsApp 11 99999-0000.')],
  ]);
  const r = await chatTask({ user: guest, body: { messages: [{ role: 'user', text: 'tem sorteio amanhã?' }] } }, { now: NOW });
  assert.equal(r.model, 'gemini-3.5-flash-lite');
  assert.equal(r.answer, 'Sim! Amanhã por volta das 17:02 a Mix FM sorteia ingressos do J Quest. Mande MIX no WhatsApp 11 99999-0000.');
  const gen = calls.find((c) => c.url.includes(':generateContent'));
  assert.match(gen.body.systemInstruction.parts[0].text, /Radar de Sorteios[\s\S]*DADOS:[\s\S]*J Quest/);
  assert.deepEqual(gen.body.contents, [{ role: 'user', parts: [{ text: 'tem sorteio amanhã?' }] }]);
  const log = calls.find((c) => c.method === 'POST' && c.url.endsWith('/rest/v1/llm_calls')).body[0];
  assert.equal(log.purpose, 'chat');
  assert.equal(log.user_id, guest.id);
  assert.equal(log.status, 'ok');
  assert.ok(!JSON.stringify(log).includes('tem sorteio amanhã')); // não guarda a pergunta
});

test('chat: sem folga na cota do Flash Lite e 3.8/Hydrogen ocupados → Gemma, com as instruções na 1ª mensagem', async () => {
  const calls = mockFetch([
    ...dbRoutes({ used: [{ model: 'gemini-3.5-flash-lite', calls: 490 }, { model: 'gemini-3.1-flash-lite', calls: 300 }] }),
    [(m, u) => u.includes('gemini-3.8-flash:generateContent') || u.includes('gemini-4-hydrogen:generateContent'), { status: 503, body: { error: { message: 'high demand' } } }],
    [(m, u) => u.includes('gemma-4-26b-a4b-it:generateContent'), answer('Amanhã por volta das 17:02, na Mix FM.')],
  ]);
  const r = await chatTask({ user: guest, body: { messages: [{ role: 'user', text: 'tem sorteio amanhã?' }] } }, { now: NOW });
  assert.equal(r.model, 'gemma-4-26b-a4b-it');
  assert.ok(!calls.some((c) => c.url.includes('flash-lite:generateContent')));
  const gen = calls.find((c) => c.url.includes('gemma-4-26b-a4b-it'));
  assert.equal(gen.body.systemInstruction, undefined); // Gemma não aceita systemInstruction
  assert.match(gen.body.contents[0].parts[0].text, /Radar de Sorteios[\s\S]*DADOS:/);
  assert.equal(gen.body.contents[0].parts[1].text, 'tem sorteio amanhã?');
  const log = calls.find((c) => c.method === 'POST' && c.url.endsWith('/rest/v1/llm_calls')).body[0];
  assert.deepEqual(log.skipped.map((s) => s.model), ['gemini-3.8-flash', 'gemini-4-hydrogen']);
});

test('chat: limite de perguntas por hora', async () => {
  mockFetch(dbRoutes({ recent: Array.from({ length: 20 }, (_, i) => ({ id: i })) }));
  const r = await chatTask({ user: guest, body: { messages: [{ role: 'user', text: 'oi' }] } }, { now: NOW });
  assert.equal(r.status, 429);
});

test('chat: Flash Lite só entra se sobrar cota além da reservada para a análise do dia', async () => {
  mockFetch(dbRoutes({ used: [{ model: 'gemini-3.5-flash-lite', calls: 300 }, { model: 'gemini-3.1-flash-lite', calls: 0 }] }));
  // sobra 190 + 490 = 680 > 330 rodadas + 20 → entra
  assert.deepEqual((await chatModels(NOW)).slice(0, 2), ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
  mockFetch(dbRoutes({ used: [{ model: 'gemini-3.5-flash-lite', calls: 490 }, { model: 'gemini-3.1-flash-lite', calls: 200 }, { model: 'gemini-3.8-flash', calls: 18 }] }));
  // sobra só 290 < 350 → fica de fora; 3.8 Flash já gastou as 18 dele
  assert.deepEqual(await chatModels(NOW), ['gemini-4-hydrogen', 'gemma-4-26b-a4b-it', 'gemma-4-31b-it']);
});

test('chat: conversa vira mensagens válidas (alternadas, curtas, terminando no usuário)', () => {
  const m = sanitize([{ role: 'model', text: 'olá' }, { role: 'user', text: 'a' }, { role: 'user', text: 'b' }, { role: 'system', text: 'x' }, { role: 'model', text: 'resp' }, { role: 'user', text: 'c'.repeat(2000) }]);
  assert.deepEqual(m.map((x) => x.role), ['user', 'model', 'user']);
  assert.equal(m[0].text, 'a\nb');
  assert.equal(m[2].text.length, 1000);
});

test('serveApi: CORS só para o site, exige login e bloqueia conta não aprovada', async () => {
  const handler = serveApi(async () => ({ answer: 'ok' }), { getUser });
  mockFetch([
    [(m, u) => u.endsWith('/auth/v1/user'), (init) => (init.headers.authorization === 'Bearer bom' ? { body: { id: guest.id, is_anonymous: true } }
      : init.headers.authorization === 'Bearer pendente' ? { body: { id: '22222222-2222-4222-8222-222222222222', is_anonymous: false } } : { status: 401, body: {} })],
    [isRest('profiles', 'GET'), (init, u) => ({ body: u.includes('2222') ? [{ approved: false, role: 'user' }] : [] })],
  ]);
  const req = (auth, origin = 'https://radar-sorteios.vercel.app', method = 'POST') => new Request('https://proj.supabase.co/functions/v1/chat', {
    method, headers: { origin, ...(auth ? { authorization: `Bearer ${auth}` } : {}), 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined,
  });
  const pre = await handler(req(null, undefined, 'OPTIONS'));
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://radar-sorteios.vercel.app');
  const evil = await handler(req('bom', 'https://evil.example'));
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.equal((await handler(req(null))).status, 401);
  assert.equal((await handler(req('ruim'))).status, 401);
  assert.equal((await handler(req('pendente'))).status, 403);
  const ok = await handler(req('bom'));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { answer: 'ok' });
});

test('chat: ganhadores anunciados entram nos DADOS (só os não ocultos, dos últimos 7 dias)', async () => {
  const ws = [
    { station_id: 'mix', nome: 'Carlos Henrique', local: 'Vila Mariana', detalhe: 'ligou pelo WhatsApp', premio: 'ingressos do J Quest', announced_at: '2026-12-07T20:30:00Z', mentions: 2 },
    { station_id: 'alpha', nome: null, local: null, detalhe: null, premio: 'panetone', announced_at: '2026-12-06T13:00:00Z', mentions: 1 },
  ];
  const calls = mockFetch(dbRoutes({ ws }));
  const ctx = await buildContext(NOW);
  const sec = ctx.split('\nGANHADORES ANUNCIADOS')[1];
  assert.match(sec, /Mix FM: Carlos Henrique \(Vila Mariana\) ganhou ingressos do J Quest \| ligou pelo WhatsApp \| anunciado: hoje 17:30 \(citado 2×\)/);
  assert.match(sec, /Alpha FM: nome não dito ganhou panetone \| anunciado: ontem 10:00/);
  const q = calls.find((c) => c.url.includes('/rest/v1/winners')).url;
  assert.match(q, /hidden=eq\.false/);
  mockFetch(dbRoutes());
  assert.match(await buildContext(NOW), /GANHADORES ANUNCIADOS[^\n]*\n\(nenhum\)/);
});
