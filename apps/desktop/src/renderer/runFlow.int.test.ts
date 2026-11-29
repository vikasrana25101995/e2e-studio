import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../main/runs.ts';
import { createProject, createTeam, failInterruptedRuns, getTest, listRuns, listRunSteps, saveTest, screenshotUrl } from './data.ts';
import { createOutbox } from './outbox.ts';
import { QUEUED_NOTE, runInApp, sendQueued, type RunnerIpc } from './runFlow.ts';

const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
);

async function setup(fetchImpl?: typeof fetch) {
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false }, ...(fetchImpl && { global: { fetch: fetchImpl } }) });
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

    expect(ipc.lastReq).toMatchObject({ runId: live.runId, projectId: project.id, baseUrl: project.base_url, vars: { email: 'qa@example.com' }, headed: false, timeoutMs: undefined });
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

  it('sends the test step timeout to the runner', async () => {
    const { db, project, test } = await setup();
    const ipc = fakeIpc([{ type: 'done', status: 'passed', durationMs: 1 }]);
    await runInApp(db, ipc, { project, test: { ...test, timeout_ms: 3000 }, vars: {}, headed: false });
    expect(ipc.lastReq).toMatchObject({ timeoutMs: 3000 });
  });

  it('fails the run with the reason when main refuses to start it', async () => {
    const { db, project, test } = await setup();
    const live = await runInApp(db, fakeIpc([], 'A run is already in progress'), { project, test, vars: {}, headed: false });
    expect(live).toMatchObject({ status: 'failed', error: 'A run is already in progress' });
    expect((await listRuns(db, test.id))[0]).toMatchObject({ status: 'failed', error: 'A run is already in progress' });
    expect((await listRunSteps(db, live.runId)).map((s) => s.status)).toEqual(['skipped', 'skipped', 'skipped']);
  });

  it('still finishes the run and reports it when a step write fails', async () => {
    const { db, project, test } = await setup();
    const ipc = fakeIpc([
      { type: 'step', index: 0, status: 'passed' },
      { type: 'step', index: 0, status: 'passed' },
      { type: 'done', status: 'passed', durationMs: 5 },
    ]);
    const live = await runInApp(db, ipc, { project, test, vars: {}, headed: false });
    expect(live.status).toBe('passed');
    expect(live.error).toMatch(/Some results were not saved/);
    const [run] = await listRuns(db, test.id);
    expect(run.status).toBe('passed');
    expect(run.error).toMatch(/Some results were not saved/);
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

  it('keeps the run alive with server-clock heartbeats', async () => {
    const { db, project, test } = await setup();
    let cb: ((e: RunEvent) => void) | undefined;
    const ipc: RunnerIpc = {
      onEvent: (_id, c) => ((cb = c), () => (cb = undefined)),
      start: async () => void setTimeout(() => cb?.({ type: 'done', status: 'passed', durationMs: 1 }), 300),
    };
    const live = await runInApp(db, ipc, { project, test, vars: {}, headed: false, heartbeatMs: 50 });
    const { data } = await db.from('runs').select('heartbeat_at, started_at').eq('id', live.runId).single();
    expect(new Date(data!.heartbeat_at).getTime()).toBeGreaterThan(new Date(data!.started_at).getTime());
  });

  it('queues results that fail to save offline and sends them once back online', async () => {
    let offline = false;
    const { db, project, test } = await setup((input, init) => (offline ? Promise.reject(new TypeError('Failed to fetch')) : fetch(input, init)));
    const m = new Map<string, string>();
    const outbox = createOutbox({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) });
    let cb: ((e: RunEvent) => void) | undefined;
    const ipc: RunnerIpc = {
      onEvent: (_id, c) => ((cb = c), () => (cb = undefined)),
      start: async () =>
        void setTimeout(() => {
          offline = true;
          cb?.({ type: 'step', index: 0, status: 'passed' });
          cb?.({ type: 'done', status: 'passed', durationMs: 7 });
        }, 0),
    };

    const live = await runInApp(db, ipc, { project, test, vars: {}, headed: false, outbox });
    expect(live.status).toBe('passed');
    expect(live.error).toContain(QUEUED_NOTE);
    expect(outbox.size()).toBe(3); // step 0, the skipped steps, the final status

    // runInApp already started a flush; still offline it stops on the network error and keeps all 3.
    expect(await outbox.flush(sendQueued(db))).toEqual({ sent: 0, dropped: 0 });
    expect(outbox.size()).toBe(3);

    offline = false;
    expect(await outbox.flush(sendQueued(db))).toEqual({ sent: 3, dropped: 0 });
    const [run] = await listRuns(db, test.id);
    expect(run).toMatchObject({ id: live.runId, status: 'passed', duration_ms: 7 });
    expect(run.error).toContain(QUEUED_NOTE);
    expect((await listRunSteps(db, live.runId)).map((s) => s.status)).toEqual(['passed', 'skipped', 'skipped']);
  });
});
