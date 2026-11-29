import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let failPost = false;
const children: (EventEmitter & { postMessage: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> })[] = [];
vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      const c = Object.assign(new EventEmitter(), { postMessage: vi.fn(() => { if (failPost) throw new Error('boom'); }), kill: vi.fn() });
      children.push(c);
      return c;
    },
  },
}));

import { createRunHost } from './runs.ts';

const req = (n: number) => ({
  runId: `0b7d6b3e-4a1f-4c2e-9d5a-1f2e3d4c5b6${n}`,
  projectId: '1c8e7c4f-5b2a-4d3f-8e6b-2a3b4c5d6e7f',
  test: { title: 'T', steps: [{ action: 'goto', url: 'login' }] },
  baseUrl: 'http://127.0.0.1:3000/',
  vars: {},
  headed: false,
});
const done = { type: 'done', status: 'passed', durationMs: 5 };

let sender: { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> };
let host: ReturnType<typeof createRunHost>;
const start = (n: number) => host.start(sender as never, req(n));

beforeEach(() => {
  children.length = 0;
  sender = { isDestroyed: () => false, send: vi.fn() };
  host = createRunHost({ runnerPath: 'r', runsDir: '/tmp/runs', getSecrets: () => ({ password: 'hunter2' }) });
});

describe('createRunHost', () => {
  it("keeps run B active when run A's child exits late", () => {
    start(1);
    children[0].emit('message', done);
    start(2);
    children[0].emit('exit', 0);
    expect(() => start(3)).toThrow('A run is already in progress');
  });

  it('reports a crash when the child exits without done', () => {
    start(1);
    children[0].emit('exit', 7);
    expect(sender.send).toHaveBeenCalledWith('runs:event', req(1).runId, {
      type: 'done',
      status: 'failed',
      error: 'Runner crashed (exit code 7)',
      durationMs: 0,
    });
    expect(() => start(2)).not.toThrow();
  });

  it('ignores messages after the first done', () => {
    start(1);
    children[0].emit('message', done);
    children[0].emit('message', { ...done, status: 'failed' });
    children[0].emit('exit', 0);
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it('redacts secrets in step and done errors', () => {
    start(1);
    children[0].emit('message', { type: 'step', step: { index: 0, status: 'failed', error: 'bad hunter2' } });
    children[0].emit('message', { ...done, status: 'failed', error: 'hunter2 again' });
    const events = sender.send.mock.calls.map((c) => c[2]);
    expect(events[0].error).toBe('bad ***');
    expect(events[1].error).toBe('*** again');
  });

  it('kills the child and frees the slot when postMessage throws', () => {
    vi.useFakeTimers();
    try {
      failPost = true;
      expect(() => start(1)).toThrow('boom');
      expect(children[0].kill).toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      failPost = false;
      expect(() => start(2)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the watchdog when the runner crashes', () => {
    vi.useFakeTimers();
    try {
      start(1);
      children[0].emit('exit', 7);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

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
      expect(vi.getTimerCount()).toBe(0);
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

  it('tells the runner which variables are secrets', () => {
    host.start(sender as never, req(1));
    expect(children[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({ secretKeys: ['password'] }));
  });
});
