# Plan 7: Release Prep (Secret Confinement, Download Browser, Hardening, Packaging, Live AI Check), Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make E2E Studio installable and safe to hand to a team.
- **Secret confinement:** a `{{secret}}` can only be typed into a form, and only on the project's own site.
- **Download browser:** a missing browser shows a "Download browser" button (spec §7).
- **Electron hardening:** fuses, single instance, deny-all permissions, a CSP built from the Supabase URL, and a refusal to store secrets in plain text on Linux.
- **Packaging:** an `electron-builder` build that ships Playwright, plus a smoke check of the packaged app.
- **Live AI check:** a script for the one approved real `generate-tests` call (Plan 2 follow-up). The plan writes it; it is run only with the owner's go-ahead.

**Architecture:**
- **Secrets:** main already merges local secrets into the run's variables. Now it also sends the runner the secret *names* (`secretKeys`).
  - Before launching a browser, the runner rejects any step that uses a secret outside a `fill` or `select` value.
  - While running, it types a secret only when the page is on `base_url`'s origin. The check lives in `packages/steps/src/vars.ts` (pure) and `packages/runner/src/run.ts`.
- **Browser:** `launchBrowser` throws one recognisable message, `NO_BROWSER` (exported from `@e2e-studio/steps` so the renderer can match it without loading Playwright), when neither bundled Chromium nor Chrome starts.
  - A new `browser:install` IPC channel runs Playwright's own `cli.js install chromium` as a `utilityProcess`.
  - In a packaged build, `PLAYWRIGHT_BROWSERS_PATH` points at `userData/browsers`, so runs, codegen and the install all share it. Dev keeps Playwright's default cache.
  - No browser is shipped inside the installer.
- **Packaging:** main, preload, runner and renderer are already bundled by esbuild or Vite, so the only runtime dependency left is `playwright` (+ `playwright-core`). Everything else moves to `devDependencies`.
  - `electron-builder` packs `dist/` plus Playwright, with Playwright unpacked from the asar, and sets the Electron fuses.
  - A Node smoke script checks the packaged layout and fuses. The fuses block Playwright from driving the packaged app (no `--inspect`), so the end-to-end check of the packaged app is a short manual checklist.

**Tech Stack:** Electron 45 (`utilityProcess`, `session`, `safeStorage`), Playwright 1.65 CLI, electron-builder + `@electron/fuses` (new dev dependencies), Vite `loadEnv`, Vitest 5, Playwright `_electron`, Deno for the live smoke.

**Spec:** `docs/superpowers/specs/2026-11-27-e2e-studio-design.md` §2, §3, §4, §6.5, §7 and the Security line. Also read:
- `docs/superpowers/plans/2026-11-28-plan-3a-followups.md` §(c);
- `docs/superpowers/plans/2026-11-28-plan-3b-followups.md`, "Security / packaging";
- `docs/superpowers/plans/2026-11-27-plan-1-followups.md` m7;
- `docs/superpowers/plans/2026-11-27-plan-2-followups.md`, the live-call line;
- `docs/superpowers/plans/2026-11-29-plan-6-followups.md`.

## Global Constraints

- TypeScript strict and ESM everywhere. Workspace imports use explicit `.ts` specifiers.
- New dependencies: only `electron-builder` and `@electron/fuses`, both as `devDependencies` of `@e2e-studio/desktop`. Nothing else.
- The renderer stays `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`.
  - One new IPC channel, `browser:install`, takes no arguments and goes through the existing `handle()` frame check.
  - Main validates every request field with Zod.
- Secret values never reach the renderer, Supabase or runner events; main still redacts errors.
- A secret may be used only as a `fill` or `select` value, and is typed only while the page's origin equals `base_url`'s origin.
- No test calls Claude. The live smoke script is never run by a test or by an implementer; only the controller runs it, after the owner says yes in chat.
- No test downloads a browser.
- Every task ends with these passing:
  - `npm test` and `npm run typecheck`;
  - `npm run test:app` for Tasks 1–3;
  - `npm run package && npm run smoke:package` for Task 4.
- `npm run test:app` must pass twice in a row before the plan is called done.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Deliberately out of scope** (record in `docs/superpowers/plans/2026-11-29-plan-7-followups.md`, Task 6):
- code signing and notarization;
- auto-update;
- Windows and Linux installers (config only, not built or tested);
- moving the renderer off `file://` (so `GrantFileProtocolExtraPrivileges` can be turned off);
- failure screenshots that show a typed secret;
- shipping a browser inside the installer.

---

## File map

| File | Responsibility |
|---|---|
| `packages/steps/src/vars.ts` (+ `vars.test.ts`) | `findSecretMisuse`, `usesSecret`, `sameOrigin`, `NO_BROWSER` |
| `packages/runner/src/run.ts` (+ `run.test.ts`) | Secret pre-flight and origin check; `launchBrowser` → `NO_BROWSER` |
| `packages/runner/src/worker.ts` | `WorkerRequest.secretKeys` |
| `apps/desktop/src/main/runs.ts` (+ `runs.test.ts`) | Send `secretKeys` |
| `apps/desktop/src/main/browser.ts` (+ `browser.test.ts`) | `createBrowserHost`: `cli.js install chromium` |
| `apps/desktop/src/main/record.ts` (+ test) | `NO_BROWSER` after the Chrome retry |
| `apps/desktop/src/main/main.ts`, `preload.ts` | `browser:install`, browsers path, hardening |
| `apps/desktop/src/renderer/DownloadBrowser.tsx` | The button |
| `apps/desktop/src/renderer/RunsPanel.tsx`, `TestEditor.tsx`, `GeneratePanel.tsx` | Show the button |
| `apps/desktop/csp.ts` (+ `csp.test.ts`), `apps/desktop/vite.config.ts` | CSP from `VITE_SUPABASE_URL` |
| `apps/desktop/package.json`, `apps/desktop/electron-builder.json`, `apps/desktop/scripts/package-smoke.mjs`, root `package.json`, `.gitignore` | Packaging |
| `supabase/functions/generate-tests/smoke-live.ts`, root `package.json` | Live AI check script |
| `apps/desktop/test/app.e2e.test.ts` | Secret e2e changes; permissions; CSP |
| spec, `2026-11-29-plan-6-followups.md`, `2026-11-29-plan-7-followups.md`, `docs/release.md` | Docs |

