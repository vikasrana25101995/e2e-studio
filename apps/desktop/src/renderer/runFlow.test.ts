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
