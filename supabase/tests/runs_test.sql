begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, email) values
  ('44444444-4444-4444-8444-444444444444', 'd@example.com'),
  ('55555555-5555-4555-8555-555555555555', 'e@example.com');

set local role authenticated;
set local request.jwt.claims to '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';

select set_config('t.team', public.create_team('Team D')::text, true);
reset role;
insert into public.team_members (team_id, user_id) values (current_setting('t.team')::uuid, '55555555-5555-4555-8555-555555555555');
set local role authenticated;
with p as (
  insert into public.projects (team_id, name, base_url)
  values (current_setting('t.team')::uuid, 'Web', 'http://localhost:3000/') returning id
) select set_config('t.project', (select id::text from p), true);
with t as (
  insert into public.tests (project_id, title, steps, source)
  values (current_setting('t.project')::uuid, 'Login', '[{"action":"goto","url":"login"}]', 'manual') returning id
) select set_config('t.test', (select id::text from t), true);

with r as (
  insert into public.runs (test_id) values (current_setting('t.test')::uuid) returning id
) select ok(set_config('t.run', (select id::text from r), true) is not null, 'D can start a run');

select throws_ok(
  $$ insert into public.runs (test_id, started_by)
     values (current_setting('t.test')::uuid, '55555555-5555-4555-8555-555555555555') $$,
  '42501', null, 'D cannot start a run as E');

select lives_ok(
  $$ insert into public.run_steps (run_id, index, status) values (current_setting('t.run')::uuid, 0, 'passed') $$,
  'D can record steps on their own run');

insert into public.runs (test_id, status, started_at)
values (current_setting('t.test')::uuid, 'running', now() - interval '2 minutes');

-- ---------- E: teammate ----------
set local request.jwt.claims to '{"sub":"55555555-5555-4555-8555-555555555555","role":"authenticated"}';

select is((select count(*)::int from public.runs), 2, 'teammate E can read D''s runs');

select throws_ok(
  $$ insert into public.run_steps (run_id, index, status) values (current_setting('t.run')::uuid, 1, 'passed') $$,
  '42501', null, 'E cannot record steps on D''s run');

update public.runs set status = 'passed' where id = current_setting('t.run')::uuid;
select is((select status from public.runs where id = current_setting('t.run')::uuid), 'queued', 'E cannot update D''s run');

select is(public.fail_interrupted_runs(), 0, 'E''s sweep does not touch D''s runs');

-- ---------- D: sweep ----------
set local request.jwt.claims to '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';

select is(public.fail_interrupted_runs(), 1, 'sweep fails only the stale run');
select results_eq(
  $$ select status, error from public.runs where status <> 'queued' $$,
  $$ values ('failed'::text, 'interrupted'::text) $$,
  'stale run is failed: interrupted; the fresh run is untouched');

select * from finish();
rollback;