---

### Task 1: Secret confinement

**Files:**
- Modify: `packages/steps/src/vars.ts`, `packages/steps/src/vars.test.ts`
- Modify: `packages/runner/src/run.ts`, `packages/runner/src/run.test.ts`, `packages/runner/src/worker.ts`
- Modify: `apps/desktop/src/main/runs.ts`, `apps/desktop/src/main/runs.test.ts`
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Produces (in `@e2e-studio/steps`):
  ```ts
  export function findSecretMisuse(steps: Step[], secretKeys: string[]): string | null
  export function usesSecret(step: Step, secretKeys: string[]): boolean
  export function sameOrigin(pageUrl: string, baseUrl: string): boolean   // false for opaque ('null') origins
  ```
- `RunOptions.secretKeys?: string[]` and `WorkerRequest.secretKeys?: string[]`.

- [ ] **Step 1: Write the failing unit tests**

Append to `packages/steps/src/vars.test.ts`. Add `findSecretMisuse, sameOrigin, usesSecret` to its import from `./vars.ts`.

```ts
describe('secret confinement', () => {
  const keys = ['password'];

  it('allows a secret as a fill or select value', () => {
    expect(findSecretMisuse([
      { action: 'goto', url: 'login' },
      { action: 'fill', target: 'Password', value: '{{password}}' },
      { action: 'select', target: 'Pin', value: '{{ password }}' },
    ], keys)).toBeNull();
  });

  it('rejects a secret anywhere else, naming the step', () => {
    expect(findSecretMisuse([{ action: 'goto', url: 'login?p={{password}}' }], keys)).toBe(
      'Step 1: secret "password" can only be used as a fill or select value',
    );
    expect(findSecretMisuse([
      { action: 'goto', url: 'login' },
      { action: 'expectText', target: 'Email', value: '{{password}}' },
    ], keys)).toMatch(/^Step 2: /);
    expect(findSecretMisuse([{ action: 'fill', target: '{{password}}', value: 'x' }], keys)).toMatch(/^Step 1: /);
  });

  it('ignores shared variables with no secret of that name', () => {
    expect(findSecretMisuse([{ action: 'goto', url: '{{path}}' }], keys)).toBeNull();
  });

  it('tells whether a step uses a secret', () => {
    expect(usesSecret({ action: 'fill', target: 'Password', value: '{{password}}' }, keys)).toBe(true);
    expect(usesSecret({ action: 'fill', target: 'Email', value: '{{email}}' }, keys)).toBe(false);
  });

  it('compares origins, never matching opaque ones', () => {
    expect(sameOrigin('http://127.0.0.1:3000/login', 'http://127.0.0.1:3000/')).toBe(true);
    expect(sameOrigin('http://evil.test/login', 'http://127.0.0.1:3000/')).toBe(false);
    expect(sameOrigin('about:blank', 'http://127.0.0.1:3000/')).toBe(false);
    expect(sameOrigin('file:///a.html', 'file:///b/')).toBe(false);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run packages/steps/src/vars.test.ts`
Expected: FAIL (`findSecretMisuse` is not exported).

- [ ] **Step 3: Implement in `vars.ts`**

```ts
/** Spec §4: a secret is typed into a form, never put in a URL, a target or an assertion. */
const SECRET_FIELDS: Partial<Record<Step['action'], string[]>> = { fill: ['value'], select: ['value'] };

const secretsIn = (value: string, secretKeys: string[]) => [...value.matchAll(VAR)].map((m) => m[1]).filter((n) => secretKeys.includes(n));

export function findSecretMisuse(steps: Step[], secretKeys: string[]): string | null {
  for (const [i, step] of steps.entries()) {
    for (const [field, value] of Object.entries(step)) {
      if (field === 'action' || typeof value !== 'string') continue;
      const [name] = secretsIn(value, secretKeys);
      if (name && !SECRET_FIELDS[step.action]?.includes(field)) {
        return `Step ${i + 1}: secret "${name}" can only be used as a fill or select value`;
      }
    }
  }
  return null;
}

export const usesSecret = (step: Step, secretKeys: string[]) =>
  Object.entries(step).some(([k, v]) => k !== 'action' && typeof v === 'string' && secretsIn(v, secretKeys).length > 0);

/** Opaque origins (about:blank, file:, data:) never match, so a secret is never typed there. */
export function sameOrigin(pageUrl: string, baseUrl: string): boolean {
  const origin = new URL(pageUrl).origin;
  return origin !== 'null' && origin === new URL(baseUrl).origin;
}
```

- [ ] **Step 4: Run the unit tests**

Run: `npx vitest run packages/steps/src/vars.test.ts`
Expected: PASS.

- [ ] **Step 5: Enforce it in the runner (failing test first)**

Append to `packages/runner/src/run.test.ts`, inside `describe('runTest', …)`:

```ts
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
```

Run: `npx vitest run packages/runner/src/run.test.ts`
Expected: the two new tests FAIL. `secretKeys` is unknown, so typecheck also flags it.

In `run.ts`:
- add `secretKeys?: string[];` to `RunOptions`;
- import `findSecretMisuse, sameOrigin, usesSecret` from `@e2e-studio/steps`;
- after the `missing` check, add:

