-- Todas as rádios ativas juntas, sem pesar: uma rodada (a cada 2 min) = um worker de captura para todas
-- as rádios + uma chamada ao Gemini com todos os trechos. Antes era um worker por rádio.

-- Band e Nativa: mesmo ponto da StreamTheWorld (BANDFM_SPAAC / NATIVA_SPAAC) em fluxo AAC contínuo,
-- que a captura já lê. O HLS fica como segunda opção (player do site).
update public.station_streams set priority = 1 where station_id in ('bandfm', 'nativa') and format = 'hls';
insert into public.station_streams (station_id, url, format, priority, source_page) values
  ('bandfm', 'https://playerservices.streamtheworld.com/api/livestream-redirect/BANDFM_SPAAC.aac?dist=bandsite', 'aac', 0,
   'https://www.band.com.br/radios (mesmo ponto BANDFM_SPAAC do HLS, em fluxo contínuo; verificado em 07/12/2026)'),
  ('nativa', 'https://playerservices.streamtheworld.com/api/livestream-redirect/NATIVA_SPAAC.aac?dist=bandsite', 'aac', 0,
   'https://www.band.com.br/radios (mesmo ponto NATIVA_SPAAC do HLS, em fluxo contínuo; verificado em 07/12/2026)')
on conflict (station_id, url) do nothing;

-- Despachante: agrupa os trechos da rodada em lotes (settings.capture.batch, padrão 8 = todas num worker só).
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

  -- análise atrasada (rodadas que ninguém reivindicou, ou que voltaram após erro)
  with c as (
    update capture_chunks set status = 'analyzing', claimed_at = now()
    where status = 'uploaded' and round_start < now() - interval '3 minutes'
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

-- Liga todas as rádios ativas (termos ok), 24 h. Gazeta e Disney seguem desativadas.
update public.stations set capture_enabled = true where active;
update public.settings
set value = jsonb_build_object('enabled', true, 'until', null, 'phase', 'contínuo', 'batch', 8), updated_at = now()
where key = 'capture';
