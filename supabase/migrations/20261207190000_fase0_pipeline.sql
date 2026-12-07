-- Radar de Sorteios — Fase 0 (v3): captura na nuvem + análise de áudio pelo Gemini.
-- Tudo roda no Supabase: pg_cron dispara, Edge Functions gravam e analisam. Nada roda no PC.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------- configuração
create table public.stations (
  id               text primary key,
  name             text not null,
  city             text,
  active           boolean not null default false,   -- elegível (termos ok)
  inactive_reason  text,
  capture_enabled  boolean not null default false,   -- sendo gravada agora
  web_delay_s      integer not null default 0,       -- atraso web × FM (medido na Fase 4)
  terms            jsonb,
  created_at       timestamptz not null default now()
);

create table public.station_streams (
  id           bigint generated always as identity primary key,
  station_id   text not null references public.stations(id) on delete cascade,
  url          text not null check (url like 'https://%'),
  format       text check (format in ('aac', 'mp3', 'hls')),   -- null = deduz pelo Content-Type
  priority     integer not null default 0,                     -- 0 = principal
  source_page  text,
  unique (station_id, url)
);

create table public.settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);
insert into public.settings (key, value) values
  ('capture', '{"enabled": false, "until": null}');

-- ---------------------------------------------------------------- pipeline
create table public.capture_chunks (
  id                 bigint generated always as identity primary key,
  station_id         text not null references public.stations(id),
  round_start        timestamptz not null,
  status             text not null default 'dispatched'
                     check (status in ('dispatched', 'capturing', 'uploaded', 'analyzing', 'analyzed', 'failed')),
  stream_url         text not null,
  function_name      text,
  worker_id          text,
  worker_age_ms      integer,
  started_at         timestamptz,
  audio_start        timestamptz,
  audio_end          timestamptz,
  audio_s            real,
  bytes              integer,
  frames             integer,
  sample_rate        integer,
  mime               text,
  burst_s            real,
  connect_ms         integer,
  capture_wall_ms    integer,
  upload_ms          integer,
  wall_ms            integer,
  skipped_bytes      integer,
  gemini_file        text,
  gemini_uri         text,
  gemini_deleted_at  timestamptz,
  attempts           integer not null default 0,
  claimed_at         timestamptz,
  analyzed_at        timestamptz,
  error              text,
  created_at         timestamptz not null default now(),
  unique (station_id, round_start)
);
create index capture_chunks_status_round on public.capture_chunks (status, round_start);

create table public.llm_calls (
  id               bigint generated always as identity primary key,
  model            text,
  prompt_version   text,
  chunk_ids        bigint[] not null,
  status           text not null check (status in ('ok', 'quota', 'error')),
  latency_ms       integer,
  input_tokens     integer,
  audio_tokens     integer,
  output_tokens    integer,
  thinking_tokens  integer,
  retries          integer,
  skipped          jsonb,
  error            text,
  created_at       timestamptz not null default now()
);
create index llm_calls_created on public.llm_calls (created_at);

create table public.detections (
  id               bigint generated always as identity primary key,
  chunk_id         bigint not null references public.capture_chunks(id) on delete cascade,
  station_id       text not null references public.stations(id),
  categoria        text not null check (categoria in ('sorteio_radio', 'publicidade_com_sorteio', 'resultado_ou_passado')),
  premio           text,
  programa         text,
  tempo            jsonb,
  como_participar  jsonb,
  prazo_inscricao  text,
  regras_citadas   text,
  evidencia        text not null check (char_length(evidencia) <= 300),
  offset_s         real,
  offset_valid     boolean,
  spoken_at        timestamptz,
  confianca        real,
  model            text,
  prompt_version   text,
  created_at       timestamptz not null default now(),
  unique (chunk_id, evidencia)
);

-- Só na Fase 0, para avaliar o que o Gemini ouviu. Apagada ao fim da fase.
create table public.eval_speech (
  chunk_id    bigint primary key references public.capture_chunks(id) on delete cascade,
  text        text not null,
  created_at  timestamptz not null default now()
);

