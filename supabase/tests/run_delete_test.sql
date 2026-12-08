begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

insert into auth.users (id, email) values
  ('66666666-6666-4666-8666-666666666666', 'f@example.com'),
  ('77777777-7777-4777-8777-777777777777', 'g@example.com'),
  ('88888888-8888-4888-8888-888888888888', 'h@example.com');

set local role authenticated;
set local request.jwt.claims to '{"sub":"66666666-6666-4666-8666-666666666666","role":"authenticated"}';
select set_config('t.team', public.create_team('Team F')::text, true);
reset role;
insert into public.team_members (team_id, user_id) values (current_setting('t.team')::uuid, '77777777-7777-4777-8777-777777777777');
set local role authenticated;
with p as (
  insert into public.projects (team_id, name, base_url)
  values (current_setting('t.team')::uuid, 'Web', 'http://localhost:3000/') returning id
) select set_config('t.project', (select id::text from p), true);
with t as (
  insert into public.tests (project_id, title, steps, source)
  values (current_setting('t.project')::uuid, 'Login', '[{"action":"goto","url":"login"}]', 'manual') returning id
) select set_config('t.test', (select id::text from t), true);
with r as (insert into public.runs (test_id, status) values (current_setting('t.test')::uuid, 'passed') returning id)
  select set_config('t.done', (select id::text from r), true);
with r as (insert into public.runs (test_id, status) values (current_setting('t.test')::uuid, 'running') returning id)
  select set_config('t.live', (select id::text from r), true);
insert into public.run_steps (run_id, index, status) values (current_setting('t.done')::uuid, 0, 'passed');

-- H is not in the team: deletes nothing.
set local request.jwt.claims to '{"sub":"88888888-8888-4888-8888-888888888888","role":"authenticated"}';
delete from public.runs where id = current_setting('t.done')::uuid;
reset role;
select ok(exists (select 1 from public.runs where id = current_setting('t.done')::uuid), 'a non-member cannot delete a run');

-- G, a teammate who did not start it, can delete the finished run; its steps go too.
set local role authenticated;
set local request.jwt.claims to '{"sub":"77777777-7777-4777-8777-777777777777","role":"authenticated"}';
delete from public.runs where id = current_setting('t.done')::uuid;
delete from public.runs where id = current_setting('t.live')::uuid;
reset role;
select ok(not exists (select 1 from public.runs where id = current_setting('t.done')::uuid), 'a teammate can delete a finished run');
select ok(not exists (select 1 from public.run_steps where run_id = current_setting('t.done')::uuid), 'its steps are deleted with it');
select ok(exists (select 1 from public.runs where id = current_setting('t.live')::uuid), 'a running run cannot be deleted');
select ok(exists (select 1 from public.tests where id = current_setting('t.test')::uuid), 'the test stays');

select * from finish();
rollback;
