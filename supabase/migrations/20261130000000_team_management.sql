-- Spec §6.1: owners invite by email and the invitee accepts. Replaces add_team_member,
-- which revealed whether an email had an account and added people without consent (Plan 2 follow-up).
drop function public.add_team_member(uuid, text);

create table public.team_invites (
  team_id uuid not null references public.teams(id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  invited_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (team_id, email)
);
alter table public.team_invites enable row level security;

-- Read from auth.users, not the JWT, and only once confirmed: nobody can claim an address they do not own.
create function public.my_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u where u.id = (select auth.uid()) and u.email_confirmed_at is not null
$$;

create policy invites_select on public.team_invites for select to authenticated
  using (public.is_team_owner(team_id) or email = public.my_email());
create policy invites_insert on public.team_invites for insert to authenticated
  with check (public.is_team_owner(team_id) and invited_by = (select auth.uid()));
create policy invites_delete on public.team_invites for delete to authenticated
  using (public.is_team_owner(team_id) or email = public.my_email());

-- The invitee cannot read teams yet, so the team name comes through here.
create function public.my_invites() returns table (team_id uuid, team_name text, email text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.team_id, t.name, i.email, i.created_at
  from public.team_invites i join public.teams t on t.id = i.team_id
  where i.email = public.my_email()
  order by i.created_at
$$;

create function public.accept_invite(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.team_invites where team_id = p_team and email = public.my_email();
  if not found then
    raise exception 'no invite for this team' using errcode = 'P0002';
  end if;
  insert into public.team_members (team_id, user_id, role) values (p_team, auth.uid(), 'member')
  on conflict do nothing;
end $$;

-- Clients cannot read auth.users; members see each other's emails here.
create function public.team_roster(p_team uuid) returns table (user_id uuid, email text, role text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email::text, m.role
  from public.team_members m join auth.users u on u.id = m.user_id
  where m.team_id = p_team and public.is_team_member(p_team)
  order by u.email
$$;

revoke execute on function public.my_email(), public.my_invites(), public.accept_invite(uuid), public.team_roster(uuid)
  from public, anon;
grant execute on function public.my_email(), public.my_invites(), public.accept_invite(uuid), public.team_roster(uuid)
  to authenticated;

-- Owners promote members; anyone may leave; owners remove members.
create policy members_update on public.team_members for update to authenticated
  using (public.is_team_owner(team_id)) with check (public.is_team_owner(team_id));
revoke update on public.team_members from authenticated;
grant update (role) on public.team_members to authenticated;

-- Joining goes through create_team / accept_invite (security definer); an owner may not add anyone unasked.
drop policy members_insert on public.team_members;

drop policy members_delete on public.team_members;
create policy members_delete on public.team_members for delete to authenticated
  using (public.is_team_owner(team_id) or user_id = (select auth.uid()));

-- A team always keeps an owner. Cascades (team or user deleted) run at trigger depth > 1 and are let through.
-- ponytail: two owners leaving at the same moment can both pass; add a team row lock if that ever matters.
create function public.keep_an_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() = 1
     and old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and not exists (select 1 from public.team_members m
                     where m.team_id = old.team_id and m.role = 'owner' and m.user_id <> old.user_id) then
    raise exception 'a team needs at least one owner' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;
revoke execute on function public.keep_an_owner() from public, anon, authenticated;
create trigger team_members_keep_owner before update or delete on public.team_members
  for each row execute function public.keep_an_owner();
