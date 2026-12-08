import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type LaunchOptions } from 'playwright';
import { NO_BROWSER, findMissingVars, findSecretMisuse, sameOrigin, substituteStep, usesSecret, type TestCase, type Vars } from '@e2e-studio/steps';
import { executeStep } from './execute.ts';

export type StepStatus = 'passed' | 'failed' | 'skipped';

export interface StepResult {
  index: number;
  status: StepStatus;
  error?: string;
  screenshotPath?: string;
}

export interface RunResult {
  status: 'passed' | 'failed';
  error?: string;
  steps: StepResult[];
  durationMs: number;
}

export interface RunOptions {
  baseUrl: string;
  vars?: Vars;
  headless?: boolean;
  timeoutMs?: number;
  outDir: string;
  secretKeys?: string[];
  onStep?: (r: StepResult) => void;
}

export const withTrailingSlash = (u: string) => (u.endsWith('/') ? u : u + '/');

const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0];

const MISSING_BROWSER = /Executable doesn't exist|does not support|is not found/i;

export async function launchBrowser(headless: boolean, launch: (o: LaunchOptions) => Promise<Browser> = (o) => chromium.launch(o)): Promise<Browser> {
  const channel = process.env.E2E_BROWSER_CHANNEL;
  if (channel) return launch({ headless, channel });
  try {
    return await launch({ headless });
  } catch (e) {
    // Bundled Chromium missing/unsupported (e.g. macOS 13): fall back to installed Google Chrome.
    if (!MISSING_BROWSER.test(String(e))) throw e;
    try {
      return await launch({ headless, channel: 'chrome' });
    } catch (e2) {
      if (MISSING_BROWSER.test(String(e2))) throw new Error(NO_BROWSER);
      throw e2;
    }
  }
}

export async function runTest(test: TestCase, opts: RunOptions): Promise<RunResult> {
  const start = Date.now();
  const baseUrl = withTrailingSlash(opts.baseUrl);
  const vars: Vars = { ...opts.vars, baseUrl };
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const steps: StepResult[] = test.steps.map((_, index) => ({ index, status: 'skipped' }));
  const finish = (status: RunResult['status'], error?: string): RunResult => ({
    status,
    error,
    steps,
    durationMs: Date.now() - start,
  });

  const missing = findMissingVars(test.steps, vars);
  if (missing.length) return finish('failed', `Missing variables: ${missing.join(', ')}`);
  const secretKeys = opts.secretKeys ?? [];
  const misuse = findSecretMisuse(test.steps, secretKeys);
  if (misuse) return finish('failed', misuse);

  await mkdir(opts.outDir, { recursive: true });
  const browser = await launchBrowser(opts.headless ?? true);
  try {
    const page = await browser.newPage();
    for (let i = 0; i < test.steps.length; i++) {
      const step = substituteStep(test.steps[i], vars);
      try {
        if (usesSecret(test.steps[i], secretKeys) && !sameOrigin(page.url(), baseUrl)) {
          throw new Error(`Secret not typed: the page is not on ${new URL(baseUrl).origin}`);
        }
        await executeStep(page, step, { baseUrl, timeoutMs, outDir: opts.outDir, index: i });
        // The page as this step left it, for the step-by-step view; a failed capture just leaves no picture.
        const after = join(opts.outDir, `${i}.png`);
        const screenshotPath = await page.screenshot({ path: after }).then(() => after, () => undefined);
        steps[i] = { index: i, status: 'passed', screenshotPath };
        opts.onStep?.(steps[i]);
      } catch (e) {
        const shot = join(opts.outDir, `${i}-failed.png`);
        const screenshotPath = await page.screenshot({ path: shot }).then(() => shot, () => undefined);
        steps[i] = { index: i, status: 'failed', error: firstLine(e), screenshotPath };
        opts.onStep?.(steps[i]);
        return finish('failed', steps[i].error);
      }
    }
    return finish('passed');
  } finally {
    await browser.close();
  }
}
