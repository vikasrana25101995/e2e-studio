# E2E Studio — Design Spec

Date: 2026-11-27
Status: Approved design, pending spec review

## 1. Goal

A desktop app for teams to create and run end-to-end tests for **web apps**.

1. **AI test creation** — Claude generates test cases from a description or a requirements doc. (Page crawl and click recording were removed on 2026-12-06.)
2. **Manual test creation** — when the AI token budget is used up (or AI is unavailable), users build the same tests by hand with no loss of capability.
3. **Run tests in the app** — tests run locally in a real browser with live per-step results, screenshots on failure, and run history.

### Out of scope (v1)

Mobile apps, API-only testing, parallel runs, AI auto-fix of failing tests, scheduled/CI runs, PDF requirement docs, offline editing, multi-provider AI.

## 2. Stack

| Concern | Choice | Why |
|---|---|---|
| App shell | Electron | Ships Node, so Playwright/Supabase/TS run natively. Installable for non-technical QA. |
| UI | React + Vite (renderer) | Next.js inside Electron is awkward; Vite is simpler. |
| Language | TypeScript everywhere | Playwright's first-class language. Rust/Tauri rejected: no official Playwright, Supabase, or Claude SDK; would need a Node sidecar anyway. |
| Browser automation | Playwright (Chromium) | Auto-wait, role/label locators. |
| Data / auth / files | Supabase (Postgres + RLS, Auth, Storage, Realtime) | Shared team test library, logins, failure screenshots, live run progress. |
| AI | Claude via `@anthropic-ai/sdk`, called only from a Supabase Edge Function | API key never ships in the desktop app; team-wide token budget enforced server-side. |
| Tests | Vitest, `supabase test db` | |

## 3. Architecture

```
Electron app (.dmg / .exe)
 ├─ Renderer (React + Vite) ...... UI: projects, step editor, AI generator, runs
 ├─ Preload ...................... narrow API: runTest, secrets, browser install
 ├─ Main process ................. Supabase session, spawns runner, secret storage
 └─ utilityProcess: runner ....... Playwright; step events → main → renderer → Supabase
Supabase
 ├─ Postgres + RLS ............... all data scoped by team
 ├─ Auth ......................... email / Google
 ├─ Storage ...................... bucket "screenshots" (failed steps only)
 ├─ Realtime ..................... run_steps changes → UI
 └─ Edge Function generate-tests . budget check → Claude → validate → log usage
```

The Supabase session lives in the renderer (supabase-js) and is persisted through a preload storage adapter into main's `safeStorage`-encrypted `auth.json`. Main stores the session only as an opaque blob that it encrypts into `auth.json` and never uses to call Supabase, and the runner `utilityProcess` never receives a token: the runner `utilityProcess` posts step events to main; main redacts secret values and forwards them to the renderer, which writes `runs` / `run_steps` and uploads the failure screenshot. Every IPC handler rejects calls from frames other than the app's own renderer.

Playwright never runs in the renderer or main process event loop; each run is its own `utilityProcess`, so a browser crash cannot take down the app.

### Repo layout (npm workspaces)

```
apps/desktop/          Electron main, preload, renderer (React + Vite)
packages/steps/        Zod Step schema + types (shared by desktop, runner, edge function)
packages/runner/       Playwright engine; entry points: utilityProcess + CLI
supabase/              migrations (tables + RLS), functions/generate-tests, tests
```

## 4. Data model (Postgres)

| Table | Columns |
|---|---|
| `teams` | id, name |
| `team_members` | team_id, user_id, role (`owner` \| `member`) |
| `team_invites` | team_id, email (lower-case), invited_by, created_at |
| `projects` | id, team_id, name, base_url |
| `project_variables` | project_id, key, value (non-secret only) |
| `tests` | id, project_id, title, steps jsonb, `timeout_ms` (null = 10s default, else 1000–120000), source (`ai` \| `manual` \| `recorded`; `recorded` only on tests saved before recording was removed), status (`draft` \| `saved`), created_by, updated_at |
| `runs` | id, test_id, status (`queued` \| `running` \| `passed` \| `failed`), error, started_by, started_at, heartbeat_at, duration_ms |
| `run_steps` | run_id, index, status (`passed` \| `failed` \| `skipped`), error, screenshot_path |
| `ai_usage` | id, team_id, user_id, input_tokens, output_tokens, at |
| `teams.monthly_token_limit` | column on `teams`, default 0 = AI not enabled; raised via SQL / service role, or by a team owner through `set_team_ai` only while the team has its own key |
| `team_ai_keys` | team_id, secret_id (Supabase Vault). A team's own Anthropic key, encrypted; no client access. Owners set or remove it with `set_team_ai` (removing sets the limit to 0); members see only `team_ai_key_set`; `generate-tests` reads it with the service role (`team_ai_key`) and falls back to the server's `ANTHROPIC_API_KEY` |