```ts
  const secretKeys = opts.secretKeys ?? [];
  const misuse = findSecretMisuse(test.steps, secretKeys);
  if (misuse) return finish('failed', misuse);
```

Inside the step loop, as the first line of the `try`:

```ts
        if (usesSecret(test.steps[i], secretKeys) && !sameOrigin(page.url(), baseUrl)) {
          throw new Error(`Secret not typed: the page is not on ${new URL(baseUrl).origin}`);
        }
```

In `worker.ts`, add `secretKeys?: string[];` to `WorkerRequest`. It is already spread into `runTest` options.

In `apps/desktop/src/main/runs.ts`, add `secretKeys: Object.keys(secrets),` to the `work` object.

In `runs.test.ts`, extend the existing test that checks the posted `WorkerRequest` with `secretKeys: [<the secret names that test's getSecrets returns>]`. If no test checks the posted request, add one in the same style as the file's existing tests.

- [ ] **Step 6: Update the e2e tests**

In `apps/desktop/test/app.e2e.test.ts`, the test "records a failing run with a redacted error and the failure screenshot" uses `{{password}}` as an `expectText` value, which is now refused. Change its step 2 to a fill into a missing field, so it still fails with a screenshot:

```ts
    await page.getByLabel('Step 2 action').selectOption('fill');
    await page.getByLabel('Step 2 target').fill('Missing field');
    await page.getByLabel('Step 2 value').fill('{{password}}');
```

Delete the line `expect(await page.getByRole('status').textContent()).toContain('***');`, since the error no longer contains the secret. Keep the `not.toContain('hunter2-secret')` check and the screenshot checks.

Add right after that test:

```ts
  it('refuses to put a secret in a URL', async () => {
    await page.getByRole('button', { name: 'New test' }).click();
    await page.getByLabel('Title').fill('Secret in URL');
    await page.getByLabel('Step 1 url').fill('login.html?leak={{password}}');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Run Secret in URL' }).click();
    await page.getByRole('status').filter({ hasText: 'secret "password" can only be used as a fill or select value' }).waitFor({ timeout: 30_000 });
    expect(await page.content()).not.toContain('hunter2-secret');
  });
```

Check every later e2e test that counts tests or runs. "Runs a selection" picks tests by name, so it is unaffected. Adjust any count the new test changes.

- [ ] **Step 7: Run everything**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/steps/src/vars.ts packages/steps/src/vars.test.ts packages/runner/src/run.ts packages/runner/src/run.test.ts packages/runner/src/worker.ts apps/desktop/src/main/runs.ts apps/desktop/src/main/runs.test.ts apps/desktop/test/app.e2e.test.ts
git commit -m "feat: confine secrets to fill/select values on the base URL origin

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Missing browser signal and the Download browser action

**Files:**
- Modify: `packages/steps/src/vars.ts` (`NO_BROWSER`)
- Modify: `packages/runner/src/run.ts`, `packages/runner/src/run.test.ts`
- Modify: `apps/desktop/src/main/record.ts`, `apps/desktop/src/main/record.test.ts`
- Create: `apps/desktop/src/main/browser.ts`, `apps/desktop/src/main/browser.test.ts`
- Modify: `apps/desktop/src/main/main.ts`, `apps/desktop/src/main/preload.ts`
- Create: `apps/desktop/src/renderer/DownloadBrowser.tsx`
- Modify: `apps/desktop/src/renderer/RunsPanel.tsx`, `TestEditor.tsx`, `GeneratePanel.tsx`

**Interfaces:**
- Produces:
  ```ts
  // @e2e-studio/steps
  export const NO_BROWSER = 'No browser found: download one with the Download browser button, or install Google Chrome';
  // @e2e-studio/runner run.ts
  export async function launchBrowser(headless: boolean, launch?: (o: LaunchOptions) => Promise<Browser>): Promise<Browser>
  // main/browser.ts
  export function createBrowserHost(opts: { cliPath: () => string }): { install(): Promise<void> }
  // preload: window.e2e.browser.install(): Promise<void>
  ```

- [ ] **Step 1: Write the failing runner test**

Append to `run.test.ts` (import `launchBrowser` from `./run.ts` and `NO_BROWSER` from `@e2e-studio/steps`):

```ts
describe('launchBrowser', () => {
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
```

If `delete process.env.E2E_BROWSER_CHANNEL` is needed for the test to take the fallback path, add it in a `beforeEach` of this describe.

Run: `npx vitest run packages/runner/src/run.test.ts -t launchBrowser`
Expected: FAIL (`NO_BROWSER` is not exported).

- [ ] **Step 2: Implement `NO_BROWSER` and `launchBrowser`**

In `packages/steps/src/vars.ts`:

```ts
/** Spec §7: the one message every "no browser" failure carries, so the UI can offer "Download browser". */
export const NO_BROWSER = 'No browser found: download one with the Download browser button, or install Google Chrome';
```

In `run.ts`, import `NO_BROWSER` and `type LaunchOptions` (from `playwright`). Replace `launchBrowser` with:

```ts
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
```

Run: `npx vitest run packages/runner/src/run.test.ts`
Expected: PASS.

- [ ] **Step 3: Recorder uses the same message**

In `record.ts`:
- import `NO_BROWSER` from `@e2e-studio/steps`;
- widen `MISSING_BROWSER` to `/Executable doesn't exist|does not support|is not found/i`;
- after the Chrome retry, before the generic `Recorder failed` throw, add `if (r.code !== 0 && MISSING_BROWSER.test(r.stderr)) throw new Error(NO_BROWSER);`.

