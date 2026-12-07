-- Avisos em resumo. Com 7 rádios o Radar acha dezenas de sorteios por hora; um push para cada um
-- vira barulho. Regra:
--   • lembrete ("daqui a pouco", 5 min antes): sai na hora;
--   • o resto (novo, valendo agora, horário mudou): sai junto, num aviso só, no máximo a cada
--     settings.notify.digest_min minutos (padrão 10). O primeiro depois de um período quieto sai na hora.

insert into public.settings (key, value) values ('notify', '{"digest_min": 10}') on conflict (key) do nothing;

create or replace function public.notify_digest_due() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(max(sent_at), '-infinity'::timestamptz)
         <= now() - make_interval(mins => coalesce((select (value ->> 'digest_min')::int from settings where key = 'notify'), 10))
  from notifications
  where kind <> 'lembrete' and sent_at is not null and coalesce(recipients, 0) + coalesce(failures, 0) > 0;
$$;
revoke all on function public.notify_digest_due() from public, anon, authenticated;

create or replace function public.claim_notifications() returns setof public.notifications
language sql security definer set search_path = public as $$
  update notifications set claimed_at = now()
  where id in (
    select id from notifications
    where sent_at is null and (claimed_at is null or claimed_at < now() - interval '5 minutes') and created_at > now() - interval '1 hour'
      and (kind = 'lembrete' or public.notify_digest_due())
    order by id for update skip locked limit 50)
  returning *;
$$;
revoke all on function public.claim_notifications() from public, anon, authenticated;
grant execute on function public.claim_notifications() to service_role;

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
      and (kind = 'lembrete' or public.notify_digest_due())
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
