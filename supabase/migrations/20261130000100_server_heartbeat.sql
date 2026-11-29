-- Spec §7: heartbeats use the server clock, like fail_interrupted_runs, so a skewed client clock
-- cannot make a live run look interrupted (Plan 3b follow-up).
create function public.beat_run(p_run uuid) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  update public.runs
  set heartbeat_at = now(), status = case when status = 'queued' then 'running' else status end
  where id = p_run and started_by = (select auth.uid());
  if not found then
    raise exception 'run not found' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function public.beat_run(uuid) from public, anon;
grant execute on function public.beat_run(uuid) to authenticated;
