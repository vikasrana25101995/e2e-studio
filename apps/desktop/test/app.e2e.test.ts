import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const appDir = fileURLToPath(new URL('..', import.meta.url));
let app: ElectronApplication;
let page: Page;
let userData: string;

beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'e2e-studio-'));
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
    expect(await page.evaluate(() => typeof (globalThis as { process?: unknown }).process)).toBe('undefined');
    expect(await page.evaluate(() => typeof (window as unknown as { e2e?: unknown }).e2e)).toBe('object');
    expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').count()).toBe(1);
  });

  const email = `e2e-${crypto.randomUUID()}@example.com`;

  it('creates an account and lands in the workspace', async () => {
    await page.getByRole('button', { name: 'Need an account? Create one' }).click();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('correct-horse-battery');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText(email).waitFor();
    await page.getByRole('button', { name: 'Sign out' }).waitFor();
  });

  it('signs out and back in', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('correct-horse-battery');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Sign out' }).waitFor();
  });

  it('creates a team and a project', async () => {
    await page.getByLabel('Team name').fill('Acme QA');
    await page.getByRole('button', { name: 'Create team' }).click();
    await page.getByLabel('Project name').fill('Web');
    await page.getByLabel('Base URL').fill('http://localhost:3000');
    await page.getByRole('button', { name: 'Add project' }).click();
    await page.getByRole('heading', { name: 'Web' }).waitFor();
    await page.getByText('http://localhost:3000/').waitFor();
  });

  it('clears a stale error once a valid project is added', async () => {
    await page.getByLabel('Project name').fill('Bad');
    await page.getByLabel('Base URL').fill('ftp://example.com');
    await page.getByRole('button', { name: 'Add project' }).click();
    await page.getByRole('alert').filter({ hasText: 'must start with http' }).waitFor();
    await page.getByLabel('Project name').fill('API');
    await page.getByLabel('Base URL').fill('http://localhost:4000');
    await page.getByRole('button', { name: 'Add project' }).click();
    await page.getByRole('heading', { name: 'API' }).waitFor();
    expect(await page.getByRole('alert').count()).toBe(0);
    await page.getByRole('button', { name: 'Web', exact: true }).click();
  });

  it('writes and saves a test with the step editor', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').getByText(/^Title/).waitFor();

    await page.getByLabel('Title').fill('Login page loads');
    await page.getByLabel('Step 1 url').fill('login');
    await page.getByRole('button', { name: 'Add step' }).click();
    await page.getByLabel('Step 2 action').selectOption('expectVisible');
    await page.getByLabel('Step 2 target').fill('Email textbox');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const row = page.getByRole('row', { name: /Login page loads/ });
    await row.waitFor();
    expect(await row.textContent()).toContain('saved');
    expect(await row.textContent()).toContain('manual');
  });

  it('reopens a saved test with its title loaded and can cancel', async () => {
    await page.getByRole('button', { name: 'Login page loads' }).click();
    expect(await page.getByLabel('Title').inputValue()).toBe('Login page loads');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'New test' }).waitFor();
  });

  it('manages shared variables and local secrets without exposing secret values', async () => {
    await page.getByRole('tab', { name: 'Variables' }).click();
    await page.getByLabel('Variable name').fill('email');
    await page.getByLabel('Variable value').fill('qa@example.com');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await page.getByRole('cell', { name: 'qa@example.com' }).waitFor();

    await page.getByLabel('Secret name').fill('password');
    await page.getByLabel('Secret value').fill('hunter2-secret');
    await page.getByRole('button', { name: 'Add secret' }).click();
    await page.getByRole('button', { name: 'Delete secret password' }).waitFor();
    expect(await page.content()).not.toContain('hunter2-secret');
    expect(await page.evaluate(() => Object.keys((window as any).e2e.secrets).sort())).toEqual(['list', 'remove', 'set']);
    expect(readFileSync(join(userData, 'secrets.json'), 'utf8')).not.toContain('hunter2-secret');

    await page.getByRole('button', { name: 'Delete secret password' }).click();
    await page.getByRole('button', { name: 'Delete secret password' }).waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Tests' }).click();
  });

  it('remounts the project view on switch so no tab or variables carry over', async () => {
    await page.getByRole('tab', { name: 'Variables' }).click();
    await page.getByLabel('Variable name').fill('onlyweb');
    await page.getByLabel('Variable value').fill('1');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await page.getByRole('cell', { name: 'onlyweb', exact: true }).waitFor();

    await page.getByRole('button', { name: 'API', exact: true }).click();
    await page.getByRole('heading', { name: 'API' }).waitFor();
    expect(await page.getByRole('tab', { name: 'Tests' }).getAttribute('aria-selected')).toBe('true');
    await page.getByRole('tab', { name: 'Variables' }).click();
    await page.getByLabel('Variable name').waitFor();
    expect(await page.getByText('onlyweb').count()).toBe(0);

    await page.getByRole('button', { name: 'Web', exact: true }).click();
    await page.getByRole('heading', { name: 'Web' }).waitFor();
  });
});
