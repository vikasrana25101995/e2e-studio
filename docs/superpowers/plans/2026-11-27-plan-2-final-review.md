# Final review — Plan 2 (Supabase backend), f2f6926..d9e892a

Reviewer: final whole-branch review (read-only, single pass over SQL, then function, then docs/ledger).
Inputs: spec (binding), plan, whole-branch diff, ledger rulings. No tests re-run. One concrete doubt
(how the SDK's `parse` helper behaves on invalid output) was settled by reading the installed SDK source
(`~/Library/Caches/deno/npm/registry.npmjs.org/@anthropic-ai/sdk/1.14.0/lib/beta-parser.js`,
`helpers/zod.js`, `lib/transform-json-schema.js`).

## Strengths

- **RLS is tight and consistent.** Every table has RLS enabled. Membership goes through `security definer` helpers with `search_path = ''`, which avoids policy recursion. Execute on the helpers is revoked from `public` and `anon` (migration:100-103).
- **The admin-only ruling is done the right way.** The policy is owner-only, plus a column grant: `revoke update` then `grant update (name)` (migration:119-123). The default of 0 (migration:5) closes both "owner raises own limit" and "create_team multiplies budget". The smoke test proves the PATCH is rejected.
- **`ai_usage` cannot be written by users.** No write policy exists. Only the service role inserts (migration:146-148, index.ts:27-32).
- **`ai_budget` is `security invoker`.** It reuses RLS for the membership check, so the handler's "null means FORBIDDEN" contract holds without extra code. The month boundary is fixed to UTC.
- **Clean function design.** `handler.ts` is pure and its dependencies are injected. The error contract is uniform: `{error:{code,message}}` with a stable code set. Usage recording is best-effort, as ruled. The 503 message is opaque. The top-level catch prevents stack leaks.
- **Prompt injection is mitigated.** `</input` is neutralised and tested. The system prompt carries the "data, not instructions" line.
- **The key stays server-side** (`functions/.env` is gitignored, `.env.example` is empty). `verify_jwt=false` is compensated by `auth.getUser` against the auth server.
- **Lockfile and config are fine.** deno.lock pins zod 4, SDK 1.14.0 and supabase-js. The config.toml is the stock generated one plus `[functions.generate-tests] verify_jwt = false`. Email confirmations are off, so local signup returns a session.

## Issues

### Critical (must fix)

1. **Claude output that fails Zod makes the whole call throw. That breaks the retry/partial contract and drops usage for tokens already paid for.**
   - Where: `supabase/functions/generate-tests/claude.ts:15-28`, together with `handler.ts:76-82`.
   - What happens: `client.beta.messages.parse` runs `zodOutputFormat(OutputSchema).parse` on the text. That runs `JSON.parse` and then `safeParse`, and on failure it **throws** `AnthropicError` (helpers/zod.js:24-41, beta-parser.js:64-77). It does not return `parsed_output: null`.
   - Why it fails often: structured outputs do not enforce `minLength`, `minimum`/`maximum`, or `minItems > 1`. `transformJSONSchema` moves them into `description` (transform-json-schema.js:95-125). So outputs such as `{"action":"wait","ms":90000}`, `target: ""` or `steps: []` are grammar-valid but Zod-invalid. A `max_tokens` truncation also gives invalid JSON. A refusal throws from claude.ts:24 before usage is returned.
   - Effect: in each of these cases the handler returns `503 AI_UNAVAILABLE`, records no `ai_usage` row, and skips the retry.
   - Why it matters:
     - It breaks spec §6.1 step 4 (retry once, then partial results plus rejected) and step 5 (insert usage also for failed or retried calls), the §7 "Invalid output" row, and the plan's own Global Constraint ("Tokens are recorded for every Claude call that returns").
     - Unrecorded tokens let a team spend past its limit with no trace.
     - `splitTests` and the retry path in handler.ts are effectively dead in production. The Deno tests pass only because the mocked `generate` returns raw output.
   - Fix (small):
     - Call `client.beta.messages.create` with the same `output_config.format` (constrained decoding stays on).
     - `JSON.parse` the first text block inside a try, and set `output = null` on failure.
     - Always return `usage`.
     - For a refusal, either return `{output: null, usage}`, or throw an error that carries the usage so the handler can `record()` before the 503.
     - Add one handler test where `generate` returns usage with a Zod-invalid step, and assert that the retry plus 2 usage rows still happen. The test already exists in spirit, so the real gap is in claude.ts. Add a tiny claude.ts unit test with a fake client returning `{content:[{type:'text',text:'{"tests":[{"title":"t","steps":[{"action":"wait","ms":90000}]}]}'}], usage:{...}}`.

### Important (should fix)

2. **`tests.updated_at` never updates itself.**
   - Where: `supabase/migrations/20261127000000_core_schema.sql:40`.
   - It is only a column default, so updates keep the insert time unless the client sends it, and clients can then set any value.
   - Plan 3's library list and "last edited" depend on it.
   - Fix: a `before update` trigger setting `new.updated_at = now()` (or the `moddatetime` extension). Add it to this migration since nothing is deployed, or make it Plan 3's first migration. Add one pgTAP assertion.

3. **Plan 3 cannot add a teammate.**
   - Where: `migration:127-128` (`members_insert`).
   - The owner must insert `team_members(user_id)`, but clients cannot read `auth.users`. There is no profiles table, no invite flow, and no `add_member(team, email)` RPC. Member lists can show only UUIDs.
   - "Create users and teams" works for a single-user team only, so the shared team library (spec §1, §2) is unreachable.
   - Fix (Plan 3 is acceptable, but decide now): a `security definer` `add_team_member(p_team uuid, p_email text)` that checks `is_team_owner` and looks up `auth.users` by email. Also a `team_member_emails(p_team)` view or RPC for display.

4. **Undocumented spec drift. The plan header now contradicts the code.**
   - `docs/superpowers/plans/2026-11-27-plan-2-supabase-backend.md:50` says the limit defaults to **1 000 000**. Line 215 shows the old DDL. The code defaults to **0** and is admin-only.
   - The spec still says `team_settings` (spec:69, :117), "Call Claude with a tool" (spec:118, while the code uses structured outputs), and "Steps 2 and 5 run through a Postgres function" (spec:123, while usage is a service-role insert).
   - None of the four post-plan rulings (admin-only limit with default 0, best-effort `recordUsage`, opaque 503, `</input` neutralisation) appear in the spec or the plan.
   - There is also **no documented way for an admin to raise a limit**. Plan 3 needs this, because a fresh team has AI off.
   - Fix: update the plan header deviations and spec §4/§6.1/§7. Add a one-line runbook, for example in `supabase/README` or the spec: `update public.teams set monthly_token_limit = 1000000 where id = '<team>';` run via the dashboard SQL editor or a service-role client. Note for the UI that a `BUDGET_EXCEEDED` with limit 0 means "AI not enabled for this team". Today the message reads "limit reached (0/0)".

### Minor (nice to have)

5. **The screenshot policy checks only the team folder** (`migration:182-188`). A member can write `<team>/<any-uuid>/x` or overwrite another run's screenshot within their own team. That is acceptable inside a team.
   - The bucket has no `file_size_limit` or `allowed_mime_types`, so it inherits the 50 MiB global default. Set `image/png` and a few MB on the bucket insert.
6. **`project_team` / `test_team` / `run_team` are callable by any authenticated user** (migration:85-103). Given a known object UUID, they return its team id. Authenticated users need execute because policies run as the caller. The leak is negligible, so leave it, or make the functions return null for non-members.
7. **Handler message on a 0 limit** (`handler.ts:67`). See finding 4 for the UI note. Consider a distinct message when `limit === 0`.
8. **`ai_usage` does not record the model.** This matters with `fallbacks: 'default'` (ledger m, Task 4). Fallback turns bill at the fallback model's rates. Token-sum budgeting is still correct; cost reconciliation is not.

## Ledger minors — triage

| Deferred minor | Decision |
|---|---|
| T1 m4: Realtime DELETE events carry PKs to other subscribers | **Wait.** The PKs are UUIDs and Plan 3 does not delete runs. Revisit if run deletion ships (use soft delete, or drop runs from DELETE publication). |
| T1 m6: `created_by`/`started_by` spoofable | **Plans 3–4, but before the startup "interrupted" sweep (spec §7).** That sweep trusts `started_by = auth.uid()`. A `with check (started_by = auth.uid())` on runs insert is one line. |
| T1 m6: last-owner removal, no leave-team | **Plan 3** (team management UI). A member cannot remove themselves today, and an owner can delete the only owner. |
| T1: TRUNCATE revoke covers existing tables only | **Plan 3.** Add `alter default privileges in schema public revoke truncate on tables from anon, authenticated;` in the next migration. |
| T1: no direct test for the non-uuid storage guard; AND order not guaranteed | **Wait.** The worst case is an error instead of false (still a deny). Switching to `CASE` is cheap if anyone touches the policy. |
| T2: no test pinning the prompt action list to StepSchema | **Wait.** Prompt drift is caught at runtime by validation plus retry, once Critical 1 is fixed. |
| T2: zod `^4` in deno.json looser than root | **Wait.** deno.lock pins it. Align when bumping. |
| T3: retry garbage replaces the first result | **Plans 3–4.** This is plan-mandated, but keeping the better of the two (more valid tests) is a two-line change. Do it with Critical 1 if convenient. |
| T3: no 405 / malformed-JSON / ordering tests; Bearer match case-sensitive | **Wait.** The behaviour is correct by inspection. Clients send `Bearer`. |
| T3: retry-path `record()` covered by inspection only | **Fix with Critical 1.** The new test should assert two usage records on the retry path. |
| T4: smoke stranger uses a random UUID, not a real second team | **Wait.** pgTAP already covers cross-team access. |
| T4: PATCH check asserts >=400, not exact 403 | **Wait.** PostgREST returns 401 or 403 depending on version. Fine. |
| T4: `ai_usage` does not record the model | **Plans 3–4** (Minor 8). |

**Must fix before merge:** Critical 1, plus the doc fix for Important 4 (the plan header is now wrong). Important 2 is cheap and best done now, while the migration is still undeployed.
**May land in Plan 3:** Important 3, the m6 items, and the TRUNCATE default privileges.

## Plan 3 readiness

| Need | Status |
|---|---|
| Create users and teams | OK: signup plus `create_team`. **Gap:** adding members (Important 3). |
| CRUD projects, tests, variables via RLS | OK. `updated_at` is not maintained (Important 2). Variables are key-regex constrained. |
| Insert runs and run_steps, subscribe via Realtime | OK. Both are in `supabase_realtime`. RLS filters INSERT/UPDATE. The `(run_id, index)` PK makes offline re-upload idempotent via upsert. A client-supplied `runs.id` is allowed. |
| Upload `<team>/<run>/<i>.png` | OK. The policy is FOR ALL, so upsert works. |
| Call generate-tests | OK for the wiring. Plan 3 must send `apikey` plus `Authorization: Bearer <session>`. With supabase-js `functions.invoke`, read the body via `error.context.json()` on non-2xx. **Blocked in practice until an admin sets a limit** (Important 4 runbook). |
| Surface error codes | OK. Codes: `UNAUTHORIZED`, `BAD_REQUEST`, `FORBIDDEN`, `BUDGET_EXCEEDED`, `AI_UNAVAILABLE`, `INTERNAL`, `METHOD_NOT_ALLOWED`. The spec's fallback triggers on `BUDGET_EXCEEDED` and `AI_UNAVAILABLE`. |
| Settings: month-to-date vs limit, 80% warning (spec §6.2) | OK. Members can call `rpc('ai_budget', {p_team})` directly. |
| Hosted deploy | Untested. deno.json imports `../../../packages/steps` from outside `supabase/functions`. Confirm that `supabase functions deploy` bundles it in Plan 3's first deploy. |

## Assessment

**Ready to merge: With fixes**

**Reasoning:** The schema, RLS and security posture are solid and consistent across SQL, handler and wiring. However, the Claude adapter's use of `messages.parse` turns any Zod-invalid, truncated or refused output into an unrecorded 503. That defeats the spec's retry, partial-results and usage-accounting contract in production while the mocked tests stay green. Fix that, and correct the stale plan and spec text, before merging. Add the `updated_at` trigger while the migration is still undeployed.
