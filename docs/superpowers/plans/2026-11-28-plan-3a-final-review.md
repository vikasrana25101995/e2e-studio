# Final review: Plan 3a (desktop app and manual mode)

Range: 1d3f5e2..efce639 (branch `plan-3a-desktop`, 9 commits). I reviewed the whole diff in one pass, skimmed package-lock.json only, and checked it against spec §2, §3, §4, §6.3 and §7, the Plan 3a plan, the Plan 1/2 follow-ups, `supabase/migrations/20261127000000_core_schema.sql`, `packages/steps` and `packages/runner`. I did not re-run the tests. Reported results: unit 33, int 11, e2e 8, typecheck clean. Nothing in the diff gave me a concrete reason to doubt them.

## Strengths

- **Locked-down renderer.**
  - `contextIsolation`, `nodeIntegration: false` and `sandbox: true` are all set (main.ts:9-14).
  - `window.open` is denied (main.ts:19) and every navigation is blocked (main.ts:20).
  - The e2e test asserts that `require` and `process` are absent, that `window.e2e` is present and that the CSP meta tag exists. It also checks that `window.e2e.secrets` has exactly the keys list/remove/set.
- **Narrow preload.** Three channels, all for secrets. `get` exists only in main (secrets.ts:289), which is exactly what Plan 3b needs to resolve `{{secret}}` for the runner without exposing values to the renderer.
- **Secret store.**
  - The IPC boundary is validated: UUID project id, name regex and length, `__proto__`/`constructor`/`prototype` rejected, and a 64 KiB value cap.
  - Writes are atomic (tmp file at 0600, then rename).
  - A corrupt file gives a clear error and is not overwritten.
  - It is synchronous inside main, so there are no in-process lost updates.
- **Dev-only env overrides** are gated on `!app.isPackaged` (main.ts:5, 22).
- **Data layer matches the Plan 2 SQL.**
  - Column names match: `teams.created_at`, `projects.base_url`/`created_at`, `tests.source`/`status`/`updated_at` with its touch trigger, and `project_variables` with PK `(project_id, key)`, which the upsert relies on.
  - `source` / `status` literals match the check constraints, and inserts set `source = 'manual'`.
  - The update path leaves `source` alone, so editing an AI or recorded test keeps its origin.
  - Everything goes through the anon key and RLS, and there is no service key anywhere.
  - The name regex `^[A-Za-z0-9_.-]+$` matches both the DB check and `VAR = /\{\{\s*([\w.-]+)\s*\}\}/` in `packages/steps`.
- **Editor is schema-driven.** `ACTIONS` and `fieldsFor` come from `StepSchema.options`. `TestCaseSchema` validates in the UI (`validateSteps`) and again in `saveTest`.
- **Integration tests** exercise real RLS isolation (`keeps teams apart until a member is added`).

## Issues

### Critical

None.

### Important

**I1. The Supabase session lives in the renderer's localStorage. This is undocumented spec drift, and it shapes Plan 3b.**
- **Where:** apps/desktop/src/renderer/supabase.ts:9. `createClient(url, anonKey)` uses the default persisted storage, which is Chromium Local Storage under `userData`.
- **What's wrong:**
  - Spec §3 says the main process holds the Supabase session, and §6.5 passes that session to `utilityProcess(runner, runId, session)`.
  - Here main has no session and no way to read one.
  - The refresh token sits in plaintext on disk. That goes against the §7 intent that secrets live only in `safeStorage`.
  - The ledger records this only as a Task 2 "hardening candidate". The plan's architecture line ("Renderer talks to Supabase directly with … the user's session") made the choice without noting that it departs from the spec.
- **Why it matters:** Plan 3b needs a JWT in main or in the utility process to write `runs`/`run_steps` and upload screenshots under RLS, and it needs to refresh that JWT for long multi-test runs (access tokens last 1 h).
- **Fix before merge:** write a ruling into the follow-ups that names one of two options.
  - (a) The simplest: the renderer passes `access_token` with each `runTest` IPC call, and the renderer refreshes it. Accept the plaintext refresh token for now.
  - (b) Move auth storage into main through a `safeStorage`-backed storage adapter. This adds an IPC channel and lets main own refresh.

  No code change is needed for 3a.