In `record.test.ts`, add a test in the file's existing style:
- the first child writes `Executable doesn't exist` to stderr;
- the second (`--channel chrome`) child writes `Chromium distribution 'chrome' is not found` and exits 1;
- `record()` rejects with `NO_BROWSER`.

- [ ] **Step 4: The browser host (failing test first)**

`apps/desktop/src/main/browser.test.ts`:

```ts
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Child = EventEmitter & { stderr: EventEmitter; args: string[] };
const children: Child[] = [];
vi.mock('electron', () => ({
  utilityProcess: {
    fork: (_path: string, args: string[]) => {
      const c = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), args });
      children.push(c);
      return c;
    },
  },
}));

import { createBrowserHost } from './browser.ts';

beforeEach(() => {
  children.length = 0;
});

describe('createBrowserHost', () => {
  it('runs playwright install chromium and resolves on exit 0', async () => {
    const host = createBrowserHost({ cliPath: () => '/pw/cli.js' });
    const done = host.install();
    expect(children[0].args).toEqual(['install', 'chromium']);
    children[0].emit('exit', 0);
    await expect(done).resolves.toBeUndefined();
  });

  it('shares one download between concurrent clicks', async () => {
    const host = createBrowserHost({ cliPath: () => '/pw/cli.js' });
    const a = host.install();
    const b = host.install();
    expect(children).toHaveLength(1);
    children[0].emit('exit', 0);
    await Promise.all([a, b]);
  });

  it('rejects with the last stderr line on failure, then allows a retry', async () => {
    const host = createBrowserHost({ cliPath: () => '/pw/cli.js' });
    const done = host.install();
    children[0].stderr.emit('data', Buffer.from('Downloading…\nError: getaddrinfo ENOTFOUND cdn\n'));
    children[0].emit('exit', 1);
    await expect(done).rejects.toThrow('Browser download failed: Error: getaddrinfo ENOTFOUND cdn');
    void host.install();
    expect(children).toHaveLength(2);
  });

  it('rejects when Playwright cannot be found', async () => {
    const host = createBrowserHost({ cliPath: () => { throw new Error('Cannot find module playwright'); } });
    await expect(host.install()).rejects.toThrow('Cannot find module playwright');
  });
});
```

Run: `npx vitest run apps/desktop/src/main/browser.test.ts`
Expected: FAIL (cannot find `./browser.ts`).

`apps/desktop/src/main/browser.ts`:

```ts
import { utilityProcess } from 'electron';

/** Spec §7 "Download browser": Playwright's own installer, into PLAYWRIGHT_BROWSERS_PATH (set by main when packaged). */
export function createBrowserHost(opts: { cliPath: () => string }) {
  let active: Promise<void> | null = null;
  return {
    install(): Promise<void> {
      active ??= new Promise<void>((resolve, reject) => {
        const child = utilityProcess.fork(opts.cliPath(), ['install', 'chromium'], { stdio: ['ignore', 'ignore', 'pipe'], serviceName: 'Browser download' });
        let stderr = '';
        child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
        child.on('exit', (code) => {
          if (code === 0) return resolve();
          const last = stderr.trim().split('\n').pop();
          reject(new Error(`Browser download failed: ${last || `exit code ${code}`}`));
        });
      }).finally(() => {
        active = null;
      });
      return active;
    },
  };
}
```

Run: `npx vitest run apps/desktop/src/main/browser.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire main and preload**

In `main.ts`:
- near the top, after the `E2E_USER_DATA` line:
  ```ts
  // Packaged: browsers live in userData, shared by runs, codegen and "Download browser" (forks inherit process.env).
  if (app.isPackaged) process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(app.getPath('userData'), 'browsers');
  ```
- inside `whenReady`, name the existing cli resolver and reuse it:
  ```ts
  // playwright's package exports do not expose cli.js; resolve it next to its package.json.
  const playwrightCli = () => join(dirname(require.resolve('playwright/package.json')), 'cli.js');
  ```
  Pass `cliPath: playwrightCli` to `createRecordHost`, and add `const browsers = createBrowserHost({ cliPath: playwrightCli });`;
- add `handle('browser:install', () => browsers.install());`.

In `preload.ts`, add `browser: { install: () => ipcRenderer.invoke('browser:install') as Promise<void> },` to `api`.

- [ ] **Step 6: The button**

`apps/desktop/src/renderer/DownloadBrowser.tsx`:

```tsx
import { useState } from 'react';
import { NO_BROWSER } from '@e2e-studio/steps';

