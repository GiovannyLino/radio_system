-- Limpeza automática do que é antigo (pedido do usuário em 08/12/2026: "se estiver enchendo, apague o mais antigo").
-- Medido em 08/12: banco com 18 MB (limite do plano grátis: 500 MB), crescendo ~4 MB/dia. A limpeza diária anterior
-- nunca apagava sorteios, nem as detecções e trechos ligados a eles, nem o histórico do pg_cron: em meses, encheria.
--
-- Regra (settings.retention):
--   • days (30): sorteios, vencedores, trechos, detecções, chamadas ao Gemini e avisos mais antigos que isso são apagados;
--     sorteio com horário marcado para depois do corte fica;
--   • max_mb (300): se depois da limpeza o banco ainda passar disso, apaga tudo além de days_when_full (7) dias;
--   • histórico do pg_cron: 3 dias; falas de avaliação: 2 dias.
-- Roda todo dia às 04:10 (Brasília). O resumo da última execução fica em settings.retention_last (aba Sistema).

insert into public.settings (key, value) values ('retention', '{"days": 30, "max_mb": 300, "days_when_full": 7}')
on conflict (key) do nothing;

-- Apaga o que é mais antigo que p_days dias. Devolve quantas linhas saíram de cada tabela.
create or replace function public.purge_older_than(p_days integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cut timestamptz := now() - make_interval(days => greatest(1, p_days));
  n_g bigint; n_w bigint; n_c bigint; n_d bigint; n_l bigint; n_n bigint;
begin
  -- sorteios já passados (os avisos deles saem junto; vencedores e detecções só perdem o vínculo)
  delete from giveaways where last_seen_at < cut and coalesce(end_at, last_seen_at) < cut;
  get diagnostics n_g = row_count;
  delete from winners where last_seen_at < cut;
  get diagnostics n_w = row_count;
  select count(*) into n_d from detections d join capture_chunks c on c.id = d.chunk_id where c.created_at < cut;
  delete from capture_chunks where created_at < cut;          -- leva junto as detecções do trecho
  get diagnostics n_c = row_count;
  delete from llm_calls where created_at < cut;
  get diagnostics n_l = row_count;
  delete from notifications where created_at < cut;
  get diagnostics n_n = row_count;
  return jsonb_build_object('dias', p_days, 'sorteios', n_g, 'vencedores', n_w, 'trechos', n_c, 'deteccoes', n_d,
                            'chamadas', n_l, 'avisos', n_n);
end $$;
revoke all on function public.purge_older_than(integer) from public, anon, authenticated;

create or replace function public.retention() returns void
language plpgsql security definer set search_path = public as $$
declare
  cfg      jsonb := coalesce((select value from settings where key = 'retention'), '{}'::jsonb);
  days     integer := greatest(3, coalesce((cfg ->> 'days')::integer, 30));
  max_b    bigint := coalesce((cfg ->> 'max_mb')::bigint, 300) * 1024 * 1024;
  tight    integer := greatest(2, coalesce((cfg ->> 'days_when_full')::integer, 7));
  normal   jsonb;
  extra    jsonb := null;
  n_cron   bigint;
begin
  -- evidências de sorteios encerrados: 30 dias depois do fim (mesmo que o sorteio ainda não tenha sido apagado)
  update giveaways set evidence = null, evidence_at = null
  where evidence is not null and coalesce(expires_at, coalesce(end_at, last_seen_at) + interval '30 days') < now();
  update detections d set evidencia = '[expirada #' || d.id || ']'
  from giveaways g where d.giveaway_id = g.id and g.evidence is null and d.evidencia not like '[expirada%';

  normal := public.purge_older_than(days);
  if pg_database_size(current_database()) > max_b then
    extra := public.purge_older_than(least(days, tight));
  end if;

  delete from eval_speech where created_at < now() - interval '2 days';
  delete from cron.job_run_details where end_time < now() - interval '3 days';
  get diagnostics n_cron = row_count;

  insert into settings (key, value, updated_at) values ('retention_last', jsonb_build_object(
    'at', now(), 'normal', normal, 'cheio', extra, 'agendador', n_cron,
    'db_mb', round(pg_database_size(current_database()) / 1048576.0, 1)), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;
revoke all on function public.retention() from public, anon, authenticated;

-- Tamanho do banco para a aba Sistema (só membros aprovados).
create or replace function public.storage_usage() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_approved() then raise exception 'sem permissão'; end if;
  return jsonb_build_object('db_mb', round(pg_database_size(current_database()) / 1048576.0, 1), 'limit_mb', 500);
end $$;
revoke all on function public.storage_usage() from public, anon;
grant execute on function public.storage_usage() to authenticated;
