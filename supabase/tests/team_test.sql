begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

insert into auth.users (id, email, email_confirmed_at) values
  ('66666666-6666-4666-8666-666666666666', 'owner@example.com', now()),
  ('77777777-7777-4777-8777-777777777777', 'Mem@Example.com', now()),
  ('88888888-8888-4888-8888-888888888888', 'out@example.com', now());
-- Signed up with the invited address but never confirmed it.
insert into auth.users (id, email) values ('99999999-9999-4999-8999-999999999999', 'mem@example.com');

set local role authenticated;

-- ---------- Owner ----------
set local request.jwt.claims to '{"sub":"66666666-6666-4666-8666-666666666666","role":"authenticated","email":"owner@example.com"}';
select set_config('t.team', public.create_team('Team T')::text, true);

select lives_ok(
  $$ insert into public.team_invites (team_id, email) values (current_setting('t.team')::uuid, 'mem@example.com') $$,
  'owner invites by email');
select lives_ok(
  $$ insert into public.team_invites (team_id, email) values (current_setting('t.team')::uuid, 'nobody@example.com') $$,
  'inviting an email with no account looks the same');
select throws_ok(
  $$ delete from public.team_members where user_id = auth.uid() $$,
  'P0001', 'a team needs at least one owner', 'the last owner cannot leave');
select throws_ok(
  $$ insert into public.team_members (team_id, user_id, role) values (current_setting('t.team')::uuid, '88888888-8888-4888-8888-888888888888', 'owner') $$,
  '42501', null, 'an owner cannot add another user without an invite');

-- ---------- Unconfirmed address ----------
set local request.jwt.claims to '{"sub":"99999999-9999-4999-8999-999999999999","role":"authenticated","email":"mem@example.com"}';
select is_empty($$ select * from public.my_invites() $$, 'an unconfirmed address sees no invites');
select throws_ok(
  $$ select public.accept_invite(current_setting('t.team')::uuid) $$,
  'P0002', 'no invite for this team', 'an unconfirmed address cannot accept');

-- ---------- Outsider ----------
set local request.jwt.claims to '{"sub":"88888888-8888-4888-8888-888888888888","role":"authenticated","email":"out@example.com"}';
select is((select count(*)::int from public.team_invites), 0, 'an outsider sees no invites');
select throws_ok(
  $$ insert into public.team_invites (team_id, email) values (current_setting('t.team')::uuid, 'out@example.com') $$,
  '42501', null, 'an outsider cannot invite');
select throws_ok(
  $$ select public.accept_invite(current_setting('t.team')::uuid) $$,
  'P0002', 'no invite for this team', 'nobody joins without an invite');
select is_empty(
  $$ select * from public.team_roster(current_setting('t.team')::uuid) $$,
  'an outsider gets no roster');

-- ---------- Invitee (the address comes from auth.users; case does not matter) ----------
set local request.jwt.claims to '{"sub":"77777777-7777-4777-8777-777777777777","role":"authenticated","email":"Mem@Example.com"}';
select results_eq(
  $$ select team_name from public.my_invites() $$,
  $$ values ('Team T'::text) $$,
  'the invitee sees the team name');
select lives_ok($$ select public.accept_invite(current_setting('t.team')::uuid) $$, 'the invitee accepts');
select is((select count(*)::int from public.teams), 1, 'the new member sees the team');
select results_eq(
  $$ select email, role from public.team_roster(current_setting('t.team')::uuid) $$,
  $$ values ('Mem@Example.com'::text, 'member'::text), ('owner@example.com'::text, 'owner'::text) $$,
  'members see the roster');
delete from public.team_members where user_id = '66666666-6666-4666-8666-666666666666';
select is((select count(*)::int from public.team_members), 2, 'a member cannot remove others');

-- ---------- Owner again ----------
set local request.jwt.claims to '{"sub":"66666666-6666-4666-8666-666666666666","role":"authenticated","email":"owner@example.com"}';
select lives_ok(
  $$ update public.team_members set role = 'owner' where user_id = '77777777-7777-4777-8777-777777777777' $$,
  'an owner promotes a member');
select lives_ok($$ delete from public.team_members where user_id = auth.uid() $$, 'an owner can leave once another owner exists');

reset role;
select lives_ok(
  $$ delete from public.teams where id = current_setting('t.team')::uuid $$,
  'deleting a team still removes its last owner');

select * from finish();
rollback;
