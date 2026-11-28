-- Runs and their steps are written only by the user who started them.
-- The startup "interrupted" sweep (spec §7) trusts started_by, so it must not be spoofable.
drop policy runs_all on public.runs;
create policy runs_select on public.runs for select to authenticated
  using (public.is_team_member(public.test_team(test_id)));
create policy runs_insert on public.runs for insert to authenticated
  with check (started_by = (select auth.uid()) and public.is_team_member(public.test_team(test_id)));
create policy runs_update on public.runs for update to authenticated
  using (started_by = (select auth.uid()) and public.is_team_member(public.test_team(test_id)))
  with check (started_by = (select auth.uid()) and public.is_team_member(public.test_team(test_id)));
-- No delete policy: runs go away only with their test (FK cascade).

drop policy run_steps_all on public.run_steps;
create policy run_steps_select on public.run_steps for select to authenticated
  using (public.is_team_member(public.run_team(run_id)));
create policy run_steps_insert on public.run_steps for insert to authenticated
  with check (exists (select 1 from public.runs r where r.id = run_id and r.started_by = (select auth.uid())));

-- Spec §7: on startup, the caller's own runs with no heartbeat for 60s are failed as interrupted.
create function public.fail_interrupted_runs() returns integer
language sql security invoker set search_path = '' as $$
  with f as (
    update public.runs set status = 'failed', error = 'interrupted'
    where started_by = (select auth.uid())
      and status in ('queued', 'running')
      and coalesce(heartbeat_at, started_at) < now() - interval '60 seconds'
    returning 1
  )
  select count(*)::int from f
$$;
revoke execute on function public.fail_interrupted_runs() from public, anon;
grant execute on function public.fail_interrupted_runs() to authenticated;

-- Plan 2 follow-up: the earlier TRUNCATE revoke covered existing tables only.
alter default privileges in schema public revoke truncate on tables from anon, authenticated;