/** Spec §7: shown wherever a run, crawl or recording failed because no browser could start. */
export function DownloadBrowser({ error }: { error?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!error?.includes(NO_BROWSER)) return null;

  async function download() {
    setBusy(true);
    setNote(null);
    try {
      await window.e2e.browser.install();
      setNote('Browser downloaded. Try again.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="banner" role="group" aria-label="Missing browser">
      <span>No browser was found for running tests.</span>
      <button className="primary" disabled={busy} onClick={() => void download()}>
        {busy ? 'Downloading…' : 'Download browser'}
      </button>
      {note && <span>{note}</span>}
    </div>
  );
}
```

Render it in three places:
- **`RunsPanel.tsx`:** directly after the live status `</p>`, add `<DownloadBrowser error={live.error} />`.
- **`TestEditor.tsx`:** directly after the try-run status `</p>` (inside the `{trial && (…)}` block, which becomes a fragment), add `<DownloadBrowser error={trial.error} />`.
- **`GeneratePanel.tsx`:** directly after `{error && <p role="alert" className="error">{error}</p>}`, add `<DownloadBrowser error={error} />`.

If `window.e2e` is typed from `E2EApi` (`env.d.ts`), the new `browser` key is typed automatically.

- [ ] **Step 7: Run everything**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS. No test triggers a real download; the button is covered by the host unit tests and typecheck.

- [ ] **Step 8: Commit**

```bash
git add packages/steps/src/vars.ts packages/runner/src/run.ts packages/runner/src/run.test.ts apps/desktop/src/main/record.ts apps/desktop/src/main/record.test.ts apps/desktop/src/main/browser.ts apps/desktop/src/main/browser.test.ts apps/desktop/src/main/main.ts apps/desktop/src/main/preload.ts apps/desktop/src/renderer/DownloadBrowser.tsx apps/desktop/src/renderer/RunsPanel.tsx apps/desktop/src/renderer/TestEditor.tsx apps/desktop/src/renderer/GeneratePanel.tsx
git commit -m "feat: Download browser action when no browser can start

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Electron runtime hardening and CSP from the Supabase URL

**Files:**
- Create: `apps/desktop/csp.ts`, `apps/desktop/csp.test.ts`
- Modify: `apps/desktop/vite.config.ts`
- Modify: `apps/desktop/src/main/main.ts`
- Modify: `apps/desktop/test/app.e2e.test.ts`
- Modify: root `tsconfig.json` only if `apps/desktop/csp.ts` is not already covered by `"include": ["apps", …]` (it is)

**Interfaces:**
- Produces: `export function cspFor(supabaseUrl: string): string` in `apps/desktop/csp.ts`.

- [ ] **Step 1: Write the failing CSP test**

`apps/desktop/csp.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { cspFor } from './csp.ts';

describe('cspFor', () => {
  it('allows only the configured Supabase origin, over http and ws', () => {
    expect(cspFor('http://127.0.0.1:54321')).toContain("connect-src 'self' http://127.0.0.1:54321 ws://127.0.0.1:54321");
    expect(cspFor('http://127.0.0.1:54321')).toContain("img-src 'self' data: blob: http://127.0.0.1:54321");
  });

  it('uses wss for an https project and drops any path', () => {
    const csp = cspFor('https://abc.supabase.co/');
    expect(csp).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co");
    expect(csp).not.toContain('*');
  });

  it('locks down objects, base URLs and form posts', () => {
    const csp = cspFor('https://abc.supabase.co');
    for (const d of ["object-src 'none'", "base-uri 'none'", "form-action 'none'", "default-src 'self'", "script-src 'self'"]) {
      expect(csp).toContain(d);
    }
  });

  it('refuses a non-http URL', () => {
    expect(() => cspFor('ftp://x')).toThrow('VITE_SUPABASE_URL must be an http(s) URL');
  });
});
```

Run: `npx vitest run apps/desktop/csp.test.ts`
Expected: FAIL (cannot find `./csp.ts`).

- [ ] **Step 2: Implement `csp.ts` and use it in Vite**

`apps/desktop/csp.ts`:

```ts
/** Production renderer CSP: only the app's own files and the one Supabase project it was built for. */
export function cspFor(supabaseUrl: string): string {
  const u = new URL(supabaseUrl);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('VITE_SUPABASE_URL must be an http(s) URL');
  const ws = `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${u.origin}`,
    `connect-src 'self' ${u.origin} ${ws}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}
```

In `vite.config.ts`:
- delete the `CSP` constant;
- import `{ cspFor }` from `./csp.ts` and `loadEnv` from `vite`;
- turn the config into a function, so the CSP is built from the URL the bundle is built with:

```ts
export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, here('.'), 'VITE_');
  const csp: Plugin = {
    name: 'csp',
    apply: 'build',
    transformIndexHtml: (html) => {
      if (!env.VITE_SUPABASE_URL) throw new Error('VITE_SUPABASE_URL must be set to build the renderer');
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${cspFor(env.VITE_SUPABASE_URL)}" />`);
    },
  };
  return {
    root: here('./src/renderer'),
    base: './',
    envDir: here('.'),
    plugins: [react(), csp],
    build: { outDir: here('./dist/renderer'), emptyOutDir: true },
  };
});
```

`command` is unused. Drop it from the destructuring if typecheck complains. Keep the existing comment "Production only: the dev server needs inline HMR scripts…" above the plugin.

Run: `npx vitest run apps/desktop/csp.test.ts && npm run build -w @e2e-studio/desktop` with the env from `node scripts/with-supabase-env.mjs`, i.e. `node scripts/with-supabase-env.mjs npm run build -w @e2e-studio/desktop`.
Expected: PASS. `apps/desktop/dist/renderer/index.html` contains `object-src 'none'` and `http://127.0.0.1:54321`, and no `*.supabase.co`.

- [ ] **Step 3: Write the failing e2e tests**

In `app.e2e.test.ts`, extend "opens the main window with a locked-down renderer":

```ts
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('*.supabase.co');
```

Add right after it (before or after the background-throttling test):

```ts
  it('denies every web permission and refuses new windows', async () => {
    expect(await page.evaluate(async () => (await navigator.permissions.query({ name: 'notifications' as PermissionName })).state)).toBe('denied');
    expect(await page.evaluate(() => window.open('https://example.com') === null)).toBe(true);
  });
```

Run: `npm run test:app`
Expected: the permission test FAILS (state `prompt` or `granted`). The CSP assertions pass after Step 2.

- [ ] **Step 4: Harden `main.ts`**

- **Single instance and permissions:** add `session` to the `electron` import, and add this right after the `PLAYWRIGHT_BROWSERS_PATH` / `E2E_USER_DATA` lines. It must come after `setPath('userData')`, because the lock is per userData directory:

```ts
// One window per user profile: a second launch focuses the first instead of racing it for secrets.json / auth.json.
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

// Every web contents, current or future: no new windows, no navigation away, no <webview>.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('will-attach-webview', (e) => e.preventDefault());
});
```

