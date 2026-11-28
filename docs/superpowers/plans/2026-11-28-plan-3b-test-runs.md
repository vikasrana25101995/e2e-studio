# Plan 3b: Test Runs in the Desktop App, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run saved tests from the desktop app in a real browser. The user sees live per-step ✓/✗, the failure screenshot and the run history per test. The login session is stored encrypted on disk.

**Architecture:**
- **Main process:** each run is its own Electron `utilityProcess` running the Plan 1 runner (`runTest`). Main validates the request, merges the local secrets into the variables, forwards the runner's events to the renderer over IPC, and redacts secret values from error text. Main and the runner never hold a Supabase token.
- **Renderer:** it already holds the session, so it writes `runs` / `run_steps` and uploads the failure screenshot to Storage.
- **Database:** a migration locks run writes to the user who started the run. It also adds the "interrupted" sweep rpc from spec §7.

**Tech Stack:**
- Electron 45 `utilityProcess`, Playwright 1.65 (through `@e2e-studio/runner`)
- React 19, supabase-js 2, Zod 4
- Vitest 5, pgTAP, Playwright `_electron`

**Spec:** `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`. Also read `docs/superpowers/plans/2026-11-28-plan-3a-followups.md` §(a)–(c).

## Global Constraints

- TypeScript strict and ESM everywhere. Workspace imports use explicit `.ts` specifiers (the existing pattern: `import { x } from './file.ts'`).
- No new third-party dependencies. `zod` and `playwright` are already in the tree. Only add workspace links (`@e2e-studio/runner`) and declare `zod` in `apps/desktop`.
- The renderer stays `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. It only gets narrow preload functions.
- Secret values never reach the renderer, Supabase or the runner's events. Main redacts them (`***`) from every error string it forwards.
- Main and the runner `utilityProcess` never receive a Supabase access or refresh token.
- Default step timeout stays 10s (runner default). Tests run sequentially.
- Every task ends with these passing: `npm test`, `npm run typecheck`, and the task's own suite (`supabase test db` / `npm run test:app`).
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Deliberately out of scope** (record in `docs/superpowers/plans/2026-11-28-plan-3b-followups.md`, Task 7):
- Realtime live view for teammates
- Offline queue, and retry of failed screenshot uploads
- "Run till here" in the editor, and running a selection
- "Download browser" action
- Per-test timeout setting
- Invite and leave-team UI
- Packaging, fuses and CSP derivation
- `{{secret}}` exfiltration through goto URLs
- Google auth

---

## File map

| File | Responsibility |
|---|---|
| `supabase/migrations/20261128000000_run_ownership.sql` | Run/step write policies by starter; `fail_interrupted_runs()`; default TRUNCATE revoke |
| `supabase/tests/runs_test.sql` | pgTAP for the above |
| `packages/runner/src/worker.ts` (+ test) | `runForWorker(req, post)`: runTest → event stream, never throws |
| `packages/runner/src/index.ts`, `packages/runner/package.json` | Package entry (`exports`) |
| `apps/desktop/src/runner/entry.ts` | utilityProcess entry: parentPort ↔ `runForWorker` |
| `apps/desktop/scripts/build-main.mjs` | Third esbuild entry `dist/runner.cjs`, playwright external |
| `apps/desktop/src/main/runRequest.ts` (+ test) | Zod request schema, `mergeVars`, `redact` |
| `apps/desktop/src/main/runs.ts` | Run host: fork runner, forward/redact events, crash → failed |
| `apps/desktop/src/main/main.ts` | IPC sender-frame guard, `runs:start`, `auth:*` handlers |
| `apps/desktop/src/main/preload.ts` | `window.e2e.runs`, `window.e2e.auth` |
| `apps/desktop/src/renderer/data.ts` | Run/step/screenshot/sweep data functions |
| `apps/desktop/src/renderer/runFlow.ts` (+ int test) | `runInApp`: DB run lifecycle around the IPC run |
| `apps/desktop/src/renderer/RunsPanel.tsx` | Live run + history + screenshots |
| `apps/desktop/src/renderer/TestsPane.tsx` | Run / Run all / Runs / Show browser |
| `apps/desktop/src/renderer/Workspace.tsx` | Startup sweep; local sign-out |
| `apps/desktop/src/renderer/supabase.ts` | safeStorage-backed auth storage |
| `apps/desktop/test/app.e2e.test.ts` | Fixture server; run, failure, history, session e2e |

---

### Task 1: Run ownership policies and the interrupted sweep

**Files:**
- Create: `supabase/migrations/20261128000000_run_ownership.sql`
- Create: `supabase/tests/runs_test.sql`

**Interfaces:**
- Produces:
  - rpc `public.fail_interrupted_runs() returns integer`. It marks the caller's own `queued`/`running` runs whose `coalesce(heartbeat_at, started_at)` is older than 60s as `failed`, with `error = 'interrupted'`, and returns the count.
  - Runs can be inserted and updated only by their starter (`started_by = auth.uid()`). Run steps can be inserted only by the run's starter. Team members can still read both.

- [ ] **Step 1: Write the failing pgTAP test** `supabase/tests/runs_test.sql`

```sql
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, email) values
  ('44444444-4444-4444-8444-444444444444', 'd@example.com'),
  ('55555555-5555-4555-8555-555555555555', 'e@example.com');

set local role authenticated;
set local request.jwt.claims to '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';

select set_config('t.team', public.create_team('Team D')::text, true);
select public.add_team_member(current_setting('t.team')::uuid, 'e@example.com');
with p as (
  insert into public.projects (team_id, name, base_url)
  values (current_setting('t.team')::uuid, 'Web', 'http://localhost:3000/') returning id
) select set_config('t.project', (select id::text from p), true);
with t as (
  insert into public.tests (project_id, title, steps, source)
  values (current_setting('t.project')::uuid, 'Login', '[{"action":"goto","url":"login"}]', 'manual') returning id
) select set_config('t.test', (select id::text from t), true);

with r as (
  insert into public.runs (test_id) values (current_setting('t.test')::uuid) returning id
) select ok(set_config('t.run', (select id::text from r), true) is not null, 'D can start a run');

select throws_ok(
  $$ insert into public.runs (test_id, started_by)
     values (current_setting('t.test')::uuid, '55555555-5555-4555-8555-555555555555') $$,
  '42501', null, 'D cannot start a run as E');

select lives_ok(
  $$ insert into public.run_steps (run_id, index, status) values (current_setting('t.run')::uuid, 0, 'passed') $$,
  'D can record steps on their own run');

insert into public.runs (test_id, status, started_at)
values (current_setting('t.test')::uuid, 'running', now() - interval '2 minutes');

-- ---------- E: teammate ----------
set local request.jwt.claims to '{"sub":"55555555-5555-4555-8555-555555555555","role":"authenticated"}';

select is((select count(*)::int from public.runs), 2, 'teammate E can read D''s runs');

select throws_ok(
  $$ insert into public.run_steps (run_id, index, status) values (current_setting('t.run')::uuid, 1, 'passed') $$,
  '42501', null, 'E cannot record steps on D''s run');

update public.runs set status = 'passed' where id = current_setting('t.run')::uuid;
select is((select status from public.runs where id = current_setting('t.run')::uuid), 'queued', 'E cannot update D''s run');

select is(public.fail_interrupted_runs(), 0, 'E''s sweep does not touch D''s runs');

-- ---------- D: sweep ----------
set local request.jwt.claims to '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';

select is(public.fail_interrupted_runs(), 1, 'sweep fails only the stale run');
select results_eq(
  $$ select status, error from public.runs where status <> 'queued' $$,
  $$ values ('failed'::text, 'interrupted'::text) $$,
  'stale run is failed: interrupted; the fresh run is untouched');

