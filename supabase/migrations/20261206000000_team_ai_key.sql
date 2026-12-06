-- A team may bring its own Anthropic API key. The key is kept encrypted in Supabase Vault and is
-- write-only for clients: owners set or remove it, members only learn whether one is set, and
-- only the service role (the generate-tests function) can read it back.

create table public.team_ai_keys (
  team_id uuid primary key references public.teams(id) on delete cascade,
  secret_id uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.team_ai_keys enable row level security;
-- No policies and no grants: clients can neither read nor write this table directly.
revoke all on public.team_ai_keys from anon, authenticated;

-- Drop the Vault secret with its row, so removed keys do not linger encrypted.
create function public.team_ai_keys_drop_secret() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.secret_id;
  return old;
end $$;
create trigger team_ai_keys_drop_secret after delete on public.team_ai_keys
  for each row execute function public.team_ai_keys_drop_secret();

-- Members see whether their team has its own key (never the key).
create function public.team_ai_key_set(p_team uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_team_member(p_team) then
    raise exception 'not a member of this team' using errcode = '42501';
  end if;
  return exists (select 1 from public.team_ai_keys k where k.team_id = p_team);
end $$;
revoke execute on function public.team_ai_key_set(uuid) from public, anon;
grant execute on function public.team_ai_key_set(uuid) to authenticated;

-- Owners save the team's key and monthly token limit. The limit stays admin-only for teams on the
-- server's key: an owner may set it only while the team pays with its own key.
-- p_key: null keeps the saved key, '' removes it (and sets the limit back to 0), else replaces it.
create function public.set_team_ai(p_team uuid, p_key text, p_limit bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_secret uuid;
begin
  if not public.is_team_owner(p_team) then
    raise exception 'only team owners can change AI settings' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 0 then
    raise exception 'monthly token limit must be 0 or more' using errcode = '22023';
  end if;

  if p_key = '' then
    delete from public.team_ai_keys where team_id = p_team;
    update public.teams set monthly_token_limit = 0 where id = p_team;
    return;
  end if;

  if p_key is not null then
    if length(p_key) > 500 or p_key ~ '\s' then
      raise exception 'that does not look like an API key' using errcode = '22023';
    end if;
    select secret_id into v_secret from public.team_ai_keys where team_id = p_team;
    if v_secret is null then
      insert into public.team_ai_keys (team_id, secret_id)
      values (p_team, vault.create_secret(p_key, 'team_ai_key_' || p_team::text));
    else
      perform vault.update_secret(v_secret, p_key);
      update public.team_ai_keys set updated_at = now() where team_id = p_team;
    end if;
  end if;

  if not exists (select 1 from public.team_ai_keys where team_id = p_team) then
    raise exception 'save an API key before setting a limit' using errcode = '22023';
  end if;
  update public.teams set monthly_token_limit = p_limit where id = p_team;
end $$;
revoke execute on function public.set_team_ai(uuid, text, bigint) from public, anon;
grant execute on function public.set_team_ai(uuid, text, bigint) to authenticated;

-- The generate-tests function reads the team's key with the service role; null = use the server's key.
create function public.team_ai_key(p_team uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret from public.team_ai_keys k
  join vault.decrypted_secrets s on s.id = k.secret_id
  where k.team_id = p_team
$$;
revoke execute on function public.team_ai_key(uuid) from public, anon, authenticated;
grant execute on function public.team_ai_key(uuid) to service_role;