- **Window handlers:** in `createWindow`, delete the two lines `win.webContents.setWindowOpenHandler(...)` and `win.webContents.on('will-navigate', ...)`, which the hook above now covers.
- **Permission handlers:** at the top of the `whenReady` callback, add:

```ts
  // The app needs no camera, mic, notifications, geolocation, clipboard-read…: deny them all.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
```

- **Linux keyring:** in `cipher.encrypt`, after the `isEncryptionAvailable` check, add:

```ts
      // Linux with no keyring falls back to "basic_text", which is not encryption: refuse rather than store secrets in the clear.
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
        throw new Error('No OS keyring found: install and unlock one (e.g. GNOME Keyring) to store secrets');
      }
```

- [ ] **Step 5: Run everything**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/csp.ts apps/desktop/csp.test.ts apps/desktop/vite.config.ts apps/desktop/src/main/main.ts apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): single instance, deny-all permissions, CSP from the Supabase URL, Linux keyring guard

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Packaging with electron-builder

**Files:**
- Modify: `apps/desktop/package.json`
- Create: `apps/desktop/electron-builder.json`
- Create: `apps/desktop/scripts/package-smoke.mjs`
- Modify: root `package.json` (scripts), `.gitignore`
- Modify: `package-lock.json` (by npm)

**Interfaces:**
- Produces: root scripts `npm run package` (an unsigned macOS `.app` in `apps/desktop/release/`) and `npm run smoke:package`.

- [ ] **Step 1: Restructure the desktop package's dependencies**

main, preload and runner are bundled by esbuild and the renderer by Vite. Only Playwright is loaded from `node_modules` at runtime (it stays external).

In `apps/desktop/package.json`:
- set `"dependencies": { "playwright": "^1.65.1" }`;
- move `@e2e-studio/runner`, `@e2e-studio/steps`, `@supabase/supabase-js`, `react`, `react-dom` and `zod` into `devDependencies`;
- add `"productName": "E2E Studio"`, `"description": "Create and run end-to-end tests for web apps"` and `"author": "E2E Studio"` (electron-builder needs them).

Install the two new dev dependencies:

```bash
npm install -D -w @e2e-studio/desktop electron-builder @electron/fuses
```

Then `npm test && npm run typecheck`. Expected: PASS, since nothing changed at runtime.

- [ ] **Step 2: electron-builder config**

`apps/desktop/electron-builder.json`:

```json
{
  "appId": "app.e2estudio.desktop",
  "productName": "E2E Studio",
  "directories": { "output": "release", "buildResources": "build" },
  "files": ["dist/**", "!dist/**/*.map", "package.json"],
  "asar": true,
  "asarUnpack": ["node_modules/playwright/**", "node_modules/playwright-core/**"],
  "mac": { "target": ["dir", "dmg"], "identity": null, "category": "public.app-category.developer-tools" },
  "win": { "target": ["nsis"] },
  "linux": { "target": ["AppImage"], "category": "Development" },
  "electronFuses": {
    "runAsNode": false,
    "enableCookieEncryption": true,
    "enableNodeOptionsEnvironmentVariable": false,
    "enableNodeCliInspectArguments": false,
    "enableEmbeddedAsarIntegrityValidation": true,
    "onlyLoadAppFromAsar": true
  }
}
```

In `apps/desktop/package.json` scripts, add:
`"package": "npm run build && electron-builder --config electron-builder.json --mac dir --publish never"`.

In the root `package.json`, add:
- `"package": "node scripts/with-supabase-env.mjs npm run package -w @e2e-studio/desktop"`;
- `"smoke:package": "node apps/desktop/scripts/package-smoke.mjs"`.

In `.gitignore`, add `apps/desktop/release/`.

`with-supabase-env.mjs` bakes the local Supabase URL into the build. A release build for a hosted project instead sets `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` itself and runs `npm run package -w @e2e-studio/desktop`. Task 6 documents this.

Note on workspaces: npm hoists `playwright` to the root `node_modules`. electron-builder (v25+) collects hoisted production dependencies of the app package. If the packed app lacks `node_modules/playwright`, check `npx electron-builder --version`, read its "node module collector" docs in `node_modules/app-builder-lib`, and fix it in config. Record what you found. Do not add a dependency.

- [ ] **Step 3: Write the smoke script (it fails until a build exists)**

`apps/desktop/scripts/package-smoke.mjs`:

```js
// Checks the packaged macOS app: layout, Playwright shipped unpacked, fuses set.
// Run after `npm run package`. The fuses stop Playwright from driving the packaged app, so the
// end-to-end check is the manual list in docs/release.md.
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

const release = fileURLToPath(new URL('../release/', import.meta.url));
const macDir = readdirSync(release).find((d) => d.startsWith('mac'));
if (!macDir) throw new Error(`No mac* build in ${release}; run npm run package first`);
const appPath = join(release, macDir, 'E2E Studio.app');
const resources = join(appPath, 'Contents', 'Resources');

let failed = false;
const check = (ok, label) => {
  console.log(`${ok ? 'ok' : 'FAIL'} - ${label}`);
  if (!ok) failed = true;
};

check(existsSync(join(resources, 'app.asar')), 'app.asar exists');
const unpacked = join(resources, 'app.asar.unpacked', 'node_modules');
check(existsSync(join(unpacked, 'playwright', 'cli.js')), 'playwright/cli.js is unpacked (record + Download browser)');
check(existsSync(join(unpacked, 'playwright-core', 'package.json')), 'playwright-core is unpacked');
const req = createRequire(join(resources, 'app.asar.unpacked', 'x.js'));
check(Boolean(req.resolve('playwright')), 'playwright resolves from the unpacked app');

const fuses = await getCurrentFuseWire(join(appPath, 'Contents', 'MacOS', 'E2E Studio'));
const off = (o) => fuses[o] === FuseV1Options.Disable || fuses[o] === '0' || fuses[o] === 48; // "0" byte
const on = (o) => fuses[o] === FuseV1Options.Enable || fuses[o] === '1' || fuses[o] === 49; // "1" byte
check(off(FuseV1Options.RunAsNode), 'fuse RunAsNode off');
check(off(FuseV1Options.EnableNodeOptionsEnvironmentVariable), 'fuse NODE_OPTIONS off');
check(off(FuseV1Options.EnableNodeCliInspectArguments), 'fuse --inspect off');
check(on(FuseV1Options.EnableEmbeddedAsarIntegrityValidation), 'fuse asar integrity on');
check(on(FuseV1Options.OnlyLoadAppFromAsar), 'fuse only-load-from-asar on');

if (failed) process.exit(1);
console.log('PACKAGE SMOKE OK');
```

