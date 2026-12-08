-- Cota do Gemini contada como o Google conta (08/12/2026).
-- Medido em 08/12: o Google deu o gemini-3.5-flash-lite como esgotado (500/dia) às 10:12 do Pacífico, quando o
-- Radar tinha registrado só 289 sucessos. Diferença: novas tentativas e erros 503 ("high demand") também contam,
-- e o Radar só contava os sucessos. Agora cada chamada grava os pedidos enviados por modelo (requests) e os
-- modelos que o Google recusou por cota do dia (exhausted); estes saem da fila até a meia-noite do Pacífico.

alter table public.llm_calls add column if not exists requests jsonb;    -- {"gemini-3.5-flash-lite": 2, ...}
alter table public.llm_calls add column if not exists exhausted text[];  -- modelos sem cota hoje, segundo o Google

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
    -- o Google disse que a cota do dia acabou: o modelo fica de fora até a meia-noite do Pacífico
    select unnest(t.exhausted), 1000000 from today t where t.exhausted is not null
  )
  select model, sum(n)::bigint from counted group by model;
$$;
revoke all on function public.llm_calls_today() from public, anon, authenticated;
grant execute on function public.llm_calls_today() to service_role;
