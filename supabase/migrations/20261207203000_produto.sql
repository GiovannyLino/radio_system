-- Radar de Sorteios — produto: sorteios consolidados, grade, usuários e regras de acesso do site.

-- ---------------------------------------------------------------- grade de programas (opcional)
create table public.programs (
  id          bigint generated always as identity primary key,
  station_id  text not null references public.stations(id) on delete cascade,
  name        text not null,
  days        integer[] not null default '{0,1,2,3,4,5,6}',  -- 0 = domingo
  start_time  time not null,
  end_time    time not null,
  unique (station_id, name)
);

-- ---------------------------------------------------------------- sorteios consolidados
create table public.giveaways (
  id               bigint generated always as identity primary key,
  station_id       text not null references public.stations(id),
  kind             text not null check (kind in ('radio', 'publicidade')),
  status           text not null default 'ativo' check (status in ('ativo', 'encerrado', 'revisar')),
  premio           text,
  programa         text,
  como_participar  jsonb,
  prazo_inscricao  text,
  regras_citadas   text,
  start_at         timestamptz,
  end_at           timestamptz,
  precision        text check (precision in ('exata', 'aproximada', 'condicional', 'em_andamento', 'desconhecida')),
  condition        text,
  time_rule        text,
  tempo            jsonb,
  alert_now        boolean not null default false,
  first_seen_at    timestamptz not null,
  last_seen_at     timestamptz not null,
  mentions         integer not null default 1,
  confidence       real,
  evidence         text check (char_length(evidence) <= 300),
  evidence_at      timestamptz,
  time_changed_at  timestamptz,
  expires_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index giveaways_station_seen on public.giveaways (station_id, last_seen_at desc);
create index giveaways_start on public.giveaways (start_at);

alter table public.detections add column giveaway_id bigint references public.giveaways(id) on delete set null;
alter table public.detections add column consolidation text;

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger giveaways_touch before update on public.giveaways for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- usuários
create table public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  display_name  text,
  role          text not null default 'user' check (role in ('admin', 'user')),
  approved      boolean not null default false,
  created_at    timestamptz not null default now()
);

-- O primeiro usuário vira admin aprovado; os seguintes esperam aprovação do admin.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare first boolean;
begin
  perform pg_advisory_xact_lock(424242);
  first := not exists (select 1 from public.profiles);
  insert into public.profiles (id, display_name, role, approved)
  values (new.id, split_part(new.email, '@', 1), case when first then 'admin' else 'user' end, first);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

create or replace function public.is_approved() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select approved from public.profiles where id = auth.uid()), false);
$$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'admin' and approved from public.profiles where id = auth.uid()), false);
$$;
grant execute on function public.is_approved() to authenticated;
grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------- RLS do site
alter table public.programs  enable row level security;
alter table public.giveaways enable row level security;
alter table public.profiles  enable row level security;

create policy "aprovados leem rádios"        on public.stations        for select to authenticated using (public.is_approved());
create policy "admin altera rádios"          on public.stations        for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "aprovados leem streams"       on public.station_streams for select to authenticated using (public.is_approved());
create policy "admin gerencia streams"       on public.station_streams for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "aprovados leem grade"         on public.programs        for select to authenticated using (public.is_approved());
create policy "admin gerencia grade"         on public.programs        for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "aprovados leem sorteios"      on public.giveaways       for select to authenticated using (public.is_approved());
create policy "admin revisa sorteios"        on public.giveaways       for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "aprovados leem detecções"     on public.detections      for select to authenticated using (public.is_approved());
create policy "aprovados leem trechos"       on public.capture_chunks  for select to authenticated using (public.is_approved());
create policy "aprovados leem chamadas"      on public.llm_calls       for select to authenticated using (public.is_approved());
create policy "aprovados leem config"        on public.settings        for select to authenticated using (public.is_approved());
create policy "admin altera config"          on public.settings        for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin lê falas de avaliação"  on public.eval_speech     for select to authenticated using (public.is_admin());
create policy "usuário lê o próprio perfil"  on public.profiles        for select to authenticated using (id = auth.uid() or public.is_admin());
create policy "admin aprova usuários"        on public.profiles        for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- nada para o papel anônimo
revoke all on all tables in schema public from anon;

-- ---------------------------------------------------------------- tempo real
alter publication supabase_realtime add table public.giveaways;
alter publication supabase_realtime add table public.detections;
alter publication supabase_realtime add table public.capture_chunks;

-- ---------------------------------------------------------------- retenção (diária, 04:10 BRT)
create or replace function public.retention() returns void
language plpgsql security definer set search_path = public as $$
begin
  -- evidências: até o sorteio encerrar + 30 dias
  update giveaways set evidence = null, evidence_at = null
  where evidence is not null and coalesce(expires_at, coalesce(end_at, last_seen_at) + interval '30 days') < now();
  update detections d set evidencia = '[expirada]'
  from giveaways g where d.giveaway_id = g.id and g.evidence is null and d.evidencia <> '[expirada]';
  -- falas da avaliação (Fase 0): 2 dias
  delete from eval_speech where created_at < now() - interval '2 days';
  -- metadados técnicos: 30 dias
  delete from llm_calls where created_at < now() - interval '30 days';
  delete from capture_chunks c where c.created_at < now() - interval '30 days'
    and not exists (select 1 from detections d where d.chunk_id = c.id and d.giveaway_id is not null);
end $$;
revoke all on function public.retention() from public, anon, authenticated;
select cron.schedule('radar-retention', '10 7 * * *', 'select public.retention()');