select * from finish();
rollback;
```

- [ ] **Step 2: Run it to verify it fails**

Run: `supabase test db`
Expected: `runs_test.sql` fails: "D cannot start a run as E" lives, and `fail_interrupted_runs` does not exist. `rls_test.sql` still passes (32).

- [ ] **Step 3: Write the migration** `supabase/migrations/20261128000000_run_ownership.sql`

```sql
-- Runs and their steps are written only by the user who started them.
-- The startup "interrupted" sweep (spec §7) trusts started_by, so it must not be spoofable.
drop policy runs_all on public.runs;
create policy runs_select on public.runs for select to authenticated
  using (public.is_team_member(public.test_team(test_id)));
create policy runs_insert on public.runs for insert to authenticated
  with check (started_by = (select auth.uid()) and public.is_team_member(public.test_team(test_id)));
create policy runs_update on public.runs for update to authenticated
  using (started_by = (select auth.uid()) and public.is_team_member(public.test_team(test_id)))
  with check (started_by = (select auth.uid()) and public.is_team_member(public.test_team(test_id)));
-- No delete policy: runs go away only with their test (FK cascade).

drop policy run_steps_all on public.run_steps;
create policy run_steps_select on public.run_steps for select to authenticated
  using (public.is_team_member(public.run_team(run_id)));
create policy run_steps_insert on public.run_steps for insert to authenticated
  with check (exists (select 1 from public.runs r where r.id = run_id and r.started_by = (select auth.uid())));

-- Spec §7: on startup, the caller's own runs with no heartbeat for 60s are failed as interrupted.
create function public.fail_interrupted_runs() returns integer
language sql security invoker set search_path = '' as $$
  with f as (
    update public.runs set status = 'failed', error = 'interrupted'
    where started_by = (select auth.uid())
      and status in ('queued', 'running')
      and coalesce(heartbeat_at, started_at) < now() - interval '60 seconds'
    returning 1
  )
  select count(*)::int from f
$$;
revoke execute on function public.fail_interrupted_runs() from public, anon;
grant execute on function public.fail_interrupted_runs() to authenticated;

-- Plan 2 follow-up: the earlier TRUNCATE revoke covered existing tables only.
alter default privileges in schema public revoke truncate on tables from anon, authenticated;
```

- [ ] **Step 4: Apply and test**

Run: `supabase db reset && supabase test db`
Expected: PASS, with `rls_test.sql` 32 and `runs_test.sql` 9.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261128000000_run_ownership.sql supabase/tests/runs_test.sql
git commit -m "feat(db): runs writable only by their starter; interrupted-run sweep"
```

---

### Task 2: Runner worker and its utilityProcess build

**Files:**
- Create: `packages/runner/src/worker.ts`
- Create: `packages/runner/src/worker.test.ts`
- Create: `packages/runner/src/index.ts`
- Modify: `packages/runner/package.json`
- Create: `apps/desktop/src/runner/entry.ts`
- Modify: `apps/desktop/scripts/build-main.mjs`
- Modify: `apps/desktop/package.json`

**Interfaces:**
- Consumes: `runTest(test, opts)`, `StepResult`, `RunResult` from `packages/runner/src/run.ts` (Plan 1).
- Produces (exported from `@e2e-studio/runner`):

```ts
export interface WorkerRequest { test: TestCase; baseUrl: string; vars: Vars; headless: boolean; outDir: string }
export type WorkerEvent =
  | { type: 'step'; step: StepResult }
  | { type: 'done'; status: 'passed' | 'failed'; error?: string; durationMs: number };
export function runForWorker(req: WorkerRequest, post: (e: WorkerEvent) => void): Promise<void>; // never rejects; always posts exactly one 'done' last
```

- `apps/desktop/dist/runner.cjs` is the utilityProcess entry. It takes one `WorkerRequest` message and posts `WorkerEvent`s.

- [ ] **Step 1: Write the failing test** `packages/runner/src/worker.test.ts`

```ts
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestCaseSchema } from '@e2e-studio/steps';
import { runForWorker, type WorkerEvent } from './worker.ts';

const fixtures = fileURLToPath(new URL('../test/fixtures/', import.meta.url));
const loginTest = async () => TestCaseSchema.parse(JSON.parse(await readFile(join(fixtures, 'login.test.json'), 'utf8')));

afterEach(() => vi.unstubAllEnvs());

describe('runForWorker', () => {
  it('posts one step event per executed step, then done', async () => {
    const events: WorkerEvent[] = [];
    await runForWorker(
      {
        test: await loginTest(),
        baseUrl: pathToFileURL(fixtures).href,
        vars: { email: 'qa@example.com' },
        headless: true,
        outDir: await mkdtemp(join(tmpdir(), 'worker-')),
      },
      (e) => events.push(e),
    );
    expect(events.map((e) => e.type)).toEqual(['step', 'step', 'step', 'step', 'step', 'step', 'done']);
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'passed' });
  }, 60_000);

  it('turns a browser launch failure into a failed done event instead of throwing', async () => {
    vi.stubEnv('E2E_BROWSER_CHANNEL', 'no-such-channel');
    const events: WorkerEvent[] = [];
    await runForWorker(
      { test: await loginTest(), baseUrl: pathToFileURL(fixtures).href, vars: { email: 'x' }, headless: true, outDir: await mkdtemp(join(tmpdir(), 'worker-')) },
      (e) => events.push(e),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'done', status: 'failed' });
    expect((events[0] as { error: string }).error).toMatch(/^Runner error: /);
  }, 60_000);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run packages/runner/src/worker.test.ts`
Expected: FAIL, "Cannot find module './worker.ts'".

- [ ] **Step 3: Implement** `packages/runner/src/worker.ts`

```ts
import type { TestCase, Vars } from '@e2e-studio/steps';
import { runTest, type StepResult } from './run.ts';

export interface WorkerRequest {
  test: TestCase;
  baseUrl: string;
  vars: Vars;
  headless: boolean;
  outDir: string;
}

export type WorkerEvent =
  | { type: 'step'; step: StepResult }
  | { type: 'done'; status: 'passed' | 'failed'; error?: string; durationMs: number };

/** Runs one test and reports it as events. Never rejects; the last event is always exactly one `done`. */
export async function runForWorker(req: WorkerRequest, post: (e: WorkerEvent) => void): Promise<void> {
  const start = Date.now();
  try {
    const r = await runTest(req.test, { ...req, onStep: (step) => post({ type: 'step', step }) });
    post({ type: 'done', status: r.status, error: r.error, durationMs: r.durationMs });
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split('\n')[0];
    post({ type: 'done', status: 'failed', error: `Runner error: ${msg}`, durationMs: Date.now() - start });
  }
}
```

`packages/runner/src/index.ts`:

```ts
export * from './run.ts';
export * from './worker.ts';
```

In `packages/runner/package.json`, add after `"type": "module",`:

```json
  "exports": {
    ".": "./src/index.ts"
  },
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run packages/runner/src/worker.test.ts`
Expected: PASS (2).

- [ ] **Step 5: Add the utilityProcess entry** `apps/desktop/src/runner/entry.ts`

```ts
// utilityProcess entry: one WorkerRequest in, WorkerEvents out. Main kills this process after `done`.
import { runForWorker, type WorkerRequest } from '@e2e-studio/runner';

process.parentPort.once('message', (e) => {
  void runForWorker(e.data as WorkerRequest, (ev) => process.parentPort.postMessage(ev));
});
```

`process.parentPort` is typed by Electron's global `NodeJS.Process` augmentation, which `main.ts`'s `electron` import brings into the program. If typecheck says `parentPort` does not exist, add `/// <reference types="electron" />` as the first line. Do **not** `import 'electron'`, because the runner bundle must not require it.

