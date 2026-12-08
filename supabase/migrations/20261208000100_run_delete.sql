-- A team member may delete a finished run from a test's history; its steps go with it (FK cascade).
-- A queued or running run cannot be deleted: its runner is still writing to it.
create policy runs_delete on public.runs for delete to authenticated
  using (status in ('passed', 'failed') and public.is_team_member(public.test_team(test_id)));
