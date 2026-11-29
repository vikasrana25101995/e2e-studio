import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { utilityProcess, type WebContents } from 'electron';
import type { WorkerEvent, WorkerRequest } from '@e2e-studio/runner';
import { mergeVars, redact, RunRequestSchema, runBudgetMs } from './runRequest.ts';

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
          child.kill();
          send({ type: 'done', status: 'failed', error: `Run timed out after ${Math.round(budget / 1000)}s`, durationMs: budget });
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
          secretKeys: Object.keys(secrets),
        };
        child.postMessage(work);
      } catch (err) {
        finish();
        forked?.kill();
        throw err;
      }
    },
  };
}
