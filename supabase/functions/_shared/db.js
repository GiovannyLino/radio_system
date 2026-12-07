// Cliente mínimo do PostgREST do Supabase com a chave de serviço (só dentro das Edge Functions).
// Sem supabase-js para rodar igual no Deno e no Node.

import { env } from './env.js';

function headers(extra = {}) {
  const k = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!k) throw new Error('SUPABASE_SERVICE_ROLE_KEY ausente');
  // chaves novas (sb_secret_...) vão só no apikey; as antigas (JWT) também no Authorization
  const auth = k.startsWith('sb_') ? {} : { authorization: `Bearer ${k}` };
  return { apikey: k, ...auth, 'content-type': 'application/json', ...extra };
}

const base = () => `${env('SUPABASE_URL')}/rest/v1`;

async function call(method, path, { body, prefer } = {}) {
  const res = await fetch(`${base()}/${path}`, {
    method,
    headers: headers(prefer ? { prefer } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`DB ${method} ${path.split('?')[0]} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

export const select = (table, query = '') => call('GET', `${table}?${query}`);
export const insert = (table, rows, { onConflict, ignoreDuplicates = false, returning = false } = {}) =>
  call('POST', `${table}${onConflict ? `?on_conflict=${onConflict}` : ''}`, {
    body: rows,
    prefer: `return=${returning ? 'representation' : 'minimal'}${onConflict ? `,resolution=${ignoreDuplicates ? 'ignore' : 'merge'}-duplicates` : ''}`,
  });
export const update = (table, filter, patch) => call('PATCH', `${table}?${filter}`, { body: patch, prefer: 'return=representation' });
export const remove = (table, filter) => call('DELETE', `${table}?${filter}`);
export const rpc = (fn, args = {}) => call('POST', `rpc/${fn}`, { body: args });

/** Chama outra Edge Function do projeto com o segredo interno. */
export async function invokeFunction(name, body) {
  const res = await fetch(`${env('SUPABASE_URL')}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-radar-secret': env('RADAR_CRON_SECRET') },
    body: JSON.stringify(body),
  });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`função ${name} HTTP ${res.status}`);
}