**I2. ProjectView is not keyed by project, so responses from the previous project land in the new one.**
- **Where:** apps/desktop/src/renderer/Workspace.tsx:99.
- **What's wrong:** `<ProjectView project={project} />` stays mounted across project switches. As a result:
  - `TestsPane.reload` (TestsPane.tsx:20) and `VariablesPanel.reload` (VariablesPanel.tsx:13) can resolve late and show project A's tests, variables or secret names under project B.
  - The `useEffect(() => setTab('tests'), [project.id])` in ProjectView.tsx:8 is a workaround for the same thing.
  - This is the shared root cause of three deferred minors: the TestsPane reload not being cancelled, the VariablesPanel reload race, and the editor staying open across a switch.
- **Why it matters:** the user sees secret names from the wrong project. Clicking ✕ on a stale row then deletes that key from the current project.
- **Fix:** `<ProjectView key={project.id} project={project} />`. Then drop the `setTab` effect and `setEditing(null)` in TestsPane's effect. That is one line of fix plus two lines removed.

### Minor (all fine to defer; owners given)

| # | Where | Issue | When |
|---|---|---|---|
| m1 | scripts/build-main.mjs:8 | **Plan 3b readiness: runner import.** The CJS main bundle can import `@e2e-studio/runner` once that package has an `exports` entry (Plan 1 m9; it has none today, so resolution fails). The runner has no `import.meta` in its src, so CJS output is fine. Two things are still needed: `playwright`/`playwright-core` must be `external`, because Playwright resolves its own files and browser registry from disk and breaks when bundled; and the `utilityProcess` entry should be a third esbuild entry, not part of `main.cjs`. | Plan 3b |
| m2 | vite.config.ts:11-12 | The CSP hardcodes `127.0.0.1:54321` and ships it in every build. Any other `VITE_SUPABASE_URL`, such as `localhost:54321`, a custom domain or a self-hosted instance, breaks silently. Derive the allowed origin from `VITE_SUPABASE_URL` at build time, and fail the build when that variable is missing (which also covers the "blank window" minor). The §7 "screenshot kept locally, upload pending" view will need `file:` or a custom protocol in `img-src`. | Plan 3b (deploy/packaging) |
| m3 | main.ts:15-20 | Defence in depth is missing: no `session.setPermissionRequestHandler` (deny all), no `will-frame-navigate`, and no `app.on('web-contents-created')` guard for any future window. The CSP has no `base-uri`, `form-action` or `object-src 'none'` (`default-src` does not cover the first two). Low risk today because the renderer loads only its own bundle. | Plan 3b |
| m4 | main.ts:36-40 | No `senderFrame` origin check on IPC (already deferred). It becomes worth adding when `runTest` lands, since that is a more powerful channel. | Plan 3b, with `runTest` |
| m5 | packaging | Electron fuses must be set at packaging: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `OnlyLoadAppFromAsar` on. Otherwise local code can run as the signed app and read its keychain item, which defeats `safeStorage`. Add `requestSingleInstanceLock` (already deferred) at the same time. | Plan 3b packaging |
| m6 | spec drift | These spec items are neither built nor listed in "Out of scope (Plan 3b)": §2/§3 Google auth (email only), §7 offline banner and editing disabled (only the offline *queue* is listed), and the Plan 1 triage item "editor-side validation: flag leftover `{{`". Add them to the follow-ups with an owner plan. | Follow-ups doc |
| m7 | stepForm / vars | A user can create a variable or secret named `baseUrl`, which collides with the built-in. A variable and a secret can also share a name. Plan 3b must define precedence (built-in > secret > variable?) or reject these names. | Plan 3b |
| m8 | Workspace.tsx:61 | `db.auth.signOut()` defaults to `scope: 'global'` and revokes the user's sessions on every device. `{ scope: 'local' }` is probably what you want. | Later |
| m9 | secrets.json | Secrets are keyed by project only, not by user. Two accounts on the same OS user share them, and deleting a project leaves orphaned entries. Both match the spec ("keyed by project id"), but note them for the multi-account case. | Later |
| m10 | IPC errors | Errors thrown in main reach the UI as `Error invoking remote method 'secrets:set': Error: Invalid secret name …`. Strip the prefix in the preload or the panel. | Later |

