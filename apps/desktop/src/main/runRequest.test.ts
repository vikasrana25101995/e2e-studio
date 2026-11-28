import { describe, expect, it } from 'vitest';
import { mergeVars, redact, RunRequestSchema, runBudgetMs } from './runRequest.ts';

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
    ['__proto__ var key', { vars: JSON.parse('{"__proto__":"x"}') }],
    ['var key with a space', { vars: { 'bad key': 'x' } }],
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

describe('runBudgetMs', () => {
  it('allows two timeouts per step, the full wait for wait steps, plus a minute', () => {
    expect(runBudgetMs([{ action: 'goto', url: 'a' }])).toBe(80_000);
    expect(runBudgetMs([{ action: 'goto', url: 'a' }, { action: 'wait', ms: 5000 }], 2000)).toBe(69_000);
  });
});
