-- Análise não trava mais o dia inteiro (pedido do usuário em 16/12/2026).
-- O que aconteceu em 16/12: das 5h às 10h (Brasília) o Google respondeu 503 "high demand" quase sempre. Os trechos
-- segurados eram reenviados a cada 2 min passando pelos 3 modelos (2 pedidos cada): 839 pedidos para 53 análises.
-- O Google deu "quota exceeded" nos 3 e o Radar tirou todos da fila até a meia-noite do Pacífico (05h de Brasília);
-- às 21h um pedido de teste a cada modelo já respondia normalmente. Resultado: ~10 h sem nenhuma análise.
-- Agora:
--   1. a marca "sem cota hoje" (exhausted) só vale por 60 min; depois o próximo pedido serve de teste
--      (se o Google recusar de novo, nova marca: no máximo 1 pedido por hora por modelo esgotado);
--   2. analysis_pause_s(): se o último pedido de análise só recebeu sobrecarga (5xx ou sem resposta), a análise
--      espera alguns minutos sem chamar o Google (os trechos continuam guardados até 50 min).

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
    -- o Google disse que a cota acabou: o modelo fica de fora por 60 min e depois é testado de novo
    select unnest(t.exhausted), 1000000 from today t where t.exhausted is not null and t.created_at > now() - interval '60 minutes'
  )
  select model, sum(n)::bigint from counted group by model;
$$;
revoke all on function public.llm_calls_today() from public, anon, authenticated;
grant execute on function public.llm_calls_today() to service_role;

-- Segundos que a análise ainda deve esperar: o último pedido de análise falhou só por sobrecarga do Google.
create or replace function public.analysis_pause_s(p_minutes integer default 4)
returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((
    select greatest(0, ceil(extract(epoch from (l.created_at + make_interval(mins => p_minutes) - now()))))::integer
    from (select status, error, created_at from llm_calls where purpose = 'analise' order by id desc limit 1) l
    where l.status = 'error' and (l.error like 'Gemini HTTP 5%' or l.error like 'sem resposta%')
  ), 0);
$$;
revoke all on function public.analysis_pause_s(integer) from public, anon, authenticated;
grant execute on function public.analysis_pause_s(integer) to service_role;