- A team always keeps at least one owner (trigger on `team_members`).
- RLS on every table: a row is visible/writable only to members of its team (via `team_members`).
- Monthly usage = `SUM(input_tokens + output_tokens)` from `ai_usage` for the current calendar month; no separate counter.
- **Secret variables** (e.g. passwords) are stored only locally via Electron `safeStorage`, keyed by project id. They never reach Supabase. A secret may be used only as a `fill` or `select` value, and the runner types it only while the page is on `base_url`'s origin; any other use fails the run before a browser starts.

## 5. Step format (`packages/steps`)

One Zod schema is the single source of truth for AI output validation, the editor form, and the runner.

```ts
type Step =
  | { action: "goto"; url: string }                    // absolute or relative to base_url
  | { action: "click" | "hover"; target: string }
  | { action: "fill"; target: string; value: string }
  | { action: "select"; target: string; value: string }
  | { action: "press"; key: string }
  | { action: "expectVisible" | "expectHidden"; target: string }
  | { action: "expectText"; target: string; value: string }
  | { action: "expectUrl"; value: string }
  | { action: "wait"; ms: number }
  | { action: "screenshot"; name?: string };
```

- Any string field may contain `{{var}}`, resolved from project variables, local secrets, and built-in `baseUrl`.
- **Target resolution** (runner), first match wins:
  1. Role + name — `"Login button"` → `getByRole('button', { name: 'Login' })` (trailing role word maps to an ARIA role; otherwise try `getByLabel`).
  2. `getByText(target)`.
  3. `locator(target)` as CSS.
  The failure message lists every locator tried.

## 6. Flows

### 6.1 AI generation

```
Input ─► context builder (local) ─► generate-tests ─► Claude ─► Step[] drafts ─► review ─► save
```

| Input | Local work (no tokens) | Sent to AI |
|---|---|---|
| Plain English | — | text + base_url |
| Requirements doc | paste / upload .txt or .md | doc text |

Edge Function `generate-tests`:
1. Verify JWT, resolve team.
2. Budget check against `teams.monthly_token_limit` (read through the `ai_budget` rpc; a limit of 0 means AI is not enabled for the team); over limit → `BUDGET_EXCEEDED`.
3. Call Claude with structured outputs (`output_config.format`, JSON schema) for `{ tests: { title, steps: Step[] }[] }` (3–8 cases: happy path + edge cases).
4. Validate with Zod; on failure retry once with the validation error appended; still invalid → return valid tests plus a list of rejected ones. A refusal, truncation or non-JSON reply counts as invalid output (no tests, retried once) and never throws.
5. Insert `ai_usage` with tokens reported by Anthropic (also for failed/retried calls). The function writes it with the service role; users have no write policy. Recording is best-effort and never discards a paid result.
6. Anthropic errors (auth, 429, credits, network) → `AI_UNAVAILABLE`.

Step 2 reads the budget through the `ai_budget` rpc (security invoker, so non-members get no row → `FORBIDDEN`); step 5 is a service-role insert. Team owners invite teammates by email (`team_invites`); inviting looks the same whether or not the email has an account. The invitee sees the invite after signing in with that confirmed email and joins with the `accept_invite` rpc, or declines. Members see each other's emails through the `team_roster` rpc, since clients cannot read `auth.users`. Owners promote and remove members, and anyone can leave. Concurrent requests may exceed the limit by at most one request; accepted.

Results are saved as `status = draft`. Nothing AI-generated is saved as `saved` without user review. Drafts support "Try run".

The desktop app saves every valid generated test as a draft as soon as the function answers, and keeps any test that fails to save listed with a Retry saving button, so a paid result is never lost. The user reviews a draft in the step editor and presses Save to mark it `saved`.

### 6.2 Budget exhausted / AI unavailable → manual fallback

On `BUDGET_EXCEEDED` or `AI_UNAVAILABLE` the UI:
1. Shows a banner: AI unavailable, continue in manual mode.
2. Opens the manual editor with the user's original input (description/doc) in a side panel.

The Generate panel shows month-to-date usage vs. limit from `ai_budget`, and warns at 80%. A limit of 0 shows "AI is not enabled for this team" with the manual-mode banner, without calling the function.

### 6.3 Manual step editor