-- RLS ligado em tudo e sem políticas: só a chave de serviço (Edge Functions) acessa.
alter table public.stations        enable row level security;
alter table public.station_streams enable row level security;
alter table public.settings        enable row level security;
alter table public.capture_chunks  enable row level security;
alter table public.llm_calls       enable row level security;
alter table public.detections      enable row level security;
alter table public.eval_speech     enable row level security;

-- ---------------------------------------------------------------- funções
-- Reivindica a rodada para análise quando nenhum trecho dela ainda está gravando.
-- O UPDATE ... WHERE status = 'uploaded' é atômico: dois chamadores simultâneos nunca levam o mesmo trecho.
create or replace function public.claim_round(p_round timestamptz)
returns setof bigint
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from capture_chunks where round_start = p_round and status in ('dispatched', 'capturing')) then
    return;
  end if;
  return query
    update capture_chunks set status = 'analyzing', claimed_at = now()
    where round_start = p_round and status = 'uploaded'
    returning id;
end $$;

-- Chamadas ao Gemini no "dia" da cota (zera à meia-noite do Pacífico).
create or replace function public.llm_calls_today()
returns table (model text, calls bigint)
language sql security definer set search_path = public as $$
  select model, count(*) from llm_calls
  where status = 'ok'
    and created_at >= (date_trunc('day', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles')
  group by model;
$$;

-- Despachante: roda a cada 2 min pelo pg_cron.
-- 1) cria um trecho por rádio gravando e chama capture-a/capture-b (alternados por rodada);
-- 2) trechos presos ("dispatched"/"capturing" há > 4 min) viram falha;
-- 3) trechos enviados e não analisados há > 3 min são reivindicados e mandados ao analyze.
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
begin
  select decrypted_secret into base   from vault.decrypted_secrets where name = 'radar_project_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'radar_cron_secret';
  if base is null or secret is null then
    raise warning 'radar: segredos radar_project_url/radar_cron_secret ausentes no Vault';
    return;
  end if;

  -- 2) trechos presos
  update capture_chunks set status = 'failed', error = coalesce(error, 'timeout: worker não terminou')
  where status in ('dispatched', 'capturing') and round_start < now() - interval '4 minutes';

  -- 3) análise atrasada (rodadas que ninguém reivindicou, ou que voltaram após erro)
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

  -- 1) nova rodada
  select value into cfg from settings where key = 'capture';
  if not coalesce((cfg->>'enabled')::boolean, false) then return; end if;
  if cfg->>'until' is not null and now() > (cfg->>'until')::timestamptz then return; end if;

  fn := case when (floor(extract(epoch from r) / 120))::bigint % 2 = 0 then 'capture-a' else 'capture-b' end;
  for s in
    select st.id, ss.url, ss.format
    from stations st
    join lateral (
      select url, format from station_streams where station_id = st.id order by priority limit 1
    ) ss on true
    where st.active and st.capture_enabled
  loop
    cid := null;
    insert into capture_chunks (station_id, round_start, stream_url, status)
    values (s.id, r, s.url, 'dispatched')
    on conflict (station_id, round_start) do nothing
    returning id into cid;
    if cid is not null then
      perform net.http_post(
        url := base || '/functions/v1/' || fn,
        headers := jsonb_build_object('content-type', 'application/json', 'x-radar-secret', secret),
        body := jsonb_build_object('chunk_id', cid, 'station_id', s.id, 'url', s.url, 'format', s.format, 'round_start', r),
        timeout_milliseconds := 10000);
    end if;
  end loop;
end $$;

revoke all on function public.dispatch_round() from public, anon, authenticated;
revoke all on function public.claim_round(timestamptz) from public, anon, authenticated;
revoke all on function public.llm_calls_today() from public, anon, authenticated;

select cron.schedule('radar-dispatch', '*/2 * * * *', 'select public.dispatch_round()');
grant execute on function public.dispatch_round() to service_role;
grant execute on function public.claim_round(timestamptz) to service_role;
grant execute on function public.llm_calls_today() to service_role;
