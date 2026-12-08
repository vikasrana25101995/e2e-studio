import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_BROWSER, type TestCase } from '@e2e-studio/steps';
import { launchBrowser, runTest, type StepResult } from './run.ts';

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

  it('screenshots every step it ran, fails on a missing target, and skips the rest', async () => {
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
    expect(r.steps[0].screenshotPath && existsSync(r.steps[0].screenshotPath)).toBe(true);
    expect(r.steps[2].screenshotPath).toBeUndefined();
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
  it('refuses a secret outside a fill value before launching a browser', async () => {
    const r = await runTest(
      { title: 'leak', steps: [{ action: 'goto', url: 'login.html?p={{password}}' }] },
      { baseUrl, vars: { password: 'hunter2' }, secretKeys: ['password'], outDir },
    );
    expect(r).toMatchObject({ status: 'failed', error: 'Step 1: secret "password" can only be used as a fill or select value' });
    expect(r.durationMs).toBeLessThan(1000); // no browser was started
  });

  it('does not type a secret on a page outside the base URL origin', async () => {
    // file:// fixtures have an opaque origin, so the secret is refused even on the fixture page.
    const r = await runTest(
      { title: 'other origin', steps: [{ action: 'goto', url: 'login.html' }, { action: 'fill', target: 'Password', value: '{{password}}' }] },
      { baseUrl, vars: { password: 'hunter2' }, secretKeys: ['password'], outDir },
    );
    expect(r.status).toBe('failed');
    expect(r.steps[1]).toMatchObject({ status: 'failed' });
    expect(r.error).toMatch(/^Secret not typed: the page is not on /);
    expect(r.error).not.toContain('hunter2');
  });
});

describe('launchBrowser', () => {
  beforeEach(() => {
    delete process.env.E2E_BROWSER_CHANNEL;
  });
  const missing = (msg: string) => () => Promise.reject(new Error(msg));

  it('reports NO_BROWSER when neither bundled Chromium nor Chrome starts', async () => {
    let calls = 0;
    const launch = async (o: { channel?: string }) => {
      calls++;
      throw new Error(o.channel ? `Chromium distribution 'chrome' is not found at /Applications/Google Chrome.app` : "Executable doesn't exist at /x/chrome");
    };
    await expect(launchBrowser(true, launch as never)).rejects.toThrow(NO_BROWSER);
    expect(calls).toBe(2);
  });

  it('passes other launch errors through', async () => {
    await expect(launchBrowser(true, missing('spawn EACCES') as never)).rejects.toThrow('spawn EACCES');
  });
});
