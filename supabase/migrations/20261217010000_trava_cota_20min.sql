-- Trava de cota de 20 min em vez de 60 (pedido do usuário em 17/12/2026).
-- Os trechos esperam no máximo 50 min por análise: com 60 min de trava, todos se perdiam antes do próximo teste.
-- Custo: até 1 pedido de teste a cada 20 min por modelo recusado (9 por hora com os 3).
-- Junto (no código): só o limite POR DIA do Google (quotaId ...PerDay...) gera a marca; o por minuto não trava.

create or replace function public.llm_calls_today()
returns table (model text, calls bigint)
language sql security definer set search_path = public as $$
  with today as (
    select * from llm_calls
    where created_at >= (date_trunc('day', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles')
  ), counted as (
    -- pedidos de fato enviados (registrados a partir de 08/12/2026)
    select r.key as model, r.value::bigint as n from today, jsonb_each_text(today.requests) r where today.requests is not null
    union all
    -- registros antigos, sem essa contagem: 1 pedido por sucesso + as novas tentativas
    select t.model, 1 + coalesce(t.retries, 0) from today t where t.requests is null and t.status = 'ok' and t.model is not null
    union all
    -- o Google disse que a cota acabou: o modelo fica de fora por 20 min e depois é testado de novo
    select unnest(t.exhausted), 1000000 from today t where t.exhausted is not null and t.created_at > now() - interval '20 minutes'
  )
  select model, sum(n)::bigint from counted group by model;
$$;
revoke all on function public.llm_calls_today() from public, anon, authenticated;
grant execute on function public.llm_calls_today() to service_role;
