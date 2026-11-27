import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const appDir = fileURLToPath(new URL('..', import.meta.url));
let app: ElectronApplication;
let page: Page;

beforeAll(async () => {
  const userData = await mkdtemp(join(tmpdir(), 'e2e-studio-'));
  const { E2E_RENDERER_URL: _ignored, ...env } = process.env;
  app = await electron.launch({ args: [appDir], env: { ...env, E2E_USER_DATA: userData } as Record<string, string> });
  page = await app.firstWindow();
});

afterAll(async () => {
  await app?.close();
});

describe('desktop app', () => {
  it('opens the main window with a locked-down renderer', async () => {
    expect(await page.title()).toBe('E2E Studio');
    expect(await page.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined');
  });
});
