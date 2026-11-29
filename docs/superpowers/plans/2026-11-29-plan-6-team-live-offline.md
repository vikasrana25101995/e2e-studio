# Plan 6: Team Management, Live Runs, Server Heartbeat and Offline Mode, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the "team + live + offline" follow-ups from Plans 2–5.
- **Team management:** owners invite by email, the invitee accepts or declines, owners promote and remove members, anyone can leave, and a team always keeps an owner.
- **Live runs:** a teammate's Runs panel updates live through Supabase Realtime.
- **Server heartbeat:** run heartbeats use the server clock, and the window is never background-throttled.
- **Offline:** a banner shows, editing is disabled, and run results that fail to save for a network reason are queued and sent when back online.

**Architecture:**
- **Invites:** a new `team_invites` table replaces the `add_team_member` rpc. That rpc revealed whether an email had an account and added people without their consent (Plan 2 follow-up).
  - Owners insert invite rows under RLS. The invitee finds them through the `my_invites` rpc, which matches the email in their JWT, and joins with `accept_invite`.
  - Emails of teammates come from the `team_roster` rpc, because clients cannot read `auth.users`.
  - A trigger on `team_members` refuses to remove or demote a team's last owner.
- **Live runs:** `RunsPanel` subscribes to `postgres_changes` on `runs` (filtered by test) and on `run_steps` (filtered by the open run). Both tables are already in the `supabase_realtime` publication. On each event it re-fetches with the existing list calls. It also re-fetches once the channel is `SUBSCRIBED`, so an event that came before the subscription is not missed.
- **Heartbeat:** a `beat_run(run)` rpc sets `heartbeat_at = now()` on the server, and turns a `queued` run into `running`. The renderer calls it instead of sending its own clock. Main sets `backgroundThrottling: false`.
- **Offline:**
  - A `useOnline()` hook drives a banner and a `<fieldset disabled>` around the workspace.
  - `runInApp` saves step rows and the final run status through a small outbox (`outbox.ts`, `localStorage`). A write that fails with a network error is queued, and any other error is reported as before.
  - The workspace flushes the outbox on mount and whenever the app comes back online.

**Tech Stack:** Postgres/pgTAP, supabase-js 2 (Realtime `postgres_changes`), React 19, Electron 45, Vitest 5, Playwright `_electron`.

**Spec:** `docs/superpowers/specs/2026-11-27-e2e-studio-design.md` §4, §6.1, §6.5 and §7. Also read:
- `docs/superpowers/plans/2026-11-27-plan-2-followups.md`: last-owner guard, leave team, uniform `add_team_member` response;
- `docs/superpowers/plans/2026-11-28-plan-3b-followups.md`: Realtime, offline queue, heartbeat throttling and clock skew;
- `docs/superpowers/plans/2026-11-28-plan-5-followups.md`.

## Global Constraints

- TypeScript strict and ESM everywhere. Workspace imports use explicit `.ts` specifiers.
- No new third-party dependencies.
- The renderer stays `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. No new IPC channel.
- RLS on every table. Every new function is `set search_path = ''`, has `execute` revoked from `public, anon`, and is granted to `authenticated`.
- Secret values never reach the renderer, Supabase or runner events.
- Runs and run steps stay writable only by the user who started them; teammates read them.
- No test calls Claude.
- Every task ends with these passing:
  - `npm test` and `npm run typecheck`;
  - `supabase test db` for Tasks 1 and 3;
  - `npm run test:app` for Tasks 2–5.
- `npm run test:app` must pass twice in a row before the plan is called done (Plan 5 saw flakiness).
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Deliberately out of scope** (record in `docs/superpowers/plans/2026-11-29-plan-6-followups.md`, Task 6):
- the "Download browser" action;
- packaging and Electron hardening;
- `{{secret}}` confinement;
- retrying "upload pending" screenshots;
- demoting an owner;
- invite emails (the invitee sees the invite in the app on next sign-in).

---

## File map

| File | Responsibility |
|---|---|
| `supabase/migrations/20261130000000_team_management.sql`, `supabase/tests/team_test.sql` | `team_invites`, `my_email`, `my_invites`, `accept_invite`, `team_roster`, role update and self-leave policies, last-owner trigger; drop `add_team_member` |
| `supabase/tests/rls_test.sql`, `supabase/tests/runs_test.sql` | Stop using `add_team_member` |
| `apps/desktop/src/renderer/data.ts` (+ `data.int.test.ts`) | Team functions; `beatRun`; `watchRuns`, `watchRunSteps` |
| `apps/desktop/src/renderer/TeamPanel.tsx` | Members, invite, revoke, promote, remove, leave |
| `apps/desktop/src/renderer/Workspace.tsx`, `App.tsx` | Invites banner, Team settings toggle, offline banner and fieldset, outbox flush |
| `supabase/migrations/20261130000100_server_heartbeat.sql`, `supabase/tests/heartbeat_test.sql` | `beat_run` |
| `apps/desktop/src/main/main.ts` | `backgroundThrottling: false` |
| `apps/desktop/src/renderer/RunsPanel.tsx` | Realtime refresh |
| `apps/desktop/src/renderer/outbox.ts` (+ `outbox.test.ts`) | Queued result writes |
| `apps/desktop/src/renderer/runFlow.ts` (+ `runFlow.int.test.ts`) | `beatRun`; writes through the outbox |
| `apps/desktop/test/app.e2e.test.ts` | Throttling, invites/leave, live run, offline banner |
| spec, `2026-11-29-plan-6-followups.md` | Docs |

---

### Task 1: Team management in the database

**Files:**
- Create: `supabase/migrations/20261130000000_team_management.sql`
- Create: `supabase/tests/team_test.sql`
- Modify: `supabase/tests/rls_test.sql` (drop the `add_team_member` section, `plan(32)` → `plan(28)`)
- Modify: `supabase/tests/runs_test.sql:13`

**Interfaces:**
- Produces (SQL, used by Task 2):
  - table `public.team_invites (team_id uuid, email text lower-case, invited_by uuid default auth.uid(), created_at timestamptz)`, PK `(team_id, email)`.
    - Owners may insert (with `invited_by = auth.uid()`), select and delete it.
    - The invitee may select and delete their own rows (matching `my_email()`).
  - `public.my_invites() returns table (team_id uuid, team_name text, email text, created_at timestamptz)`
  - `public.accept_invite(p_team uuid) returns void`. It raises `P0002` with `no invite for this team` when there is no invite.
  - `public.team_roster(p_team uuid) returns table (user_id uuid, email text, role text)`, ordered by email. Non-members get no rows.
  - Owners may `update (role)` on `team_members`. Anyone may delete their own `team_members` row; owners may delete any row of their team.
  - Removing or demoting a team's last owner raises `P0001` with `a team needs at least one owner`, except inside a cascade (team or user deleted).
  - `public.add_team_member` is dropped.

- [ ] **Step 1: Write the failing pgTAP test**

`supabase/tests/team_test.sql`:

```sql
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

