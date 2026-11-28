import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestCaseSchema } from '@e2e-studio/steps';
import { crawlForWorker, runForWorker, type CrawlEvent, type WorkerEvent } from './worker.ts';

const fixtures = fileURLToPath(new URL('../test/fixtures/', import.meta.url));
const loginTest = async () => TestCaseSchema.parse(JSON.parse(await readFile(join(fixtures, 'login.test.json'), 'utf8')));

afterEach(() => vi.unstubAllEnvs());

describe('runForWorker', () => {
  it('posts one step event per executed step, then done', async () => {
    const events: WorkerEvent[] = [];
    await runForWorker(
      {
        test: await loginTest(),
        baseUrl: pathToFileURL(fixtures).href,
        vars: { email: 'qa@example.com' },
        headless: true,
        outDir: await mkdtemp(join(tmpdir(), 'worker-')),
      },
      (e) => events.push(e),
    );
    expect(events.map((e) => e.type)).toEqual(['step', 'step', 'step', 'step', 'step', 'step', 'done']);
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'passed' });
  }, 60_000);

  it('turns a browser launch failure into a failed done event instead of throwing', async () => {
    vi.stubEnv('E2E_BROWSER_CHANNEL', 'no-such-channel');
    const events: WorkerEvent[] = [];
    await runForWorker(
      { test: await loginTest(), baseUrl: pathToFileURL(fixtures).href, vars: { email: 'x' }, headless: true, outDir: await mkdtemp(join(tmpdir(), 'worker-')) },
      (e) => events.push(e),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'done', status: 'failed' });
    expect((events[0] as { error: string }).error).toMatch(/^Runner error: /);
  }, 60_000);
});

describe('crawlForWorker', () => {
  it('posts crawlFailed instead of throwing', async () => {
    const events: CrawlEvent[] = [];
    await crawlForWorker({ kind: 'crawl', url: 'http://127.0.0.1:9/nothing', headless: true }, (e) => events.push(e));
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('crawlFailed');
  });
});
