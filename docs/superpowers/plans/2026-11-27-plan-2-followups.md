# Plan 2 follow-ups

## Admin runbook: enable AI for a team

New teams have `monthly_token_limit = 0`, so AI is off. Users cannot change the limit (column grant). To enable AI, run this in the Supabase SQL editor, or locally through `psql`:

```sql
update public.teams set monthly_token_limit = 1000000 where id = '<team>';
```

Teammates are added by an owner via `select public.add_team_member('<team>', 'user@example.com');` (rpc `add_team_member`).

## Notes for Plan 3

- `created_by` / `started_by` are spoofable. Add `with check (started_by = auth.uid())` on runs insert before the startup "interrupted" sweep (spec §7), which trusts it.
- Last-owner removal is possible and members cannot leave a team. Add guards and a leave-team action in the team management UI.
- TRUNCATE: the revoke covers existing tables only. Add `alter default privileges in schema public revoke truncate on tables from anon, authenticated;` in the next migration.
- UI: a `BUDGET_EXCEEDED` error with message "AI is not enabled for this team" (limit 0) should show "AI not enabled", not a usage bar. Settings reads month-to-date through `rpc('ai_budget')`.
- Hosted deploy is untested: `deno.json` imports `packages/steps` from outside `supabase/functions`; confirm `supabase functions deploy` bundles it.

## Minors that can wait

- Realtime DELETE events carry PKs to other subscribers (UUIDs; revisit if run deletion ships, prefer soft delete).
- No direct test for the non-uuid storage guard; AND evaluation order is not guaranteed (worst case an error, still a deny; switch to `CASE` if the policy is touched).
- Screenshot policy checks only the team folder; members can overwrite each other's run screenshots within a team.
- `project_team` / `test_team` / `run_team` are callable by any authenticated user (return a team id for a known UUID; negligible).
- No test pins the prompt's action list to `StepSchema` (drift is caught by validation plus retry).
- `zod ^4` in `deno.json` is looser than the root; deno.lock pins it. Align when bumping.
- On retry, garbage replaces the first result; keeping the attempt with more valid tests is a two-line change.
- No 405 / malformed-JSON / ordering tests; Bearer match is case-sensitive.
- Smoke stranger uses a random UUID rather than a real second team (pgTAP covers cross-team access).
- Smoke PATCH check asserts >= 400, not exact 403.
- `ai_usage` does not record the model, which matters with `fallbacks: 'default'` for cost reconciliation.

## Before any hosted / open-signup launch (from final re-review)
- `add_team_member` reveals whether an email is registered (P0002 vs success) and adds without consent; members cannot leave. Plan 3 must add a leave-team path and switch to a uniform response (pending invite) before opening signups.
- Confirm email confirmation is enabled on the hosted project (unconfirmed signups are matchable by email).
- Do one approved live `generate-tests` call to confirm the real SDK accepts `zodOutputFormat(...)` in `beta.messages.create`.
- UI should detect "AI not enabled" from `ai_budget` (limit = 0), not by matching the message text.