`getCurrentFuseWire` returns a wire keyed by `FuseV1Options`. Its values' exact type (enum, char code or string) depends on the installed `@electron/fuses` version. Read its `.d.ts` and simplify `on`/`off` to the one form it really returns. Keep the five checks.

Run: `npm run smoke:package`
Expected: FAIL (`No mac* build`).

- [ ] **Step 4: Build and smoke**

Run: `npm run package && npm run smoke:package`
Expected: `PACKAGE SMOKE OK`. The `.app` is unsigned (`identity: null`), which is fine locally.

If the build fails on fuses or asar integrity, fix the config, not the smoke checks.

If the runner cannot be forked from inside the asar (seen only in the manual check in Task 6's `docs/release.md`), add `"dist/runner.cjs"` to `asarUnpack`. Then make main fork `join(__dirname, 'runner.cjs').replace('app.asar', 'app.asar.unpacked')` when `app.isPackaged`, and note it in the report.

- [ ] **Step 5: Run everything**

Run: `npm test && npm run typecheck && npm run test:app && npm run package && npm run smoke:package`
Expected: PASS. `test:app` still runs the dev build. The dependency move must not break it.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/package.json apps/desktop/electron-builder.json apps/desktop/scripts/package-smoke.mjs package.json package-lock.json .gitignore
git commit -m "build(desktop): electron-builder package with Playwright unpacked and fuses set

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Live AI check script (written, not run)

**Files:**
- Create: `supabase/functions/generate-tests/smoke-live.ts`
- Modify: root `package.json` (script)

**Interfaces:**
- Produces: `npm run smoke:fn:live`. It is never run by a test or an implementer.

- [ ] **Step 1: Write the script**

`supabase/functions/generate-tests/smoke-live.ts`:

```ts
// ONE real Claude call through the local stack, to confirm the live SDK accepts
// zodOutputFormat(...) in beta.messages.create (Plan 2 follow-up). It costs real tokens:
// run it only after the project owner has said yes.
// Needs: ANTHROPIC_API_KEY in supabase/functions/.env, then the edge runtime restarted
// (`docker restart supabase_edge_runtime_e2e-studio`, or `supabase functions serve`).
// Usage: npm run smoke:fn:live
const url = Deno.env.get('SUPABASE_URL') ?? 'http://127.0.0.1:54321';
const anon = Deno.env.get('SUPABASE_ANON_KEY');
const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!anon || !service) throw new Error('Set SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY (from `supabase status -o env`)');

function check(cond: unknown, label: string, detail?: unknown): asserts cond {
  if (!cond) {
    console.error(`FAIL - ${label}`, JSON.stringify(detail));
    Deno.exit(1);
  }
  console.log(`ok - ${label}`);
}

async function call(path: string, init: RequestInit) {
  const r = await fetch(url + path, init);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const headers = (key: string, token?: string): HeadersInit => ({
  apikey: key,
  'content-type': 'application/json',
  authorization: `Bearer ${token ?? key}`,
});

const signup = await call('/auth/v1/signup', {
  method: 'POST',
  headers: { apikey: anon, 'content-type': 'application/json' },
  body: JSON.stringify({ email: `live-${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() }),
});
const token: string | undefined = signup.body?.access_token;
check(token, 'signup returns a session', signup);

const team = await call('/rest/v1/rpc/create_team', { method: 'POST', headers: headers(anon, token), body: JSON.stringify({ p_name: 'Live smoke' }) });
const teamId: string = team.body;
check(typeof teamId === 'string', 'create_team returns the team id', team);

// Admin-only: the service role raises this team's monthly limit enough for one call.
const raise = await call(`/rest/v1/teams?id=eq.${teamId}`, {
  method: 'PATCH',
  headers: { ...headers(service), prefer: 'return=minimal' },
  body: JSON.stringify({ monthly_token_limit: 200000 }),
});
check(raise.status === 204, 'service role raises the token limit', raise);

const input = { kind: 'description', text: 'A login page with email and password fields and a Login button; a wrong password shows an error.', baseUrl: 'http://localhost:3000/' };
const res = await call('/functions/v1/generate-tests', { method: 'POST', headers: headers(anon, token), body: JSON.stringify({ teamId, input }) });
check(res.status === 200, 'generate-tests answers 200 (a real Claude call)', res);
check(Array.isArray(res.body?.tests) && res.body.tests.length > 0, 'at least one valid test came back', res.body);
console.log(`tests: ${res.body.tests.length}, rejected: ${res.body.rejected?.length ?? 0}`);
console.log(`first test: ${res.body.tests[0].title} (${res.body.tests[0].steps.length} steps)`);

