# Plan 5: Editor Try-Run, Run Selection, Step Timeout and Runner Watchdog, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the "editor + runs" follow-ups from Plans 1–4.
- **Try run and Run till here:** run the editor's unsaved steps, all of them or steps 1..n, with live ✓/✗ and the failure screenshot.
- **Run selected:** run a chosen set of tests.
- **Step timeout:** an optional step timeout per test (spec §7).
- **Watchdog:** main kills a runner that never finishes.
- **Placeholder check:** the editor rejects malformed `{{…}}` placeholders.

**Architecture:**
- **Try run:** goes through the existing `runs:start` IPC and runner `utilityProcess`, but writes nothing to Supabase. It is a scratch run, kept out of history. The failure screenshot is shown from the IPC bytes as a `blob:` URL.
- **Step timeout:** a nullable `tests.timeout_ms` column. It travels as `RunRequest.timeoutMs` → `WorkerRequest.timeoutMs` → `runTest({ timeoutMs })`, which the runner already supports.
- **Watchdog:** a timer in main's run host, set to the sum over steps (a `wait` step counts its `ms`, any other step 2 × timeout) plus 60s.

**Tech Stack:** Electron 45 `utilityProcess`, React 19, supabase-js 2, Zod 4, Vitest 5 (fake timers), pgTAP, Playwright `_electron`.

**Spec:** `docs/superpowers/specs/2026-11-27-e2e-studio-design.md` §6.3, §6.5 and §7. Also read:
- `docs/superpowers/plans/2026-11-28-plan-3b-followups.md`: the "Run till here", per-test timeout and watchdog lines;
- `docs/superpowers/plans/2026-11-28-plan-3a-followups.md` §(e): the leftover `{{` check;
- `docs/superpowers/plans/2026-11-27-plan-1-followups.md`: m1 (one step can take up to 2 × timeout) and T2 (malformed `{{ a b }}`).

## Global Constraints

- TypeScript strict and ESM everywhere. Workspace imports use explicit `.ts` specifiers.
- No new third-party dependencies.
- The renderer stays `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. No new IPC channel: try-run reuses `window.e2e.runs`. Main validates every request field with Zod.
- Secret values never reach the renderer, Supabase or runner events; main still redacts errors. A try run writes nothing to Supabase, so it adds no screenshot upload and no run row.
- Default step timeout stays 10s. A test's `timeout_ms` is `null` (the default) or 1000–120000.
- Tests run sequentially. Main still allows one run at a time, try runs included.
- No test calls Claude.
- Every task ends with these passing: `npm test`, `npm run typecheck`, and the task's own suite (`supabase test db` for Task 2; `npm run test:app` for Tasks 2, 4 and 5).
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Deliberately out of scope** (record in `docs/superpowers/plans/2026-11-28-plan-5-followups.md`, Task 6):
- the Realtime live view;
- the offline queue;
- the "Download browser" action;
- packaging and hardening;
- `{{secret}}` confinement;
- team management UI;
- heartbeat `backgroundThrottling`;
- storing step text on `run_steps`.

---

## File map

| File | Responsibility |
|---|---|
| `packages/steps/src/vars.ts` (+ test) | `hasMalformedPlaceholder` |
| `apps/desktop/src/renderer/stepForm.ts` (+ test) | Malformed-placeholder errors in `validateSteps`; `parseTimeout` |
| `supabase/migrations/20261129000000_test_timeout.sql`, `supabase/tests/timeout_test.sql` | `tests.timeout_ms` |
| `apps/desktop/src/renderer/data.ts` (+ int test) | `timeout_ms` on `TestRow`, `timeoutMs` on `saveTest` |
| `apps/desktop/src/main/runRequest.ts` (+ test) | `timeoutMs` in schema; `runBudgetMs` |
| `packages/runner/src/worker.ts` | `WorkerRequest.timeoutMs` |
| `apps/desktop/src/main/runs.ts` (+ test) | Pass `timeoutMs`; watchdog |
| `apps/desktop/src/renderer/runFlow.ts` (+ `runFlow.test.ts`, int test) | `tryRun`; `runInApp` passes `timeoutMs`; shared `skippedAfter` |
| `apps/desktop/src/renderer/TestEditor.tsx` | Editor moved out of TestsPane; timeout field, Show browser, Try run, Run till here, result marks |
| `apps/desktop/src/renderer/TestsPane.tsx` | Selection checkboxes, Run selected |
| `apps/desktop/test/app.e2e.test.ts` | Try run, placeholder check + timeout persistence, Run selected |
| spec, `2026-11-28-plan-5-followups.md` | Docs |

---

### Task 1: Malformed-placeholder check and timeout parsing

**Files:**
- Modify: `packages/steps/src/vars.ts`
- Modify: `packages/steps/src/vars.test.ts`
- Modify: `apps/desktop/src/renderer/stepForm.ts`
- Modify: `apps/desktop/src/renderer/stepForm.test.ts`

**Interfaces:**
- Produces:
  - `hasMalformedPlaceholder(s: string): boolean`. It is true when `{{` or `}}` remains after every well-formed `{{name}}` is removed. Exported from `@e2e-studio/steps`.
  - `validateSteps(title, steps)`. In addition to schema errors, it returns `Step <n> <field>: malformed {{…}} placeholder` for each string field that has one. Schema errors come first; placeholder errors are checked only once the schema passes.
  - `parseTimeout(raw: string): { ok: true; ms: number | null } | { ok: false; error: string }`.
    - An empty or blank input gives `ms: null`.
    - Otherwise seconds from 1 to 120 give `Math.round(seconds * 1000)`.
    - Anything else gives the error `Step timeout must be between 1 and 120 seconds`.

- [ ] **Step 1: Write the failing tests.** Append to `packages/steps/src/vars.test.ts`, adding `hasMalformedPlaceholder` to the import from `./vars.ts`:

```ts
describe('hasMalformedPlaceholder', () => {
  it('accepts plain text and well-formed placeholders', () => {
    expect(hasMalformedPlaceholder('hello')).toBe(false);
    expect(hasMalformedPlaceholder('{{email}} and {{ base.path }}')).toBe(false);
  });
  it('flags leftovers the {{var}} syntax cannot use', () => {
    expect(hasMalformedPlaceholder('{{ bad name }}')).toBe(true);
    expect(hasMalformedPlaceholder('{{}}')).toBe(true);
    expect(hasMalformedPlaceholder('a}}b')).toBe(true);
    expect(hasMalformedPlaceholder('{{email')).toBe(true);
  });
});
```

Append to `apps/desktop/src/renderer/stepForm.test.ts`, adding `parseTimeout` to the import from `./stepForm.ts`:

```ts
describe('validateSteps placeholders', () => {
  it('rejects malformed placeholders with the step and field', () => {
    const r = validateSteps('T', [
      { action: 'goto', url: 'login' },
      { action: 'fill', target: 'Email', value: '{{ bad name }}' },
    ]);
    expect(r).toEqual({ ok: false, errors: ['Step 2 value: malformed {{…}} placeholder'] });
  });
  it('accepts well-formed placeholders', () => {
    expect(validateSteps('T', [{ action: 'fill', target: 'Email', value: '{{email}}' }]).ok).toBe(true);
  });
});

