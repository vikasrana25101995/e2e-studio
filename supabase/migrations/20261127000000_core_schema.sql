-- ============ Tables ============
create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) > 0),
  monthly_token_limit bigint not null default 0 check (monthly_token_limit >= 0),
  created_at timestamptz not null default now()
);

create table public.team_members (
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  primary key (team_id, user_id)
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  name text not null check (length(name) > 0),
  base_url text not null,
  created_at timestamptz not null default now()
);

-- Non-secret variables only; secrets stay in the desktop keychain (spec §4).
create table public.project_variables (
  project_id uuid not null references public.projects(id) on delete cascade,
  key text not null check (key ~ '^[A-Za-z0-9_.-]+$'),
  value text not null,
  primary key (project_id, key)
);

create table public.tests (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check (length(title) > 0),
  steps jsonb not null check (jsonb_typeof(steps) = 'array'),
  source text not null check (source in ('ai', 'manual', 'recorded')),
  status text not null default 'draft' check (status in ('draft', 'saved')),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = clock_timestamp();
  return new;
end $$;
create trigger tests_touch_updated_at before update on public.tests
  for each row execute function public.touch_updated_at();

create table public.runs (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references public.tests(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'running', 'passed', 'failed')),
  error text,
  started_by uuid default auth.uid() references auth.users(id) on delete set null,
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz,
  duration_ms integer check (duration_ms >= 0)
);

create table public.run_steps (
  run_id uuid not null references public.runs(id) on delete cascade,
  index integer not null check (index >= 0),
  status text not null check (status in ('passed', 'failed', 'skipped')),
  error text,
  screenshot_path text,
  primary key (run_id, index)
);

create table public.ai_usage (
  id bigint generated always as identity primary key,
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  input_tokens integer not null check (input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  at timestamptz not null default now()
);
create index ai_usage_team_at on public.ai_usage (team_id, at);

-- ============ Membership helpers (security definer: avoid RLS recursion) ============
create function public.is_team_member(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members m where m.team_id = p_team and m.user_id = auth.uid())
$$;

create function public.is_team_owner(p_team uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members m
                 where m.team_id = p_team and m.user_id = auth.uid() and m.role = 'owner')
$$;

create function public.project_team(p_project uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select p.team_id from public.projects p where p.id = p_project
$$;

create function public.test_team(p_test uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select p.team_id from public.tests t join public.projects p on p.id = t.project_id where t.id = p_test
$$;

create function public.run_team(p_run uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select public.test_team(r.test_id) from public.runs r where r.id = p_run
$$;

revoke execute on function public.is_team_member(uuid), public.is_team_owner(uuid), public.project_team(uuid),
  public.test_team(uuid), public.run_team(uuid) from public, anon;
grant execute on function public.is_team_member(uuid), public.is_team_owner(uuid), public.project_team(uuid),
  public.test_team(uuid), public.run_team(uuid) to authenticated;

revoke truncate on all tables in schema public from anon, authenticated;

-- ============ RLS ============
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.projects enable row level security;
alter table public.project_variables enable row level security;
alter table public.tests enable row level security;
alter table public.runs enable row level security;
alter table public.run_steps enable row level security;
alter table public.ai_usage enable row level security;

create policy teams_select on public.teams for select to authenticated
  using (public.is_team_member(id));
create policy teams_update on public.teams for update to authenticated
  using (public.is_team_owner(id)) with check (public.is_team_owner(id));
-- Users may rename only; monthly_token_limit is admin-only (service role / SQL).
revoke update on public.teams from authenticated;
grant update (name) on public.teams to authenticated;

create policy members_select on public.team_members for select to authenticated
  using (public.is_team_member(team_id));
create policy members_insert on public.team_members for insert to authenticated
  with check (public.is_team_owner(team_id));
create policy members_delete on public.team_members for delete to authenticated
  using (public.is_team_owner(team_id));

create policy projects_all on public.projects for all to authenticated
  using (public.is_team_member(team_id)) with check (public.is_team_member(team_id));
create policy project_variables_all on public.project_variables for all to authenticated
  using (public.is_team_member(public.project_team(project_id)))
  with check (public.is_team_member(public.project_team(project_id)));
create policy tests_all on public.tests for all to authenticated
  using (public.is_team_member(public.project_team(project_id)))
  with check (public.is_team_member(public.project_team(project_id)));
create policy runs_all on public.runs for all to authenticated
  using (public.is_team_member(public.test_team(test_id)))
  with check (public.is_team_member(public.test_team(test_id)));
create policy run_steps_all on public.run_steps for all to authenticated
  using (public.is_team_member(public.run_team(run_id)))
  with check (public.is_team_member(public.run_team(run_id)));
-- ai_usage: members read; no write policy, so only the service role (bypasses RLS) can insert.
create policy ai_usage_select on public.ai_usage for select to authenticated
  using (public.is_team_member(team_id));

-- ============ RPCs ============
create function public.create_team(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  insert into public.teams (name) values (p_name) returning id into v_id;
  insert into public.team_members (team_id, user_id, role) values (v_id, auth.uid(), 'owner');
  return v_id;
end $$;
revoke execute on function public.create_team(text) from public, anon;
grant execute on function public.create_team(text) to authenticated;

-- Owners add teammates by email (clients cannot read auth.users).
create function public.add_team_member(p_team uuid, p_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  if not public.is_team_owner(p_team) then
    raise exception 'only team owners can add members' using errcode = '42501';
  end if;
  select id into v_user from auth.users where lower(email) = lower(p_email);
  if v_user is null then
    raise exception 'no user with that email' using errcode = 'P0002';
  end if;
  insert into public.team_members (team_id, user_id, role) values (p_team, v_user, 'member')
  on conflict do nothing;
end $$;
revoke execute on function public.add_team_member(uuid, text) from public, anon;
grant execute on function public.add_team_member(uuid, text) to authenticated;

-- Security invoker: RLS hides teams the caller is not in, so non-members get zero rows.
create function public.ai_budget(p_team uuid) returns table (used bigint, monthly_limit bigint)
language sql stable security invoker set search_path = '' as $$
  select coalesce((select sum(u.input_tokens + u.output_tokens) from public.ai_usage u
                   where u.team_id = t.id and u.at >= date_trunc('month', now(), 'UTC')), 0)::bigint,
         t.monthly_token_limit
  from public.teams t
  where t.id = p_team
$$;

-- ============ Realtime: live run progress (spec §6.5); RLS still filters what each client receives ============
alter publication supabase_realtime add table public.runs, public.run_steps;

-- ============ Storage: <team_id>/<run_id>/<step>.png ============
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('screenshots', 'screenshots', false, 5242880, '{image/png}')
on conflict (id) do nothing;

create policy screenshots_team on storage.objects for all to authenticated
  using (bucket_id = 'screenshots'
    and (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.is_team_member(((storage.foldername(name))[1])::uuid))
  with check (bucket_id = 'screenshots'
    and (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.is_team_member(((storage.foldername(name))[1])::uuid));
