import type { TestCase, Vars } from '@e2e-studio/steps';
import { runTest, type StepResult } from './run.ts';

export interface WorkerRequest {
  test: TestCase;
  baseUrl: string;
  vars: Vars;
  headless: boolean;
  outDir: string;
  timeoutMs?: number;
  secretKeys?: string[];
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