## Triage of deferred minors in the ledger

**Must fix before merge**

| Item | Why |
|---|---|
| T4 TestsPane reload not cancelled on project switch | Fixed by I2's `key={project.id}` |
| T5 VariablesPanel reload race | Fixed by I2's `key={project.id}` |
| T2 session (refresh token) in renderer localStorage | Code can wait, but write the ruling now (I1) |

**Plan 3b or later**

| Item | Owner |
|---|---|
| T1 CSP hardcodes 127.0.0.1:54321 | Plan 3b packaging (m2) |
| T1 dev.mjs SIGINT cleanup | Later |
| T2 auth calls lack try/finally | Later. supabase-js returns network failures as `error` rather than throwing, so in practice this is rare. |
| T2 missing VITE env gives a blank window | Plan 3b: fail the build instead (m2) |
| T3 duplicate team after failed reload | Later |
| T3 NewProject stale teamId | Later. It reads props at submit, so it is effectively current. |
| T3 no UI to create a second team | Plan 3b, with the team UI |
| T3 extra isolation write tests | Later |
| T4 setField has no field guard; empty ms becomes 0 | Later. Schema validation catches bad steps on save. |
| T4 source-preserved-on-update untested | Plan 3b, when AI and recorded tests become editable |
| T4 deleteTest silent on 0 rows | Later |
| T4 Field/DEFAULTS duplicate schema knowledge | Later |
| T4 error list key collisions | Later |
| T5 no senderFrame origin check | Plan 3b, with `runTest` (m4) |
| T5 Linux basic_text backend | Plan 3b packaging. Refuse, or warn, when `getSelectedStorageBackend()` is `basic_text`. |
| T5 e2e creates a real login-keychain item | Later. One reused item per app name. |
| T5 multi-instance lost updates | Plan 3b packaging (m5) |
| T5 runner exfiltration via `{{secret}}` in a goto URL | Plan 3b, together with secret redaction |
| T5 stale .tmp briefly exposed at old mode | Later. The tmp file is only ever created by this code at 0600, so the risk is negligible. |
| T5 Windows rename atomicity | Plan 3b packaging |

## Plan 3b readiness summary

- **Runner in a utilityProcess.** Feasible. Do m1 first: add `exports`, make playwright external, and add a separate entry.
- **`secrets.get` in main.** Already present and never exposed to the renderer.
- **`project_variables`.** The table and RLS are in place. Main can read them once it has a JWT; see I1.
- **`runs` / `run_steps`.** No 3a code is in the way. Remember the Plan 2 note: add `with check (started_by = auth.uid())` before the interrupted-run sweep.
- **Realtime and screenshots.** The CSP already allows `wss://*.supabase.co` and the storage `img-src`. Local `ws://127.0.0.1:54321` is allowed too.
- **Invite and leave-team.** `addTeamMember` exists in data.ts. Leave-team needs a migration.
- **Session.** This is the one real blocker-in-waiting. Decide I1 before writing 3b's `runTest` IPC.

## Assessment

**Ready to merge: With fixes.** The fixes are I2, a one-line `key`, and I1, a written ruling in the follow-ups.

**Reasoning:** The Electron security posture, the secret store and the data layer are correct and consistent with the Plan 2 schema, and nothing here blocks Plan 3b structurally. The only real design gap is where the session lives, which the spec puts in main. That needs an explicit decision before 3b wires up the runner.