describe('parseTimeout', () => {
  it('maps blank to the default and seconds to ms', () => {
    expect(parseTimeout('')).toEqual({ ok: true, ms: null });
    expect(parseTimeout('  ')).toEqual({ ok: true, ms: null });
    expect(parseTimeout('2')).toEqual({ ok: true, ms: 2000 });
    expect(parseTimeout('1.5')).toEqual({ ok: true, ms: 1500 });
    expect(parseTimeout('120')).toEqual({ ok: true, ms: 120_000 });
  });
  it('rejects out-of-range or non-numeric input', () => {
    for (const raw of ['0', '0.5', '121', 'abc', '-3']) {
      expect(parseTimeout(raw)).toEqual({ ok: false, error: 'Step timeout must be between 1 and 120 seconds' });
    }
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run packages/steps/src/vars.test.ts apps/desktop/src/renderer/stepForm.test.ts`
Expected: FAIL (`hasMalformedPlaceholder` / `parseTimeout` not exported).

- [ ] **Step 3: Implement**
  - In `packages/steps/src/vars.ts`, below the `VAR` constant, add:

```ts
/** True when `{{` or `}}` is left after removing every well-formed `{{name}}` (e.g. `{{ a b }}`, `{{}}`). */
export const hasMalformedPlaceholder = (s: string) => /\{\{|\}\}/.test(s.replace(VAR, ''));
```

  - In `apps/desktop/src/renderer/stepForm.ts`, change the steps import to:

```ts
import { hasMalformedPlaceholder, StepSchema, TestCaseSchema, type Step, type TestCase } from '@e2e-studio/steps';
```

  - Replace `validateSteps` with:

```ts
export function validateSteps(title: string, steps: Step[]): { ok: true; test: TestCase } | { ok: false; errors: string[] } {
  const r = TestCaseSchema.safeParse({ title: title.trim(), steps });
  if (!r.success) {
    return { ok: false, errors: r.error.issues.map((i) => (i.path.length ? `${label(i.path)}: ${i.message}` : i.message)) };
  }
  const bad = r.data.steps.flatMap((s, i) =>
    Object.entries(s)
      .filter(([k, v]) => k !== 'action' && typeof v === 'string' && hasMalformedPlaceholder(v))
      .map(([k]) => `Step ${i + 1} ${k}: malformed {{…}} placeholder`),
  );
  return bad.length ? { ok: false, errors: bad } : { ok: true, test: r.data };
}

const TIMEOUT_ERROR = 'Step timeout must be between 1 and 120 seconds';

/** Editor "Step timeout (seconds)": blank = runner default (10s). */
export function parseTimeout(raw: string): { ok: true; ms: number | null } | { ok: false; error: string } {
  if (raw.trim() === '') return { ok: true, ms: null };
  const s = Number(raw);
  return Number.isFinite(s) && s >= 1 && s <= 120 ? { ok: true, ms: Math.round(s * 1000) } : { ok: false, error: TIMEOUT_ERROR };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run packages/steps/src/vars.test.ts apps/desktop/src/renderer/stepForm.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/steps/src/vars.ts packages/steps/src/vars.test.ts apps/desktop/src/renderer/stepForm.ts apps/desktop/src/renderer/stepForm.test.ts
git commit -m "feat: reject malformed {{placeholders}}; parse the step timeout setting

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Per-test step timeout, end to end

**Files:**
- Create: `supabase/migrations/20261129000000_test_timeout.sql`
- Create: `supabase/tests/timeout_test.sql`
- Modify: `apps/desktop/src/renderer/data.ts`
- Modify: `apps/desktop/src/renderer/data.int.test.ts`
- Modify: `apps/desktop/src/main/runRequest.ts`
- Modify: `apps/desktop/src/main/runRequest.test.ts`
- Modify: `packages/runner/src/worker.ts`
- Modify: `apps/desktop/src/main/runs.ts` (the `work` object only; the watchdog is Task 3)
- Modify: `apps/desktop/src/renderer/runFlow.ts` (the `runInApp` start call only)
- Modify: `apps/desktop/src/renderer/runFlow.int.test.ts`

**Interfaces:**
- Consumes: `runTest(test, { timeoutMs })`, which already exists in `packages/runner/src/run.ts`. `runForWorker` spreads the request into `runTest`'s options.
- Produces:
  - Column `tests.timeout_ms integer null check (timeout_ms between 1000 and 120000)`.
  - `TestRow.timeout_ms: number | null`. `getTest` selects it.
  - `SaveTestInput.timeoutMs?: number | null`.
    - On insert it is stored, and undefined becomes `null`.
    - On update it is written only when it is not `undefined`.
  - `RunRequestSchema.timeoutMs`: optional, an integer from 1000 to 120000. It is the same as `WorkerRequest.timeoutMs?: number`.
  - `runInApp` sends `timeoutMs: test.timeout_ms ?? undefined`.

- [ ] **Step 1: Write the failing tests.** Create `supabase/tests/timeout_test.sql`:

```sql
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select has_column('public', 'tests', 'timeout_ms', 'tests.timeout_ms exists');
select col_is_null('public', 'tests', 'timeout_ms', 'timeout_ms is optional');
select col_has_check('public', 'tests', 'timeout_ms', 'timeout_ms is range-checked');

select * from finish();
rollback;
```

  Append to the `describe('test cases')` block in `apps/desktop/src/renderer/data.int.test.ts`:

```ts
  it('stores a step timeout and keeps it when an update leaves it out', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'T', steps: [{ action: 'goto', url: 'a' }], status: 'draft', timeoutMs: 5000 });
    expect((await getTest(db, id)).timeout_ms).toBe(5000);
    await saveTest(db, { id, projectId, title: 'T2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect((await getTest(db, id)).timeout_ms).toBe(5000);
    await saveTest(db, { id, projectId, title: 'T3', steps: [{ action: 'goto', url: 'a' }], status: 'saved', timeoutMs: null });
    expect((await getTest(db, id)).timeout_ms).toBeNull();
  });
```

  Append to `apps/desktop/src/main/runRequest.test.ts`. It reuses the file's existing `valid` request object.

```ts
describe('RunRequestSchema timeoutMs', () => {
  it('accepts no timeout or 1000–120000 ms', () => {
    expect(RunRequestSchema.safeParse(valid).success).toBe(true);
    expect(RunRequestSchema.safeParse({ ...valid, timeoutMs: 2000 }).success).toBe(true);
  });
  it('rejects out-of-range or fractional timeouts', () => {
    for (const timeoutMs of [999, 120_001, 1500.5]) {
      expect(RunRequestSchema.safeParse({ ...valid, timeoutMs }).success).toBe(false);
    }
  });
});
```

  In `apps/desktop/src/renderer/runFlow.int.test.ts`, in the first `it` (records live steps…), extend the `ipc.lastReq` assertion's object with `timeoutMs: undefined`. Then add:

```ts
  it('sends the test step timeout to the runner', async () => {
    const { db, project, test } = await setup();
    const ipc = fakeIpc([{ type: 'done', status: 'passed', durationMs: 1 }]);
    await runInApp(db, ipc, { project, test: { ...test, timeout_ms: 3000 }, vars: {}, headed: false });
    expect(ipc.lastReq).toMatchObject({ timeoutMs: 3000 });
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run apps/desktop/src/main/runRequest.test.ts`, then `supabase test db`.
Expected: FAIL (fractional and out-of-range timeouts are accepted because the key is unknown; the `timeout_ms` column is missing).

- [ ] **Step 3: Implement.** Create `supabase/migrations/20261129000000_test_timeout.sql`:

```sql
-- Spec §7: optional per-test step timeout; null = runner default (10s).
alter table public.tests
  add column timeout_ms integer check (timeout_ms between 1000 and 120000);
```

  Apply it locally with `supabase migration up`. If that is not available in this CLI version, use `supabase db reset`.

  In `apps/desktop/src/renderer/data.ts`:
  - Change `TestRow` to `export interface TestRow extends TestSummary { project_id: string; steps: Step[]; timeout_ms: number | null }`.
  - In `getTest`, select `'id, project_id, title, status, source, updated_at, steps, timeout_ms'`.
  - Add `timeoutMs?: number | null;` to `SaveTestInput`, with the doc comment `/** Step timeout in ms; null = default. Left out on update = unchanged. */`.
  - In `saveTest`, change the update payload to `{ title: test.title, steps: test.steps, status: input.status, ...(input.timeoutMs !== undefined && { timeout_ms: input.timeoutMs }) }`.
  - In `saveTest`, add `timeout_ms: input.timeoutMs ?? null` to the insert payload.

  In `apps/desktop/src/main/runRequest.ts`, add to the `RunRequestSchema` object, after `headed: z.boolean(),`:

```ts
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
```

  In `packages/runner/src/worker.ts`, add `timeoutMs?: number;` to `WorkerRequest`.

  In `apps/desktop/src/main/runs.ts`, add `timeoutMs: req.timeoutMs,` to the `work: WorkerRequest` object.

  In `apps/desktop/src/renderer/runFlow.ts`, in `runInApp`'s `ipc.start({...})` call, add `timeoutMs: p.test.timeout_ms ?? undefined`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test && npm run typecheck && supabase test db && npm run test:app`
Expected: PASS. pgTAP now reports 44 tests (41 + 3).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261129000000_test_timeout.sql supabase/tests/timeout_test.sql apps/desktop/src packages/runner/src/worker.ts
git commit -m "feat: per-test step timeout from the database to the runner

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Runner watchdog in main

**Files:**
- Modify: `apps/desktop/src/main/runRequest.ts`
- Modify: `apps/desktop/src/main/runRequest.test.ts`
- Modify: `apps/desktop/src/main/runs.ts`
- Modify: `apps/desktop/src/main/runs.test.ts`

**Interfaces:**
- Consumes: `RunRequest.timeoutMs` (Task 2).
- Produces:
  - `runBudgetMs(steps: Step[], timeoutMs = 10_000): number`, defined as `60_000 + Σ(wait ? ms : 2 × timeoutMs)`. The factor of 2 is Plan 1 m1: target resolution and the action each get the full timeout.
  - The run host arms a timer with that budget when it forks. If the timer fires before `done` or `exit`:
    - it sends `{ type: 'done', status: 'failed', error: 'Run timed out after <s>s', durationMs: budget }`, where s is `Math.round(budget / 1000)`;
    - it kills the child and frees the slot;
    - later messages and the exit are ignored.
  - Every finish path clears the timer: done, crash exit and a failed start.

- [ ] **Step 1: Write the failing tests.** Append to `apps/desktop/src/main/runRequest.test.ts`, adding `runBudgetMs` to the import from `./runRequest.ts`:

```ts
describe('runBudgetMs', () => {
  it('allows two timeouts per step, the full wait for wait steps, plus a minute', () => {
    expect(runBudgetMs([{ action: 'goto', url: 'a' }])).toBe(80_000);
    expect(runBudgetMs([{ action: 'goto', url: 'a' }, { action: 'wait', ms: 5000 }], 2000)).toBe(69_000);
  });
});
```

Append inside `describe('createRunHost')` in `apps/desktop/src/main/runs.test.ts`:

```ts
  it('kills a runner that never finishes and frees the slot', () => {
    vi.useFakeTimers();
    try {
      start(1);
      vi.advanceTimersByTime(79_999);
      expect(sender.send).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(sender.send).toHaveBeenCalledWith('runs:event', req(1).runId, {
        type: 'done',
        status: 'failed',
        error: 'Run timed out after 80s',
        durationMs: 80_000,
      });
      expect(children[0].kill).toHaveBeenCalled();
      children[0].emit('exit', null);
      children[0].emit('message', done);
      expect(sender.send).toHaveBeenCalledTimes(1);
      expect(() => start(2)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not time out a run that finished', () => {
    vi.useFakeTimers();
    try {
      start(1);
      children[0].emit('message', done);
      vi.advanceTimersByTime(200_000);
      expect(sender.send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes the per-test timeout to the runner and sizes the budget with it', () => {
    vi.useFakeTimers();
    try {
      host.start(sender as never, { ...req(1), timeoutMs: 2000 });
      expect(children[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 2000 }));
      vi.advanceTimersByTime(64_000);
      expect(sender.send).toHaveBeenCalledWith('runs:event', req(1).runId, expect.objectContaining({ error: 'Run timed out after 64s' }));
    } finally {
      vi.useRealTimers();
    }
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run apps/desktop/src/main/runRequest.test.ts apps/desktop/src/main/runs.test.ts`
Expected: FAIL (`runBudgetMs` not exported; no timeout event).

- [ ] **Step 3: Implement.**
  - In `apps/desktop/src/main/runRequest.ts`, add `type Step` to the import from `@e2e-studio/steps`, and append:

```ts
/** Watchdog budget: each step may take 2 × timeout (target resolution + action, Plan 1 m1); wait steps take their ms; plus a minute for launch. */
export const runBudgetMs = (steps: Step[], timeoutMs = 10_000) =>
  60_000 + steps.reduce((n, s) => n + (s.action === 'wait' ? s.ms : 2 * timeoutMs), 0);
```

  - Replace the body of `start` in `apps/desktop/src/main/runs.ts`, and import `runBudgetMs` with the other `./runRequest.ts` imports:

```ts
    start(sender: WebContents, raw: unknown): void {
      const req = RunRequestSchema.parse(raw);
      if (active) throw new Error('A run is already in progress');
      const secrets = opts.getSecrets(req.projectId);
      const send = (e: RunEvent) => {
        if (!sender.isDestroyed()) sender.send('runs:event', req.runId, e);
      };

      active = true;
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        finished = true;
        active = false;
        clearTimeout(timer);
      };
      let forked: ReturnType<typeof utilityProcess.fork> | undefined;
      try {
        const child = (forked = utilityProcess.fork(opts.runnerPath, [], { serviceName: 'E2E runner' }));
        // Watchdog: a runner that neither posts done nor exits would leave "Running…" forever.
        const budget = runBudgetMs(req.test.steps, req.timeoutMs);
        timer = setTimeout(() => {
          if (finished) return;
          finish();
          send({ type: 'done', status: 'failed', error: `Run timed out after ${Math.round(budget / 1000)}s`, durationMs: budget });
          child.kill();
        }, budget);
        child.on('message', (e: WorkerEvent) => {
          if (finished) return;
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
          finish();
          send({ type: 'done', status: e.status, error: redact(e.error, secrets), durationMs: e.durationMs });
          child.kill();
        });
        child.on('exit', (code) => {
          if (finished) return;
          finish();
          send({ type: 'done', status: 'failed', error: `Runner crashed (exit code ${code})`, durationMs: 0 });
        });

        const work: WorkerRequest = {
          test: req.test,
          baseUrl: req.baseUrl,
          vars: mergeVars(req.vars, secrets),
          headless: !req.headed,
          outDir: join(opts.runsDir, req.runId),
          timeoutMs: req.timeoutMs,
        };
        child.postMessage(work);
      } catch (err) {
        finish();
        forked?.kill();
        throw err;
      }
    },
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run apps/desktop/src/main && npm test && npm run typecheck`
Expected: PASS. The five existing run-host tests also still pass.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/runRequest.ts apps/desktop/src/main/runRequest.test.ts apps/desktop/src/main/runs.ts apps/desktop/src/main/runs.test.ts
git commit -m "feat(desktop): kill a runner that never finishes (watchdog)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `tryRun`, a run of unsaved steps with no database writes

**Files:**
- Modify: `apps/desktop/src/renderer/runFlow.ts`
- Create: `apps/desktop/src/renderer/runFlow.test.ts`

**Interfaces:**
- Consumes:
  - `RunnerIpc` (`window.e2e.runs`);
  - `RunRequest.timeoutMs` (Task 2);
  - `Project` and `Step`.
- Produces:
  - `LiveStep.screenshotUrl?: string`: a `blob:` URL for the failure screenshot, set by `tryRun` only.
  - `interface TryRunParams { project: Project; title: string; steps: Step[]; vars: Record<string, string>; headed: boolean; timeoutMs?: number; onUpdate?: (r: LiveRun) => void }`.
  - `tryRun(ipc: RunnerIpc, p: TryRunParams): Promise<LiveRun>`.
    - It uses a fresh `crypto.randomUUID()` run id and makes no Supabase calls.
    - It emits `running` first.
    - Unreported steps are filled as `skipped`.
    - A refused start becomes `failed` with the error message.
  - `skippedAfter(reported: LiveStep[], count: number): LiveStep[]`. This is shared with `runInApp`.

- [ ] **Step 1: Write the failing test.** Create `apps/desktop/src/renderer/runFlow.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import type { Step } from '@e2e-studio/steps';
import type { RunEvent } from '../main/runs.ts';
import type { Project } from './data.ts';
import { tryRun, type RunnerIpc } from './runFlow.ts';

const project: Project = { id: '1c8e7c4f-5b2a-4d3f-8e6b-2a3b4c5d6e7f', team_id: 't', name: 'Web', base_url: 'http://127.0.0.1:3000/' };
const steps: Step[] = [
  { action: 'goto', url: 'login' },
  { action: 'click', target: 'Login button' },
  { action: 'expectVisible', target: 'Welcome heading' },
];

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

describe('tryRun', () => {
  it('runs unsaved steps, keeps the failure screenshot local and fills skipped steps', async () => {
    const ipc = fakeIpc([
      { type: 'step', index: 0, status: 'passed' },
      { type: 'step', index: 1, status: 'failed', error: 'No element', screenshot: new Uint8Array([137, 80, 78, 71]) },
      { type: 'done', status: 'failed', error: 'No element', durationMs: 5 },
    ]);
    const updates: string[] = [];
    const live = await tryRun(ipc, { project, title: 'Draft', steps, vars: { email: 'a' }, headed: true, timeoutMs: 2000, onUpdate: (r) => updates.push(r.status) });

    expect(ipc.lastReq).toMatchObject({
      runId: live.runId,
      projectId: project.id,
      test: { title: 'Draft', steps },
      baseUrl: project.base_url,
      vars: { email: 'a' },
      headed: true,
      timeoutMs: 2000,
    });
    expect(live.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(live).toMatchObject({ status: 'failed', error: 'No element' });
    expect(live.steps.map((s) => s.status)).toEqual(['passed', 'failed', 'skipped']);
    expect(live.steps[1].screenshotUrl).toMatch(/^blob:/);
    expect(updates[0]).toBe('running');
    expect(updates.at(-1)).toBe('failed');
  });

  it('reports a refused start as a failed try run', async () => {
    const live = await tryRun(fakeIpc([], 'A run is already in progress'), { project, title: 'Draft', steps, vars: {}, headed: false });
    expect(live).toMatchObject({ status: 'failed', error: 'A run is already in progress' });
    expect(live.steps.map((s) => s.status)).toEqual(['skipped', 'skipped', 'skipped']);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run apps/desktop/src/renderer/runFlow.test.ts`
Expected: FAIL (`tryRun` is not exported).

- [ ] **Step 3: Implement** in `apps/desktop/src/renderer/runFlow.ts`.
  - Add `import type { Step } from '@e2e-studio/steps';`.
  - Change `LiveStep` to:

```ts
export interface LiveStep {
  index: number;
  status: 'passed' | 'failed' | 'skipped';
  error?: string;
  screenshotPath?: string;
  uploadFailed?: boolean;
  /** Try runs only: the failure screenshot as a local blob: URL (never uploaded). */
  screenshotUrl?: string;
}
```

  - Add above `runInApp`:

```ts
/** Steps the runner never reported (after a failure or a refused start). */
export const skippedAfter = (reported: LiveStep[], count: number): LiveStep[] => {
  const seen = new Set(reported.map((s) => s.index));
  return Array.from({ length: count }, (_, index) => index)
    .filter((i) => !seen.has(i))
    .map((index) => ({ index, status: 'skipped' }));
};
```

  - In `runInApp`, replace the two lines that build `reported` and `skipped` with:

```ts
    const skipped = skippedAfter(live.steps, p.test.steps.length);
```

  - Append:

```ts
export interface TryRunParams {
  project: Project;
  title: string;
  steps: Step[];
  vars: Record<string, string>;
  headed: boolean;
  timeoutMs?: number;
  onUpdate?: (r: LiveRun) => void;
}

/** Spec §6.3 "Run till here" / try run: unsaved editor steps through the same runner, with no database writes. */
export async function tryRun(ipc: RunnerIpc, p: TryRunParams): Promise<LiveRun> {
  const live: LiveRun = { runId: crypto.randomUUID(), status: 'running', steps: [] };
  const emit = () => p.onUpdate?.({ ...live, steps: live.steps.map((s) => ({ ...s })) });
  emit();

  let resolveDone!: (d: Done) => void;
  const done = new Promise<Done>((r) => (resolveDone = r));
  const off = ipc.onEvent(live.runId, (e) => {
    if (e.type === 'done') return resolveDone(e);
    // ponytail: blob URLs are not revoked; a few per editor session. Revoke on unmount if this grows.
    const screenshotUrl = e.screenshot
      ? URL.createObjectURL(new Blob([e.screenshot as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
      : undefined;
    live.steps.push({ index: e.index, status: e.status, error: e.error, screenshotUrl });
    emit();
  });

  let end: Done;
  try {
    await ipc.start({
      runId: live.runId,
      projectId: p.project.id,
      test: { title: p.title, steps: p.steps },
      baseUrl: p.project.base_url,
      vars: p.vars,
      headed: p.headed,
      timeoutMs: p.timeoutMs,
    });
    end = await done;
  } catch (e) {
    end = { type: 'done', status: 'failed', error: messageOf(e), durationMs: 0 };
  } finally {
    off();
  }
  live.steps.push(...skippedAfter(live.steps, p.steps.length));
  live.status = end.status;
  live.error = end.error;
  emit();
  return live;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run apps/desktop/src/renderer/runFlow.test.ts && npm test && npm run typecheck && npm run test:app`
Expected: PASS. The existing `runInApp` integration tests still pass after the `skippedAfter` refactor.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/runFlow.ts apps/desktop/src/renderer/runFlow.test.ts
git commit -m "feat(desktop): tryRun for unsaved editor steps (no database writes)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Editor try-run UI, timeout field, run selection and e2e

**Files:**
- Create: `apps/desktop/src/renderer/TestEditor.tsx` (moved out of `TestsPane.tsx`)
- Modify: `apps/desktop/src/renderer/TestsPane.tsx`
- Modify: `apps/desktop/src/renderer/styles.css`
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes:
  - `validateSteps` and `parseTimeout` (Task 1);
  - `TestRow.timeout_ms` and `saveTest({ timeoutMs })` (Task 2);
  - `tryRun` and `LiveRun` (Task 4);
  - `listVariables`. The editor needs the whole `Project` to run, so `TestsPane` passes `project` instead of `projectId`.
- Produces (UI contract; the e2e relies on these names):
  - **Editor fields:**
    - a "Step timeout (seconds)" number input, placeholder `10`;
    - a "Show browser" checkbox, checked by default because spec §6.3 runs it headed.
  - **Editor buttons:**
    - "Try run" runs all steps;
    - each step row has a "Run till step N" button.
  - **Try-run output:**
    - a "Result" column whose mark has `aria-label="Step N <status>"`;
    - a `role="status"` line reading `Try run running…`, `Try run passed` or `Try run failed: <error>`;
    - for a failed step with a screenshot, `<img alt="Try-run screenshot for step N">`.
  - **Clearing:** marks clear when the steps change.
  - **Validation:** a try run validates the steps it runs with `validateSteps` and the title (or `Try run` if blank). It shows errors instead of running.
  - **Saving:** Save and Save draft pass `timeoutMs` from `parseTimeout`. A bad timeout shows its error and does not save.
  - **Test list:**
    - each row's last cell has a checkbox with `aria-label="Select <title>"`;
    - a header button `Run selected (N)` is disabled when N is 0 or a run is in progress, and runs the selected tests in table order.

- [ ] **Step 1: Write the failing e2e tests.** Append at the end of `describe('desktop app')` in `apps/desktop/test/app.e2e.test.ts`. The tests continue in the "Fixture" project, which has the variable `email`, the secret `password`, and the saved tests "Login works" and "AI login".

```ts
  const addStep = async (n: number, action: string, fields: Record<string, string>) => {
    await page.getByRole('button', { name: 'Add step' }).click();
    await page.getByLabel(`Step ${n} action`).selectOption(action);
    for (const [f, v] of Object.entries(fields)) await page.getByLabel(`Step ${n} ${f}`).fill(v);
  };

  it('try-runs unsaved steps in the editor, till a step and in full, without saving', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Draft only');
    await page.getByLabel('Step 1 url').fill('login.html');
    await addStep(2, 'fill', { target: 'Email', value: '{{email}}' });
    await addStep(3, 'click', { target: 'Login button' });
    await addStep(4, 'expectVisible', { target: 'Nope heading' });
    await page.getByLabel('Step timeout (seconds)').fill('2');
    await page.getByLabel('Show browser').uncheck();

    await page.getByRole('button', { name: 'Run till step 3' }).click();
    await page.getByRole('status').filter({ hasText: 'Try run passed' }).waitFor({ timeout: 45_000 });
    expect(await page.getByLabel(/^Step \d passed$/).count()).toBe(3);

    await page.getByRole('button', { name: 'Try run', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Try run failed' }).waitFor({ timeout: 45_000 });
    await page.getByLabel('Step 4 failed').waitFor();
    const shot = page.getByRole('img', { name: 'Try-run screenshot for step 4' });
    await shot.waitFor();
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'New test' }).waitFor();
    expect(await page.getByRole('row', { name: /Draft only/ }).count()).toBe(0);
  });

  it('rejects a malformed placeholder and keeps the step timeout', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Timeout kept');
    await page.getByLabel('Step 1 url').fill('login.html');
    await addStep(2, 'fill', { target: 'Email', value: '{{ bad name }}' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').getByText('Step 2 value: malformed {{…}} placeholder').waitFor();

    await page.getByLabel('Step 2 value').fill('{{email}}');
    await page.getByLabel('Step timeout (seconds)').fill('500');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').getByText('Step timeout must be between 1 and 120 seconds').waitFor();
    await page.getByLabel('Step timeout (seconds)').fill('3');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('button', { name: 'Timeout kept', exact: true }).click();
    expect(await page.getByLabel('Step timeout (seconds)').inputValue()).toBe('3');
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  it('runs a selection of tests in order', async () => {
    await page.getByLabel('Select Login works').check();
    await page.getByLabel('Select Timeout kept').check();
    const runSelected = page.getByRole('button', { name: 'Run selected (2)' });
    await runSelected.click();
    await expect.poll(() => runSelected.isDisabled()).toBe(true);
    await expect.poll(() => runSelected.isEnabled(), { timeout: 90_000 }).toBe(true);

    await page.getByRole('button', { name: 'Runs for Timeout kept' }).click();
    await page.getByRole('button', { name: /— passed/ }).first().waitFor();
    await page.getByRole('button', { name: 'Runs for Login works' }).click();
    await expect.poll(() => page.getByRole('button', { name: /— passed/ }).count()).toBeGreaterThanOrEqual(2);
  });
```

- [ ] **Step 2: Run the e2e to verify it fails**

Run: `npm run test:app`
Expected: the three new tests FAIL (no "Step timeout (seconds)" field, no "Select …" checkboxes). Earlier tests pass.

- [ ] **Step 3: Implement**
  - **Move:** move the `TestEditor` function from `TestsPane.tsx` into a new `apps/desktop/src/renderer/TestEditor.tsx` as `export function TestEditor`. Move its imports with it: `useEffect`, `useState`, `Step`, `deleteTest`, `getTest`, `saveTest`, the `stepForm` helpers, `db` and `Assist`. In `TestsPane.tsx`, import it with `import { TestEditor } from './TestEditor.tsx';` and drop the imports it no longer uses. Commit this move on its own first: `refactor(desktop): move TestEditor into its own file`. Run `npm run typecheck` before committing.
  - **Editor changes:** apply these to the moved `TestEditor`.
    - Signature: `export function TestEditor({ project, testId, assist, onDone }: { project: Project; testId: string | null; assist: Assist | null; onDone: () => void })`. Use `project.id` wherever `projectId` was used. In `TestsPane`, pass `project={project}` instead of `projectId={project.id}`.
    - Imports: add `listVariables` and `type Project` from `./data.ts`; `tryRun` and `type LiveRun` from `./runFlow.ts`; and `parseTimeout` from `./stepForm.ts`.
    - State:

```tsx
  const [timeoutSec, setTimeoutSec] = useState('');
  const [headed, setHeaded] = useState(true);
  const [trial, setTrial] = useState<LiveRun | null>(null);
  const [trying, setTrying] = useState(false);

  // Marks belong to the steps they ran; any edit makes them stale.
  useEffect(() => setTrial(null), [steps]);
```

    - In the load effect's `.then`, also set `setTimeoutSec(t.timeout_ms == null ? '' : String(t.timeout_ms / 1000));`.
    - Replace `save` with:

```tsx
  async function save(status: 'draft' | 'saved') {
    if (busy) return;
    const v = validateSteps(title, steps);
    const t = parseTimeout(timeoutSec);
    const errs = [...(v.ok ? [] : v.errors), ...(t.ok ? [] : [t.error])];
    if (!v.ok || !t.ok) return setErrors(errs);
    setBusy(true);
    try {
      await saveTest(db, { id: testId ?? undefined, projectId: project.id, title: v.test.title, steps: v.test.steps, status, timeoutMs: t.ms });
      onDone();
    } catch (e) {
      setErrors([messageOf(e)]);
    } finally {
      setBusy(false);
    }
  }

  async function runTill(n: number) {
    if (trying) return;
    const v = validateSteps(title.trim() || 'Try run', steps.slice(0, n));
    const t = parseTimeout(timeoutSec);
    if (!v.ok || !t.ok) return setErrors([...(v.ok ? [] : v.errors), ...(t.ok ? [] : [t.error])]);
    setErrors([]);
    setTrying(true);
    try {
      const vars = Object.fromEntries((await listVariables(db, project.id)).map((x) => [x.key, x.value]));
      await tryRun(window.e2e.runs, { project, title: v.test.title, steps: v.test.steps, vars, headed, timeoutMs: t.ms ?? undefined, onUpdate: setTrial });
    } catch (e) {
      setErrors([messageOf(e)]);
    } finally {
      setTrying(false);
    }
  }
```

    - In the steps table, change the header row to `<tr><th>#</th><th>Action</th><th>Fields</th><th>Result</th><th /></tr>`.
    - Change the `steps.map((s, i) => (<tr …>))` callback to a block body that starts with `const r = trial?.steps.find((x) => x.index === i);` and returns the same `<tr>`.
    - In that `<tr>`, add a Result cell after the fields cell:

```tsx
              <td>
                {r && (
                  <>
                    <span aria-label={`Step ${i + 1} ${r.status}`}>{MARK[r.status]}</span>
                    {r.error && <p className="error">{r.error}</p>}
                    {r.screenshotUrl && <img className="shot" src={r.screenshotUrl} alt={`Try-run screenshot for step ${i + 1}`} />}
                  </>
                )}
              </td>
```

      Define `const MARK = { passed: '✓', failed: '✗', skipped: '–' } as const;` at the top of `TestEditor.tsx`.
    - In the row's button cell, add as the first button:

```tsx
                <button aria-label={`Run till step ${i + 1}`} disabled={trying} onClick={() => void runTill(i + 1)}>▶</button>
```

    - Replace the `Add step` row with:

```tsx
      <div className="row">
        <button onClick={() => setSteps([...steps, emptyStep('click')])}>Add step</button>
        <span className="spacer" />
        <label>
          Step timeout (seconds)
          <input type="number" min={1} max={120} placeholder="10" value={timeoutSec} onChange={(e) => setTimeoutSec(e.target.value)} />
        </label>
        <label className="row">
          <input type="checkbox" checked={headed} onChange={(e) => setHeaded(e.target.checked)} /> Show browser
        </label>
        <button disabled={trying} onClick={() => void runTill(steps.length)}>Try run</button>
      </div>
      {trial && (
        <p role="status">
          {trial.status === 'running' ? 'Try run running…' : `Try run ${trial.status}`}
          {trial.error ? `: ${trial.error}` : ''}
        </p>
      )}
```

  - **TestsPane selection.** Add state `const [picked, setPicked] = useState<Set<string>>(new Set());`, and keep only ids that still exist when the list reloads:

```tsx
  const reload = () =>
    listTests(db, project.id)
      .then((ts) => {
        setTests(ts);
        setPicked((p) => new Set([...p].filter((id) => ts.some((t) => t.id === id))));
      })
      .catch((e) => setError(messageOf(e)));
```

    In the header row, after "Run all", add:

```tsx
          <button disabled={running || picked.size === 0} onClick={() => void run(tests.filter((t) => picked.has(t.id)).map((t) => t.id))}>
            Run selected ({picked.size})
          </button>
```

    In each row's last cell (`td.row`), add as the first element. It goes in the last cell so the row's accessible name still starts with the title.

```tsx
                    <input
                      type="checkbox"
                      aria-label={`Select ${t.title}`}
                      checked={picked.has(t.id)}
                      onChange={(e) =>
                        setPicked((p) => {
                          const next = new Set(p);
                          if (e.target.checked) next.add(t.id);
                          else next.delete(t.id);
                          return next;
                        })
                      }
                    />
```

  - **CSS:** append `td .shot { max-width: 240px; }` to `apps/desktop/src/renderer/styles.css`.

- [ ] **Step 4: Run all suites to verify they pass**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS: all earlier app tests plus the three new e2e tests. If `getByLabel('Show browser')` is ambiguous because both TestsPane and the editor are mounted, change the editor checkbox's label to "Show browser for try run" and update the e2e line. TestsPane unmounts its list while editing, so this should not happen.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): try run and run-till-here in the editor, step timeout field, run selected

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Spec and follow-ups

**Files:**
- Modify: `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`
- Create: `docs/superpowers/plans/2026-11-28-plan-5-followups.md`

- [ ] **Step 1: Update the spec**
  - **§4:** in the `tests` row of the data model table, add `timeout_ms` after `steps jsonb`. Append ``, `timeout_ms` (null = 10s default, else 1000–120000)`` to the row's text, keeping the table valid.
  - **§6.3:** replace the bullet `"Run till here" runs steps 1..n in a headed browser.` with:

    > - "Run till here" runs steps 1..n, and "Try run" runs all steps, of the unsaved editor contents. Both go through the same runner, headed by default. They write nothing to Supabase: there is no run row and no upload, and the failure screenshot is shown locally. Steps with a malformed `{{…}}` placeholder are rejected before saving or running.
  - **§6.5:** after `- Run one test, all tests in a project, or a selection.`, add:

    > Each test may set a step timeout (1–120 s; default 10 s). Main kills a runner that has not finished within Σ(2 × timeout per step, or the wait's ms) + 60 s and records `Run timed out after Ns`.
  - **§7:** in the `Run | Step timeout` row, change the behaviour cell to `Timeout error; per-test step timeout setting; main-side watchdog kills a stuck runner`.

- [ ] **Step 2: Write** `docs/superpowers/plans/2026-11-28-plan-5-followups.md`:

```markdown
# Plan 5 follow-ups

## Still open from earlier plans
- Realtime live view for teammates; offline banner and queue; "Download browser" action (3b).
- Packaging (Playwright + browser in the app), Electron hardening, `{{secret}}` confinement (3a/3b).
- Team management: invite / leave team, last-owner guard (2/3b).
- Heartbeat `backgroundThrottling` and client-clock skew (3b).

## Minors
- Try-run screenshot blob URLs are not revoked (a few per editor session).
- A try run shares main's one-run slot: starting one during a list run shows "A run is already in progress".
- The watchdog budget is generous (2 × timeout per step + 60 s); a hung step is caught, a slow-but-alive run is not cut short.
- History still labels steps with the test's current steps (3b).
```

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-11-27-e2e-studio-design.md docs/superpowers/plans/2026-11-28-plan-5-followups.md
git commit -m "docs: Plan 5 behaviour in spec; follow-ups

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
