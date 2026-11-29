import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { beatRun, createProject, createRun, createTeam, inviteMember, recordSteps, saveTest, updateRun } from '../src/renderer/data.ts';

const appDir = fileURLToPath(new URL('..', import.meta.url));
let app: ElectronApplication;
let page: Page;
let userData: string;
let server: Server;
let fixtureUrl: string;
let recordFixture: string;
const fixtures = fileURLToPath(new URL('../../../packages/runner/test/fixtures/', import.meta.url));

/** A second user driven from the test, outside the app. */
async function peerUser() {
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const peerEmail = `peer-${crypto.randomUUID()}@example.com`;
  const { error } = await db.auth.signUp({ email: peerEmail, password: crypto.randomUUID() });
  if (error) throw error;
  return { db, email: peerEmail };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const file = join(fixtures, basename(new URL(req.url ?? '/', 'http://x').pathname));
    readFile(file).then(
      (body) => res.writeHead(200, { 'content-type': 'text/html' }).end(body),
      () => res.writeHead(404).end(),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fixtureUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  userData = await mkdtemp(join(tmpdir(), 'e2e-studio-'));
  recordFixture = join(userData, 'recording.js');
  writeFileSync(
    recordFixture,
    [
      "const { chromium } = require('playwright');",
      '(async () => {',
      `  await page.goto('${fixtureUrl}/login.html');`,
      "  await page.getByLabel('Email').fill('qa@example.com');",
      "  await page.getByLabel('Password').fill('typed-secret-value');",
      "  page.once('dialog', dialog => dialog.dismiss());",
      "  await page.getByRole('button', { name: 'Login' }).click();",
      "  await expect(page.getByRole('heading')).toContainText('Welcome');",
      '})();',
    ].join('\n'),
  );
  const { E2E_RENDERER_URL: _ignored, SUPABASE_SERVICE_ROLE_KEY: _svc, ...env } = process.env;
  app = await electron.launch({ args: [appDir], env: { ...env, E2E_USER_DATA: userData, E2E_RECORD_FIXTURE: recordFixture } as Record<string, string> });
  page = await app.firstWindow();
});

afterAll(async () => {
  await app?.close();
  server?.close();
});