const usage = await call(`/rest/v1/ai_usage?team_id=eq.${teamId}&select=input_tokens,output_tokens`, { method: 'GET', headers: headers(service) });
check(Array.isArray(usage.body) && usage.body.length > 0, 'ai_usage recorded the tokens', usage.body);
console.log(`tokens: ${usage.body.map((u: { input_tokens: number; output_tokens: number }) => `${u.input_tokens} in / ${u.output_tokens} out`).join(', ')}`);
console.log('LIVE SMOKE OK');
```

In the root `package.json`, add:
`"smoke:fn:live": "node scripts/with-supabase-env.mjs deno run --allow-net --allow-env supabase/functions/generate-tests/smoke-live.ts"`.

- [ ] **Step 2: Check it without running it**

Run: `deno check supabase/functions/generate-tests/smoke-live.ts`. It type-checks only; nothing is called. Then run `npm test && npm run typecheck`.
Expected: PASS. Do **not** run `npm run smoke:fn:live`.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/generate-tests/smoke-live.ts package.json
git commit -m "chore: live generate-tests smoke script (run only with approval)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Spec, release notes and follow-ups

**Files:**
- Modify: `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`
- Create: `docs/release.md`
- Modify: `docs/superpowers/plans/2026-11-29-plan-6-followups.md`
- Create: `docs/superpowers/plans/2026-11-29-plan-7-followups.md`

- [ ] **Step 1: Spec**

- **§3 architecture block:** change the Preload line to `├─ Preload ...................... narrow API: runTest, startRecord, crawl, secrets, browser install`.
- **§4, Secret variables bullet:** append `A secret may be used only as a \`fill\` or \`select\` value, and the runner types it only while the page is on \`base_url\`'s origin; any other use fails the run before a browser starts.`
- **§7 table, Runner / Crash row:** replace `missing browser → "Download browser" action` with `missing browser → "Download browser" action (Playwright's installer; packaged builds keep browsers in the app's user data)`.
- **Security line under §7:** replace it with:
  `**Security:** Claude key only in Edge Function secrets. Secrets only in \`safeStorage\` (refused on Linux without a keyring). Renderer: \`contextIsolation: true\`, \`nodeIntegration: false\`, \`sandbox: true\`; only the preload API is exposed; CSP allows only the Supabase project the app was built for. Main: single instance, every permission denied, no new windows, navigation or webviews. Packaged builds set Electron fuses (no RunAsNode, NODE_OPTIONS or --inspect; asar integrity; load only from asar).`

- [ ] **Step 2: `docs/release.md`**

```markdown
# Releasing E2E Studio

## Build
1. Point the build at the hosted project: `export VITE_SUPABASE_URL=https://<project>.supabase.co VITE_SUPABASE_ANON_KEY=<anon key>`.
2. `npm run package -w @e2e-studio/desktop` → `apps/desktop/release/mac*/E2E Studio.app` (unsigned).
3. `npm run smoke:package` → `PACKAGE SMOKE OK`.
For a local test build, `npm run package` from the repo root bakes in the local Supabase stack.

## Hosted Supabase settings
- Email confirmation must stay on: invites match only confirmed emails, and with confirmations off an address is confirmed at sign-up.
- Deploy the function with its `ANTHROPIC_API_KEY` secret; raise a team's `monthly_token_limit` with SQL.

## Manual check of the packaged app (the fuses block automated driving)
1. Open the app, create an account, create a team and a project pointing at a running site.
2. Add a test with a `fill` of `{{password}}` (a local secret) and run it: live ✓/✗ appear, and the run shows in History.
3. Record a test (Generate with AI → Record): the browser opens and steps come back.
4. If no browser is found, "Download browser" installs Chromium into the app's user data, and the run works afterwards.
5. A second launch of the app focuses the first window.
```

- [ ] **Step 3: Follow-ups**

In `2026-11-29-plan-6-followups.md`:
- remove the "Still open from earlier plans" line about packaging, hardening, `{{secret}}` confinement and Download browser (Plan 7 closes them);
- add this line under Minors: `Email confirmation must stay on in hosted Supabase: with confirmations off, an address is confirmed at sign-up, so the confirmed-email invite check does not stop someone signing up with another person's address.`

Create `docs/superpowers/plans/2026-11-29-plan-7-followups.md`:

```markdown
# Plan 7 follow-ups

## Before a public release
- Code signing and notarization (macOS), signing (Windows); `identity: null` today.
- Auto-update.
- Windows and Linux installers are configured but not built or tested.
- The live `generate-tests` check (`npm run smoke:fn:live`) needs the owner's approval and an Anthropic key; record its result here once run.

## Minors
- The renderer still loads from `file://`, so the `GrantFileProtocolExtraPrivileges` fuse stays on; move to a custom protocol to turn it off.
- Failure screenshots can show a secret typed into a field (pixels cannot be redacted).
- The packaged app is checked by `smoke:package` (layout, fuses) and a manual list; no automated end-to-end run of the packaged build.
- No browser ships in the installer; the first run on a machine without Chrome needs "Download browser" (~150 MB).
- Download browser has no progress indicator; the button shows "Downloading…" until Playwright's installer exits.
- The secret origin check compares origins only; a secret is typed on any path of `base_url`'s origin.
```

- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/specs/2026-11-27-e2e-studio-design.md docs/release.md docs/superpowers/plans/2026-11-29-plan-6-followups.md docs/superpowers/plans/2026-11-29-plan-7-followups.md
git commit -m "docs: Plan 7 behaviour in spec; release notes; follow-ups

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### After the plan: the live AI call (controller only, with approval)

Not a task for an implementer. After the final review, the controller asks the owner in chat whether to make the one real call, and says it costs real tokens. Only on a clear yes, and only once the owner has put `ANTHROPIC_API_KEY` in `supabase/functions/.env`:
1. restart the edge runtime;
2. run `npm run smoke:fn:live`;
3. record the outcome in `2026-11-29-plan-7-followups.md`.