- Table of steps: Action (dropdown) | Target | Value; reorder up/down; delete. Fields shown per action are derived from the Zod schema.
- "Run till here" runs steps 1..n, and "Try run" runs all steps, of the unsaved editor contents. Both go through the same runner, headed by default. They write nothing to Supabase: there is no run row and no upload, and the failure screenshot is shown locally; the editor is locked while a try run is in progress. The editor rejects steps with a malformed `{{…}}` placeholder before saving or running; tests saved by other paths (AI drafts) are not checked.
- "Paste Playwright code": the user pastes a Playwright script or `@playwright/test` file; the parser (`packages/steps/src/codegen.ts`) maps known lines (`page.goto`, `getByRole(...).click()`, `.fill()`, `.press()`, `getByText`, `locator`, `expect(...).toBeVisible()` / `toHaveText` / `toHaveURL`) to steps, takes the title from `test('…')`, makes URLs under `base_url` relative, and lists other lines as warnings. A fill into a password-like target becomes a `{{name}}` placeholder. Nothing is sent to AI.
- Variables panel: project variables (Supabase) and secret variables (local `safeStorage`).

### 6.5 Running tests

```
Run ─► renderer: insert runs (queued → running) ─► main: validate, merge local secrets ─► utilityProcess(runner)
runner: pre-flight (all {{vars}} resolvable, else fail before launch) → launch browser (headless/headed per setting)
        → execute steps (resolve vars → resolve target → act, default timeout 10s), emitting step events
renderer: sets status = running, heartbeat every 15s through the `beat_run` rpc (server clock); inserts run_steps;
        on first failure uploads the screenshot to Storage and fills remaining steps as skipped;
        finishes with status + duration_ms
UI: step events over IPC → live ✓ / ✗; teammates' Runs panels update live over Realtime (runs, run_steps)
```

- Run one test, all tests in a project, or a selection. Tests run sequentially. Runs and run steps are writable only by the user who started them (RLS); teammates can read them.

- Each test may set a step timeout (1–120 s; default 10 s). Main kills a runner that has not finished within Σ(2 × timeout per step, or the wait's ms) + 60 s and records `Run timed out after Ns`.
- Report view: per-step status, error, failure screenshot, run history per test.
- Runner also exposes a CLI (`npx tsx packages/runner/cli.ts --test <id>`) for debugging.

## 7. Error handling

| Area | Failure | Behaviour |
|---|---|---|
| AI | Invalid output | One retry; then partial results + rejected list |
| AI | Budget / key / 429 / network | `BUDGET_EXCEEDED` / `AI_UNAVAILABLE` → manual fallback |
| Run | Target not found | Error lists locators tried + screenshot |
| Run | Step timeout | Timeout error; per-test step timeout setting; main-side watchdog kills a stuck runner |
| Run | Missing variable | Fail in pre-flight, browser not launched |
| Runner | Crash / Chromium launch failure | Main catches process `exit` → `failed: runner crashed`; missing browser → "Download browser" action (Playwright's installer; packaged builds keep browsers in the app's user data) |
| Runner | App quit mid-run | On startup, own `running` runs with heartbeat > 60s old → `failed: interrupted` |
| Supabase | Offline | Banner; editing disabled; step and status writes that fail for a network reason are queued on this computer and sent when back online (failure screenshots stay "upload pending") |
| Storage | Screenshot upload fails | Run status unaffected; screenshot kept locally, marked "upload pending" |
| Auth | Cross-team access | Blocked by RLS; Edge Function checks team from JWT |

**Security:** Claude keys only on the server: the Edge Function secret, or a team's own key in Supabase Vault (Team settings; write-only for clients). Secrets only in `safeStorage` (refused on Linux without a keyring). Renderer: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; only the preload API is exposed; CSP allows only the Supabase project the app was built for. Main: single instance, every permission denied, no new windows, navigation or webviews. Packaged builds set Electron fuses (no RunAsNode, NODE_OPTIONS or --inspect; asar integrity; load only from asar).

## 8. Testing

1. **Unit (Vitest):** Step schema (valid/invalid), target resolver mapping, `{{var}}` substitution + missing-var detection.
2. **Runner integration:** local HTML fixture (login form); three tests: pass, missing target, timeout.
3. **Edge Function:** mocked Claude responses — under budget, `BUDGET_EXCEEDED`, invalid output → retry, Anthropic error → `AI_UNAVAILABLE`.
4. **RLS:** `supabase test db` — user in team A cannot read/write team B rows.
5. **App E2E:** deferred until the tool is stable (then dogfood it on itself).
