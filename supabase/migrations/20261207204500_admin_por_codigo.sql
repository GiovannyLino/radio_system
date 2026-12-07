-- Admin por código de uso único (em vez de "primeiro cadastro vira admin"): a URL do site é pública,
-- então alguém de fora poderia se cadastrar primeiro. O código é gerado no deploy e entregue só ao dono.

create extension if not exists pgcrypto with schema extensions;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name, role, approved)
  values (new.id, split_part(new.email, '@', 1), 'user', false);
  return new;
end $$;

-- settings.admin_claim = {"sha256": "<hex>"}; some depois do uso
create or replace function public.claim_admin(p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare expected text;
begin
  if auth.uid() is null then return false; end if;
  select value->>'sha256' into expected from settings where key = 'admin_claim';
  if expected is null or encode(digest(p_code, 'sha256'), 'hex') <> expected then
    perform pg_sleep(1); -- freia tentativa e erro
    return false;
  end if;
  update profiles set role = 'admin', approved = true where id = auth.uid();
  delete from settings where key = 'admin_claim';
  return true;
end $$;
revoke all on function public.claim_admin(text) from public, anon;
grant execute on function public.claim_admin(text) to authenticated;