- [ ] **Step 6: Build it.** Replace the last two lines of `apps/desktop/scripts/build-main.mjs` with:

```js
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' });
// Playwright stays external: it ships browsers/drivers resolved from node_modules at runtime.
await build({
  ...common,
  entryPoints: ['src/runner/entry.ts'],
  outfile: 'dist/runner.cjs',
  external: ['electron', 'playwright', 'playwright-core'],
});
```

In `apps/desktop/package.json` `dependencies`, add `"@e2e-studio/runner": "*"` and `"zod": "^4.6.7"`. Then run `npm install` at the repo root.

- [ ] **Step 7: Verify build and checks**

Run: `npm run build -w @e2e-studio/desktop && grep -c 'require("playwright")' apps/desktop/dist/runner.cjs && npm test && npm run typecheck`
Expected:
- The build succeeds.
- grep prints `1` or more, meaning playwright is external, not bundled.
- Unit tests pass (35).
- Typecheck is clean.

- [ ] **Step 8: Commit**

```bash
git add packages/runner apps/desktop/src/runner apps/desktop/scripts/build-main.mjs apps/desktop/package.json package-lock.json
git commit -m "feat(runner): event-stream worker and utilityProcess bundle"
```

---

### Task 3: Main-process run host, IPC guard and preload API

**Files:**
- Create: `apps/desktop/src/main/runRequest.ts`
- Create: `apps/desktop/src/main/runRequest.test.ts`
- Create: `apps/desktop/src/main/runs.ts`
- Modify: `apps/desktop/src/main/main.ts`
- Modify: `apps/desktop/src/main/preload.ts`

**Interfaces:**
- Consumes:
  - `WorkerEvent`, `WorkerRequest` (Task 2)
  - `createSecretStore(...).get(projectId): Record<string,string>` (Plan 3a)
  - `TestCaseSchema` from `@e2e-studio/steps`
- Produces:

```ts
// runRequest.ts
export const RunRequestSchema: z.ZodType<RunRequest>;
export interface RunRequest { runId: string; projectId: string; test: TestCase; baseUrl: string; vars: Record<string, string>; headed: boolean }
export function mergeVars(vars: Record<string, string>, secrets: Record<string, string>): Record<string, string>; // secrets win
export function redact(text: string | undefined, secrets: Record<string, string>): string | undefined;
// runs.ts
export type RunEvent =
  | { type: 'step'; index: number; status: 'passed' | 'failed' | 'skipped'; error?: string; screenshot?: Uint8Array }
  | { type: 'done'; status: 'passed' | 'failed'; error?: string; durationMs: number };
// preload: window.e2e.runs
runs: {
  start(req: RunRequest): Promise<void>;           // rejects on invalid request or if a run is active
  onEvent(runId: string, cb: (e: RunEvent) => void): () => void; // returns unsubscribe
}
```

- IPC channel `runs:event` carries `(runId: string, e: RunEvent)` from main to the sender's webContents.
- Every `ipcMain.handle` rejects calls whose `senderFrame.url` is not the app's own renderer.

- [ ] **Step 1: Write the failing test** `apps/desktop/src/main/runRequest.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { mergeVars, redact, RunRequestSchema } from './runRequest.ts';

const valid = {
  runId: '0b7d6b3e-4a1f-4c2e-9d5a-1f2e3d4c5b6a',
  projectId: '1c8e7c4f-5b2a-4d3f-8e6b-2a3b4c5d6e7f',
  test: { title: 'T', steps: [{ action: 'goto', url: 'login' }] },
  baseUrl: 'http://127.0.0.1:3000/',
  vars: { email: 'qa@example.com' },
  headed: false,
};

describe('RunRequestSchema', () => {
  it('accepts a valid request', () => {
    expect(RunRequestSchema.parse(valid).test.steps).toHaveLength(1);
  });
  it.each([
    ['non-http base URL', { baseUrl: 'file:///etc/' }],
    ['bad run id', { runId: 'nope' }],
    ['invalid step', { test: { title: 'T', steps: [{ action: 'explode' }] } }],
    ['non-string var', { vars: { n: 1 } }],
  ])('rejects %s', (_name, patch) => {
    expect(() => RunRequestSchema.parse({ ...valid, ...patch })).toThrow();
  });
});

describe('mergeVars', () => {
  it('lets a local secret win over a shared variable of the same name', () => {
    expect(mergeVars({ a: '1', password: 'shared' }, { password: 'local' })).toEqual({ a: '1', password: 'local' });
  });
});

describe('redact', () => {
  it('replaces every occurrence of every secret value', () => {
    expect(redact('got "hunter2" and hunter2', { password: 'hunter2' })).toBe('got "***" and ***');
  });
  it('replaces longer secrets first so no fragment leaks', () => {
    expect(redact('abcdef', { short: 'abc', long: 'abcdef' })).toBe('***');
  });
  it('ignores empty secrets and passes undefined through', () => {
    expect(redact('text', { empty: '' })).toBe('text');
    expect(redact(undefined, { password: 'x' })).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run apps/desktop/src/main/runRequest.test.ts`
Expected: FAIL, "Cannot find module './runRequest.ts'".

- [ ] **Step 3: Implement** `apps/desktop/src/main/runRequest.ts`

```ts
import { z } from 'zod';
import { TestCaseSchema } from '@e2e-studio/steps';

// Everything from the renderer is untrusted input: validate before it reaches the runner.
export const RunRequestSchema = z.object({
  runId: z.uuid(),
  projectId: z.uuid(),
  test: TestCaseSchema,
  baseUrl: z.url({ protocol: /^https?$/ }),
  vars: z.record(z.string(), z.string()),
  headed: z.boolean(),
});
export type RunRequest = z.infer<typeof RunRequestSchema>;

/** Local secrets win over shared variables with the same name; the runner sets `baseUrl` last. */
export const mergeVars = (vars: Record<string, string>, secrets: Record<string, string>) => ({ ...vars, ...secrets });

/** Masks secret values in text that leaves main (error messages). Longest first, so no fragment survives. */
export function redact(text: string | undefined, secrets: Record<string, string>): string | undefined {
  if (text === undefined) return undefined;
  const values = Object.values(secrets).filter(Boolean).sort((a, b) => b.length - a.length);
  return values.reduce((out, v) => out.split(v).join('***'), text);
}
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run apps/desktop/src/main/runRequest.test.ts`
Expected: PASS (9).

- [ ] **Step 5: Implement the run host** `apps/desktop/src/main/runs.ts`

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { utilityProcess, type WebContents } from 'electron';
import type { WorkerEvent, WorkerRequest } from '@e2e-studio/runner';
import { mergeVars, redact, RunRequestSchema } from './runRequest.ts';

export type RunEvent =
  | { type: 'step'; index: number; status: 'passed' | 'failed' | 'skipped'; error?: string; screenshot?: Uint8Array }
  | { type: 'done'; status: 'passed' | 'failed'; error?: string; durationMs: number };

interface HostOptions {
  runnerPath: string;
  runsDir: string;
  getSecrets: (projectId: string) => Record<string, string>;
}

