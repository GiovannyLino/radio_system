-- Menos pedidos ao Gemini (pedido do usuário em 10/12/2026, depois de a análise quase parar desde as 14h).
-- Antes: 1 pedido por rodada de 2 min = 720 por dia, mas o Google corta cada modelo grátis em ~450 por dia
-- (medido de 08 a 10/12: o 3.5 Flash Lite esgota entre 9h e 12h do Pacífico, e o 3.1 fica sozinho e sobrecarregado).
-- Agora: a rodada que fecha o grupo leva os trechos das `rounds_per_call` rodadas (2 → 20 trechos, 360 pedidos por dia).
-- Testado em 10/12 com 20 trechos de 133 s (68,6 mil tokens): 48/48 no 3.1 Flash Lite preview, 3.5 Flash e 3 Flash preview.
-- Custo: um anúncio da 1ª rodada do grupo chega ao Radar até 2 min mais tarde.
-- Também: os trechos atrasados (erro, sobrecarga) voltam em lotes de até 20, os mais antigos primeiro, e só desistem
-- depois de 60 min (a análise desiste aos 50 min e apaga o arquivo no Google; aqui é a rede de segurança).

update public.settings
set value = jsonb_set(value, '{rounds_per_call}', '2'::jsonb), updated_at = now()
where key = 'capture' and value->'rounds_per_call' is null;

-- quantas rodadas de 2 min vão num pedido (1 a 3)
create or replace function public.rounds_per_call() returns integer
language sql stable security definer set search_path = public as $$
  select least(3, greatest(1, coalesce((select (value->>'rounds_per_call')::integer from settings where key = 'capture'), 1)));
$$;
revoke all on function public.rounds_per_call() from public, anon, authenticated;
grant execute on function public.rounds_per_call() to service_role;

-- Reivindica o grupo para análise: só na última rodada do grupo e quando nenhum trecho dele ainda está gravando.
-- O UPDATE ... WHERE status = 'uploaded' é atômico: dois chamadores simultâneos nunca levam o mesmo trecho.
create or replace function public.claim_round(p_round timestamptz)
returns setof bigint
language plpgsql security definer set search_path = public as $$
declare
  n      integer := public.rounds_per_call();
  first  timestamptz := p_round - make_interval(secs => (n - 1) * 120);
begin
  if (floor(extract(epoch from p_round) / 120))::bigint % n <> n - 1 then
    return;  -- rodada do meio do grupo: espera a que fecha
  end if;
  if exists (select 1 from capture_chunks where round_start between first and p_round and status in ('dispatched', 'capturing')) then
    return;
  end if;
  return query
    update capture_chunks set status = 'analyzing', claimed_at = now()
    where round_start between first and p_round and status = 'uploaded'
    returning id;
end $$;
revoke all on function public.claim_round(timestamptz) from public, anon, authenticated;
grant execute on function public.claim_round(timestamptz) to service_role;

-- Despachante (igual ao de 20261207210000, mudando só a análise atrasada).
create or replace function public.dispatch_round()
returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  cfg      jsonb;
  r        timestamptz := to_timestamp(floor(extract(epoch from now()) / 120) * 120);
  fn       text;
  base     text;
  secret   text;
  s        record;
  cid      bigint;
  stale    bigint[];
  jobs     jsonb := '[]'::jsonb;
  batch    integer;
begin
  select decrypted_secret into base   from vault.decrypted_secrets where name = 'radar_project_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'radar_cron_secret';
  if base is null or secret is null then
    raise warning 'radar: segredos radar_project_url/radar_cron_secret ausentes no Vault';
    return;
  end if;

  -- trechos presos
  update capture_chunks set status = 'failed', error = coalesce(error, 'timeout: worker não terminou')
  where status in ('dispatched', 'capturing') and round_start < now() - interval '4 minutes';

  -- rede de segurança: 60 min sem modelo livre, desiste (o arquivo some sozinho da Files API em 48 h)
  update capture_chunks set status = 'failed', error = left(coalesce(error || ' | ', '') || 'desistiu: 60 min sem análise', 500)
  where status = 'uploaded' and round_start < now() - interval '60 minutes';

  -- análise atrasada: trechos que o grupo não levou ou que voltaram após erro. Espera o grupo fechar
  -- (n × 2 min + 1 min) e manda no máximo 20 por pedido, os mais antigos primeiro.
  with c as (
    update capture_chunks set status = 'analyzing', claimed_at = now()
    where id in (
      select id from capture_chunks
      where status = 'uploaded' and round_start < now() - make_interval(secs => public.rounds_per_call() * 120 + 60)
      order by round_start, id
      limit 20
      for update skip locked)
    returning id
  ) select array_agg(id) into stale from c;
  if stale is not null then
    perform net.http_post(
      url := base || '/functions/v1/analyze',
      headers := jsonb_build_object('content-type', 'application/json', 'x-radar-secret', secret),
      body := jsonb_build_object('chunk_ids', to_jsonb(stale)),
      timeout_milliseconds := 10000);
  end if;

  -- nova rodada
  select value into cfg from settings where key = 'capture';
  if not coalesce((cfg->>'enabled')::boolean, false) then return; end if;
  if cfg->>'until' is not null and now() > (cfg->>'until')::timestamptz then return; end if;
  batch := greatest(1, coalesce((cfg->>'batch')::integer, 8));

  fn := case when (floor(extract(epoch from r) / 120))::bigint % 2 = 0 then 'capture-a' else 'capture-b' end;
  for s in
    select st.id, ss.url, ss.format
    from stations st
    join lateral (
      select url, format from station_streams where station_id = st.id order by priority limit 1
    ) ss on true
    where st.active and st.capture_enabled
    order by st.id
  loop
    cid := null;
    insert into capture_chunks (station_id, round_start, stream_url, status)
    values (s.id, r, s.url, 'dispatched')
    on conflict (station_id, round_start) do nothing
    returning id into cid;
    if cid is not null then
      jobs := jobs || jsonb_build_array(jsonb_build_object('chunk_id', cid, 'station_id', s.id, 'url', s.url, 'format', s.format, 'round_start', r));
      if jsonb_array_length(jobs) >= batch then
        perform net.http_post(
          url := base || '/functions/v1/' || fn,
          headers := jsonb_build_object('content-type', 'application/json', 'x-radar-secret', secret),
          body := jsonb_build_object('jobs', jobs),
          timeout_milliseconds := 10000);
        jobs := '[]'::jsonb;
      end if;
    end if;
  end loop;
  if jsonb_array_length(jobs) > 0 then
    perform net.http_post(
      url := base || '/functions/v1/' || fn,
      headers := jsonb_build_object('content-type', 'application/json', 'x-radar-secret', secret),
      body := jsonb_build_object('jobs', jobs),
      timeout_milliseconds := 10000);
  end if;
end $$;
revoke all on function public.dispatch_round() from public, anon, authenticated;
grant execute on function public.dispatch_round() to service_role;
