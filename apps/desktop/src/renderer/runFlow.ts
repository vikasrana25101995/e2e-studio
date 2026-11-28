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
      await ipc.start({ runId, projectId: p.project.id, test: { title: p.test.title, steps: p.test.steps }, baseUrl: p.project.base_url, vars: p.vars, headed: p.headed, timeoutMs: p.test.timeout_ms ?? undefined });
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
    try {
      await recordSteps(db, runId, skipped.map((s) => ({ index: s.index, status: 'skipped', error: null, screenshot_path: null })));
    } catch (e) {
      writeError ??= messageOf(e);
    }

    const saveWarning = writeError && `Some results were not saved: ${writeError}`;
    const error = [end.error, saveWarning].filter(Boolean).join(' — ') || undefined;
    live.status = end.status;
    live.error = error;
    await updateRun(db, runId, { status: end.status, error: error ?? null, duration_ms: end.durationMs });
    emit();
    return live;
  } finally {
    clearInterval(beat);
  }
}