// ponytail: one run at a time (spec: tests run sequentially); a queue in main if parallel runs ever ship.
export function createRunHost(opts: HostOptions) {
  let active = false;
  return {
    start(sender: WebContents, raw: unknown): void {
      const req = RunRequestSchema.parse(raw);
      if (active) throw new Error('A run is already in progress');
      const secrets = opts.getSecrets(req.projectId);
      const send = (e: RunEvent) => {
        if (!sender.isDestroyed()) sender.send('runs:event', req.runId, e);
      };

      active = true;
      let finished = false;
      const child = utilityProcess.fork(opts.runnerPath, [], { serviceName: 'E2E runner' });
      child.on('message', (e: WorkerEvent) => {
        if (e.type === 'step') {
          const { index, status, error, screenshotPath } = e.step;
          let screenshot: Uint8Array | undefined;
          try {
            if (screenshotPath) screenshot = readFileSync(screenshotPath);
          } catch {
            // Screenshot missing: report the step without it.
          }
          send({ type: 'step', index, status, error: redact(error, secrets), screenshot });
          return;
        }
        finished = true;
        active = false;
        send({ type: 'done', status: e.status, error: redact(e.error, secrets), durationMs: e.durationMs });
        child.kill();
      });
      child.on('exit', (code) => {
        active = false;
        if (!finished) send({ type: 'done', status: 'failed', error: `Runner crashed (exit code ${code})`, durationMs: 0 });
      });

      const work: WorkerRequest = {
        test: req.test,
        baseUrl: req.baseUrl,
        vars: mergeVars(req.vars, secrets),
        headless: !req.headed,
        outDir: join(opts.runsDir, req.runId),
      };
      child.postMessage(work);
    },
  };
}
```

- [ ] **Step 6: Wire main** by replacing `apps/desktop/src/main/main.ts` with:

```ts
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron';
import { createRunHost } from './runs.ts';
import { createSecretStore } from './secrets.ts';

if (!app.isPackaged && process.env.E2E_USER_DATA) app.setPath('userData', process.env.E2E_USER_DATA);
const devUrl = !app.isPackaged ? process.env.E2E_RENDERER_URL : undefined;
const rendererDir = join(__dirname, 'renderer');

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'E2E Studio',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(rendererDir, 'index.html'));
}

/** Only the app's own renderer may call main. */
function fromApp(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return devUrl ? url.startsWith(new URL(devUrl).origin + '/') : url.startsWith(pathToFileURL(rendererDir).href + '/');
}

function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!fromApp(e)) throw new Error('Blocked IPC call from an untrusted frame');
    return fn(e, ...args);
  });
}

app.whenReady().then(() => {
  const cipher = {
    encrypt: (plain: string) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is not available on this computer');
      return safeStorage.encryptString(plain);
    },
    decrypt: (data: Buffer) => safeStorage.decryptString(data),
  };
  const secrets = createSecretStore(join(app.getPath('userData'), 'secrets.json'), cipher);
  const runs = createRunHost({
    runnerPath: join(__dirname, 'runner.cjs'),
    runsDir: join(app.getPath('userData'), 'runs'),
    getSecrets: (projectId) => secrets.get(projectId),
  });

  // Renderer may list names, set and remove; it can never read a secret value back.
  handle('secrets:list', (_e, projectId) => secrets.list(projectId as string));
  handle('secrets:set', (_e, projectId, key, value) => secrets.set(projectId as string, key as string, value as string));
  handle('secrets:remove', (_e, projectId, key) => secrets.remove(projectId as string, key as string));
  handle('runs:start', (e, req) => runs.start(e.sender, req));
  createWindow();
});
app.on('window-all-closed', () => app.quit());
```

- [ ] **Step 7: Expose it in preload** by replacing `apps/desktop/src/main/preload.ts` with:

```ts
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { RunRequest } from './runRequest.ts';
import type { RunEvent } from './runs.ts';

const api = {
  secrets: {
    list: (projectId: string) => ipcRenderer.invoke('secrets:list', projectId) as Promise<string[]>,
    set: (projectId: string, key: string, value: string) => ipcRenderer.invoke('secrets:set', projectId, key, value) as Promise<void>,
    remove: (projectId: string, key: string) => ipcRenderer.invoke('secrets:remove', projectId, key) as Promise<void>,
  },
  runs: {
    start: (req: RunRequest) => ipcRenderer.invoke('runs:start', req) as Promise<void>,
    onEvent: (runId: string, cb: (e: RunEvent) => void) => {
      const listener = (_: IpcRendererEvent, id: string, e: RunEvent) => {
        if (id === runId) cb(e);
      };
      ipcRenderer.on('runs:event', listener);
      return () => {
        ipcRenderer.removeListener('runs:event', listener);
      };
    },
  },
};

export type E2EApi = typeof api;
contextBridge.exposeInMainWorld('e2e', api);
```

Type-only imports are erased by esbuild, so the sandboxed preload still requires only `electron`.

- [ ] **Step 8: Verify**

Run: `npm test && npm run typecheck && npm run test:app`
Expected:
- Unit tests pass (44).
- Typecheck is clean.
- `test:app` gives 20 passed. The existing secrets e2e proves the IPC guard admits the real renderer.

- [ ] **Step 9: Commit**

```bash
git add apps/desktop/src/main
git commit -m "feat(desktop): run host in utilityProcess with secret redaction and IPC frame guard"
```

---

### Task 4: Renderer run lifecycle (data + `runInApp`)

**Files:**
- Modify: `apps/desktop/src/renderer/data.ts` (append)
- Create: `apps/desktop/src/renderer/runFlow.ts`
- Create: `apps/desktop/src/renderer/runFlow.int.test.ts`

**Interfaces:**
- Consumes:
  - `RunEvent` and `RunRequest` types (Task 3)
  - rpc `fail_interrupted_runs` and the run policies (Task 1)
  - `Project`, `TestRow`, `q()`, `saveTest`, `createTeam`, `createProject` (Plan 3a)
- Produces:

```ts
// data.ts
export type RunStatus = 'queued' | 'running' | 'passed' | 'failed';
export interface RunRow { id: string; status: RunStatus; error: string | null; started_at: string; duration_ms: number | null }
export interface RunStepRow { index: number; status: 'passed' | 'failed' | 'skipped'; error: string | null; screenshot_path: string | null }
export function createRun(db, testId: string): Promise<string>;
export function updateRun(db, id: string, patch: Partial<{ status: RunStatus; error: string | null; heartbeat_at: string; duration_ms: number }>): Promise<void>;
export function recordSteps(db, runId: string, rows: RunStepRow[]): Promise<void>;
export function listRuns(db, testId: string): Promise<RunRow[]>;          // newest first, max 10
export function listRunSteps(db, runId: string): Promise<RunStepRow[]>;    // by index
export function uploadScreenshot(db, teamId: string, runId: string, index: number, png: Uint8Array): Promise<string>; // returns `${teamId}/${runId}/${index}.png`
export function screenshotUrl(db, path: string): Promise<string>;          // signed, 1h
export function failInterruptedRuns(db): Promise<number>;
// runFlow.ts
export interface RunnerIpc { start(req: RunRequest): Promise<void>; onEvent(runId: string, cb: (e: RunEvent) => void): () => void }
export interface LiveStep { index: number; status: 'passed' | 'failed' | 'skipped'; error?: string; screenshotPath?: string; uploadFailed?: boolean }
export interface LiveRun { runId: string; status: 'running' | 'passed' | 'failed'; error?: string; steps: LiveStep[] }
export function runInApp(db, ipc: RunnerIpc, p: { project: Project; test: TestRow; vars: Record<string, string>; headed: boolean; onUpdate?: (r: LiveRun) => void; heartbeatMs?: number }): Promise<LiveRun>;
```

- [ ] **Step 1: Write the failing integration test** `apps/desktop/src/renderer/runFlow.int.test.ts`

```ts
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../main/runs.ts';
import { createProject, createTeam, failInterruptedRuns, getTest, listRuns, listRunSteps, saveTest, screenshotUrl } from './data.ts';
import { runInApp, type RunnerIpc } from './runFlow.ts';

