-- Convidados (login anônimo do Supabase), avisos por Web Push e chat.

-- ---------------------------------------------------------------- rádios: frequência (para o chat)
alter table public.stations add column if not exists frequency text;
update public.stations s set frequency = v.f from (values
  ('bandfm', '96.1'), ('disney', '91.3'), ('jovempan', '100.9'), ('metropolitana', '98.5'), ('alpha', '101.7'), ('89fm', '89.1')
) as v(id, f) where s.id = v.id;

-- ---------------------------------------------------------------- captura: reconexões
-- quando o servidor da rádio derruba a conexão, a captura reconecta e emenda (gap_s = buraco entre conexões)
alter table public.capture_chunks add column if not exists reconnects integer;
alter table public.capture_chunks add column if not exists gap_s real;

-- ---------------------------------------------------------------- convidados
-- Convidado = usuário anônimo do Supabase Auth: fica salvo no aparelho, só lê, não vê a aba Sistema.
alter table public.profiles add column if not exists is_guest boolean not null default false;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name, role, approved, is_guest)
  values (new.id, coalesce(nullif(split_part(coalesce(new.email, ''), '@', 1), ''), 'Convidado'), 'user', false, coalesce(new.is_anonymous, false));
  return new;
end $$;

create or replace function public.is_guest() returns boolean
language sql stable as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
$$;
create or replace function public.can_view() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_approved() or public.is_guest();
$$;
grant execute on function public.is_guest() to authenticated;
grant execute on function public.can_view() to authenticated;

-- o que o convidado vê: rádios, streams (para ouvir), grade, sorteios e o estado da captura
drop policy "aprovados leem rádios" on public.stations;
drop policy "aprovados leem streams" on public.station_streams;
drop policy "aprovados leem grade" on public.programs;
drop policy "aprovados leem sorteios" on public.giveaways;
drop policy "aprovados leem trechos" on public.capture_chunks;
create policy "membros e convidados leem rádios"   on public.stations        for select to authenticated using (public.can_view());
create policy "membros e convidados leem streams"  on public.station_streams for select to authenticated using (public.can_view());
create policy "membros e convidados leem grade"    on public.programs        for select to authenticated using (public.can_view());
create policy "membros e convidados leem sorteios" on public.giveaways       for select to authenticated using (public.can_view());
create policy "membros e convidados leem trechos"  on public.capture_chunks  for select to authenticated using (public.can_view());

-- configuração: nunca expor o hash do código de administrador
drop policy "aprovados leem config" on public.settings;
create policy "aprovados leem config" on public.settings for select to authenticated using (public.is_approved() and key <> 'admin_claim');

-- ---------------------------------------------------------------- chat (registro mínimo: sem o texto das perguntas)
alter table public.llm_calls add column if not exists purpose text not null default 'analise' check (purpose in ('analise', 'chat'));
alter table public.llm_calls add column if not exists user_id uuid references auth.users(id) on delete set null;
create index if not exists llm_calls_chat_user on public.llm_calls (user_id, created_at) where purpose = 'chat';

-- ---------------------------------------------------------------- avisos (Web Push)
create table public.push_subscriptions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  prefs       jsonb not null default '{"stations": null, "ads": false, "reminders": true}',
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz,
  fail_count  integer not null default 0
);
alter table public.push_subscriptions enable row level security;
create policy "dono vê suas inscrições"     on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
create policy "dono ajusta suas inscrições" on public.push_subscriptions for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "dono apaga suas inscrições"  on public.push_subscriptions for delete to authenticated using (user_id = auth.uid());

-- Inscreve este aparelho. O endpoint é segredo do aparelho: quem o tem é o dono (troca de conta no mesmo aparelho).
-- Só serviços de push conhecidos, para a função nunca mandar nada a outro endereço.
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_prefs jsonb default null, p_user_agent text default null)
returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if auth.uid() is null or not public.can_view() then raise exception 'sem permissão'; end if;
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|android\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/' then
    raise exception 'serviço de push não suportado';
  end if;
  if length(p_p256dh) not between 80 and 100 or length(p_auth) not between 16 and 30 then raise exception 'chaves inválidas'; end if;
  insert into push_subscriptions (user_id, endpoint, p256dh, auth, prefs, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, coalesce(p_prefs, '{"stations": null, "ads": false, "reminders": true}'), left(p_user_agent, 200))
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
    prefs = coalesce(p_prefs, push_subscriptions.prefs), user_agent = excluded.user_agent, fail_count = 0
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.save_push_subscription(text, text, text, jsonb, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, jsonb, text) to authenticated;

create table public.notifications (
  id           bigint generated always as identity primary key,
  giveaway_id  bigint not null references public.giveaways(id) on delete cascade,
  kind         text not null check (kind in ('novo', 'agora', 'lembrete', 'mudou')),
  key          text not null default '',
  created_at   timestamptz not null default now(),
  claimed_at   timestamptz,
  sent_at      timestamptz,
  recipients   integer,
  failures     integer,
  unique (giveaway_id, kind, key)
);
create index notifications_pending on public.notifications (created_at) where sent_at is null;
alter table public.notifications enable row level security;
create policy "aprovados leem avisos" on public.notifications for select to authenticated using (public.is_approved());