insert into auth.users (id, email) values
  ('66666666-6666-4666-8666-666666666666', 'owner@example.com'),
  ('77777777-7777-4777-8777-777777777777', 'Mem@Example.com'),
  ('88888888-8888-4888-8888-888888888888', 'out@example.com');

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

-- ---------- Invitee (JWT email case does not matter) ----------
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `supabase test db`
Expected: `team_test.sql` FAIL (relation `public.team_invites` does not exist).

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261130000000_team_management.sql`:

```sql
-- Spec §6.1: owners invite by email and the invitee accepts. Replaces add_team_member,
-- which revealed whether an email had an account and added people without consent (Plan 2 follow-up).
drop function public.add_team_member(uuid, text);

create table public.team_invites (
  team_id uuid not null references public.teams(id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  invited_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (team_id, email)
);
alter table public.team_invites enable row level security;

create function public.my_email() returns text
language sql stable set search_path = '' as $$
  select lower(auth.jwt() ->> 'email')
$$;

create policy invites_select on public.team_invites for select to authenticated
  using (public.is_team_owner(team_id) or email = public.my_email());
create policy invites_insert on public.team_invites for insert to authenticated
  with check (public.is_team_owner(team_id) and invited_by = (select auth.uid()));
create policy invites_delete on public.team_invites for delete to authenticated
  using (public.is_team_owner(team_id) or email = public.my_email());

-- The invitee cannot read teams yet, so the team name comes through here.
create function public.my_invites() returns table (team_id uuid, team_name text, email text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.team_id, t.name, i.email, i.created_at
  from public.team_invites i join public.teams t on t.id = i.team_id
  where i.email = public.my_email()
  order by i.created_at
$$;

create function public.accept_invite(p_team uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.team_invites where team_id = p_team and email = public.my_email();
  if not found then
    raise exception 'no invite for this team' using errcode = 'P0002';
  end if;
  insert into public.team_members (team_id, user_id, role) values (p_team, auth.uid(), 'member')
  on conflict do nothing;
end $$;

-- Clients cannot read auth.users; members see each other's emails here.
create function public.team_roster(p_team uuid) returns table (user_id uuid, email text, role text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email::text, m.role
  from public.team_members m join auth.users u on u.id = m.user_id
  where m.team_id = p_team and public.is_team_member(p_team)
  order by u.email
$$;

revoke execute on function public.my_email(), public.my_invites(), public.accept_invite(uuid), public.team_roster(uuid)
  from public, anon;
grant execute on function public.my_email(), public.my_invites(), public.accept_invite(uuid), public.team_roster(uuid)
  to authenticated;

-- Owners promote members; anyone may leave; owners remove members.
create policy members_update on public.team_members for update to authenticated
  using (public.is_team_owner(team_id)) with check (public.is_team_owner(team_id));
revoke update on public.team_members from authenticated;
grant update (role) on public.team_members to authenticated;

drop policy members_delete on public.team_members;
create policy members_delete on public.team_members for delete to authenticated
  using (public.is_team_owner(team_id) or user_id = (select auth.uid()));

-- A team always keeps an owner. Cascades (team or user deleted) run at trigger depth > 1 and are let through.
-- ponytail: two owners leaving at the same moment can both pass; add a team row lock if that ever matters.
create function public.keep_an_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() = 1
     and old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and not exists (select 1 from public.team_members m
                     where m.team_id = old.team_id and m.role = 'owner' and m.user_id <> old.user_id) then
    raise exception 'a team needs at least one owner' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;
revoke execute on function public.keep_an_owner() from public, anon, authenticated;
create trigger team_members_keep_owner before update or delete on public.team_members
  for each row execute function public.keep_an_owner();
```

- [ ] **Step 4: Stop the old tests using `add_team_member`**

In `supabase/tests/runs_test.sql`, replace line 13:

```sql
select public.add_team_member(current_setting('t.team')::uuid, 'e@example.com');
```

with:

```sql
reset role;
insert into public.team_members (team_id, user_id) values (current_setting('t.team')::uuid, '55555555-5555-4555-8555-555555555555');
set local role authenticated;
```

In `supabase/tests/rls_test.sql`:
- delete the whole `-- ---------- add_team_member ----------` section, from that comment line through `select is((select count(*)::int from public.teams), 1, 'the added member sees the team');`;
- change `select plan(32);` to `select plan(28);`.

`team_test.sql` now covers inviting.

- [ ] **Step 5: Run the DB tests**

Run: `supabase db reset && supabase test db`
Expected: PASS, all files (rls 28, runs 9, timeout 3, team 15).

If "deleting a team still removes its last owner" fails, the cascade is not running at depth > 1 on this Postgres. Fix it by also letting the delete through when `not exists (select 1 from public.teams t where t.id = old.team_id)`. Do not drop the test.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261130000000_team_management.sql supabase/tests/team_test.sql supabase/tests/rls_test.sql supabase/tests/runs_test.sql
git commit -m "feat(db): team invites, roster, leave and last-owner guard

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Team data functions and the Team settings UI

**Files:**
- Modify: `apps/desktop/src/renderer/data.ts` (replace `addTeamMember`)
- Modify: `apps/desktop/src/renderer/data.int.test.ts`
- Create: `apps/desktop/src/renderer/TeamPanel.tsx`
- Modify: `apps/desktop/src/renderer/Workspace.tsx`, `apps/desktop/src/renderer/App.tsx`
- Modify: `apps/desktop/test/app.e2e.test.ts` (append two tests at the end of the `describe`)

**Interfaces:**
- Consumes: Task 1 SQL.
- Produces (in `data.ts`, also used by the e2e test in Task 4):
  ```ts
  export interface Member { user_id: string; email: string; role: 'owner' | 'member' }
  export interface Invite { team_id: string; team_name: string; email: string; created_at: string }
  export function inviteMember(db: SupabaseClient, teamId: string, email: string): Promise<void>
  export function listTeamInvites(db: SupabaseClient, teamId: string): Promise<string[]>
  export function revokeInvite(db: SupabaseClient, teamId: string, email: string): Promise<void>
  export function myInvites(db: SupabaseClient): Promise<Invite[]>
  export function acceptInvite(db: SupabaseClient, teamId: string): Promise<void>
  export function declineInvite(db: SupabaseClient, teamId: string, email: string): Promise<void>
  export function listMembers(db: SupabaseClient, teamId: string): Promise<Member[]>
  export function setMemberRole(db: SupabaseClient, teamId: string, userId: string, role: 'owner' | 'member'): Promise<void>
  export function removeMember(db: SupabaseClient, teamId: string, userId: string): Promise<void>
  ```
- `Workspace` gains a `userId: string` prop.

- [ ] **Step 1: Write the failing integration tests**

In `data.int.test.ts`:
- in the import list, replace `addTeamMember,` with `acceptInvite, declineInvite, inviteMember, listMembers, listTeamInvites, myInvites, removeMember, revokeInvite, setMemberRole,` (keep the list alphabetical);
- change `newUser()` to also return the user id: `return { db, email, id: data.user!.id };`. Destructure `data` from the `signUp` result: `const { data, error } = await db.auth.signUp(...)`.

Replace the line `await addTeamMember(a.db, teamId, b.email);` in "keeps teams apart until a member is added" with:

```ts
    await inviteMember(a.db, teamId, b.email);
    await acceptInvite(b.db, teamId);
```

Append:

```ts
describe('team management', () => {
  async function teamWithMember() {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Crew');
    await inviteMember(a.db, teamId, b.email.toUpperCase());
    await acceptInvite(b.db, teamId);
    return { a, b, teamId };
  }

  it('invites without revealing accounts and adds nobody until they accept', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Crew');
    await inviteMember(a.db, teamId, 'nobody-' + crypto.randomUUID() + '@example.com');
    await inviteMember(a.db, teamId, b.email);
    await inviteMember(a.db, teamId, b.email); // repeat is a no-op
    expect(await listTeamInvites(a.db, teamId)).toHaveLength(2);
    expect(await listTeams(b.db)).toEqual([]);
    expect(await myInvites(b.db)).toEqual([expect.objectContaining({ team_id: teamId, team_name: 'Crew', email: b.email })]);
  });

  it('joins on accept and removes the invite', async () => {
    const { b, teamId } = await teamWithMember();
    expect((await listTeams(b.db)).map((t) => t.id)).toEqual([teamId]);
    expect(await myInvites(b.db)).toEqual([]);
  });

  it('declines an invite, after which it cannot be accepted', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Crew');
    await inviteMember(a.db, teamId, b.email);
    await declineInvite(b.db, teamId, b.email);
    expect(await myInvites(b.db)).toEqual([]);
    await expect(acceptInvite(b.db, teamId)).rejects.toThrow('no invite for this team');
  });

  it('lets only owners invite, and owners revoke', async () => {
    const { a, b, teamId } = await teamWithMember();
    await expect(inviteMember(b.db, teamId, 'x@example.com')).rejects.toThrow();
    await inviteMember(a.db, teamId, 'x@example.com');
    await revokeInvite(a.db, teamId, 'x@example.com');
    expect(await listTeamInvites(a.db, teamId)).toEqual([]);
  });

  it('lists the roster for members only', async () => {
    const { a, b, teamId } = await teamWithMember();
    const roster = await listMembers(b.db, teamId);
    expect(roster.map((m) => [m.user_id, m.role]).sort()).toEqual([[a.id, 'owner'], [b.id, 'member']].sort());
    expect(await listMembers((await newUser()).db, teamId)).toEqual([]);
  });

  it('keeps an owner: the last owner cannot leave until another is promoted', async () => {
    const { a, b, teamId } = await teamWithMember();
    await expect(removeMember(a.db, teamId, a.id)).rejects.toThrow('a team needs at least one owner');
    await setMemberRole(a.db, teamId, b.id, 'owner');
    await removeMember(a.db, teamId, a.id);
    expect(await listTeams(a.db)).toEqual([]);
  });

  it('lets a member leave and an owner remove a member', async () => {
    const one = await teamWithMember();
    await removeMember(one.b.db, one.teamId, one.b.id);
    expect(await listTeams(one.b.db)).toEqual([]);
    const two = await teamWithMember();
    await removeMember(two.a.db, two.teamId, two.b.id);
    expect((await listMembers(two.a.db, two.teamId)).map((m) => m.user_id)).toEqual([two.a.id]);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/data.int.test.ts`
Expected: FAIL (`inviteMember` is not exported).

- [ ] **Step 3: Implement the data functions**

In `data.ts`, replace `addTeamMember` with:

```ts
export interface Member { user_id: string; email: string; role: 'owner' | 'member' }
export interface Invite { team_id: string; team_name: string; email: string; created_at: string }

/** Same result whether or not the email has an account (spec §6.1); a repeat invite is a no-op. */
export async function inviteMember(db: SupabaseClient, teamId: string, email: string): Promise<void> {
  await q(
    db.from('team_invites').upsert({ team_id: teamId, email: email.trim().toLowerCase() }, { onConflict: 'team_id,email', ignoreDuplicates: true }),
  );
}

export const listTeamInvites = async (db: SupabaseClient, teamId: string) =>
  (await q<{ email: string }[]>(db.from('team_invites').select('email').eq('team_id', teamId).order('created_at'))).map((i) => i.email);

export async function revokeInvite(db: SupabaseClient, teamId: string, email: string): Promise<void> {
  await q(db.from('team_invites').delete().eq('team_id', teamId).eq('email', email));
}

export const myInvites = (db: SupabaseClient) => q<Invite[]>(db.rpc('my_invites'));

export async function acceptInvite(db: SupabaseClient, teamId: string): Promise<void> {
  await q(db.rpc('accept_invite', { p_team: teamId }));
}

export const declineInvite = revokeInvite;

export const listMembers = (db: SupabaseClient, teamId: string) => q<Member[]>(db.rpc('team_roster', { p_team: teamId }));

export async function setMemberRole(db: SupabaseClient, teamId: string, userId: string, role: Member['role']): Promise<void> {
  // .single() turns an RLS no-op (0 rows) into an error.
  await q(db.from('team_members').update({ role }).eq('team_id', teamId).eq('user_id', userId).select('user_id').single());
}

/** Also how a user leaves: pass their own id. */
export async function removeMember(db: SupabaseClient, teamId: string, userId: string): Promise<void> {
  await q(db.from('team_members').delete().eq('team_id', teamId).eq('user_id', userId).select('user_id').single());
}
```

If `delete … .select().single()` reports 0 rows for a user removing themselves, RLS is hiding the returned row. Drop `.select('user_id').single()` from `removeMember`. The trigger error still surfaces. In that case, assert the removal in the tests by listing.

- [ ] **Step 4: Run the integration tests**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/data.int.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing e2e tests**

The team selector is found with `getByLabel('Team', { exact: true })`: without `exact`, it also matches the "Team settings" and "Team invites" labels.

In `apps/desktop/test/app.e2e.test.ts`:
- add the import `import { createTeam, inviteMember } from '../src/renderer/data.ts';`;
- add this helper below `fixtures`:

```ts
/** A second user driven from the test, outside the app. */
async function peerUser() {
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const peerEmail = `peer-${crypto.randomUUID()}@example.com`;
  const { error } = await db.auth.signUp({ email: peerEmail, password: crypto.randomUUID() });
  if (error) throw error;
  return { db, email: peerEmail };
}
```

Append at the end of the `describe('desktop app', …)` block:

```ts
  it('joins a team by invite, sees the roster, and leaves', async () => {
    const peer = await peerUser();
    const teamId = await createTeam(peer.db, 'Partner QA');
    await inviteMember(peer.db, teamId, email);
    await page.reload();
    await page.getByRole('button', { name: 'Join Partner QA' }).click();
    await page.getByLabel('Team', { exact: true }).selectOption({ label: 'Partner QA' });
    await page.getByRole('button', { name: 'Team settings' }).click();
    await page.getByRole('cell', { name: peer.email }).waitFor();
    expect(await page.getByLabel('Invite by email').count()).toBe(0); // members cannot invite
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Leave team' }).click();
    await expect.poll(() => page.getByLabel('Team', { exact: true }).count()).toBe(0); // one team left, so no selector
  });

  it('lets an owner invite and revoke, and refuses to let the last owner leave', async () => {
    await page.getByRole('button', { name: 'Team settings' }).click();
    await page.getByLabel('Invite by email').fill('Someone-New@example.com');
    await page.getByRole('button', { name: 'Invite', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Invite sent to someone-new@example.com' }).waitFor();
    await page.getByRole('button', { name: 'Revoke invite someone-new@example.com' }).click();
    await expect.poll(() => page.getByRole('button', { name: 'Revoke invite someone-new@example.com' }).count()).toBe(0);
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Leave team' }).click();
    await page.getByRole('alert').filter({ hasText: 'a team needs at least one owner' }).waitFor();
    await page.getByRole('button', { name: 'Close team settings' }).click();
  });
```

- [ ] **Step 6: Build `TeamPanel.tsx`**

```tsx
import { useEffect, useState, type FormEvent } from 'react';
import { inviteMember, listMembers, listTeamInvites, removeMember, revokeInvite, setMemberRole, type Member, type Team } from './data.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TeamPanel({ team, userId, onLeft, onClose }: { team: Team; userId: string; onLeft: () => void; onClose: () => void }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const owner = members.some((m) => m.user_id === userId && m.role === 'owner');

  const load = () =>
    Promise.all([listMembers(db, team.id), listTeamInvites(db, team.id)])
      .then(([m, i]) => {
        setMembers(m);
        setInvites(i);
      })
      .catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void load();
  }, [team.id]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(messageOf(e));
      return false;
    }
  };

  async function invite(e: FormEvent) {
    e.preventDefault();
    const to = email.trim().toLowerCase();
    if (await act(() => inviteMember(db, team.id, to))) {
      setEmail('');
      setNotice(`Invite sent to ${to}`);
    }
  }

  async function leave() {
    if (!window.confirm(`Leave ${team.name}?`)) return;
    setError(null);
    try {
      await removeMember(db, team.id, userId);
      onLeft();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  return (
    <section aria-label="Team settings" className="stack">
      <div className="row">
        <h1>{team.name}</h1>
        <span className="spacer" />
        <button aria-label="Close team settings" onClick={onClose}>Close</button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <h2>Members</h2>
      <table>
        <thead>
          <tr><th>Email</th><th>Role</th><th /></tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.user_id}>
              <td>{m.email}</td>
              <td>{m.role}</td>
              <td className="row">
                {owner && m.role === 'member' && (
                  <button aria-label={`Make ${m.email} an owner`} onClick={() => void act(() => setMemberRole(db, team.id, m.user_id, 'owner'))}>
                    Make owner
                  </button>
                )}
                {owner && m.user_id !== userId && (
                  <button
                    className="danger"
                    aria-label={`Remove ${m.email}`}
                    onClick={() => window.confirm(`Remove ${m.email} from ${team.name}?`) && void act(() => removeMember(db, team.id, m.user_id))}
                  >
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {owner && (
        <>
          <form className="row" onSubmit={invite}>
            <label>
              Invite by email
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <button type="submit">Invite</button>
          </form>
          {invites.length > 0 && (
            <>
              <h2>Pending invites</h2>
              <ul>
                {invites.map((i) => (
                  <li key={i} className="row">
                    {i}
                    <button aria-label={`Revoke invite ${i}`} onClick={() => void act(() => revokeInvite(db, team.id, i))}>Revoke</button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      <div>
        <button className="danger" onClick={() => void leave()}>Leave team</button>
      </div>
    </section>
  );
}
```

- [ ] **Step 7: Wire it into `Workspace.tsx` and `App.tsx`**

In `App.tsx`: `<Workspace email={session.user.email ?? ''} userId={session.user.id} />`.

In `Workspace.tsx`:
- signature: `export function Workspace({ email, userId }: { email: string; userId: string })`;
- imports: add `acceptInvite, declineInvite, myInvites, type Invite` from `./data.ts`, and `import { TeamPanel } from './TeamPanel.tsx';`;
- state: `const [showTeam, setShowTeam] = useState(false);` and `const team = teams?.find((t) => t.id === teamId) ?? null;`;
- header, before the spacer: `{team && <button onClick={() => setShowTeam((s) => !s)}>Team settings</button>}`;
- directly after `{error && …}`: `<Invites onJoined={(id) => { setTeamId(id); void loadTeams(); }} />`;
- replace the `<main>…</main>` inside `.columns` with the version below. It keeps `ProjectView` mounted under the team panel, so a run survives opening Team settings:

```tsx
          <main>
            {showTeam && team && (
              <TeamPanel
                key={team.id}
                team={team}
                userId={userId}
                onClose={() => setShowTeam(false)}
                onLeft={() => {
                  setShowTeam(false);
                  setTeamId(null);
                  void loadTeams();
                }}
              />
            )}
            <div hidden={showTeam && !!team}>
              {project ? <ProjectView key={project.id} project={project} /> : <p className="muted">Select or create a project.</p>}
            </div>
          </main>
```

Add this component at the bottom of `Workspace.tsx`:

```tsx
function Invites({ onJoined }: { onJoined: (teamId: string) => void }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () => myInvites(db).then(setInvites).catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void load();
  }, []);

  async function answer(i: Invite, join: boolean) {
    setError(null);
    try {
      if (join) await acceptInvite(db, i.team_id);
      else await declineInvite(db, i.team_id, i.email);
      if (join) onJoined(i.team_id);
    } catch (e) {
      setError(messageOf(e));
    }
    await load();
  }

  if (invites.length === 0 && !error) return null;
  return (
    <section aria-label="Team invites" className="stack">
      {error && <p role="alert" className="error">{error}</p>}
      {invites.map((i) => (
        <div key={i.team_id} className="banner">
          You are invited to join {i.team_name}.
          <button className="primary" aria-label={`Join ${i.team_name}`} onClick={() => void answer(i, true)}>Join</button>
          <button aria-label={`Decline ${i.team_name}`} onClick={() => void answer(i, false)}>Decline</button>
        </div>
      ))}
    </section>
  );
}
```

`<Invites>` renders before the `teams.length === 0` branch, so a brand-new user with an invite can join instead of creating a team.

- [ ] **Step 8: Run everything**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS, including the two new e2e tests.

- [ ] **Step 9: Commit**

```bash
git add apps/desktop/src/renderer/data.ts apps/desktop/src/renderer/data.int.test.ts apps/desktop/src/renderer/TeamPanel.tsx apps/desktop/src/renderer/Workspace.tsx apps/desktop/src/renderer/App.tsx apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): team settings with invites, roster, promote, remove and leave

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Server-clock heartbeat and no background throttling

**Files:**
- Create: `supabase/migrations/20261130000100_server_heartbeat.sql`
- Create: `supabase/tests/heartbeat_test.sql`
- Modify: `apps/desktop/src/renderer/data.ts` (`beatRun`; drop `heartbeat_at` from the `updateRun` patch type)
- Modify: `apps/desktop/src/renderer/runFlow.ts:47-51`
- Modify: `apps/desktop/src/renderer/runFlow.int.test.ts`
- Modify: `apps/desktop/src/main/main.ts` (`webPreferences`)
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Produces:
  - `public.beat_run(p_run uuid) returns void`. It sets `heartbeat_at = now()` and turns `queued` into `running`. It applies only to the caller's own run, and raises `P0002` with `run not found` otherwise.
  - `export async function beatRun(db: SupabaseClient, runId: string): Promise<void>` in `data.ts`.

- [ ] **Step 1: Write the failing pgTAP test**

`supabase/tests/heartbeat_test.sql`:

```sql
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `supabase test db`
Expected: `heartbeat_test.sql` FAIL (function `public.beat_run` does not exist).

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261130000100_server_heartbeat.sql`:

```sql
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
```

- [ ] **Step 4: Run the DB tests**

Run: `supabase db reset && supabase test db`
Expected: PASS.

- [ ] **Step 5: Use it from the renderer**

In `data.ts`:
- add:
  ```ts
  /** Marks the run running and stamps heartbeat_at with the server clock (spec §7). */
  export async function beatRun(db: SupabaseClient, runId: string): Promise<void> {
    await q(db.rpc('beat_run', { p_run: runId }));
  }
  ```
- change the `updateRun` patch type to `Partial<{ status: RunStatus; error: string | null; duration_ms: number }>`.

In `runFlow.ts` `runInApp`:
- import `beatRun`;
- delete `const now = …`;
- replace the two heartbeat lines with:

```ts
  await beatRun(db, runId);
  emit();
  const beat = setInterval(() => void beatRun(db, runId).catch(() => {}), p.heartbeatMs ?? 15_000);
```

In `runFlow.int.test.ts`, append inside `describe('runInApp', …)`:

```ts
  it('keeps the run alive with server-clock heartbeats', async () => {
    const { db, project, test } = await setup();
    let cb: ((e: RunEvent) => void) | undefined;
    const ipc: RunnerIpc = {
      onEvent: (_id, c) => ((cb = c), () => (cb = undefined)),
      start: async () => void setTimeout(() => cb?.({ type: 'done', status: 'passed', durationMs: 1 }), 300),
    };
    const live = await runInApp(db, ipc, { project, test, vars: {}, headed: false, heartbeatMs: 50 });
    const { data } = await db.from('runs').select('heartbeat_at, started_at').eq('id', live.runId).single();
    expect(new Date(data!.heartbeat_at).getTime()).toBeGreaterThan(new Date(data!.started_at).getTime());
  });
```

- [ ] **Step 6: Turn off background throttling**

In `main.ts` `createWindow`, add `backgroundThrottling: false,` to `webPreferences`, with this comment above it: `// The renderer's run heartbeat must keep its 15s pace while the window is minimised (Plan 3b follow-up).`

In `app.e2e.test.ts`, add this test right after "opens the main window with a locked-down renderer":

```ts
  it('keeps run heartbeats on pace in a background window', async () => {
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getBackgroundThrottling())).toBe(false);
  });
```

If Electron 45 has no `webContents.getBackgroundThrottling()`, check the docs in `node_modules/electron/electron.d.ts` for the getter that does exist and use it. If there is none, assert `document.visibilityState`-independent timing instead: run `page.evaluate` of a 1s `setInterval` counter while `win.hide()` is called through `app.evaluate`, and expect at least 8 ticks in 10 s.

- [ ] **Step 7: Run everything**

Run: `npm test && npm run typecheck && supabase test db && npm run test:app`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add supabase/migrations/20261130000100_server_heartbeat.sql supabase/tests/heartbeat_test.sql apps/desktop/src/renderer/data.ts apps/desktop/src/renderer/runFlow.ts apps/desktop/src/renderer/runFlow.int.test.ts apps/desktop/src/main/main.ts apps/desktop/test/app.e2e.test.ts
git commit -m "fix: server-clock run heartbeat and no background throttling

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Live runs for teammates

**Files:**
- Modify: `apps/desktop/src/renderer/data.ts`
- Modify: `apps/desktop/src/renderer/data.int.test.ts`
- Modify: `apps/desktop/src/renderer/RunsPanel.tsx`
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes: `inviteMember`, `acceptInvite` (Task 2); `beatRun` (Task 3); existing `createRun`, `recordSteps`, `updateRun`, `saveTest`, `createProject`.
- Produces (in `data.ts`):
  ```ts
  export function watchRuns(db: SupabaseClient, testId: string, onChange: () => void, onReady?: () => void): () => void
  export function watchRunSteps(db: SupabaseClient, runId: string, onChange: () => void, onReady?: () => void): () => void
  ```
  Each returns an unsubscribe function. `onReady` fires once the channel is `SUBSCRIBED`.

- [ ] **Step 1: Write the failing integration test**

Append to `data.int.test.ts` (add `createRun, recordSteps, watchRuns, watchRunSteps` to the imports):

```ts
describe('realtime', () => {
  it('tells teammates when a run and its steps change, and tells outsiders nothing', async () => {
    const a = await newUser();
    const b = await newUser();
    const c = await newUser();
    const teamId = await createTeam(a.db, 'Live');
    await inviteMember(a.db, teamId, b.email);
    await acceptInvite(b.db, teamId);
    const p = await createProject(a.db, teamId, 'Web', 'http://localhost:3000');
    const testId = await saveTest(a.db, { projectId: p.id, title: 'Live', status: 'saved', steps: [{ action: 'goto', url: 'x' }] });

    let teammate = 0;
    let outsider = 0;
    const offs: (() => void)[] = [];
    await new Promise<void>((ready) => offs.push(watchRuns(b.db, testId, () => teammate++, ready)));
    await new Promise<void>((ready) => offs.push(watchRuns(c.db, testId, () => outsider++, ready)));

    const runId = await createRun(a.db, testId);
    await expect.poll(() => teammate, { timeout: 10_000 }).toBeGreaterThan(0);

    let steps = 0;
    await new Promise<void>((ready) => offs.push(watchRunSteps(b.db, runId, () => steps++, ready)));
    await recordSteps(a.db, runId, [{ index: 0, status: 'passed', error: null, screenshot_path: null }]);
    await expect.poll(() => steps, { timeout: 10_000 }).toBe(1);

    expect(outsider).toBe(0);
    offs.forEach((off) => off());
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/data.int.test.ts -t realtime`
Expected: FAIL (`watchRuns` is not exported).

- [ ] **Step 3: Implement the watchers**

In `data.ts`:

```ts
/** Spec §6.5: teammates see runs change live. RLS still filters what each client receives. */
function watch(db: SupabaseClient, table: 'runs' | 'run_steps', filter: string, onChange: () => void, onReady?: () => void): () => void {
  const channel = db
    .channel(`${table}:${filter}:${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table, filter }, () => onChange())
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') onReady?.();
    });
  return () => void db.removeChannel(channel);
}

export const watchRuns = (db: SupabaseClient, testId: string, onChange: () => void, onReady?: () => void) =>
  watch(db, 'runs', `test_id=eq.${testId}`, onChange, onReady);

export const watchRunSteps = (db: SupabaseClient, runId: string, onChange: () => void, onReady?: () => void) =>
  watch(db, 'run_steps', `run_id=eq.${runId}`, onChange, onReady);
```

- [ ] **Step 4: Run the integration test**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/data.int.test.ts -t realtime`
Expected: PASS.

If the teammate gets no event, Realtime is not authorised. supabase-js sets the realtime token on sign-in. Check that `db.realtime.setAuth()` ran after `signUp` (call `await db.realtime.setAuth()` in `newUser` only if needed, and say why in a comment).

- [ ] **Step 5: Refresh `RunsPanel` from the watchers**

In `RunsPanel.tsx`:
- import `watchRuns, watchRunSteps`;
- add `const [runsTick, setRunsTick] = useState(0);` and `const [stepsTick, setStepsTick] = useState(0);`;
- add these effects. Re-fetching on `SUBSCRIBED` covers any change that happened before the channel was live:

```tsx
  useEffect(() => {
    const bump = () => setRunsTick((t) => t + 1);
    return watchRuns(db, test.id, bump, bump);
  }, [test.id]);

  useEffect(() => {
    if (!openRun) return;
    const bump = () => setStepsTick((t) => t + 1);
    return watchRunSteps(db, openRun, bump, bump);
  }, [openRun]);
```

- add `runsTick` to the `listRuns` effect's dependencies: `[test.id, finishedRun, runsTick]`;
- split the steps effect, so a refresh does not blank the list:

```tsx
  useEffect(() => setOpenSteps([]), [openRun]);

  useEffect(() => {
    if (!openRun) return;
    let cancelled = false;
    listRunSteps(db, openRun)
      .then((s) => !cancelled && setOpenSteps(s))
      .catch((e) => !cancelled && setError(messageOf(e)));
    return () => {
      cancelled = true;
    };
  }, [openRun, stepsTick]);
```

- [ ] **Step 6: Write the e2e test**

In `app.e2e.test.ts`:
- extend the data import to `beatRun, createProject, createRun, createTeam, inviteMember, recordSteps, saveTest, updateRun`;
- append at the end of the `describe`:

```ts
  it('shows a teammate’s run live, without a reload', async () => {
    const peer = await peerUser();
    const teamId = await createTeam(peer.db, 'Live QA');
    const project = await createProject(peer.db, teamId, 'Shared web', 'http://localhost:3000');
    const testId = await saveTest(peer.db, { projectId: project.id, title: 'Shared login', status: 'saved', steps: [{ action: 'goto', url: 'login' }] });
    await inviteMember(peer.db, teamId, email);
    await page.reload();
    await page.getByRole('button', { name: 'Join Live QA' }).click();
    await page.getByLabel('Team', { exact: true }).selectOption({ label: 'Live QA' });
    await page.getByRole('button', { name: 'Shared web' }).click();
    await page.getByRole('button', { name: 'Runs for Shared login' }).click();
    await page.getByText('No runs yet.').waitFor();

    const runId = await createRun(peer.db, testId);
    await beatRun(peer.db, runId);
    await page.getByRole('button', { name: /— running/ }).click();
    await recordSteps(peer.db, runId, [{ index: 0, status: 'passed', error: null, screenshot_path: null }]);
    await updateRun(peer.db, runId, { status: 'passed', error: null, duration_ms: 42 });
    await page.getByRole('button', { name: /\(42 ms\) — passed/ }).waitFor({ timeout: 15_000 });
    await expect.poll(() => page.getByLabel('passed', { exact: true }).count(), { timeout: 15_000 }).toBe(1);
  });
```

- [ ] **Step 7: Run everything**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add apps/desktop/src/renderer/data.ts apps/desktop/src/renderer/data.int.test.ts apps/desktop/src/renderer/RunsPanel.tsx apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): live run history for teammates over Realtime

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Offline banner, editing disabled, queued run results

**Files:**
- Create: `apps/desktop/src/renderer/outbox.ts`
- Create: `apps/desktop/src/renderer/outbox.test.ts`
- Modify: `apps/desktop/src/renderer/runFlow.ts`
- Modify: `apps/desktop/src/renderer/runFlow.int.test.ts`
- Modify: `apps/desktop/src/renderer/Workspace.tsx`
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes: `recordSteps`, `updateRun`, `RunStepRow`, `RunStatus` from `data.ts`.
- Produces:
  ```ts
  // outbox.ts
  export type OutboxEntry =
    | { kind: 'steps'; runId: string; rows: RunStepRow[] }
    | { kind: 'run'; runId: string; patch: { status: RunStatus; error: string | null; duration_ms: number } };
  export interface Store { getItem(key: string): string | null; setItem(key: string, value: string): void }
  export function isNetworkError(e: unknown): boolean
  export function createOutbox(store: Store, key?: string): Outbox
  export type Outbox = { push(e: OutboxEntry): void; size(): number; flush(send: (e: OutboxEntry) => Promise<void>): Promise<{ sent: number; dropped: number }> }
  export function appOutbox(): Outbox            // lazily backed by localStorage
  // runFlow.ts
  export const sendQueued: (db: SupabaseClient) => (e: OutboxEntry) => Promise<void>
  export const QUEUED_NOTE = 'Some results will upload when you are back online';
  // RunParams gains: outbox?: Outbox
  ```

- [ ] **Step 1: Write the failing unit test**

`outbox.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { createOutbox, isNetworkError, type OutboxEntry } from './outbox.ts';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const steps = (runId: string): OutboxEntry => ({ kind: 'steps', runId, rows: [{ index: 0, status: 'passed', error: null, screenshot_path: null }] });

describe('outbox', () => {
  it('keeps entries in the store across instances', () => {
    const store = memory();
    createOutbox(store).push(steps('a'));
    expect(createOutbox(store).size()).toBe(1);
  });

  it('sends in order and empties itself', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    box.push(steps('b'));
    const sent: string[] = [];
    expect(await box.flush(async (e) => void sent.push(e.runId))).toEqual({ sent: 2, dropped: 0 });
    expect(sent).toEqual(['a', 'b']);
    expect(box.size()).toBe(0);
  });

  it('stops at a network error and keeps the rest', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    box.push(steps('b'));
    const result = await box.flush(async (e) => {
      if (e.runId === 'b') throw new TypeError('Failed to fetch');
    });
    expect(result).toEqual({ sent: 1, dropped: 0 });
    expect(box.size()).toBe(1);
  });

  it('drops an entry the server refuses and goes on', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    box.push(steps('b'));
    const result = await box.flush(async (e) => {
      if (e.runId === 'a') throw new Error('duplicate key value violates unique constraint');
    });
    expect(result).toEqual({ sent: 1, dropped: 1 });
    expect(box.size()).toBe(0);
  });

  it('runs one flush at a time', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    let calls = 0;
    const send = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
    };
    await Promise.all([box.flush(send), box.flush(send)]);
    expect(calls).toBe(1);
  });

  it('treats only network failures as network errors', () => {
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new Error('fetch failed'))).toBe(true);
    expect(isNetworkError(new Error('new row violates row-level security policy'))).toBe(false);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run apps/desktop/src/renderer/outbox.test.ts`
Expected: FAIL (cannot find `./outbox.ts`).

- [ ] **Step 3: Implement `outbox.ts`**

```ts
import type { RunStatus, RunStepRow } from './data.ts';

/** Spec §7: run results that could not be saved for a network reason, sent when back online. */
export type OutboxEntry =
  | { kind: 'steps'; runId: string; rows: RunStepRow[] }
  | { kind: 'run'; runId: string; patch: { status: RunStatus; error: string | null; duration_ms: number } };

export interface Store { getItem(key: string): string | null; setItem(key: string, value: string): void }

export const isNetworkError = (e: unknown): boolean =>
  (typeof navigator !== 'undefined' && navigator.onLine === false) ||
  /Failed to fetch|NetworkError|fetch failed|Load failed/i.test(e instanceof Error ? e.message : String(e));

export function createOutbox(store: Store, key = 'e2e-outbox') {
  const read = (): OutboxEntry[] => {
    try {
      return JSON.parse(store.getItem(key) ?? '[]') as OutboxEntry[];
    } catch {
      return [];
    }
  };
  const write = (entries: OutboxEntry[]) => store.setItem(key, JSON.stringify(entries));
  let flushing: Promise<{ sent: number; dropped: number }> | null = null;

  return {
    push: (e: OutboxEntry) => write([...read(), e]),
    size: () => read().length,
    /** Sends in order. Stops at a network error; drops an entry the server refuses (e.g. it was saved after all). */
    flush(send: (e: OutboxEntry) => Promise<void>) {
      flushing ??= (async () => {
        let sent = 0;
        let dropped = 0;
        try {
          for (let next = read()[0]; next; next = read()[0]) {
            try {
              await send(next);
              sent++;
            } catch (e) {
              if (isNetworkError(e)) break;
              dropped++;
            }
            write(read().slice(1));
          }
        } finally {
          flushing = null;
        }
        return { sent, dropped };
      })();
      return flushing;
    },
  };
}
export type Outbox = ReturnType<typeof createOutbox>;

let shared: Outbox | undefined;
// ponytail: one outbox per computer, not per user; a different user signing in before it drains gets its entries refused and dropped.
export const appOutbox = (): Outbox => (shared ??= createOutbox(localStorage));
```

- [ ] **Step 4: Run the unit test**

Run: `npx vitest run apps/desktop/src/renderer/outbox.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing integration test**

In `runFlow.int.test.ts`:
- change `setup()` to `setup(fetchImpl?: typeof fetch)` and create the client with `{ auth: { persistSession: false }, ...(fetchImpl && { global: { fetch: fetchImpl } }) }`;
- import `createOutbox` from `./outbox.ts` and `sendQueued, QUEUED_NOTE` from `./runFlow.ts`;
- append inside `describe('runInApp', …)`:

```ts
  it('queues results that fail to save offline and sends them once back online', async () => {
    let offline = false;
    const { db, project, test } = await setup((input, init) => (offline ? Promise.reject(new TypeError('Failed to fetch')) : fetch(input, init)));
    const m = new Map<string, string>();
    const outbox = createOutbox({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) });
    let cb: ((e: RunEvent) => void) | undefined;
    const ipc: RunnerIpc = {
      onEvent: (_id, c) => ((cb = c), () => (cb = undefined)),
      start: async () =>
        void setTimeout(() => {
          offline = true;
          cb?.({ type: 'step', index: 0, status: 'passed' });
          cb?.({ type: 'done', status: 'passed', durationMs: 7 });
        }, 0),
    };

    const live = await runInApp(db, ipc, { project, test, vars: {}, headed: false, outbox });
    expect(live.status).toBe('passed');
    expect(live.error).toContain(QUEUED_NOTE);
    expect(outbox.size()).toBe(3); // step 0, the skipped steps, the final status

    offline = false;
    expect(await outbox.flush(sendQueued(db))).toEqual({ sent: 3, dropped: 0 });
    const [run] = await listRuns(db, test.id);
    expect(run).toMatchObject({ id: live.runId, status: 'passed', duration_ms: 7 });
    expect(run.error).toContain(QUEUED_NOTE);
    expect((await listRunSteps(db, live.runId)).map((s) => s.status)).toEqual(['passed', 'skipped', 'skipped']);
  });
```

The existing test "still finishes the run and reports it when a step write fails" must keep passing. A duplicate-key error is not a network error, so it is still reported as "Some results were not saved".

- [ ] **Step 6: Run it to verify it fails**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/runFlow.int.test.ts`
Expected: FAIL (`sendQueued` is not exported).

- [ ] **Step 7: Route `runInApp`'s writes through the outbox**

In `runFlow.ts`:
- import `appOutbox, isNetworkError, type Outbox, type OutboxEntry` from `./outbox.ts`;
- add `outbox?: Outbox` to `RunParams`;
- add next to `skippedAfter`:

```ts
export const QUEUED_NOTE = 'Some results will upload when you are back online';

export const sendQueued = (db: SupabaseClient) => (e: OutboxEntry) =>
  e.kind === 'steps' ? recordSteps(db, e.runId, e.rows) : updateRun(db, e.runId, e.patch);
```

Inside `runInApp`, after `const runId = …`:

```ts
  const outbox = p.outbox ?? appOutbox();
  let queued = false;
  /** Spec §7: a write that fails for a network reason waits in the outbox; any other failure is reported. */
  const save = async (entry: OutboxEntry) => {
    try {
      await sendQueued(db)(entry);
    } catch (e) {
      if (!isNetworkError(e)) throw e;
      outbox.push(entry);
      queued = true;
    }
  };
```

Make three replacements:
- **Step write:** in the step `write(async () => { … })`, replace `await recordSteps(db, runId, [{ … }]);` with `await save({ kind: 'steps', runId, rows: [{ index: e.index, status: e.status, error: e.error ?? null, screenshot_path: step.screenshotPath ?? null }] });`.
- **Skipped steps:** replace the `recordSteps(db, runId, skipped.map(…))` call with `if (skipped.length) await save({ kind: 'steps', runId, rows: skipped.map((s) => ({ index: s.index, status: 'skipped' as const, error: null, screenshot_path: null })) });`, keeping its `try/catch`.
- **Final status:** replace the block from `const saveWarning = …` through `await updateRun(db, runId, { … });` with:

```ts
    const saveWarning = writeError && `Some results were not saved: ${writeError}`;
    let error = [end.error, saveWarning, queued && QUEUED_NOTE].filter(Boolean).join(' — ') || undefined;
    await save({ kind: 'run', runId, patch: { status: end.status, error: error ?? null, duration_ms: end.durationMs } });
    if (queued && !error?.includes(QUEUED_NOTE)) error = [error, QUEUED_NOTE].filter(Boolean).join(' — ');
    live.status = end.status;
    live.error = error;
```

(`createRun` and the first `beatRun` still throw when offline. The workspace is disabled offline, so a run cannot start then.)

- [ ] **Step 8: Run the integration tests**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/runFlow.int.test.ts`
Expected: PASS, all tests.

- [ ] **Step 9: Write the failing e2e test**

Append at the end of the `describe` in `app.e2e.test.ts`:

```ts
  it('shows an offline banner and disables editing until back online', async () => {
    const addProject = page.getByRole('button', { name: 'Add project' });
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.getByText('You are offline.').waitFor();
    expect(await addProject.isDisabled()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => addProject.isEnabled()).toBe(true);
    expect(await page.getByText('You are offline.').count()).toBe(0);
  });
```

- [ ] **Step 10: Banner, fieldset and flush in `Workspace.tsx`**

Add above `Workspace`:

```tsx
function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}
```

Inside `Workspace`:
- import `appOutbox` from `./outbox.ts` and `sendQueued` from `./runFlow.ts`;
- add:

```tsx
  const online = useOnline();
  // Spec §7: queued run results go up on start and whenever the app is back online.
  useEffect(() => {
    if (online) void appOutbox().flush(sendQueued(db)).catch(() => {});
  }, [online]);
```

- render, right after the `</header>`: `{!online && <p role="status" className="banner">You are offline. Editing is disabled; run results will upload when you are back online.</p>}`;
- wrap everything after the error paragraph (the `<Invites>` element and the whole `teams === null ? … : …` expression) in `<fieldset className="plain" disabled={!online}> … </fieldset>`.

A run already in progress keeps going while offline, and its results queue. The header (team selector, Team settings, Sign out) stays outside the fieldset.

- [ ] **Step 11: Run everything**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS.

- [ ] **Step 12: Commit**

```bash
git add apps/desktop/src/renderer/outbox.ts apps/desktop/src/renderer/outbox.test.ts apps/desktop/src/renderer/runFlow.ts apps/desktop/src/renderer/runFlow.int.test.ts apps/desktop/src/renderer/Workspace.tsx apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): offline banner, editing disabled, queued run results

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Spec and follow-ups

**Files:**
- Modify: `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`
- Create: `docs/superpowers/plans/2026-11-29-plan-6-followups.md`

- [ ] **Step 1: Update the spec**

- **§4 table:** add a row after `team_members`:
  `| \`team_invites\` | team_id, email (lower-case), invited_by, created_at |`
  Add a bullet under the table: `- A team always keeps at least one owner (trigger on \`team_members\`).`
- **§6.1:** replace the sentence `Team owners add teammates with the \`add_team_member(team, email)\` rpc, since clients cannot read \`auth.users\`.` with:
  `Team owners invite teammates by email (\`team_invites\`); inviting looks the same whether or not the email has an account. The invitee sees the invite after signing in with that email and joins with the \`accept_invite\` rpc, or declines. Members see each other's emails through the \`team_roster\` rpc, since clients cannot read \`auth.users\`. Owners promote and remove members, and anyone can leave.`
- **§6.5 flow block:**
  - replace `heartbeat every 15s;` with `heartbeat every 15s through the \`beat_run\` rpc (server clock);`;
  - replace `UI: step events over IPC → live ✓ / ✗ (Realtime view for teammates: deferred)` with `UI: step events over IPC → live ✓ / ✗; teammates' Runs panels update live over Realtime (runs, run_steps)`.
- **§7 table, Supabase / Offline row:** set Behaviour to `Banner; editing disabled; step and status writes that fail for a network reason are queued on this computer and sent when back online (failure screenshots stay "upload pending")`.

- [ ] **Step 2: Write the follow-ups file**

`docs/superpowers/plans/2026-11-29-plan-6-followups.md`:

```markdown
# Plan 6 follow-ups

## Still open from earlier plans
- Packaging (Playwright + browser in the app), Electron hardening, `{{secret}}` confinement, "Download browser" action.

## Minors
- Invites are not emailed; the invitee sees them in the app after signing in with that address. An invite trusts the JWT email claim, so email confirmation must stay on in hosted Supabase.
- Owners cannot be demoted; an owner can leave once another owner exists.
- Two owners leaving at the same moment can both pass the last-owner check (no row lock).
- Deleting the last owner's auth user leaves the team without an owner (cascades skip the guard).
- The outbox is per computer, not per user: if another user signs in before it drains, their session's writes are refused and the entries are dropped.
- "Upload pending" screenshots are not retried; the file stays in userData/runs/<runId>.
- A run cannot start offline (creating the run row needs the network); one already running keeps going and queues its results.
- Clients can still write `heartbeat_at` and `started_at` directly; only the app uses `beat_run`.
- Realtime refreshes re-fetch the whole history list (10 rows) on every change.
```

Carry over every line of `2026-11-28-plan-5-followups.md` that this plan did not close (its "Minors" list) under a `## Carried from Plan 5` heading.

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-11-27-e2e-studio-design.md docs/superpowers/plans/2026-11-29-plan-6-followups.md
git commit -m "docs: Plan 6 behaviour in spec; follow-ups

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
