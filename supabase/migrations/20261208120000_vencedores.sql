-- Vencedores: quem ganhou, o prêmio e a rádio, como foi dito no ar (pedido do usuário em 08/12/2026).
-- Antes o Radar trocava todo nome de ouvinte por [ouvinte]. Agora o nome e o bairro/cidade do GANHADOR anunciado
-- são guardados; telefone, CPF, endereço e e-mail continuam fora (o prompt proíbe e o código apaga o que escapar).
-- Retenção: 30 dias. O admin pode ocultar ou apagar um registro (nome ouvido errado ou pedido da pessoa).

-- o que o Gemini devolveu em cada detecção de resultado (auditoria; limpo em 30 dias)
alter table public.detections add column if not exists ganhadores jsonb;

create table public.winners (
  id            bigint generated always as identity primary key,
  station_id    text not null references public.stations(id),
  detection_id  bigint references public.detections(id) on delete set null,
  giveaway_id   bigint references public.giveaways(id) on delete set null,   -- sorteio que esse resultado encerrou
  nome          text check (char_length(nome) <= 80),
  local         text check (char_length(local) <= 80),                       -- bairro ou cidade dita
  detalhe       text check (char_length(detalhe) <= 160),                    -- como ganhou, de onde ligou etc.
  premio        text check (char_length(premio) <= 200),
  programa      text,
  announced_at  timestamptz not null,                                         -- primeira vez que foi ouvido
  last_seen_at  timestamptz not null,
  mentions      integer not null default 1,
  evidence      text check (char_length(evidence) <= 300),
  confidence    real,
  hidden        boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (nome is not null or premio is not null)
);
create index winners_announced on public.winners (announced_at desc);
create index winners_station_seen on public.winners (station_id, last_seen_at desc);
create trigger winners_touch before update on public.winners for each row execute function public.touch_updated_at();

alter table public.winners enable row level security;
create policy "membros e convidados leem vencedores" on public.winners for select to authenticated
  using (public.can_view() and (not hidden or public.is_admin()));
create policy "admin oculta vencedores" on public.winners for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin apaga vencedores"  on public.winners for delete to authenticated using (public.is_admin());
revoke all on public.winners from anon;

alter publication supabase_realtime add table public.winners;

-- ---------------------------------------------------------------- retenção
-- + vencedores e o que o Gemini devolveu: 30 dias.
-- Correção: a evidência expirada agora leva o id da detecção. Antes, duas detecções do mesmo trecho viravam
-- '[expirada]' e batiam na unicidade (chunk_id, evidencia), o que derrubaria a retenção inteira.
create or replace function public.retention() returns void
language plpgsql security definer set search_path = public as $$
begin
  -- evidências: até o sorteio encerrar + 30 dias
  update giveaways set evidence = null, evidence_at = null
  where evidence is not null and coalesce(expires_at, coalesce(end_at, last_seen_at) + interval '30 days') < now();
  update detections d set evidencia = '[expirada #' || d.id || ']'
  from giveaways g where d.giveaway_id = g.id and g.evidence is null and d.evidencia not like '[expirada%';
  -- vencedores (nome e cidade ditos no ar): 30 dias
  delete from winners where last_seen_at < now() - interval '30 days';
  update detections set ganhadores = null, evidencia = '[expirada #' || id || ']'
  where categoria = 'resultado_ou_passado' and created_at < now() - interval '30 days' and evidencia not like '[expirada%';
  update detections set ganhadores = null where ganhadores is not null and created_at < now() - interval '30 days';
  delete from eval_speech where created_at < now() - interval '2 days';
  -- metadados técnicos: 30 dias
  delete from llm_calls where created_at < now() - interval '30 days';
  delete from notifications where created_at < now() - interval '30 days';
  delete from capture_chunks c where c.created_at < now() - interval '30 days'
    and not exists (select 1 from detections d where d.chunk_id = c.id and d.giveaway_id is not null);
end $$;
revoke all on function public.retention() from public, anon, authenticated;
