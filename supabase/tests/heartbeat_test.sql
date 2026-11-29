begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

insert into auth.users (id, email) values
  ('99999999-9999-4999-8999-999999999999', 'h@example.com'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'i@example.com');

set local role authenticated;
set local request.jwt.claims to '{"sub":"99999999-9999-4999-8999-999999999999","role":"authenticated"}';
select set_config('t.team', public.create_team('Team H')::text, true);
with p as (
  insert into public.projects (team_id, name, base_url)
  values (current_setting('t.team')::uuid, 'Web', 'http://localhost:3000/') returning id
) select set_config('t.project', (select id::text from p), true);
with t as (
  insert into public.tests (project_id, title, steps, source)
  values (current_setting('t.project')::uuid, 'T', '[{"action":"goto","url":"x"}]', 'manual') returning id
) select set_config('t.test', (select id::text from t), true);
-- A client clock 10 minutes behind must not matter.
with r as (
  insert into public.runs (test_id, heartbeat_at) values (current_setting('t.test')::uuid, now() - interval '10 minutes') returning id
) select set_config('t.run', (select id::text from r), true);

select lives_ok($$ select public.beat_run(current_setting('t.run')::uuid) $$, 'the starter beats their run');
select is((select heartbeat_at from public.runs where id = current_setting('t.run')::uuid), now(), 'the heartbeat uses the server clock');
select is((select status from public.runs where id = current_setting('t.run')::uuid), 'running', 'a queued run becomes running');

reset role;
insert into public.team_members (team_id, user_id) values (current_setting('t.team')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
set local role authenticated;
set local request.jwt.claims to '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}';
select throws_ok($$ select public.beat_run(current_setting('t.run')::uuid) $$, 'P0002', 'run not found', 'a teammate cannot beat someone else''s run');

select * from finish();
rollback;
