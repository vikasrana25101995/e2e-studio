begin;
create extension if not exists pgtap with schema extensions;
select plan(32);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'a@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'b@example.com'),
  ('33333333-3333-4333-8333-333333333333', 'c@example.com');

-- ---------- User A ----------
set local role authenticated;
set local request.jwt.claims to '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';

select ok(set_config('t.team_a', public.create_team('Team A')::text, true) is not null, 'A can create a team');
select is((select count(*)::int from public.teams), 1, 'A sees exactly their team');
select is((select role from public.team_members where user_id = auth.uid()), 'owner', 'creator is owner');

with p as (
  insert into public.projects (team_id, name, base_url)
  values (current_setting('t.team_a')::uuid, 'Web', 'http://localhost:3000/') returning id
) select ok(set_config('t.project_a', (select id::text from p), true) is not null, 'A can create a project');

with t as (
  insert into public.tests (project_id, title, steps, source)
  values (current_setting('t.project_a')::uuid, 'Login', '[{"action":"goto","url":"login"}]', 'manual') returning id
) select ok(set_config('t.test_a', (select id::text from t), true) is not null, 'A can create a test');

with r as (
  insert into public.runs (test_id) values (current_setting('t.test_a')::uuid) returning id
) select ok(set_config('t.run_a', (select id::text from r), true) is not null, 'A can start a run');

select lives_ok(
  $$ insert into public.run_steps (run_id, index, status) values (current_setting('t.run_a')::uuid, 0, 'passed') $$,
  'A can record a run step');

select throws_ok(
  $$ insert into public.ai_usage (team_id, input_tokens, output_tokens) values (current_setting('t.team_a')::uuid, 1, 1) $$,
  '42501', null, 'members cannot write ai_usage');

select results_eq(
  $$ select used, monthly_limit from public.ai_budget(current_setting('t.team_a')::uuid) $$,
  $$ values (0::bigint, 0::bigint) $$,
  'A sees an empty budget with the default limit');

select lives_ok(
  $$ insert into storage.objects (bucket_id, name) values ('screenshots', current_setting('t.team_a') || '/run/0.png') $$,
  'A can upload a screenshot under their team folder');

select ok(set_config('t.updated_before', (select updated_at::text from public.tests), true) is not null, 'noted updated_at');
update public.tests set title = 'Login v2';
select ok((select updated_at > current_setting('t.updated_before')::timestamptz from public.tests), 'update bumps tests.updated_at');
update public.tests set title = 'Login';

select throws_ok(
  $$ update public.teams set monthly_token_limit = 999 $$,
  '42501', null, 'owner cannot raise monthly_token_limit');

-- ---------- User B (not in team A) ----------
set local request.jwt.claims to '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';

select is((select count(*)::int from public.teams), 0, 'B sees no teams');
select is((select count(*)::int from public.projects), 0, 'B sees no projects');
select is((select count(*)::int from public.tests), 0, 'B sees no tests');
select is((select count(*)::int from public.run_steps), 0, 'B sees no run steps');
select is((select count(*)::int from storage.objects where bucket_id = 'screenshots'), 0, 'B sees no screenshots');

select throws_ok(
  $$ insert into public.projects (team_id, name, base_url) values (current_setting('t.team_a')::uuid, 'X', 'http://x/') $$,
  '42501', null, 'B cannot add a project to team A');

select throws_ok(
  $$ insert into public.team_members (team_id, user_id, role) values (current_setting('t.team_a')::uuid, '22222222-2222-4222-8222-222222222222', 'owner') $$,
  '42501', null, 'B cannot add themselves to team A');

select throws_ok(
  $$ insert into public.project_variables (project_id, key, value) values (current_setting('t.project_a')::uuid, 'K', 'v') $$,
  '42501', null, 'B cannot add variables to A''s project');

select throws_ok(
  $$ insert into public.runs (test_id) values (current_setting('t.test_a')::uuid) $$,
  '42501', null, 'B cannot start a run on A''s test');

select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('screenshots', current_setting('t.team_a') || '/run/evil.png') $$,
  '42501', null, 'B cannot upload into team A''s screenshots folder');

select is_empty(
  $$ select * from public.ai_budget(current_setting('t.team_a')::uuid) $$,
  'B gets no budget row for team A');

select lives_ok($$ update public.tests set title = 'hacked' $$, 'B update runs but matches nothing');

-- ---------- Service role writes usage ----------
reset role;
insert into public.ai_usage (team_id, user_id, input_tokens, output_tokens)
values (current_setting('t.team_a')::uuid, '11111111-1111-4111-8111-111111111111', 10, 20);

-- ---------- User C: plain member cannot self-promote ----------
insert into public.team_members (team_id, user_id, role)
values (current_setting('t.team_a')::uuid, '33333333-3333-4333-8333-333333333333', 'member');

set local role authenticated;
set local request.jwt.claims to '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';

update public.team_members set role = 'owner' where user_id = auth.uid();
select is((select role from public.team_members where user_id = auth.uid()), 'member', 'member cannot promote themselves');

reset role;

-- ---------- Back to A ----------
set local role authenticated;
set local request.jwt.claims to '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';

select is((select title from public.tests), 'Login', 'B could not modify A''s test');
select results_eq(
  $$ select used from public.ai_budget(current_setting('t.team_a')::uuid) $$,
  $$ values (30::bigint) $$,
  'usage counts toward the monthly budget');

-- ---------- add_team_member ----------
reset role;
insert into auth.users (id, email) values ('44444444-4444-4444-8444-444444444444', 'Dee@Example.com');

set local role authenticated;
set local request.jwt.claims to '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok(
  $$ select public.add_team_member(current_setting('t.team_a')::uuid, 'dee@example.com') $$,
  '42501', null, 'non-owner cannot add a team member');

set local request.jwt.claims to '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$ select public.add_team_member(current_setting('t.team_a')::uuid, 'nobody@example.com') $$,
  'P0002', 'no user with that email', 'unknown email is rejected');
select lives_ok(
  $$ select public.add_team_member(current_setting('t.team_a')::uuid, 'dee@example.com') $$,
  'owner adds a member by email (case-insensitive)');

set local request.jwt.claims to '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';
select is((select count(*)::int from public.teams), 1, 'the added member sees the team');

select * from finish();
rollback;
