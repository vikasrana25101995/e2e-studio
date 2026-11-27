import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestCase } from '@e2e-studio/steps';
import { runTest, type StepResult } from './run.ts';

const baseUrl = new URL('../test/fixtures/', import.meta.url).href;
let outDir: string;

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'e2e-run-'));
});

describe('runTest', () => {
  it('passes a full login flow', async () => {
    const seen: StepResult[] = [];
    const test: TestCase = {
      title: 'login',
      steps: [
        { action: 'goto', url: 'login.html' },
        { action: 'fill', target: 'Email', value: '{{email}}' },
        { action: 'fill', target: 'Password', value: 'secret' },
        { action: 'click', target: 'Login button' },
        { action: 'expectVisible', target: 'Welcome heading' },
        { action: 'expectText', target: 'heading', value: 'a@b.com' },
        { action: 'expectUrl', value: '#dashboard' },
        { action: 'expectHidden', target: 'Error message' },
      ],
    };
    const r = await runTest(test, { baseUrl, vars: { email: 'a@b.com' }, outDir, onStep: (s) => seen.push(s) });
    expect(r.error).toBeUndefined();
    expect(r.status).toBe('passed');
    expect(r.steps.every((s) => s.status === 'passed')).toBe(true);
    expect(seen).toHaveLength(8);
  });

  it('fails on a missing target, screenshots, and skips the rest', async () => {
    const r = await runTest(
      {
        title: 'missing',
        steps: [
          { action: 'goto', url: 'login.html' },
          { action: 'click', target: 'Signup button' },
          { action: 'expectVisible', target: 'Email' },
        ],
      },
      { baseUrl, outDir, timeoutMs: 1000 },
    );
    expect(r.status).toBe('failed');
    expect(r.steps.map((s) => s.status)).toEqual(['passed', 'failed', 'skipped']);
    expect(r.steps[1].error).toContain("Tried: getByRole('button', { name: 'Signup' })");
    expect(r.steps[1].screenshotPath && existsSync(r.steps[1].screenshotPath)).toBe(true);
  });

  it('fails expectText with the actual text after timeout', async () => {
    const r = await runTest(
      {
        title: 'text',
        steps: [
          { action: 'goto', url: 'login.html' },
          { action: 'expectText', target: 'Email', value: 'nope' },
        ],
      },
      { baseUrl, outDir, timeoutMs: 1000 },
    );
    expect(r.steps.map((s) => s.status)).toEqual(['passed', 'failed']);
    expect(r.steps[1].error).toContain('Expected "Email" to contain "nope"');
  });

  it('fails before launching when a variable is missing', async () => {
    const r = await runTest(
      { title: 'vars', steps: [{ action: 'fill', target: 'Email', value: '{{password}}' }] },
      { baseUrl, outDir },
    );
    expect(r.status).toBe('failed');
    expect(r.error).toBe('Missing variables: password');
    expect(r.steps.map((s) => s.status)).toEqual(['skipped']);
  });
});
