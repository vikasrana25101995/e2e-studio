import { describe, expect, it } from 'vitest';
import { createOutbox, isAuthError, isNetworkError, type OutboxEntry } from './outbox.ts';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const steps = (runId: string): OutboxEntry => ({ kind: 'steps', runId, rows: [{ index: 0, status: 'passed', error: null, screenshot_path: null }] });

describe('outbox', () => {
  it('keeps entries in the store across instances', () => {
    const store = memory();
    createOutbox(store).push(steps('a'));
    expect(createOutbox(store).size()).toBe(1);
  });

  it('ignores null elements in the stored list', async () => {
    const store = memory();
    store.setItem('e2e-outbox', JSON.stringify([null, steps('a')]));
    const box = createOutbox(store);
    expect(box.size()).toBe(1);
    expect(await box.flush(async () => {})).toEqual({ sent: 1, dropped: 0 });
  });

  it('sends in order and empties itself', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    box.push(steps('b'));
    const sent: string[] = [];
    expect(await box.flush(async (e) => void sent.push(e.runId))).toEqual({ sent: 2, dropped: 0 });
    expect(sent).toEqual(['a', 'b']);
    expect(box.size()).toBe(0);
  });

  it('stops at a network error and keeps the rest', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    box.push(steps('b'));
    const result = await box.flush(async (e) => {
      if (e.runId === 'b') throw new TypeError('Failed to fetch');
    });
    expect(result).toEqual({ sent: 1, dropped: 0 });
    expect(box.size()).toBe(1);
  });

  it('drops an entry the server refuses and goes on', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    box.push(steps('b'));
    const result = await box.flush(async (e) => {
      if (e.runId === 'a') throw new Error('duplicate key value violates unique constraint');
    });
    expect(result).toEqual({ sent: 1, dropped: 1 });
    expect(box.size()).toBe(0);
  });

  it('runs one flush at a time', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    let calls = 0;
    const send = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
    };
    await Promise.all([box.flush(send), box.flush(send)]);
    expect(calls).toBe(1);
  });

  it('treats only network failures as network errors', () => {
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new Error('fetch failed'))).toBe(true);
    expect(isNetworkError(new Error('new row violates row-level security policy'))).toBe(false);
  });

  it('keeps the entry and stops when the session has expired', async () => {
    const box = createOutbox(memory());
    box.push(steps('a'));
    box.push(steps('b'));
    expect(await box.flush(async () => { throw new Error('JWT expired'); })).toEqual({ sent: 0, dropped: 0 });
    expect(box.size()).toBe(2);
    expect(isAuthError({ status: 401, message: 'x' })).toBe(true);
    expect(isAuthError(new Error('new row violates row-level security policy'))).toBe(false);
  });

  it('ignores stored JSON that is not a list', () => {
    const store = memory();
    store.setItem('e2e-outbox', 'null');
    const box = createOutbox(store);
    expect(box.size()).toBe(0);
    box.push(steps('a'));
    expect(box.size()).toBe(1);
  });

  it('does not mistake a refusal that mentions 401 or jwt for an auth error', async () => {
    expect(isAuthError(new Error('duplicate key value violates unique constraint: Key (x)=(401) already exists'))).toBe(false);
    expect(isAuthError(new Error('duplicate key: Key (jwt)=(a) already exists'))).toBe(false);
    const box = createOutbox(memory());
    box.push(steps('a'));
    expect(await box.flush(async () => { throw new Error('Key (x)=(401) already exists'); })).toEqual({ sent: 0, dropped: 1 });
    expect(box.size()).toBe(0);
  });
});