describe('desktop app', () => {
  it('opens the main window with a locked-down renderer', async () => {
    expect(await page.title()).toBe('E2E Studio');
    expect(await page.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined');
    expect(await page.evaluate(() => typeof (globalThis as { process?: unknown }).process)).toBe('undefined');
    expect(await page.evaluate(() => typeof (window as unknown as { e2e?: unknown }).e2e)).toBe('object');
    expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').count()).toBe(1);
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('*.supabase.co');
    expect(csp).toContain(`connect-src 'self' ${new URL(process.env.SUPABASE_URL!).origin}`);
  });

  it('denies every web permission and refuses new windows', async () => {
    expect(await page.evaluate(async () => (await navigator.permissions.query({ name: 'notifications' as PermissionName })).state)).toBe('denied');
    expect(await page.evaluate(() => window.open('https://example.com') === null)).toBe(true);
  });

  it('keeps run heartbeats on pace in a background window', async () => {
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getBackgroundThrottling())).toBe(false);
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

  it('keeps the session encrypted on disk, not in localStorage, across a reload', async () => {
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('auth-token')))).toEqual([]);
    const onDisk = readFileSync(join(userData, 'auth.json'), 'utf8');
    expect(onDisk).not.toContain('access_token');
    expect(onDisk).not.toContain(email);
    // secrets.ts stores base64 of the cipher output, so decode before checking: proves the cipher ran.
    const slot = JSON.parse(onDisk)['00000000-0000-4000-8000-000000000000'] as Record<string, string>;
    const values = Object.values(slot);
    expect(values).toHaveLength(1);
    expect(Buffer.from(values[0], 'base64').toString('latin1')).not.toContain('access_token');
    await page.reload();
    await page.getByRole('button', { name: 'Sign out' }).waitFor();
  });

  it('recovers from a corrupt session file', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    writeFileSync(join(userData, 'auth.json'), 'not json');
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
    await page.getByRole('button', { name: 'Login page loads', exact: true }).click();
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

  it('runs a passing test against a real page with live per-step results', async () => {
    await page.getByLabel('Project name').fill('Fixture');
    await page.getByLabel('Base URL').fill(fixtureUrl);
    await page.getByRole('button', { name: 'Add project' }).click();
    await page.getByRole('heading', { name: 'Fixture' }).waitFor();

    await page.getByRole('tab', { name: 'Variables' }).click();
    await page.getByLabel('Variable name').fill('email');
    await page.getByLabel('Variable value').fill('qa@example.com');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await page.getByRole('cell', { name: 'qa@example.com' }).waitFor();
    await page.getByLabel('Secret name').fill('password');
    await page.getByLabel('Secret value').fill('hunter2-secret');
    await page.getByRole('button', { name: 'Add secret' }).click();
    await page.getByRole('button', { name: 'Delete secret password' }).waitFor();
    await page.getByRole('tab', { name: 'Tests' }).click();

    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Login works');
    await page.getByLabel('Step 1 url').fill('login.html');
    const add = async (n: number, action: string, fields: Record<string, string>) => {
      await page.getByRole('button', { name: 'Add step' }).click();
      await page.getByLabel(`Step ${n} action`).selectOption(action);
      for (const [f, v] of Object.entries(fields)) await page.getByLabel(`Step ${n} ${f}`).fill(v);
    };
    await add(2, 'fill', { target: 'Email', value: '{{email}}' });
    await add(3, 'fill', { target: 'Password', value: '{{password}}' });
    await add(4, 'click', { target: 'Login button' });
    await add(5, 'expectVisible', { target: 'Welcome heading' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('button', { name: 'Run Login works' }).click();
    // The run must survive a tab switch.
    await page.getByRole('tab', { name: 'Variables' }).click();
    await page.getByRole('tab', { name: 'Tests' }).click();
    await page.getByRole('status').filter({ hasText: 'Run passed' }).waitFor({ timeout: 45_000 });
    expect(await page.getByLabel('passed', { exact: true }).count()).toBe(5);
    await page.getByRole('button', { name: /— passed/ }).waitFor();
  });

  it('edits a project, asking first when local secrets would move to another site', async () => {
    // Fixture has the local secret "password": moving its origin must ask first. Dismissing keeps the URL.
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await page.getByRole('button', { name: 'Edit project' }).click();
    await page.getByLabel('Edit base URL').fill('http://127.0.0.1:9/');
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect.poll(() => asked).toContain('Your local secrets (password) will be typed on http://127.0.0.1:9');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByText(`${fixtureUrl}/`, { exact: true }).waitFor();

    // A path change on the same origin needs no confirmation, and the new name shows at once.
    await page.getByRole('button', { name: 'Edit project' }).click();
    await page.getByLabel('Edit project name').fill('Fixture site');
    await page.getByLabel('Edit base URL').fill(`${fixtureUrl}/`);
    await page.getByRole('button', { name: 'Save project' }).click();
    await page.getByRole('heading', { name: 'Fixture site' }).waitFor();
    await page.getByRole('button', { name: 'Fixture site', exact: true }).waitFor();

    // A bad URL is refused and the form stays open.
    await page.getByRole('button', { name: 'Edit project' }).click();
    await page.getByLabel('Edit base URL').fill('ftp://example.com');
    await page.getByRole('button', { name: 'Save project' }).click();
    await page.getByRole('alert').filter({ hasText: 'Base URL must start with http:// or https://' }).waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  it('records a failing run with a redacted error and the failure screenshot', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Secret check');
    await page.getByLabel('Step 1 url').fill('login.html');
    await page.getByRole('button', { name: 'Add step' }).click();
    await page.getByLabel('Step 2 action').selectOption('fill');
    await page.getByLabel('Step 2 target').fill('Missing field');
    await page.getByLabel('Step 2 value').fill('{{password}}');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('button', { name: 'Run Secret check' }).click();
    await page.getByRole('status').filter({ hasText: 'Run failed' }).waitFor({ timeout: 45_000 });
    expect(await page.content()).not.toContain('hunter2-secret');

    const shot = page.getByRole('img', { name: 'Failure screenshot for step 2' });
    await shot.waitFor();
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  });

  it('refuses to put a secret in a URL', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Secret in URL');
    await page.getByLabel('Step 1 url').fill('login.html?leak={{password}}');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Run Secret in URL' }).click();
    await page.getByRole('status').filter({ hasText: 'secret "password" can only be used as a fill or select value' }).waitFor({ timeout: 30_000 });
    expect(await page.content()).not.toContain('hunter2-secret');
  });

  it('shows run history for a test', async () => {
    await page.getByRole('button', { name: 'Runs for Login works' }).click();
    await page.getByRole('button', { name: /— passed/ }).click();
    await expect.poll(() => page.getByLabel('passed', { exact: true }).count()).toBe(5);
  });

  const FN = '**/functions/v1/generate-tests';
  const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
  const fakeFunction = (status: number, body: unknown, seen?: unknown[]) =>
    app.context().route(FN, (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      seen?.push(route.request().postDataJSON());
      return route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    });

  it('shows AI not enabled and falls back to manual mode with the crawled elements', async () => {
    await page.getByRole('button', { name: 'Generate with AI' }).click();
    const banner = page.getByRole('alert').filter({ hasText: 'AI is not enabled for this team.' });
    await banner.waitFor();
    expect(await page.getByRole('button', { name: 'Generate', exact: true }).isDisabled()).toBe(true);

    await page.getByRole('tab', { name: 'Page crawl' }).click();
    await page.getByLabel('Page path or URL').fill('login.html');
    await page.getByRole('button', { name: 'Crawl' }).click();
    await page.getByText(/^Found \d+ elements\.$/).waitFor({ timeout: 45_000 });

    await banner.getByRole('button', { name: 'Continue manually' }).click();
    const help = page.getByRole('complementary', { name: 'Manual mode help' });
    await help.getByText('button "Login"').waitFor();
    await help.getByRole('button', { name: 'Email textbox', exact: true }).click();
    expect(await page.getByLabel('Step 2 action').inputValue()).toBe('click');
    expect(await page.getByLabel('Step 2 target').inputValue()).toBe('Email textbox');
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  it('generates draft tests with AI and shows the usage and rejected tests', async () => {
    // Raise this user's team limit with the service role (users cannot), so the panel enables Generate.
    const url = process.env.SUPABASE_URL!;
    const user = createClient(url, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    await user.auth.signInWithPassword({ email, password: 'correct-horse-battery' });
    const { data: teams } = await user.from('teams').select('id');
    const service = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
    const { error } = await service.from('teams').update({ monthly_token_limit: 1000 }).eq('id', teams![0].id);
    expect(error).toBeNull();

    try {
      const seen: unknown[] = [];
      await fakeFunction(200, {
        tests: [{ title: 'AI login', steps: [{ action: 'goto', url: 'login.html' }, { action: 'expectVisible', target: 'Email textbox' }] }],
        rejected: [{ title: 'Broken case', error: 'steps: Too small' }],
      }, seen);

      await page.getByRole('button', { name: 'Generate with AI' }).click();
      await page.getByText('AI usage this month: 0 / 1,000 tokens').waitFor();
      await page.getByLabel('What should be tested?').fill('The login form');
      await page.getByRole('button', { name: 'Generate', exact: true }).click();
      await page.getByRole('status').filter({ hasText: 'Saved 1 draft test(s).' }).waitFor();
      await page.getByRole('list', { name: 'Not generated' }).getByText(/Broken case/).waitFor();
      expect(seen[0]).toMatchObject({ teamId: teams![0].id, input: { kind: 'description', text: 'The login form', baseUrl: fixtureUrl + '/' } });

      const row = page.getByRole('row', { name: /AI login/ });
      await row.waitFor();
      expect(await row.textContent()).toContain('draft');
      expect(await row.textContent()).toContain('ai');
    } finally {
      await app.context().unroute(FN);
    }
  });

  it('falls back to manual mode when AI is unavailable, keeping the input', async () => {
    await fakeFunction(503, { error: { code: 'AI_UNAVAILABLE', message: 'AI service unavailable' } });
    try {
      await page.getByLabel('What should be tested?').fill('Checkout with a coupon');
      await page.getByRole('button', { name: 'Generate', exact: true }).click();
      const banner = page.getByRole('alert').filter({ hasText: 'AI unavailable: AI service unavailable.' });
      await banner.waitFor();
      await banner.getByRole('button', { name: 'Continue manually' }).click();
      await page.getByRole('complementary', { name: 'Manual mode help' }).getByText('Checkout with a coupon').waitFor();
      await page.getByRole('button', { name: 'Cancel' }).click();
    } finally {
      await app.context().unroute(FN);
    }
  });

  it('records a test without AI: relative URL, masked password, warnings, runnable', async () => {
    await page.getByRole('button', { name: 'Generate with AI' }).click();
    await page.getByRole('tab', { name: 'Recording' }).click();
    await page.getByRole('button', { name: 'Record' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved 1 draft test(s).' }).waitFor();
    const warnings = page.getByRole('list', { name: 'Warnings' });
    await warnings.getByText(/\{\{password\}\}/).waitFor();
    await warnings.getByText(/page\.once\('dialog'/).waitFor();
    expect(await page.content()).not.toContain('typed-secret-value');

    const row = page.getByRole('row', { name: /^Recorded / });
    expect(await row.textContent()).toContain('recorded');
    await row.getByRole('button', { name: /^Recorded / }).click();
    expect(await page.getByLabel('Step 1 url').inputValue()).toBe('login.html');
    expect(await page.getByLabel('Step 3 value').inputValue()).toBe('{{password}}');
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: /^Run Recorded / }).click();
    await page.getByRole('status').filter({ hasText: 'Run passed' }).waitFor({ timeout: 45_000 });
  });

  const addStep = async (n: number, action: string, fields: Record<string, string>) => {
    await page.getByRole('button', { name: 'Add step' }).click();
    await page.getByLabel(`Step ${n} action`).selectOption(action);
    for (const [f, v] of Object.entries(fields)) await page.getByLabel(`Step ${n} ${f}`).fill(v);
  };

  it('try-runs unsaved steps in the editor, till a step and in full, without saving', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Draft only');
    await page.getByLabel('Step 1 url').fill('login.html');
    await addStep(2, 'fill', { target: 'Email', value: '{{email}}' });
    await addStep(3, 'click', { target: 'Login button' });
    await addStep(4, 'expectVisible', { target: 'Nope heading' });
    await page.getByLabel('Step timeout (seconds)').fill('2');
    await page.getByLabel('Show browser').uncheck();

    await page.getByRole('button', { name: 'Run till step 3' }).click();
    await page.getByRole('status').filter({ hasText: 'Try run passed' }).waitFor({ timeout: 45_000 });
    expect(await page.getByLabel(/^Step \d passed$/).count()).toBe(3);

    await page.getByRole('button', { name: 'Try run', exact: true }).click();
    await expect.poll(() => page.getByLabel('Step 1 url').isDisabled()).toBe(true);
    await page.getByRole('status').filter({ hasText: 'Try run failed' }).waitFor({ timeout: 45_000 });
    await expect.poll(() => page.getByLabel('Step 1 url').isEnabled()).toBe(true);
    await page.getByLabel('Step 4 failed').waitFor();
    const shot = page.getByRole('img', { name: 'Try-run screenshot for step 4' });
    await shot.waitFor();
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'New test' }).waitFor();
    expect(await page.getByRole('row', { name: /Draft only/ }).count()).toBe(0);
  }, 120_000); // two full runs, each launching a browser

  it('rejects a malformed placeholder and keeps the step timeout', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Timeout kept');
    await page.getByLabel('Step 1 url').fill('login.html');
    await addStep(2, 'fill', { target: 'Email', value: '{{ bad name }}' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').getByText('Step 2 value: malformed {{…}} placeholder').waitFor();

    await page.getByLabel('Step 2 value').fill('{{email}}');
    await page.getByLabel('Step timeout (seconds)').fill('500');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').getByText('Step timeout must be between 1 and 120 seconds').waitFor();
    await page.getByLabel('Step timeout (seconds)').fill('3');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('button', { name: 'Timeout kept', exact: true }).click();
    expect(await page.getByLabel('Step timeout (seconds)').inputValue()).toBe('3');
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  it('runs a selection of tests in order', async () => {
    await page.getByLabel('Select Login works').check();
    await page.getByLabel('Select Timeout kept').check();
    const runSelected = page.getByRole('button', { name: 'Run selected (2)' });
    await runSelected.click();
    await expect.poll(() => runSelected.isDisabled()).toBe(true);
    await expect.poll(() => runSelected.isEnabled(), { timeout: 90_000 }).toBe(true);

    await page.getByRole('button', { name: 'Runs for Timeout kept' }).click();
    await page.getByRole('button', { name: /— passed/ }).first().waitFor();
    await page.getByRole('button', { name: 'Runs for Login works' }).click();
    await expect.poll(() => page.getByRole('button', { name: /— passed/ }).count()).toBeGreaterThanOrEqual(2);
  });

  it('joins a team by invite, sees the roster, and leaves', async () => {
    const peer = await peerUser();
    const teamId = await createTeam(peer.db, 'Partner QA');
    await inviteMember(peer.db, teamId, email);
    await page.reload();
    await page.getByRole('button', { name: 'Join Partner QA' }).click();
    await page.getByLabel('Team', { exact: true }).selectOption({ label: 'Partner QA' });
    await page.getByRole('button', { name: 'Team settings' }).click();
    await page.getByRole('cell', { name: peer.email }).waitFor();
    expect(await page.getByLabel('Invite by email').count()).toBe(0); // members cannot invite
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Leave team' }).click();
    await expect.poll(() => page.getByLabel('Team', { exact: true }).count()).toBe(0); // one team left, so no selector
  });

  it('lets an owner invite and revoke, and refuses to let the last owner leave', async () => {
    await page.getByRole('button', { name: 'Team settings' }).click();
    await page.getByLabel('Invite by email').fill('Someone-New@example.com');
    await page.getByRole('button', { name: 'Invite', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Invite sent to someone-new@example.com' }).waitFor();
    await page.getByRole('button', { name: 'Revoke invite someone-new@example.com' }).click();
    await expect.poll(() => page.getByRole('button', { name: 'Revoke invite someone-new@example.com' }).count()).toBe(0);
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Leave team' }).click();
    await page.getByRole('alert').filter({ hasText: 'a team needs at least one owner' }).waitFor();
    await page.getByRole('button', { name: 'Close team settings' }).click();
  });

  it('shows a teammate’s run live, without a reload', async () => {
    const peer = await peerUser();
    const teamId = await createTeam(peer.db, 'Live QA');
    const project = await createProject(peer.db, teamId, 'Shared web', 'http://localhost:3000');
    const testId = await saveTest(peer.db, { projectId: project.id, title: 'Shared login', status: 'saved', steps: [{ action: 'goto', url: 'login' }] });
    await inviteMember(peer.db, teamId, email);
    await page.reload();
    await page.getByRole('button', { name: 'Join Live QA' }).click();
    await page.getByLabel('Team', { exact: true }).selectOption({ label: 'Live QA' });
    await page.getByRole('button', { name: 'Shared web' }).click();
    await page.getByRole('button', { name: 'Runs for Shared login' }).click();
    await page.getByText('No runs yet.').waitFor();

    const runId = await createRun(peer.db, testId);
    await beatRun(peer.db, runId);
    await page.getByRole('button', { name: /— running/ }).click();
    await recordSteps(peer.db, runId, [{ index: 0, status: 'passed', error: null, screenshot_path: null }]);
    await updateRun(peer.db, runId, { status: 'passed', error: null, duration_ms: 42 });
    await page.getByRole('button', { name: /\(42 ms\) — passed/ }).waitFor({ timeout: 15_000 });
    await expect.poll(() => page.getByLabel('passed', { exact: true }).count(), { timeout: 15_000 }).toBe(1);
  });

  it('shows an offline banner and disables editing until back online', async () => {
    const addProject = page.getByRole('button', { name: 'Add project' });
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.getByText('You are offline.').waitFor();
    expect(await addProject.isDisabled()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => addProject.isEnabled()).toBe(true);
    expect(await page.getByText('You are offline.').count()).toBe(0);
  });
});