const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
);

async function setup() {
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const { error } = await db.auth.signUp({ email: `run-${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() });
  if (error) throw error;
  const teamId = await createTeam(db, 'Runs');
  const project = await createProject(db, teamId, 'Web', 'http://127.0.0.1:9/');
  const id = await saveTest(db, {
    projectId: project.id,
    title: 'Three steps',
    status: 'saved',
    steps: [
      { action: 'goto', url: 'login' },
      { action: 'click', target: 'Login button' },
      { action: 'expectVisible', target: 'Welcome heading' },
    ],
  });
  return { db, project, test: await getTest(db, id) };
}

/** Plays back `events` after start() resolves, like main does. */
function fakeIpc(events: RunEvent[], startError?: string): RunnerIpc & { lastReq?: unknown } {
  let cb: ((e: RunEvent) => void) | undefined;
  const ipc: RunnerIpc & { lastReq?: unknown } = {
    onEvent: (_runId, c) => {
      cb = c;
      return () => {
        cb = undefined;
      };
    },
    start: async (req) => {
      ipc.lastReq = req;
      if (startError) throw new Error(startError);
      setTimeout(() => events.forEach((e) => cb?.(e)), 0);
    },
  };
  return ipc;
}

describe('runInApp', () => {
  it('records live steps, uploads the failure screenshot and fills skipped steps', async () => {
    const { db, project, test } = await setup();
    const updates: string[] = [];
    const ipc = fakeIpc([
      { type: 'step', index: 0, status: 'passed' },
      { type: 'step', index: 1, status: 'failed', error: 'No element for "Login button"', screenshot: PNG },
      { type: 'done', status: 'failed', error: 'No element for "Login button"', durationMs: 1234 },
    ]);

    const live = await runInApp(db, ipc, { project, test, vars: { email: 'qa@example.com' }, headed: false, onUpdate: (r) => updates.push(r.status) });

    expect(ipc.lastReq).toMatchObject({ runId: live.runId, projectId: project.id, baseUrl: project.base_url, vars: { email: 'qa@example.com' }, headed: false });
    expect(live.status).toBe('failed');
    expect(live.steps.map((s) => s.status)).toEqual(['passed', 'failed', 'skipped']);
    expect(live.steps[1].screenshotPath).toBe(`${project.team_id}/${live.runId}/1.png`);
    expect(updates[0]).toBe('running');

    const [run] = await listRuns(db, test.id);
    expect(run).toMatchObject({ id: live.runId, status: 'failed', error: 'No element for "Login button"', duration_ms: 1234 });
    const steps = await listRunSteps(db, live.runId);
    expect(steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'failed'], [2, 'skipped']]);
    expect(steps[1].screenshot_path).toBe(live.steps[1].screenshotPath);

    const res = await fetch(await screenshotUrl(db, steps[1].screenshot_path!));
    expect(res.status).toBe(200);
  });

  it('fails the run with the reason when main refuses to start it', async () => {
    const { db, project, test } = await setup();
    const live = await runInApp(db, fakeIpc([], 'A run is already in progress'), { project, test, vars: {}, headed: false });
    expect(live).toMatchObject({ status: 'failed', error: 'A run is already in progress' });
    expect((await listRuns(db, test.id))[0]).toMatchObject({ status: 'failed', error: 'A run is already in progress' });
    expect((await listRunSteps(db, live.runId)).map((s) => s.status)).toEqual(['skipped', 'skipped', 'skipped']);
  });

  it('sweeps the caller’s stale runs as interrupted and leaves fresh ones', async () => {
    const { db, test } = await setup();
    const old = new Date(Date.now() - 5 * 60_000).toISOString();
    await db.from('runs').insert({ test_id: test.id, status: 'running', started_at: old, heartbeat_at: old });
    await db.from('runs').insert({ test_id: test.id, status: 'running', heartbeat_at: new Date().toISOString() });

    expect(await failInterruptedRuns(db)).toBe(1);
    const runs = await listRuns(db, test.id);
    expect(runs.map((r) => r.status).sort()).toEqual(['failed', 'running']);
    expect(runs.find((r) => r.status === 'failed')?.error).toBe('interrupted');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/runFlow.int.test.ts`
Expected: FAIL, missing exports / module `./runFlow.ts`.

- [ ] **Step 3: Append to** `apps/desktop/src/renderer/data.ts`

```ts
export type RunStatus = 'queued' | 'running' | 'passed' | 'failed';
export interface RunRow { id: string; status: RunStatus; error: string | null; started_at: string; duration_ms: number | null }
export interface RunStepRow { index: number; status: 'passed' | 'failed' | 'skipped'; error: string | null; screenshot_path: string | null }

export async function createRun(db: SupabaseClient, testId: string): Promise<string> {
  const row = await q<{ id: string }>(db.from('runs').insert({ test_id: testId }).select('id').single());
  return row.id;
}

export async function updateRun(
  db: SupabaseClient,
  id: string,
  patch: Partial<{ status: RunStatus; error: string | null; heartbeat_at: string; duration_ms: number }>,
): Promise<void> {
  // .single() turns an RLS no-op (0 rows) into an error instead of silent success.
  await q(db.from('runs').update(patch).eq('id', id).select('id').single());
}

export async function recordSteps(db: SupabaseClient, runId: string, rows: RunStepRow[]): Promise<void> {
  if (rows.length) await q(db.from('run_steps').insert(rows.map((r) => ({ run_id: runId, ...r }))));
}

export const listRuns = (db: SupabaseClient, testId: string) =>
  q<RunRow[]>(
    db.from('runs').select('id, status, error, started_at, duration_ms').eq('test_id', testId).order('started_at', { ascending: false }).limit(10),
  );

export const listRunSteps = (db: SupabaseClient, runId: string) =>
  q<RunStepRow[]>(db.from('run_steps').select('index, status, error, screenshot_path').eq('run_id', runId).order('index'));

export async function uploadScreenshot(db: SupabaseClient, teamId: string, runId: string, index: number, png: Uint8Array): Promise<string> {
  const path = `${teamId}/${runId}/${index}.png`;
  const { error } = await db.storage.from('screenshots').upload(path, png, { contentType: 'image/png' });
  if (error) throw new Error(error.message);
  return path;
}

export async function screenshotUrl(db: SupabaseClient, path: string): Promise<string> {
  const { data, error } = await db.storage.from('screenshots').createSignedUrl(path, 3600);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

export const failInterruptedRuns = (db: SupabaseClient) => q<number>(db.rpc('fail_interrupted_runs'));
```

- [ ] **Step 4: Implement** `apps/desktop/src/renderer/runFlow.ts`

```ts
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RunRequest } from '../main/runRequest.ts';
import type { RunEvent } from '../main/runs.ts';
import { createRun, recordSteps, updateRun, uploadScreenshot, type Project, type TestRow } from './data.ts';

export interface RunnerIpc {
  start(req: RunRequest): Promise<void>;
  onEvent(runId: string, cb: (e: RunEvent) => void): () => void;
}
export interface LiveStep { index: number; status: 'passed' | 'failed' | 'skipped'; error?: string; screenshotPath?: string; uploadFailed?: boolean }
export interface LiveRun { runId: string; status: 'running' | 'passed' | 'failed'; error?: string; steps: LiveStep[] }

type Done = Extract<RunEvent, { type: 'done' }>;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface RunParams {
  project: Project;
  test: TestRow;
  vars: Record<string, string>;
  headed: boolean;
  onUpdate?: (r: LiveRun) => void;
  heartbeatMs?: number;
}

/** Owns the DB side of one run (spec §6.5); main/runner only execute it. Resolves with the final state. */
export async function runInApp(db: SupabaseClient, ipc: RunnerIpc, p: RunParams): Promise<LiveRun> {
  const runId = await createRun(db, p.test.id);
  const live: LiveRun = { runId, status: 'running', steps: [] };
  const emit = () => p.onUpdate?.({ ...live, steps: live.steps.map((s) => ({ ...s })) });
  const now = () => new Date().toISOString();

  await updateRun(db, runId, { status: 'running', heartbeat_at: now() });
  emit();
  const beat = setInterval(() => void updateRun(db, runId, { heartbeat_at: now() }).catch(() => {}), p.heartbeatMs ?? 15_000);

  // Step writes run in order; a failed write is remembered, not thrown mid-run.
  let writes = Promise.resolve();
  let writeError: string | undefined;
  const write = (fn: () => Promise<void>) => {
    writes = writes.then(fn).catch((e) => {
      writeError ??= messageOf(e);
    });
  };

  try {
    let resolveDone!: (d: Done) => void;
    const done = new Promise<Done>((r) => (resolveDone = r));
    const off = ipc.onEvent(runId, (e) => {
      if (e.type === 'done') return resolveDone(e);
      const step: LiveStep = { index: e.index, status: e.status, error: e.error };
      live.steps.push(step);
      emit();
      write(async () => {
        if (e.screenshot) {
          try {
            step.screenshotPath = await uploadScreenshot(db, p.project.team_id, runId, e.index, e.screenshot);
          } catch {
            step.uploadFailed = true; // spec §7: run status unaffected; file stays in userData/runs
          }
          emit();
        }
        await recordSteps(db, runId, [{ index: e.index, status: e.status, error: e.error ?? null, screenshot_path: step.screenshotPath ?? null }]);
      });
    });

    let end: Done;
    try {
      await ipc.start({ runId, projectId: p.project.id, test: { title: p.test.title, steps: p.test.steps }, baseUrl: p.project.base_url, vars: p.vars, headed: p.headed });
      end = await done;
    } catch (e) {
      end = { type: 'done', status: 'failed', error: messageOf(e), durationMs: 0 };
    } finally {
      off();
    }

    await writes;
    const reported = new Set(live.steps.map((s) => s.index));
    const skipped: LiveStep[] = p.test.steps.map((_, index) => index).filter((i) => !reported.has(i)).map((index) => ({ index, status: 'skipped' }));
    live.steps.push(...skipped);
    await recordSteps(db, runId, skipped.map((s) => ({ index: s.index, status: 'skipped', error: null, screenshot_path: null })));

    live.status = end.status;
    live.error = end.error ?? (writeError && `Some results were not saved: ${writeError}`);
    await updateRun(db, runId, { status: end.status, error: end.error ?? null, duration_ms: end.durationMs });
    emit();
    return live;
  } finally {
    clearInterval(beat);
  }
}
```

- [ ] **Step 5: Run the test**

Run: `node scripts/with-supabase-env.mjs npx vitest run --config vitest.app.config.ts apps/desktop/src/renderer/runFlow.int.test.ts && npm run typecheck`
Expected: PASS (3). Typecheck is clean.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/renderer/data.ts apps/desktop/src/renderer/runFlow.ts apps/desktop/src/renderer/runFlow.int.test.ts
git commit -m "feat(desktop): record runs, steps and failure screenshots from the renderer"
```

---

### Task 5: Run UI, startup sweep and end-to-end run tests

**Files:**
- Create: `apps/desktop/src/renderer/RunsPanel.tsx`
- Modify: `apps/desktop/src/renderer/TestsPane.tsx` (the `TestsPane` function and the imports only; `TestEditor` is unchanged)
- Modify: `apps/desktop/src/renderer/Workspace.tsx`
- Modify: `apps/desktop/src/renderer/styles.css`
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes:
  - `runInApp`, `LiveRun`, `LiveStep` (Task 4)
  - `listRuns`, `listRunSteps`, `screenshotUrl`, `failInterruptedRuns`, `listVariables`, `getTest` (data.ts)
  - `window.e2e.runs` (Task 3)
  - `describeStep(step): string` from `@e2e-studio/steps`
- Produces (the accessible names the e2e relies on):
  - Buttons `Run all`, `Run <title>`, `Runs for <title>`, and checkbox `Show browser`.
  - Live status `role="status"` with the text `Running…` / `Run passed` / `Run failed[: error]`.
  - Each step `<li>` holds a mark with `aria-label` `passed` / `failed` / `skipped`.
  - Screenshot image alt `Failure screenshot for step <n>`.
  - History buttons whose text ends in `— passed` / `— failed`.

- [ ] **Step 1: Write the failing e2e tests.** In `apps/desktop/test/app.e2e.test.ts`:

Add these imports:

```ts
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename } from 'node:path';
```

(merge `readFile` into the existing `node:fs/promises` import, and `basename` into the existing `node:path` import).

Add module state next to `let userData: string;`:

```ts
let server: Server;
let fixtureUrl: string;
const fixtures = fileURLToPath(new URL('../../../packages/runner/test/fixtures/', import.meta.url));
```

At the start of `beforeAll`, add:

```ts
  server = createServer((req, res) => {
    const file = join(fixtures, basename(new URL(req.url ?? '/', 'http://x').pathname));
    readFile(file).then(
      (body) => res.writeHead(200, { 'content-type': 'text/html' }).end(body),
      () => res.writeHead(404).end(),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fixtureUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
```

In `afterAll`, after `await app?.close();`, add `server?.close();`.

Append these tests at the end of the `describe('desktop app', ...)` block. They continue the signed-in session with the team "Acme QA".

```ts
  it('runs a passing test against a real page with live per-step results', async () => {
    await page.getByLabel('Project name').fill('Fixture');
    await page.getByLabel('Base URL').fill(fixtureUrl);
    await page.getByRole('button', { name: 'Add project' }).click();
    await page.getByRole('heading', { name: 'Fixture' }).waitFor();

    await page.getByRole('tab', { name: 'Variables' }).click();
    await page.getByLabel('Variable name').fill('email');
    await page.getByLabel('Variable value').fill('qa@example.com');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await page.getByRole('cell', { name: 'qa@example.com' }).waitFor();
    await page.getByLabel('Secret name').fill('password');
    await page.getByLabel('Secret value').fill('hunter2-secret');
    await page.getByRole('button', { name: 'Add secret' }).click();
    await page.getByRole('button', { name: 'Delete secret password' }).waitFor();
    await page.getByRole('tab', { name: 'Tests' }).click();

    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Login works');
    await page.getByLabel('Step 1 url').fill('login.html');
    const add = async (n: number, action: string, fields: Record<string, string>) => {
      await page.getByRole('button', { name: 'Add step' }).click();
      await page.getByLabel(`Step ${n} action`).selectOption(action);
      for (const [f, v] of Object.entries(fields)) await page.getByLabel(`Step ${n} ${f}`).fill(v);
    };
    await add(2, 'fill', { target: 'Email', value: '{{email}}' });
    await add(3, 'fill', { target: 'Password', value: '{{password}}' });
    await add(4, 'click', { target: 'Login button' });
    await add(5, 'expectVisible', { target: 'Welcome heading' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('button', { name: 'Run Login works' }).click();
    await page.getByRole('status').filter({ hasText: 'Run passed' }).waitFor({ timeout: 45_000 });
    expect(await page.getByLabel('passed', { exact: true }).count()).toBe(5);
    await page.getByRole('button', { name: /— passed/ }).waitFor();
  });

  it('records a failing run with a redacted error and the failure screenshot', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Secret check');
    await page.getByLabel('Step 1 url').fill('login.html');
    await page.getByRole('button', { name: 'Add step' }).click();
    await page.getByLabel('Step 2 action').selectOption('expectText');
    await page.getByLabel('Step 2 target').fill('Email');
    await page.getByLabel('Step 2 value').fill('{{password}}');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('button', { name: 'Run Secret check' }).click();
    await page.getByRole('status').filter({ hasText: 'Run failed' }).waitFor({ timeout: 45_000 });
    expect(await page.content()).not.toContain('hunter2-secret');
    expect(await page.getByRole('status').textContent()).toContain('***');

    const shot = page.getByRole('img', { name: 'Failure screenshot for step 2' });
    await shot.waitFor();
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  });

  it('shows run history for a test', async () => {
    await page.getByRole('button', { name: 'Runs for Login works' }).click();
    await page.getByRole('button', { name: /— passed/ }).click();
    expect(await page.getByLabel('passed', { exact: true }).count()).toBe(5);
  });
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run test:app`
Expected: the new e2e tests fail on `Run Login works` not found. Earlier tests still pass.

- [ ] **Step 3: Create** `apps/desktop/src/renderer/RunsPanel.tsx`

```tsx
import { useEffect, useState } from 'react';
import { describeStep } from '@e2e-studio/steps';
import { listRuns, listRunSteps, screenshotUrl, type RunRow, type RunStepRow, type TestRow } from './data.ts';
import type { LiveRun } from './runFlow.ts';
import { db } from './supabase.ts';

const MARK = { passed: '✓', failed: '✗', skipped: '–' } as const;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type ShownStep = RunStepRow & { uploadFailed?: boolean };

export function RunsPanel({ test, live }: { test: TestRow; live: LiveRun | null }) {
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [openSteps, setOpenSteps] = useState<RunStepRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const finishedRun = live && live.status !== 'running' ? live.runId : null;

  useEffect(() => {
    let cancelled = false;
    listRuns(db, test.id)
      .then((r) => !cancelled && setRuns(r))
      .catch((e) => !cancelled && setError(messageOf(e)));
    return () => {
      cancelled = true;
    };
  }, [test.id, finishedRun]);

  useEffect(() => {
    setOpenSteps([]);
    if (!openRun) return;
    let cancelled = false;
    listRunSteps(db, openRun)
      .then((s) => !cancelled && setOpenSteps(s))
      .catch((e) => !cancelled && setError(messageOf(e)));
    return () => {
      cancelled = true;
    };
  }, [openRun]);

  return (
    <section aria-label={`Runs for ${test.title}`}>
      <h2>Runs: {test.title}</h2>
      {error && <p role="alert" className="error">{error}</p>}
      {live && (
        <>
          <p role="status">
            {live.status === 'running' ? 'Running…' : `Run ${live.status}`}
            {live.error ? `: ${live.error}` : ''}
          </p>
          <StepList
            test={test}
            steps={live.steps.map((s) => ({ index: s.index, status: s.status, error: s.error ?? null, screenshot_path: s.screenshotPath ?? null, uploadFailed: s.uploadFailed }))}
          />
        </>
      )}
      <h3>History</h3>
      {runs.length === 0 ? (
        <p className="muted">No runs yet.</p>
      ) : (
        <ul>
          {runs.map((r) => (
            <li key={r.id}>
              <button className="link" onClick={() => setOpenRun(r.id)}>
                {new Date(r.started_at).toLocaleString()}
                {r.duration_ms != null ? ` (${r.duration_ms} ms)` : ''} — {r.status}
              </button>
            </li>
          ))}
        </ul>
      )}
      {openRun && <StepList test={test} steps={openSteps} />}
    </section>
  );
}

// ponytail: history labels steps with the test's current steps; store step text on run_steps if edits make this misleading.
function StepList({ test, steps }: { test: TestRow; steps: ShownStep[] }) {
  return (
    <ol className="steps">
      {steps.map((s) => (
        <li key={s.index}>
          <span aria-label={s.status}>{MARK[s.status]}</span> {test.steps[s.index] ? describeStep(test.steps[s.index]) : `Step ${s.index + 1}`}
          {s.error && <p className="error">{s.error}</p>}
          {s.screenshot_path && <Screenshot path={s.screenshot_path} index={s.index} />}
          {s.uploadFailed && <p className="muted">Screenshot upload pending (kept on this computer)</p>}
        </li>
      ))}
    </ol>
  );
}

function Screenshot({ path, index }: { path: string; index: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    screenshotUrl(db, path)
      .then((u) => !cancelled && setUrl(u))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [path]);
  return url ? <img className="shot" src={url} alt={`Failure screenshot for step ${index + 1}`} /> : null;
}
```

- [ ] **Step 4: Update** `apps/desktop/src/renderer/TestsPane.tsx`. Replace the imports and the `TestsPane` function (everything above `function TestEditor`) with:

```tsx
import { useEffect, useState } from 'react';
import type { Step } from '@e2e-studio/steps';
import { deleteTest, getTest, listTests, listVariables, saveTest, type Project, type TestRow, type TestSummary } from './data.ts';
import { runInApp, type LiveRun } from './runFlow.ts';
import { RunsPanel } from './RunsPanel.tsx';
import { ACTIONS, changeAction, emptyStep, fieldsFor, setField, validateSteps, type Action } from './stepForm.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestsPane({ project }: { project: Project }) {
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [headed, setHeaded] = useState(false);
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<TestRow | null>(null);
  const [live, setLive] = useState<LiveRun | null>(null);

  const reload = () => listTests(db, project.id).then(setTests).catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void reload();
  }, [project.id]);

  async function run(ids: string[]) {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const vars = Object.fromEntries((await listVariables(db, project.id)).map((v) => [v.key, v.value]));
      for (const id of ids) {
        const test = await getTest(db, id);
        setSelected(test);
        setLive(null);
        await runInApp(db, window.e2e.runs, { project, test, vars, headed, onUpdate: setLive });
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setRunning(false);
    }
  }

  async function showRuns(id: string) {
    try {
      setLive(null);
      setSelected(await getTest(db, id));
    } catch (e) {
      setError(messageOf(e));
    }
  }

  if (editing) {
    return (
      <TestEditor
        projectId={project.id}
        testId={editing === 'new' ? null : editing}
        onDone={() => {
          setEditing(null);
          void reload();
        }}
      />
    );
  }

  return (
    <>
      <section>
        <div className="row">
          <h2>Tests</h2>
          <span className="spacer" />
          <label className="row">
            <input type="checkbox" checked={headed} onChange={(e) => setHeaded(e.target.checked)} /> Show browser
          </label>
          <button disabled={running || tests.length === 0} onClick={() => void run(tests.map((t) => t.id))}>Run all</button>
          <button className="primary" onClick={() => setEditing('new')}>New test</button>
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {tests.length === 0 ? (
          <p className="muted">No tests yet.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Title</th><th>Status</th><th>Source</th><th /></tr>
            </thead>
            <tbody>
              {tests.map((t) => (
                <tr key={t.id}>
                  <td><button className="link" onClick={() => setEditing(t.id)}>{t.title}</button></td>
                  <td>{t.status}</td>
                  <td>{t.source}</td>
                  <td className="row">
                    <button aria-label={`Run ${t.title}`} disabled={running} onClick={() => void run([t.id])}>Run</button>
                    <button aria-label={`Runs for ${t.title}`} onClick={() => void showRuns(t.id)}>Runs</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {selected && <RunsPanel key={selected.id} test={selected} live={live} />}
    </>
  );
}
```

The existing e2e locates the saved test with `getByRole('row', { name: /Login page loads/ })` and the button `Login page loads`. Both still match: the title button's name is unchanged, and the new buttons carry their own `aria-label`s.

- [ ] **Step 5: Startup sweep and local sign-out in** `apps/desktop/src/renderer/Workspace.tsx`

In the import from `./data.ts`, add `failInterruptedRuns`. Replace the first `useEffect`:

```tsx
  useEffect(() => {
    void loadTeams();
    // Spec §7: runs this user left running when the app last quit become "failed: interrupted".
    void failInterruptedRuns(db).catch(() => {});
  }, []);
```

Change the sign-out button to `onClick={() => void db.auth.signOut({ scope: 'local' })}` (sign out this device only).

- [ ] **Step 6: Append to** `apps/desktop/src/renderer/styles.css`

```css
.steps { padding-left: 1.5rem; }
.steps li { margin: 0.25rem 0; }
.shot { display: block; max-width: 100%; margin-top: 0.5rem; border: 1px solid #ccc; }
```

- [ ] **Step 7: Run everything**

Run: `npm run test:app && npm test && npm run typecheck`
Expected:
- `test:app` passes 26: 14 integration (11 + 3) and 12 e2e (9 + 3).
- Unit tests pass (44).
- Typecheck is clean.

If the runs fail with a browser launch error, check Chrome: the runner falls back to installed Google Chrome on macOS 13.

- [ ] **Step 8: Commit**

```bash
git add apps/desktop/src/renderer apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): run tests from the app with live steps, screenshots and history"
```

---

### Task 6: Store the login session encrypted on disk

**Files:**
- Modify: `apps/desktop/src/main/main.ts`
- Modify: `apps/desktop/src/main/preload.ts`
- Modify: `apps/desktop/src/renderer/supabase.ts`
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes:
  - `createSecretStore(file, cipher)` (Plan 3a). Its `get/set/remove` already does atomic `0600` writes, validates names (`^[A-Za-z0-9_.-]+$`, so `sb-127-auth-token` passes) and caps values at 64 KiB.
  - The `handle()` guard (Task 3)
- Produces: `window.e2e.auth: { getItem(key): Promise<string | null>; setItem(key, value): Promise<void>; removeItem(key): Promise<void> }`. This is the supabase-js async storage interface.

- [ ] **Step 1: Write the failing e2e test.** In `apps/desktop/test/app.e2e.test.ts`, insert right after the `'signs out and back in'` test:

```ts
  it('keeps the session encrypted on disk, not in localStorage, across a reload', async () => {
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('auth-token')))).toEqual([]);
    const onDisk = readFileSync(join(userData, 'auth.json'), 'utf8');
    expect(onDisk).not.toContain('access_token');
    expect(onDisk).not.toContain(email);
    await page.reload();
    await page.getByRole('button', { name: 'Sign out' }).waitFor();
  });
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run test:app`
Expected: this test fails with ENOENT for `auth.json`.

- [ ] **Step 3: Main handlers.** In `apps/desktop/src/main/main.ts`, inside `app.whenReady().then(...)`, after `const secrets = ...`, add:

```ts
  // supabase-js session storage, encrypted like secrets. One fixed slot: the store is keyed by a UUID.
  const AUTH_SLOT = '00000000-0000-4000-8000-000000000000';
  const auth = createSecretStore(join(app.getPath('userData'), 'auth.json'), cipher);
```

Next to the other `handle(...)` calls, add:

```ts
  handle('auth:get', (_e, key) => auth.get(AUTH_SLOT)[key as string] ?? null);
  handle('auth:set', (_e, key, value) => auth.set(AUTH_SLOT, key as string, value as string));
  handle('auth:remove', (_e, key) => auth.remove(AUTH_SLOT, key as string));
```

- [ ] **Step 4: Preload.** In `apps/desktop/src/main/preload.ts`, add to `api`:

```ts
  auth: {
    getItem: (key: string) => ipcRenderer.invoke('auth:get', key) as Promise<string | null>,
    setItem: (key: string, value: string) => ipcRenderer.invoke('auth:set', key, value) as Promise<void>,
    removeItem: (key: string) => ipcRenderer.invoke('auth:remove', key) as Promise<void>,
  },
```

- [ ] **Step 5: Use it.** In `apps/desktop/src/renderer/supabase.ts`, replace the last line with:

```ts
// Session lives in main's safeStorage-encrypted auth.json, not in renderer localStorage (Plan 3a ruling).
export const db = createClient(url, anonKey, { auth: { storage: window.e2e.auth } });
```

- [ ] **Step 6: Run everything**

Run: `npm run test:app && npm test && npm run typecheck`
Expected: `test:app` passes 27 (14 int + 13 e2e). Unit tests pass (44). Typecheck is clean.

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/src apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): keep the Supabase session in safeStorage instead of localStorage"
```

---

### Task 7: Spec and follow-ups

**Files:**
- Modify: `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`
- Create: `docs/superpowers/plans/2026-11-28-plan-3b-followups.md`

- [ ] **Step 1: Update the spec.**

In §3, replace the paragraph starting "As of Plan 3a the Supabase session lives in the renderer" with:

```markdown
The Supabase session lives in the renderer (supabase-js) and is persisted through a preload storage adapter into main's `safeStorage`-encrypted `auth.json`. Main and the runner never hold a Supabase token: the runner `utilityProcess` posts step events to main; main redacts secret values and forwards them to the renderer, which writes `runs` / `run_steps` and uploads the failure screenshot. Every IPC handler rejects calls from frames other than the app's own renderer.
```

In the §3 diagram, change the runner line to:

```
 └─ utilityProcess: runner ....... Playwright; step events → main → renderer → Supabase
```

In §6.5, replace the code block's first line and the `UI:` line with:

```
Run ─► renderer: insert runs (queued → running) ─► main: validate, merge local secrets ─► utilityProcess(runner)
UI: step events over IPC → live ✓ / ✗ (Realtime view for teammates: deferred)
```

Also in §6.5, after "Tests run sequentially.", add:

```markdown
Runs and run steps are writable only by the user who started them (RLS); teammates can read them.
```

- [ ] **Step 2: Write** `docs/superpowers/plans/2026-11-28-plan-3b-followups.md`

```markdown
# Plan 3b follow-ups

## Deferred from the spec
- Realtime subscription so teammates see a run live (§6.5); today only the runner's own window is live.
- Offline queue for run results (§7) and retry of "upload pending" screenshots (files stay in userData/runs/<runId>).
- "Run till here" / "Try run" from the editor for unsaved steps (§6.3), and running a selection (§6.5).
- "Download browser" action when neither bundled Chromium nor Chrome is available (§7).
- Per-test timeout setting (§7).
- Invite / leave-team UI, last-owner guard, uniform add_team_member response (Plan 2 follow-ups).
- Google auth (§2).

## Security / packaging (carried from Plan 3a §(c))
- `{{secret}}` exfiltration via goto URLs written by a teammate: confine secrets to fill/press values or to base_url's origin.
- Electron fuses, single-instance lock, permission handler, CSP derived from VITE_SUPABASE_URL, Linux basic_text backend.
- Packaged build must ship Playwright (dist/runner.cjs requires it from node_modules).

## Minors
- Heartbeat uses the client clock while the sweep uses server now(); skew > 60s across devices could fail a live run on another device.
- History labels steps with the test's current steps.
- Runner-crash done event reports durationMs 0.
- Users must sign in once after upgrading from 3a (session moved out of localStorage); the old localStorage entry is left behind.
```

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers
git commit -m "docs: Plan 3b architecture in spec; follow-ups"
```

---

## Final verification (after all tasks)

Run: `npm test && npm run typecheck && npm run test:fn && supabase test db && npm run test:app`
Expected:
- Unit tests: 44
- Deno: 23
- pgTAP: 41 (32 + 9)
- `test:app`: 27
