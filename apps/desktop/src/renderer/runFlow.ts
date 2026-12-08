import type { SupabaseClient } from '@supabase/supabase-js';
import type { Step } from '@e2e-studio/steps';
import type { RunRequest } from '../main/runRequest.ts';
import type { RunEvent } from '../main/runs.ts';
import { appOutbox, isNetworkError, type Outbox, type OutboxEntry } from './outbox.ts';
import { beatRun, createRun, recordSteps, updateRun, uploadScreenshot, type Project, type TestRow } from './data.ts';

export interface RunnerIpc {
  start(req: RunRequest): Promise<void>;
  onEvent(runId: string, cb: (e: RunEvent) => void): () => void;
}
export interface LiveStep {
  index: number;
  status: 'passed' | 'failed' | 'skipped';
  error?: string;
  screenshotPath?: string;
  uploadFailed?: boolean;
  /** The step's screenshot as a local blob: URL, shown at once; app runs also upload it (screenshotPath). */
  screenshotUrl?: string;
}
export interface LiveRun { runId: string; status: 'running' | 'passed' | 'failed'; error?: string; steps: LiveStep[] }

type Done = Extract<RunEvent, { type: 'done' }>;
// ponytail: blob URLs are never revoked; one per step per run while the app is open. Revoke on unmount if memory grows.
const blobUrl = (png?: Uint8Array) => (png ? URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' })) : undefined);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface RunParams {
  project: Project;
  test: TestRow;
  vars: Record<string, string>;
  headed: boolean;
  onUpdate?: (r: LiveRun) => void;
  heartbeatMs?: number;
  outbox?: Outbox;
}

/** Steps the runner never reported (after a failure or a refused start). */
export const skippedAfter = (reported: LiveStep[], count: number): LiveStep[] => {
  const seen = new Set(reported.map((s) => s.index));
  return Array.from({ length: count }, (_, index) => index)
    .filter((i) => !seen.has(i))
    .map((index) => ({ index, status: 'skipped' }));
};

export const QUEUED_NOTE = 'Some results will upload when you are back online';

export const sendQueued = (db: SupabaseClient) => (e: OutboxEntry) =>
  e.kind === 'steps' ? recordSteps(db, e.runId, e.rows) : updateRun(db, e.runId, e.patch);

/** Owns the DB side of one run (spec §6.5); main/runner only execute it. Resolves with the final state. */
export async function runInApp(db: SupabaseClient, ipc: RunnerIpc, p: RunParams): Promise<LiveRun> {
  const runId = await createRun(db, p.test.id);
  let queued = false;
  let box: Outbox | undefined;
  /** Spec §7: a write that fails for a network reason waits in the outbox; any other failure is reported. */
  const save = async (entry: OutboxEntry) => {
    try {
      await sendQueued(db)(entry);
    } catch (e) {
      if (!isNetworkError(e)) throw e;
      (box ??= p.outbox ?? appOutbox()).push(entry); // lazy: tests without localStorage never reach here
      queued = true;
    }
  };
  const live: LiveRun = { runId, status: 'running', steps: [] };
  const emit = () => p.onUpdate?.({ ...live, steps: live.steps.map((s) => ({ ...s })) });

  await beatRun(db, runId);
  emit();
  const beat = setInterval(() => void beatRun(db, runId).catch(() => {}), p.heartbeatMs ?? 15_000);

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
      const step: LiveStep = { index: e.index, status: e.status, error: e.error, screenshotUrl: blobUrl(e.screenshot) };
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
        await save({ kind: 'steps', runId, rows: [{ index: e.index, status: e.status, error: e.error ?? null, screenshot_path: step.screenshotPath ?? null }] });
      });
    });

    let end: Done;
    try {
      await ipc.start({ runId, projectId: p.project.id, test: { title: p.test.title, steps: p.test.steps }, baseUrl: p.project.base_url, vars: p.vars, headed: p.headed, timeoutMs: p.test.timeout_ms ?? undefined });
      end = await done;
    } catch (e) {
      end = { type: 'done', status: 'failed', error: messageOf(e), durationMs: 0 };
    } finally {
      off();
    }

    await writes;
    const skipped = skippedAfter(live.steps, p.test.steps.length);
    live.steps.push(...skipped);
    try {
      if (skipped.length) await save({ kind: 'steps', runId, rows: skipped.map((s) => ({ index: s.index, status: 'skipped' as const, error: null, screenshot_path: null })) });
    } catch (e) {
      writeError ??= messageOf(e);
    }

    const saveWarning = writeError && `Some results were not saved: ${writeError}`;
    let error = [end.error, saveWarning, queued && QUEUED_NOTE].filter(Boolean).join(' — ') || undefined;
    await save({ kind: 'run', runId, patch: { status: end.status, error: error ?? null, duration_ms: end.durationMs } });
    if (queued && !error?.includes(QUEUED_NOTE)) error = [error, QUEUED_NOTE].filter(Boolean).join(' — ');
    live.status = end.status;
    live.error = error;
    emit();
    if (box) void box.flush(sendQueued(db)).catch(() => {}); // a blip may never fire an online event
    return live;
  } finally {
    clearInterval(beat);
  }
}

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
    live.steps.push({ index: e.index, status: e.status, error: e.error, screenshotUrl: blobUrl(e.screenshot) });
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
