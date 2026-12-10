import { createClient } from '@supabase/supabase-js';

// Chave publicável: feita para o navegador. O acesso aos dados é controlado pelo RLS no banco.
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

/** Chama uma Edge Function e devolve os dados; em erro, lança com a mensagem que a função mandou. */
export async function invokeFn(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return data;
  let msg = 'Sem conexão com o servidor. Tente de novo.';
  try { msg = (await error.context.json()).error ?? msg; } catch { /* sem corpo */ }
  const e = new Error(msg);
  e.status = error.context?.status;
  throw e;
}

export const STATION_COLORS = {
  bandfm: '#60a5fa', nativa: '#f97316', disney: '#a78bfa', mix: '#f472b6', jovempan: '#facc15',
  metropolitana: '#34d399', gazeta: '#94a3b8', alpha: '#38bdf8', '89fm': '#ef4444', massa: '#a3e635', topfm: '#e879f9',
  kiss: '#e2e8f0',
};
export const stationColor = (id) => STATION_COLORS[id] ?? '#8b95bd';

export const CANAL = {
  telefone: 'Ligue', whatsapp: 'WhatsApp', site: 'Site', app: 'App', redes_sociais: 'Redes sociais', presencial: 'Presencial', outro: 'Outro',
};