-- Sorteio novo (ou aprovado na revisão) → aviso "novo"/"agora"; horário mudou → "mudou".
-- Sorteios "revisar" (confiança < 0,6) não avisam.
create or replace function public.giveaway_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'ativo' then return new; end if;
  if tg_op = 'INSERT' or old.status = 'revisar' then
    insert into notifications (giveaway_id, kind)
    values (new.id, case when new.precision in ('em_andamento', 'condicional') then 'agora' else 'novo' end)
    on conflict do nothing;
  elsif old.precision = 'desconhecida' and new.precision in ('exata', 'aproximada', 'em_andamento') then
    -- primeiro anunciado sem horário, depois com horário
    insert into notifications (giveaway_id, kind, key) values (new.id, 'mudou', 'definido:' || coalesce(new.start_at::text, '')) on conflict do nothing;
  elsif new.time_changed_at is not null and new.time_changed_at is distinct from old.time_changed_at then
    insert into notifications (giveaway_id, kind, key) values (new.id, 'mudou', new.time_changed_at::text) on conflict do nothing;
  end if;
  return new;
end $$;
create trigger giveaways_notify after insert or update on public.giveaways for each row execute function public.giveaway_notify();

-- Reivindica até 50 avisos pendentes (atômico; reaproveita os que travaram há > 5 min).
create or replace function public.claim_notifications() returns setof public.notifications
language sql security definer set search_path = public as $$
  update notifications set claimed_at = now()
  where id in (
    select id from notifications
    where sent_at is null and (claimed_at is null or claimed_at < now() - interval '5 minutes') and created_at > now() - interval '1 hour'
    order by id for update skip locked limit 50)
  returning *;
$$;
revoke all on function public.claim_notifications() from public, anon, authenticated;
grant execute on function public.claim_notifications() to service_role;

-- A cada minuto: cria lembretes (5 min antes da janela começar) e, se houver aviso pendente, chama a função notify.
create or replace function public.dispatch_notify() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare base text; secret text;
begin
  insert into notifications (giveaway_id, kind, key)
  select g.id, 'lembrete', to_char(g.start_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI')
  from giveaways g
  where g.status = 'ativo' and g.precision in ('exata', 'aproximada')
    and g.start_at between now() - interval '1 minute' and now() + interval '5 minutes'
    and not exists (select 1 from notifications n where n.giveaway_id = g.id and n.created_at > now() - interval '20 minutes')
  on conflict do nothing;

  if not exists (
    select 1 from notifications
    where sent_at is null and (claimed_at is null or claimed_at < now() - interval '5 minutes') and created_at > now() - interval '1 hour'
  ) then return; end if;
  if not exists (select 1 from push_subscriptions) then
    update notifications set sent_at = now(), recipients = 0, failures = 0 where sent_at is null; -- ninguém inscrito
    return;
  end if;

  select decrypted_secret into base   from vault.decrypted_secrets where name = 'radar_project_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'radar_cron_secret';
  if base is null or secret is null then return; end if;
  perform net.http_post(
    url := base || '/functions/v1/notify',
    headers := jsonb_build_object('content-type', 'application/json', 'x-radar-secret', secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
end $$;
revoke all on function public.dispatch_notify() from public, anon, authenticated;
grant execute on function public.dispatch_notify() to service_role;
select cron.schedule('radar-notify', '* * * * *', 'select public.dispatch_notify()');

-- ---------------------------------------------------------------- uso do dia (aba Sistema)
-- Soma o que o usuário pode ver (RLS de capture_chunks): trechos, áudio e bytes enviados ao Gemini.
create or replace function public.capture_usage(p_since timestamptz)
returns table (station_id text, chunks bigint, analyzed bigint, failed bigint, audio_s double precision, bytes bigint)
language sql stable security invoker set search_path = public as $$
  select station_id, count(*), count(*) filter (where status = 'analyzed'), count(*) filter (where status = 'failed'),
         coalesce(sum(audio_s), 0)::double precision, coalesce(sum(bytes), 0)::bigint
  from capture_chunks where round_start >= p_since group by station_id;
$$;
grant execute on function public.capture_usage(timestamptz) to authenticated;

-- ---------------------------------------------------------------- retenção
create or replace function public.retention() returns void
language plpgsql security definer set search_path = public as $$
begin
  -- evidências: até o sorteio encerrar + 30 dias
  update giveaways set evidence = null, evidence_at = null
  where evidence is not null and coalesce(expires_at, coalesce(end_at, last_seen_at) + interval '30 days') < now();
  update detections d set evidencia = '[expirada]'
  from giveaways g where d.giveaway_id = g.id and g.evidence is null and d.evidencia <> '[expirada]';
  delete from eval_speech where created_at < now() - interval '2 days';
  -- metadados técnicos: 30 dias
  delete from llm_calls where created_at < now() - interval '30 days';
  delete from notifications where created_at < now() - interval '30 days';
  delete from capture_chunks c where c.created_at < now() - interval '30 days'
    and not exists (select 1 from detections d where d.chunk_id = c.id and d.giveaway_id is not null);
end $$;
revoke all on function public.retention() from public, anon, authenticated;
