// Utilitários HTTP das Edge Functions: autenticação por segredo interno e tarefa em segundo plano.

import { env } from './env.js';

export const WORKER_ID = crypto.randomUUID().slice(0, 8);
export const WORKER_STARTED = Date.now();

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

/** Comparação em tempo constante do cabeçalho x-radar-secret. */
export function authorized(req) {
  const expected = env('RADAR_CRON_SECRET');
  const got = req.headers.get('x-radar-secret') ?? '';
  if (!expected || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/**
 * Responde 202 na hora e continua o trabalho em segundo plano (EdgeRuntime.waitUntil).
 * Fora do Supabase (testes), espera a tarefa e devolve o resultado.
 */
export function serveTask(handler) {
  return async (req) => {
    if (req.method !== 'POST') return json({ error: 'method' }, 405);
    if (!authorized(req)) return json({ error: 'forbidden' }, 403);
    let body;
    try { body = await req.json(); } catch { return json({ error: 'json inválido' }, 400); }
    const task = handler(body).catch((err) => {
      console.error(JSON.stringify({ evt: 'task_error', worker: WORKER_ID, error: String(err?.stack ?? err).slice(0, 1000) }));
      return { ok: false, error: String(err?.message ?? err) };
    });
    if (globalThis.EdgeRuntime?.waitUntil) {
      globalThis.EdgeRuntime.waitUntil(task);
      return json({ accepted: true, worker: WORKER_ID }, 202);
    }
    return json(await task, 200);
  };
}

/** CORS só para o site (ALLOWED_ORIGINS, separado por vírgula). */
export function corsHeaders(req) {
  const origin = req.headers.get('origin') ?? '';
  const allowed = env('ALLOWED_ORIGINS', '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return { vary: 'origin' };
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

/**
 * Endpoint chamado pelo site: CORS, exige usuário logado (conta aprovada ou convidado) e responde na hora.
 * handler({ user, body }) → { status?, ...dados }
 */
export function serveApi(handler, { getUser }) {
  return async (req) => {
    const cors = corsHeaders(req);
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return reply({ error: 'método não permitido' }, 405);
    const user = await getUser(req).catch(() => null);
    if (!user) return reply({ error: 'entre no Radar para usar' }, 401);
    if (!user.canView) return reply({ error: 'conta aguardando aprovação' }, 403);
    let body;
    try { body = await req.json(); } catch { return reply({ error: 'json inválido' }, 400); }
    try {
      const { status = 200, ...data } = await handler({ user, body });
      return reply(data, status);
    } catch (err) {
      console.error(JSON.stringify({ evt: 'api_error', worker: WORKER_ID, error: String(err?.stack ?? err).slice(0, 1000) }));
      return reply({ error: 'erro interno, tente de novo' }, 500);
    }
  };
}

/** Registra no log por que o worker foi encerrado (limite de relógio, CPU, memória...). */
export function logShutdown(fnName) {
  globalThis.addEventListener?.('beforeunload', (ev) => {
    console.log(JSON.stringify({ evt: 'shutdown', fn: fnName, worker: WORKER_ID, reason: ev?.detail?.reason ?? null, ageMs: Date.now() - WORKER_STARTED }));
  });
}
