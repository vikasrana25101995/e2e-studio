begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

insert into auth.users (id, email, email_confirmed_at) values
  ('a1111111-1111-4111-8111-111111111111', 'keyowner@example.com', now()),
  ('a2222222-2222-4222-8222-222222222222', 'keymember@example.com', now()),
  ('a3333333-3333-4333-8333-333333333333', 'keyout@example.com', now());

set local role authenticated;
set local request.jwt.claims to '{"sub":"a1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select set_config('t.team', public.create_team('Key team')::text, true);
reset role;
insert into public.team_members (team_id, user_id, role)
values (current_setting('t.team')::uuid, 'a2222222-2222-4222-8222-222222222222', 'member');

-- ---------- Owner ----------
set local role authenticated;
set local request.jwt.claims to '{"sub":"a1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.team_ai_key_set(current_setting('t.team')::uuid), false, 'a new team has no key');
select throws_ok(
  $$ select public.set_team_ai(current_setting('t.team')::uuid, null, 5000) $$,
  '22023', 'save an API key before setting a limit', 'no limit without the team''s own key');
select throws_ok(
  $$ select public.set_team_ai(current_setting('t.team')::uuid, 'sk ant', 5000) $$,
  '22023', 'that does not look like an API key', 'a key with spaces is refused');
select lives_ok(
  $$ select public.set_team_ai(current_setting('t.team')::uuid, 'sk-ant-test-one', 5000) $$,
  'owner saves a key and a limit');
select is(public.team_ai_key_set(current_setting('t.team')::uuid), true, 'the team now has a key');
select is((select monthly_limit from public.ai_budget(current_setting('t.team')::uuid)), 5000::bigint, 'the limit is set');
select throws_ok(
  $$ select * from public.team_ai_keys $$,
  '42501', null, 'clients cannot read the key table');
select throws_ok(
  $$ select public.team_ai_key(current_setting('t.team')::uuid) $$,
  '42501', null, 'clients cannot read the key');

-- ---------- Member ----------
set local request.jwt.claims to '{"sub":"a2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is(public.team_ai_key_set(current_setting('t.team')::uuid), true, 'a member sees that a key is set');
select throws_ok(
  $$ select public.set_team_ai(current_setting('t.team')::uuid, 'sk-ant-member', 99999999) $$,
  '42501', 'only team owners can change AI settings', 'a member cannot change AI settings');

-- ---------- Outsider ----------
set local request.jwt.claims to '{"sub":"a3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok(
  $$ select public.team_ai_key_set(current_setting('t.team')::uuid) $$,
  '42501', 'not a member of this team', 'an outsider learns nothing');

-- ---------- Service role ----------
reset role;
set local role service_role;
select is(public.team_ai_key(current_setting('t.team')::uuid), 'sk-ant-test-one', 'the function reads the saved key');

-- ---------- Owner removes the key ----------
set local role authenticated;
set local request.jwt.claims to '{"sub":"a1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.set_team_ai(current_setting('t.team')::uuid, '', 0);
select is((select monthly_limit from public.ai_budget(current_setting('t.team')::uuid)), 0::bigint, 'removing the key turns AI off');
reset role;
select is((select count(*)::int from vault.secrets where name = 'team_ai_key_' || current_setting('t.team')), 0, 'the encrypted key is deleted');

select * from finish();
rollback;
