# Plan 3a: Desktop App + Manual Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an installable Electron app. In it, a user can sign in, create a team, add projects, write and save test cases by hand with the step editor, and manage project variables (shared, in Supabase) and secrets (local, encrypted with the OS keychain).

**Architecture:**
- `apps/desktop` is a new workspace.
  - **Main process:** `src/main/main.ts`, bundled to CJS with esbuild. It owns the window, the security settings and the secret store (`safeStorage`).
  - **Preload:** `src/main/preload.ts`. It exposes a narrow `window.e2e` API over IPC.
  - **Renderer:** React + Vite in `src/renderer/`. It talks to Supabase directly with the anon key and the user's session, so RLS does the authorisation. A thin `data.ts` layer holds every query.
- **Tests:**
  - Pure helpers get Vitest unit tests.
  - The data layer gets integration tests against the local Supabase stack.
  - The real app gets an end-to-end test driven by Playwright's `_electron`.

**Tech Stack:** Electron 45, React 19, Vite 8 + `@vitejs/plugin-react`, esbuild, `@supabase/supabase-js` v2, Zod 4, Vitest, Playwright (`_electron`).

**Spec:** `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`. The sections that apply are §2 (stack), §3 (architecture: renderer, preload, main), §4 (data model, secrets in `safeStorage`), §6.3 (manual step editor) and §7 (security row).

Also read the follow-ups for earlier plans:
- `docs/superpowers/plans/2026-11-27-plan-1-followups.md`
- `docs/superpowers/plans/2026-11-27-plan-2-followups.md`

## Global Constraints

- The renderer runs with `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true`.
  - `window.open` is denied and navigation away from the app is blocked.
  - The renderer reaches the main process only through the preload's `window.e2e` API.
- **Secret values never leave the main process.**
  - The renderer can list secret *names*, set a value and remove a secret. It can never read a value back.
  - Secrets are stored only in `<userData>/secrets.json`, encrypted with `safeStorage`. They are never stored in Supabase.
- All Supabase access goes through the user's session with the anon key, so RLS applies. The service-role key never appears in the app.
- The step format comes from `@e2e-studio/steps` (`StepSchema`, `TestCaseSchema`).
  - The editor's action list and fields are derived from `StepSchema`, never hard-coded.
  - Every save validates with `TestCaseSchema` first.
- Tests created in the editor get `source = 'manual'`. The user chooses `status`: `draft` or `saved`.
- Variable and secret names match `^[A-Za-z0-9_.-]+$`. This is the same rule as the DB check and as the `{{var}}` regex.
- The production renderer has a Content-Security-Policy. It allows connections only to itself, to the local Supabase stack and to `*.supabase.co`.
- Supabase URL and anon key come from `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`, set at build time. The app refuses to start without them.

## Out of scope (Plan 3b)

Plan 3b covers the following:
- Running tests from the app: the `utilityProcess` runner, `runs`/`run_steps`, Realtime progress, screenshot upload, heartbeat and the interrupted-run sweep, and the offline queue. Also "Run till here".
- The team invite UI on top of the existing `add_team_member` RPC.
- Leave-team and the uniform invite response, which must land before any open-signup launch.
- The hosted Supabase deploy and packaging (.dmg/.exe).
- Secret redaction in run errors.

## Prerequisites

- **The local Supabase stack must be running** (`supabase start`, with Docker Desktop up). The `test:app` script reads its URL and anon key from `supabase status -o env`.
- Electron 45 must run on this Mac (macOS 13.7). If `npx electron --version` or the window test fails with an OS-support error, pin the newest Electron major that does run here and record it.

## File Structure

```
package.json                         workspaces += apps/*; scripts: test:app
tsconfig.json                        include apps; jsx react-jsx
vitest.config.ts                     include apps unit tests; exclude *.int / *.e2e
vitest.app.config.ts                 integration + e2e (local Supabase + built app)
scripts/with-supabase-env.mjs        runs a command with SUPABASE_* / VITE_SUPABASE_* from `supabase status`
.gitignore                           += apps/desktop/dist/, apps/desktop/.env.local
apps/desktop/
  package.json                       @e2e-studio/desktop; main dist/main.cjs; build/dev/start
  vite.config.ts                     renderer build (+ CSP in production)
  .env.example                       VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
  scripts/build-main.mjs             esbuild main + preload → dist/*.cjs
  scripts/dev.mjs                    vite dev server + electron
  src/main/main.ts                   window, security, IPC wiring
  src/main/preload.ts                window.e2e API (secrets)
  src/main/secrets.ts                createSecretStore(file, cipher)
  src/main/secrets.test.ts
  src/renderer/index.html
  src/renderer/main.tsx
  src/renderer/env.d.ts              vite/client + window.e2e types
  src/renderer/styles.css
  src/renderer/supabase.ts           db client from VITE_* env
  src/renderer/data.ts               every Supabase query
  src/renderer/data.int.test.ts
  src/renderer/stepForm.ts           ACTIONS, fieldsFor, emptyStep, changeAction, setField, validateSteps
  src/renderer/stepForm.test.ts
  src/renderer/App.tsx               session gate
  src/renderer/AuthScreen.tsx
  src/renderer/Workspace.tsx         header, teams, projects sidebar
  src/renderer/ProjectView.tsx       tabs: Tests | Variables
  src/renderer/TestsPane.tsx         list + TestEditor
  src/renderer/VariablesPanel.tsx
  test/app.e2e.test.ts               Playwright _electron end-to-end
```

---

### Task 1: Electron shell, builds and window test

**Files:**
- Create: `apps/desktop/package.json`, `apps/desktop/vite.config.ts`, `apps/desktop/scripts/build-main.mjs`, `apps/desktop/scripts/dev.mjs`, `apps/desktop/src/main/main.ts`, `apps/desktop/src/main/preload.ts`, `apps/desktop/src/renderer/index.html`, `apps/desktop/src/renderer/main.tsx`, `apps/desktop/src/renderer/App.tsx`, `apps/desktop/src/renderer/env.d.ts`, `apps/desktop/src/renderer/styles.css`, `scripts/with-supabase-env.mjs`, `vitest.app.config.ts`
- Modify: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Test: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Produces:
  - `npm run build -w @e2e-studio/desktop` → `apps/desktop/dist/{main.cjs,preload.cjs,renderer/}`.
  - `npm run dev -w @e2e-studio/desktop`.
  - `npm run test:app`. It builds the desktop app with the local Supabase env, then runs `*.int.test.ts` and `*.e2e.test.ts`.
  - The main process honours two env vars:
    - `E2E_USER_DATA`: overrides `userData`, so tests are isolated.
    - `E2E_RENDERER_URL`: the dev server URL.
  - `window.e2e: E2EApi`, which is `{}` for now (Task 5 adds `secrets`).

- [ ] **Step 1: Workspace config**

Root `package.json`:
- Set `"workspaces": ["packages/*", "apps/*"]`.
- Add the script `"test:app": "node scripts/with-supabase-env.mjs sh -c \"npm run build -w @e2e-studio/desktop && vitest run --config vitest.app.config.ts\""`.

`apps/desktop/package.json`:
```json
{
  "name": "@e2e-studio/desktop",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "dist/main.cjs",
  "scripts": {
    "build": "node scripts/build-main.mjs && vite build",
    "dev": "node scripts/dev.mjs",
    "start": "electron ."
  },
  "dependencies": { "@e2e-studio/steps": "*" }
}
```

Install the dependencies:
```bash
cd /Users/poplify/Documents/GitHub/e2e-studio
npm install react react-dom @supabase/supabase-js -w @e2e-studio/desktop
npm install -D electron vite @vitejs/plugin-react esbuild @types/react @types/react-dom playwright -w @e2e-studio/desktop
npx --workspace @e2e-studio/desktop electron --version
```

`tsconfig.json`:
- Add `"jsx": "react-jsx"` to `compilerOptions`.
- Set `"include": ["packages", "apps", "vitest.config.ts", "vitest.app.config.ts"]`.

`vitest.config.ts`:
```ts
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    exclude: [...configDefaults.exclude, '**/*.int.test.ts', '**/*.e2e.test.ts'],
    testTimeout: 30_000,
  },
});
```

`vitest.app.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

// Needs the local Supabase stack and a built desktop app; run via `npm run test:app`.
export default defineConfig({
  test: {
    include: ['apps/**/*.int.test.ts', 'apps/**/*.e2e.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
```

`scripts/with-supabase-env.mjs`:
```js
// Runs a command with the local Supabase URL/anon key exported for tests and the Vite build.
import { execFileSync, spawn } from 'node:child_process';

const out = execFileSync('supabase', ['status', '-o', 'env'], { encoding: 'utf8' });
const env = {};
for (const line of out.split('\n')) {
  const m = line.match(/^([A-Z_]+)="?(.*?)"?$/);
  if (m) env[m[1]] = m[2];
}
if (!env.API_URL || !env.ANON_KEY) {
  console.error('Local Supabase is not running. Start it with `supabase start`.');
  process.exit(1);
}
const extra = {
  SUPABASE_URL: env.API_URL,
  SUPABASE_ANON_KEY: env.ANON_KEY,
  VITE_SUPABASE_URL: env.API_URL,
  VITE_SUPABASE_ANON_KEY: env.ANON_KEY,
};
const [cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...extra } });
child.on('exit', (code) => process.exit(code ?? 1));
```

Add these lines to `.gitignore`:
```
apps/desktop/dist/
apps/desktop/.env.local
```

- [ ] **Step 2: Write the failing test.** Create `apps/desktop/test/app.e2e.test.ts`:

```ts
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
```

- [ ] **Step 3: Run it and confirm it fails**

Run: `npm run test:app`
Expected: FAIL. Either the build script is missing or Electron can't find `dist/main.cjs`.

- [ ] **Step 4: Implement the shell**

`apps/desktop/scripts/build-main.mjs`:
```js
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
};
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' });
```

`apps/desktop/scripts/dev.mjs`:
```js
import { spawn } from 'node:child_process';
import electron from 'electron';
import { createServer } from 'vite';

await import('./build-main.mjs');
const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls.local[0];
const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, E2E_RENDERER_URL: url } });
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
```

`apps/desktop/vite.config.ts`:
```ts
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http://127.0.0.1:54321 https://*.supabase.co",
  "connect-src 'self' http://127.0.0.1:54321 ws://127.0.0.1:54321 https://*.supabase.co wss://*.supabase.co",
].join('; ');

// Production only: the dev server needs inline HMR scripts and its own websocket.
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: (html) => html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
};

export default defineConfig({
  root: here('./src/renderer'),
  base: './',
  envDir: here('.'),
  plugins: [react(), csp],
  build: { outDir: here('./dist/renderer'), emptyOutDir: true },
});
```

`apps/desktop/src/main/main.ts`:
```ts
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';

if (process.env.E2E_USER_DATA) app.setPath('userData', process.env.E2E_USER_DATA);

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'E2E Studio',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  const devUrl = process.env.E2E_RENDERER_URL;
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
```

`apps/desktop/src/main/preload.ts`:
```ts
import { contextBridge } from 'electron';

const api = {};

export type E2EApi = typeof api;
contextBridge.exposeInMainWorld('e2e', api);
```

`apps/desktop/src/renderer/index.html`:
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>E2E Studio</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

`apps/desktop/src/renderer/env.d.ts`:
```ts
/// <reference types="vite/client" />
import type { E2EApi } from '../main/preload.ts';

declare global {
  interface Window {
    e2e: E2EApi;
  }
}

export {};
```

`apps/desktop/src/renderer/main.tsx`:
```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

`apps/desktop/src/renderer/App.tsx`:
```tsx
export function App() {
  return <p className="muted">E2E Studio</p>;
}
```

`apps/desktop/src/renderer/styles.css`:
```css
:root {
  --bg: #ffffff;
  --fg: #1d1d1f;
  --muted: #6e6e73;
  --line: #d2d2d7;
  --accent: #0a66c2;
  --danger: #c62828;
  color-scheme: light dark;
  font: 14px/1.4 system-ui, -apple-system, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #1c1c1e; --fg: #f5f5f7; --muted: #a1a1a6; --line: #3a3a3c; --accent: #4ea1ff; --danger: #ff6b6b; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); }
button, input, select { font: inherit; color: inherit; }
button { padding: 4px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button.danger { color: var(--danger); }
button.link { border: 0; padding: 0; color: var(--accent); }
button.active { border-color: var(--accent); }
input, select { padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: transparent; }
label { display: grid; gap: 4px; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 6px; border-bottom: 1px solid var(--line); vertical-align: top; }
.muted { color: var(--muted); }
.error { color: var(--danger); }
.row { display: flex; gap: 8px; align-items: center; }
.spacer { flex: 1; }
.app header { display: flex; gap: 12px; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--line); }
.columns { display: grid; grid-template-columns: 220px 1fr; min-height: calc(100vh - 50px); }
nav { border-right: 1px solid var(--line); padding: 12px; display: grid; gap: 12px; align-content: start; }
nav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
main { padding: 16px; display: grid; gap: 16px; align-content: start; }
.auth { max-width: 320px; margin: 15vh auto; display: grid; gap: 12px; }
.auth form, form.stack { display: grid; gap: 10px; }
.fields { display: flex; gap: 6px; flex-wrap: wrap; }
```

- [ ] **Step 5: Run the tests**

Run: `npm run test:app && npm test && npm run typecheck`
Expected: the e2e test passes (1 test). The 21 Plan 1 tests still pass, and typecheck is clean.

Also check by hand that `npm run dev -w @e2e-studio/desktop` opens a window that shows "E2E Studio". Close it afterwards.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts vitest.app.config.ts scripts/with-supabase-env.mjs .gitignore apps/desktop
git commit -m "feat(desktop): Electron shell with locked-down renderer, builds and e2e harness"
```

---

### Task 2: Supabase client and sign-in

**Files:**
- Create: `apps/desktop/src/renderer/supabase.ts`, `apps/desktop/src/renderer/AuthScreen.tsx`, `apps/desktop/src/renderer/Workspace.tsx`, `apps/desktop/.env.example`
- Modify: `apps/desktop/src/renderer/App.tsx`, `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Produces:
  - `db: SupabaseClient`, exported from `supabase.ts`.
  - `<App/>`, which shows `<AuthScreen/>` while signed out and `<Workspace email/>` while signed in.

- [ ] **Step 1: Write the failing test.** Append this inside the `describe` block of `app.e2e.test.ts`:

```ts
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
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npm run test:app`
Expected: FAIL. The new tests time out waiting for the "Need an account? Create one" button.

- [ ] **Step 3: Implement**

`apps/desktop/.env.example`:
```
# Copy to .env.local for `npm run dev`. Values from `supabase status -o env` (API_URL, ANON_KEY).
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=
```

`apps/desktop/src/renderer/supabase.ts`:
```ts
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
if (!url || !anonKey) {
  throw new Error('VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set (see apps/desktop/.env.example)');
}

export const db = createClient(url, anonKey);
```

`apps/desktop/src/renderer/AuthScreen.tsx`:
```tsx
import { useState, type FormEvent } from 'react';
import { db } from './supabase.ts';

export function AuthScreen() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    if (mode === 'signin') {
      const { error } = await db.auth.signInWithPassword({ email, password });
      if (error) setError(error.message);
    } else {
      const { data, error } = await db.auth.signUp({ email, password });
      if (error) setError(error.message);
      else if (!data.session) setNotice('Check your email to confirm your account, then sign in.');
    }
    setBusy(false);
  }

  return (
    <main className="auth">
      <h1>E2E Studio</h1>
      <form onSubmit={submit}>
        <label>
          Email
          <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input
            type="password"
            required
            minLength={6}
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <button type="submit" className="primary" disabled={busy}>
          {mode === 'signin' ? 'Sign in' : 'Create account'}
        </button>
      </form>
      <button type="button" className="link" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
        {mode === 'signin' ? 'Need an account? Create one' : 'Have an account? Sign in'}
      </button>
    </main>
  );
}
```

`apps/desktop/src/renderer/Workspace.tsx`:
```tsx
import { db } from './supabase.ts';

export function Workspace({ email }: { email: string }) {
  return (
    <div className="app">
      <header>
        <strong>E2E Studio</strong>
        <span className="spacer" />
        <span className="muted">{email}</span>
        <button onClick={() => void db.auth.signOut()}>Sign out</button>
      </header>
      <main>
        <p className="muted">No team yet.</p>
      </main>
    </div>
  );
}
```

`apps/desktop/src/renderer/App.tsx`:
```tsx
import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { AuthScreen } from './AuthScreen.tsx';
import { db } from './supabase.ts';
import { Workspace } from './Workspace.tsx';

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    void db.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = db.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <p className="muted">Loading…</p>;
  return session ? <Workspace email={session.user.email ?? ''} /> : <AuthScreen />;
}
```

- [ ] **Step 4: Run the tests**

Run: `npm run test:app && npm run typecheck`
Expected: 3 e2e tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop
git commit -m "feat(desktop): email sign-up and sign-in against Supabase"
```

---

### Task 3: Teams and projects

**Files:**
- Create: `apps/desktop/src/renderer/data.ts`, `apps/desktop/src/renderer/ProjectView.tsx`
- Test: `apps/desktop/src/renderer/data.int.test.ts`
- Modify: `apps/desktop/src/renderer/Workspace.tsx`, `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes `db` from Task 2. Also consumes these SQL objects from Plan 2: `create_team`, `add_team_member`, `teams`, `projects`.
- Produces (`data.ts`). Every function takes `db: SupabaseClient` first and throws `Error(message)` when Supabase returns an error.
  - `interface Team { id: string; name: string; monthly_token_limit: number }`
  - `interface Project { id: string; team_id: string; name: string; base_url: string }`
  - `createTeam(db, name): Promise<string>`, which returns the team id
  - `listTeams(db): Promise<Team[]>`, ordered by `created_at`
  - `addTeamMember(db, teamId, email): Promise<void>`
  - `listProjects(db, teamId): Promise<Project[]>`, ordered by `created_at`
  - `createProject(db, teamId, name, baseUrl): Promise<Project>`
    - It normalises `baseUrl` with `new URL(baseUrl).href`, so `http://localhost:3000` becomes `http://localhost:3000/`.
    - It throws on an invalid URL.

- [ ] **Step 1: Write the failing integration test.** Create `apps/desktop/src/renderer/data.int.test.ts`:

```ts
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { addTeamMember, createProject, createTeam, listProjects, listTeams } from './data.ts';

async function newUser() {
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const email = `int-${crypto.randomUUID()}@example.com`;
  const { error } = await db.auth.signUp({ email, password: crypto.randomUUID() });
  if (error) throw error;
  return { db, email };
}

describe('teams and projects', () => {
  it('creates a team with AI off by default', async () => {
    const { db } = await newUser();
    const id = await createTeam(db, 'Team A');
    expect(await listTeams(db)).toEqual([{ id, name: 'Team A', monthly_token_limit: 0 }]);
  });

  it('creates and lists projects with a normalised base URL', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const p = await createProject(db, teamId, 'Web', 'http://localhost:3000');
    expect(p).toMatchObject({ team_id: teamId, name: 'Web', base_url: 'http://localhost:3000/' });
    expect(await listProjects(db, teamId)).toEqual([p]);
  });

  it('rejects an invalid base URL', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    await expect(createProject(db, teamId, 'Web', 'not a url')).rejects.toThrow();
  });

  it('keeps teams apart until a member is added', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Shared');
    await createProject(a.db, teamId, 'Web', 'http://localhost:3000/');
    expect(await listProjects(b.db, teamId)).toEqual([]);
    await addTeamMember(a.db, teamId, b.email);
    expect((await listTeams(b.db)).map((t) => t.id)).toEqual([teamId]);
    expect((await listProjects(b.db, teamId)).length).toBe(1);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npm run test:app`
Expected: FAIL. `./data.ts` can't be resolved.

- [ ] **Step 3: Implement the data layer.** Create `apps/desktop/src/renderer/data.ts`:

```ts
import type { SupabaseClient } from '@supabase/supabase-js';

export interface Team { id: string; name: string; monthly_token_limit: number }
export interface Project { id: string; team_id: string; name: string; base_url: string }

type Result = PromiseLike<{ data: unknown; error: { message: string } | null }>;

async function q<T>(request: Result): Promise<T> {
  const { data, error } = await request;
  if (error) throw new Error(error.message);
  return data as T;
}

export const createTeam = (db: SupabaseClient, name: string) => q<string>(db.rpc('create_team', { p_name: name }));

export const listTeams = (db: SupabaseClient) =>
  q<Team[]>(db.from('teams').select('id, name, monthly_token_limit').order('created_at'));

export async function addTeamMember(db: SupabaseClient, teamId: string, email: string): Promise<void> {
  await q(db.rpc('add_team_member', { p_team: teamId, p_email: email }));
}

export const listProjects = (db: SupabaseClient, teamId: string) =>
  q<Project[]>(db.from('projects').select('id, team_id, name, base_url').eq('team_id', teamId).order('created_at'));

export function createProject(db: SupabaseClient, teamId: string, name: string, baseUrl: string): Promise<Project> {
  const base_url = new URL(baseUrl).href;
  return q<Project>(
    db.from('projects').insert({ team_id: teamId, name, base_url }).select('id, team_id, name, base_url').single(),
  );
}
```

- [ ] **Step 4: Run the integration tests**

Run: `npm run test:app`
Expected: the 4 integration tests and the 3 e2e tests pass.

- [ ] **Step 5: Write the failing e2e test.** Append inside `describe` in `app.e2e.test.ts`:

```ts
  it('creates a team and a project', async () => {
    await page.getByLabel('Team name').fill('Acme QA');
    await page.getByRole('button', { name: 'Create team' }).click();
    await page.getByLabel('Project name').fill('Web');
    await page.getByLabel('Base URL').fill('http://localhost:3000');
    await page.getByRole('button', { name: 'Add project' }).click();
    await page.getByRole('heading', { name: 'Web' }).waitFor();
    await page.getByText('http://localhost:3000/').waitFor();
  });
```

Run: `npm run test:app`. Expected: the new e2e test fails, because there is no "Team name" field yet.

- [ ] **Step 6: Implement the UI**

Create `apps/desktop/src/renderer/ProjectView.tsx`:
```tsx
import type { Project } from './data.ts';

export function ProjectView({ project }: { project: Project }) {
  return (
    <section>
      <h1>{project.name}</h1>
      <p className="muted">{project.base_url}</p>
    </section>
  );
}
```

Replace the whole of `apps/desktop/src/renderer/Workspace.tsx`:
```tsx
import { useEffect, useState, type FormEvent } from 'react';
import { createProject, createTeam, listProjects, listTeams, type Project, type Team } from './data.ts';
import { ProjectView } from './ProjectView.tsx';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Workspace({ email }: { email: string }) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTeams = () =>
    listTeams(db)
      .then((t) => {
        setTeams(t);
        setTeamId((current) => current ?? t[0]?.id ?? null);
      })
      .catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void loadTeams();
  }, []);

  useEffect(() => {
    setProjectId(null);
    if (!teamId) return setProjects([]);
    listProjects(db, teamId).then(setProjects).catch((e) => setError(messageOf(e)));
  }, [teamId]);

  const project = projects.find((p) => p.id === projectId) ?? null;

  return (
    <div className="app">
      <header>
        <strong>E2E Studio</strong>
        {teams && teams.length > 1 && (
          <select aria-label="Team" value={teamId ?? ''} onChange={(e) => setTeamId(e.target.value)}>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        )}
        <span className="spacer" />
        <span className="muted">{email}</span>
        <button onClick={() => void db.auth.signOut()}>Sign out</button>
      </header>
      {error && <p role="alert" className="error">{error}</p>}
      {teams === null ? (
        <p className="muted">Loading…</p>
      ) : teams.length === 0 ? (
        <main>
          <CreateTeam
            onCreated={(id) => {
              setTeamId(id);
              void loadTeams();
            }}
            onError={setError}
          />
        </main>
      ) : (
        <div className="columns">
          <nav aria-label="Projects">
            <h2>Projects</h2>
            <ul>
              {projects.map((p) => (
                <li key={p.id}>
                  <button className={p.id === projectId ? 'active' : ''} onClick={() => setProjectId(p.id)}>{p.name}</button>
                </li>
              ))}
            </ul>
            {teamId && (
              <NewProject
                teamId={teamId}
                onCreated={(p) => {
                  setProjects((ps) => [...ps, p]);
                  setProjectId(p.id);
                }}
                onError={setError}
              />
            )}
          </nav>
          <main>{project ? <ProjectView project={project} /> : <p className="muted">Select or create a project.</p>}</main>
        </div>
      )}
    </div>
  );
}

function CreateTeam({ onCreated, onError }: { onCreated: (id: string) => void; onError: (m: string) => void }) {
  const [name, setName] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      onCreated(await createTeam(db, name.trim()));
    } catch (err) {
      onError(messageOf(err));
    }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <h1>Create your first team</h1>
      <label>
        Team name
        <input required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit" className="primary">Create team</button>
    </form>
  );
}

function NewProject(props: { teamId: string; onCreated: (p: Project) => void; onError: (m: string) => void }) {
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      props.onCreated(await createProject(db, props.teamId, name.trim(), baseUrl.trim()));
      setName('');
      setBaseUrl('');
    } catch (err) {
      props.onError(messageOf(err));
    }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <label>
        Project name
        <input required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Base URL
        <input required placeholder="http://localhost:3000" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </label>
      <button type="submit">Add project</button>
    </form>
  );
}
```

- [ ] **Step 7: Run all tests**

Run: `npm run test:app && npm test && npm run typecheck`
Expected: 4 integration tests and 4 e2e tests pass. The unit tests and typecheck are clean.

- [ ] **Step 8: Commit**

```bash
git add apps/desktop
git commit -m "feat(desktop): teams and projects with RLS-backed data layer"
```

---

### Task 4: Step editor and test cases

**Files:**
- Create: `apps/desktop/src/renderer/stepForm.ts`, `apps/desktop/src/renderer/TestsPane.tsx`
- Test: `apps/desktop/src/renderer/stepForm.test.ts`
- Modify: `apps/desktop/src/renderer/data.ts`, `apps/desktop/src/renderer/data.int.test.ts`, `apps/desktop/src/renderer/ProjectView.tsx`, `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes `StepSchema`, `TestCaseSchema`, `Step` and `TestCase` from `@e2e-studio/steps`.
- Produces from `stepForm.ts`:
  - `type Action = Step['action']`
  - `type Field = 'url' | 'target' | 'value' | 'key' | 'ms' | 'name'`
  - `ACTIONS: Action[]`, in schema order
  - `fieldsFor(action): Field[]`, in schema order, without `action`
  - `emptyStep(action): Step`, where strings start as `''`, `ms` starts at `1000`, and `name` is omitted
  - `changeAction(step, action): Step`, which keeps the fields both actions share
  - `setField(step, field, raw: string): Step`. Here `ms` becomes `Number(raw)`, and an empty `name` removes the key.
  - `validateSteps(title, steps)`, which returns `{ ok: true; test: TestCase }` or `{ ok: false; errors: string[] }`. Errors read like `Title: …` or `Step 2 target: …`.
- Produces from `data.ts`:
  - `interface TestSummary { id: string; title: string; status: 'draft' | 'saved'; source: 'ai' | 'manual' | 'recorded'; updated_at: string }`
  - `interface TestRow extends TestSummary { project_id: string; steps: Step[] }`
  - `listTests(db, projectId): Promise<TestSummary[]>`, newest `updated_at` first
  - `getTest(db, id): Promise<TestRow>`
  - `saveTest(db, { id?, projectId, title, steps, status }): Promise<string>`. It validates with `TestCaseSchema.parse` first. Inserting sets `source: 'manual'`; updating changes only title, steps and status. It returns the id.
  - `deleteTest(db, id): Promise<void>`

- [ ] **Step 1: Write the failing unit test.** Create `apps/desktop/src/renderer/stepForm.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { ACTIONS, changeAction, emptyStep, fieldsFor, setField, validateSteps } from './stepForm.ts';

describe('stepForm', () => {
  it('derives the action list from the schema', () => {
    expect(ACTIONS).toEqual([
      'goto', 'click', 'hover', 'fill', 'select', 'press',
      'expectVisible', 'expectHidden', 'expectText', 'expectUrl', 'wait', 'screenshot',
    ]);
  });

  it('lists the fields of each action', () => {
    expect(fieldsFor('goto')).toEqual(['url']);
    expect(fieldsFor('fill')).toEqual(['target', 'value']);
    expect(fieldsFor('wait')).toEqual(['ms']);
    expect(fieldsFor('screenshot')).toEqual(['name']);
  });

  it('builds empty steps', () => {
    expect(emptyStep('fill')).toEqual({ action: 'fill', target: '', value: '' });
    expect(emptyStep('wait')).toEqual({ action: 'wait', ms: 1000 });
    expect(emptyStep('screenshot')).toEqual({ action: 'screenshot' });
  });

  it('keeps shared fields when the action changes', () => {
    expect(changeAction({ action: 'click', target: 'Login button' }, 'fill')).toEqual({
      action: 'fill',
      target: 'Login button',
      value: '',
    });
    expect(changeAction({ action: 'fill', target: 'Email', value: 'x' }, 'goto')).toEqual({ action: 'goto', url: '' });
  });

  it('sets fields from raw input', () => {
    expect(setField({ action: 'wait', ms: 1000 }, 'ms', '250')).toEqual({ action: 'wait', ms: 250 });
    expect(setField({ action: 'screenshot', name: 'home' }, 'name', '')).toEqual({ action: 'screenshot' });
    expect(setField({ action: 'goto', url: '' }, 'url', 'login')).toEqual({ action: 'goto', url: 'login' });
  });

  it('validates with readable messages', () => {
    const bad = validateSteps('  ', [{ action: 'click', target: '' }]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.some((e) => e.startsWith('Title'))).toBe(true);
      expect(bad.errors.some((e) => e.startsWith('Step 1 target'))).toBe(true);
    }
    const good = validateSteps(' Login ', [{ action: 'goto', url: 'login' }]);
    expect(good).toEqual({ ok: true, test: { title: 'Login', steps: [{ action: 'goto', url: 'login' }] } });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run apps/desktop/src/renderer/stepForm.test.ts`
Expected: FAIL. `./stepForm.ts` can't be resolved.

- [ ] **Step 3: Implement `stepForm.ts`.** Create `apps/desktop/src/renderer/stepForm.ts`:

```ts
import { StepSchema, TestCaseSchema, type Step, type TestCase } from '@e2e-studio/steps';

export type Action = Step['action'];
export type Field = 'url' | 'target' | 'value' | 'key' | 'ms' | 'name';

const optionFor = (action: Action) => StepSchema.options.find((o) => o.shape.action.value === action)!;

export const ACTIONS: Action[] = StepSchema.options.map((o) => o.shape.action.value);

export const fieldsFor = (action: Action): Field[] =>
  Object.keys(optionFor(action).shape).filter((k) => k !== 'action') as Field[];

const DEFAULTS: Record<Exclude<Field, 'name'>, string | number> = { url: '', target: '', value: '', key: '', ms: 1000 };

export function emptyStep(action: Action): Step {
  const step: Record<string, unknown> = { action };
  for (const f of fieldsFor(action)) if (f !== 'name') step[f] = DEFAULTS[f];
  return step as Step;
}

export function changeAction(step: Step, action: Action): Step {
  const next = emptyStep(action) as Record<string, unknown>;
  const old = step as Record<string, unknown>;
  for (const f of fieldsFor(action)) if (f in old) next[f] = old[f];
  return next as Step;
}

export function setField(step: Step, field: Field, raw: string): Step {
  const next: Record<string, unknown> = { ...step };
  if (field === 'ms') next.ms = Number(raw);
  else if (field === 'name' && raw === '') delete next.name;
  else next[field] = raw;
  return next as Step;
}

function label(path: PropertyKey[]): string {
  if (path[0] === 'steps' && typeof path[1] === 'number') {
    return `Step ${path[1] + 1}${path[2] !== undefined ? ` ${String(path[2])}` : ''}`;
  }
  const head = String(path[0] ?? '');
  return head.charAt(0).toUpperCase() + head.slice(1);
}

export function validateSteps(title: string, steps: Step[]): { ok: true; test: TestCase } | { ok: false; errors: string[] } {
  const r = TestCaseSchema.safeParse({ title: title.trim(), steps });
  if (r.success) return { ok: true, test: r.data };
  return { ok: false, errors: r.error.issues.map((i) => (i.path.length ? `${label(i.path)}: ${i.message}` : i.message)) };
}
```

Run `npx vitest run apps/desktop/src/renderer/stepForm.test.ts` and confirm all 6 tests pass. If Zod 4 doesn't expose `o.shape.action.value`, use the equivalent literal accessor, keep the test unchanged, and note it in the report.

- [ ] **Step 4: Write the failing integration test.** Append to `data.int.test.ts`. Extend the `import` from `./data.ts` with `deleteTest, getTest, listTests, saveTest`.

```ts
describe('test cases', () => {
  async function project() {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const p = await createProject(db, teamId, 'Web', 'http://localhost:3000/');
    return { db, projectId: p.id };
  }

  it('saves a manual test and lists it', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'Login', steps: [{ action: 'goto', url: 'login' }], status: 'draft' });
    expect(await listTests(db, projectId)).toMatchObject([{ id, title: 'Login', status: 'draft', source: 'manual' }]);
    expect((await getTest(db, id)).steps).toEqual([{ action: 'goto', url: 'login' }]);
  });

  it('updates title, steps and status, and moves the test to the top', async () => {
    const { db, projectId } = await project();
    const first = await saveTest(db, { projectId, title: 'A', steps: [{ action: 'goto', url: 'a' }], status: 'draft' });
    const second = await saveTest(db, { projectId, title: 'B', steps: [{ action: 'goto', url: 'b' }], status: 'draft' });
    await saveTest(db, { id: first, projectId, title: 'A2', steps: [{ action: 'press', key: 'Enter' }], status: 'saved' });
    const list = await listTests(db, projectId);
    expect(list.map((t) => t.id)).toEqual([first, second]);
    expect(list[0]).toMatchObject({ title: 'A2', status: 'saved' });
  });

  it('refuses invalid tests before touching the database', async () => {
    const { db, projectId } = await project();
    await expect(saveTest(db, { projectId, title: 'Empty', steps: [], status: 'draft' })).rejects.toThrow();
    expect(await listTests(db, projectId)).toEqual([]);
  });

  it('deletes a test', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'X', steps: [{ action: 'goto', url: 'x' }], status: 'draft' });
    await deleteTest(db, id);
    expect(await listTests(db, projectId)).toEqual([]);
  });
});
```

Run `npm run test:app`. Expected: FAIL, because `saveTest` and the other test functions are not exported yet.

- [ ] **Step 5: Implement the test-case data functions.** Append to `data.ts`, and add `import { TestCaseSchema, type Step } from '@e2e-studio/steps';` at the top:

```ts
export interface TestSummary {
  id: string;
  title: string;
  status: 'draft' | 'saved';
  source: 'ai' | 'manual' | 'recorded';
  updated_at: string;
}
export interface TestRow extends TestSummary { project_id: string; steps: Step[] }
export interface SaveTestInput { id?: string; projectId: string; title: string; steps: Step[]; status: 'draft' | 'saved' }

export const listTests = (db: SupabaseClient, projectId: string) =>
  q<TestSummary[]>(
    db.from('tests').select('id, title, status, source, updated_at').eq('project_id', projectId).order('updated_at', { ascending: false }),
  );

export const getTest = (db: SupabaseClient, id: string) =>
  q<TestRow>(db.from('tests').select('id, project_id, title, status, source, updated_at, steps').eq('id', id).single());

export async function saveTest(db: SupabaseClient, input: SaveTestInput): Promise<string> {
  const test = TestCaseSchema.parse({ title: input.title, steps: input.steps });
  if (input.id) {
    await q(db.from('tests').update({ title: test.title, steps: test.steps, status: input.status }).eq('id', input.id).select('id').single());
    return input.id;
  }
  const row = await q<{ id: string }>(
    db.from('tests')
      .insert({ project_id: input.projectId, title: test.title, steps: test.steps, status: input.status, source: 'manual' })
      .select('id')
      .single(),
  );
  return row.id;
}

export async function deleteTest(db: SupabaseClient, id: string): Promise<void> {
  await q(db.from('tests').delete().eq('id', id));
}
```

Run `npm run test:app`. Expected: 8 integration tests and 4 e2e tests pass.

- [ ] **Step 6: Write the failing e2e test.** Append inside `describe` in `app.e2e.test.ts`:

```ts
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
```

Run `npm run test:app`. Expected: FAIL, because there is no "New test" button.

- [ ] **Step 7: Implement the tests UI.** Create `apps/desktop/src/renderer/TestsPane.tsx`:

```tsx
import { useEffect, useState } from 'react';
import type { Step } from '@e2e-studio/steps';
import { deleteTest, getTest, listTests, saveTest, type Project, type TestSummary } from './data.ts';
import { ACTIONS, changeAction, emptyStep, fieldsFor, setField, validateSteps, type Action } from './stepForm.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TestsPane({ project }: { project: Project }) {
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () => listTests(db, project.id).then(setTests).catch((e) => setError(messageOf(e)));

  useEffect(() => {
    setEditing(null);
    void reload();
  }, [project.id]);

  if (editing) {
    return (
      <TestEditor
        projectId={project.id}
        testId={editing === 'new' ? null : editing}
        onDone={() => {
          setEditing(null);
          void reload();
        }}
      />
    );
  }

  return (
    <section>
      <div className="row">
        <h2>Tests</h2>
        <span className="spacer" />
        <button className="primary" onClick={() => setEditing('new')}>New test</button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {tests.length === 0 ? (
        <p className="muted">No tests yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Title</th><th>Status</th><th>Source</th></tr>
          </thead>
          <tbody>
            {tests.map((t) => (
              <tr key={t.id}>
                <td><button className="link" onClick={() => setEditing(t.id)}>{t.title}</button></td>
                <td>{t.status}</td>
                <td>{t.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function TestEditor({ projectId, testId, onDone }: { projectId: string; testId: string | null; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [steps, setSteps] = useState<Step[]>([emptyStep('goto')]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(testId === null);

  useEffect(() => {
    if (!testId) return;
    getTest(db, testId)
      .then((t) => {
        setTitle(t.title);
        setSteps(t.steps);
        setLoaded(true);
      })
      .catch((e) => setErrors([messageOf(e)]));
  }, [testId]);

  const update = (i: number, s: Step) => setSteps(steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    setSteps(next);
  };

  async function save(status: 'draft' | 'saved') {
    const v = validateSteps(title, steps);
    if (!v.ok) return setErrors(v.errors);
    try {
      await saveTest(db, { id: testId ?? undefined, projectId, title: v.test.title, steps: v.test.steps, status });
      onDone();
    } catch (e) {
      setErrors([messageOf(e)]);
    }
  }

  async function remove() {
    if (!testId || !window.confirm('Delete this test?')) return;
    try {
      await deleteTest(db, testId);
      onDone();
    } catch (e) {
      setErrors([messageOf(e)]);
    }
  }

  if (!loaded) return <p className="muted">Loading…</p>;

  return (
    <section>
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <table>
        <thead>
          <tr><th>#</th><th>Action</th><th>Fields</th><th /></tr>
        </thead>
        <tbody>
          {steps.map((s, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>
                <select aria-label={`Step ${i + 1} action`} value={s.action} onChange={(e) => update(i, changeAction(s, e.target.value as Action))}>
                  {ACTIONS.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
              </td>
              <td className="fields">
                {fieldsFor(s.action).map((f) => (
                  <input
                    key={f}
                    aria-label={`Step ${i + 1} ${f}`}
                    placeholder={f}
                    type={f === 'ms' ? 'number' : 'text'}
                    value={String((s as Record<string, unknown>)[f] ?? '')}
                    onChange={(e) => update(i, setField(s, f, e.target.value))}
                  />
                ))}
              </td>
              <td className="row">
                <button aria-label={`Move step ${i + 1} up`} onClick={() => move(i, -1)}>↑</button>
                <button aria-label={`Move step ${i + 1} down`} onClick={() => move(i, 1)}>↓</button>
                <button aria-label={`Delete step ${i + 1}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button onClick={() => setSteps([...steps, emptyStep('click')])}>Add step</button>
      </div>
      {errors.length > 0 && (
        <ul role="alert" className="error">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="row">
        <button onClick={() => void save('draft')}>Save draft</button>
        <button className="primary" onClick={() => void save('saved')}>Save</button>
        <span className="spacer" />
        {testId && <button className="danger" onClick={() => void remove()}>Delete</button>}
        <button onClick={onDone}>Cancel</button>
      </div>
    </section>
  );
}
```

Replace the whole of `apps/desktop/src/renderer/ProjectView.tsx`:
```tsx
import type { Project } from './data.ts';
import { TestsPane } from './TestsPane.tsx';

export function ProjectView({ project }: { project: Project }) {
  return (
    <>
      <section>
        <h1>{project.name}</h1>
        <p className="muted">{project.base_url}</p>
      </section>
      <TestsPane project={project} />
    </>
  );
}
```

- [ ] **Step 8: Run all tests**

Run: `npm run test:app && npm test && npm run typecheck`
Expected: 8 integration tests and 5 e2e tests pass. The unit tests (Plan 1 + stepForm) pass, and typecheck is clean.

- [ ] **Step 9: Commit**

```bash
git add apps/desktop
git commit -m "feat(desktop): schema-driven step editor and manual test cases"
```

---

### Task 5: Variables and local secrets

**Files:**
- Create: `apps/desktop/src/main/secrets.ts`, `apps/desktop/src/renderer/VariablesPanel.tsx`
- Test: `apps/desktop/src/main/secrets.test.ts`
- Modify: `apps/desktop/src/main/main.ts`, `apps/desktop/src/main/preload.ts`, `apps/desktop/src/renderer/data.ts`, `apps/desktop/src/renderer/data.int.test.ts`, `apps/desktop/src/renderer/ProjectView.tsx`, `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- `secrets.ts` (main process only, no Electron imports):
  - `interface Cipher { encrypt(plain: string): Buffer; decrypt(data: Buffer): string }`
  - `createSecretStore(file: string, cipher: Cipher)` returns `{ list(projectId): string[]; get(projectId): Record<string,string>; set(projectId, key, value): void; remove(projectId, key): void }`.
  - `projectId` must be a UUID. `key` must match `^[A-Za-z0-9_.-]+$`. `value` must be a string. Anything else throws.
  - The file holds base64 ciphertext only, and is written with mode `0o600`.
  - `get` exists for the runner in Plan 3b. It is **not** exposed to the renderer.
- Preload: `window.e2e.secrets = { list(projectId): Promise<string[]>; set(projectId, key, value): Promise<void>; remove(projectId, key): Promise<void> }`.
- `data.ts`:
  - `interface Variable { key: string; value: string }`
  - `listVariables(db, projectId): Promise<Variable[]>`, ordered by key
  - `setVariable(db, projectId, key, value): Promise<void>`, an upsert
  - `deleteVariable(db, projectId, key): Promise<void>`

- [ ] **Step 1: Write the failing unit test.** Create `apps/desktop/src/main/secrets.test.ts`:

```ts
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSecretStore, type Cipher } from './secrets.ts';

const cipher: Cipher = {
  encrypt: (s) => Buffer.from([...s].reverse().join(''), 'utf8'),
  decrypt: (b) => [...b.toString('utf8')].reverse().join(''),
};
const P1 = crypto.randomUUID();
const P2 = crypto.randomUUID();
const fileIn = () => join(mkdtempSync(join(tmpdir(), 'secrets-')), 'secrets.json');

describe('secret store', () => {
  it('stores values encrypted and lists names only', () => {
    const file = fileIn();
    const store = createSecretStore(file, cipher);
    store.set(P1, 'password', 'hunter2');
    store.set(P1, 'api.token', 'abc');
    expect(store.list(P1)).toEqual(['api.token', 'password']);
    expect(store.get(P1)).toEqual({ password: 'hunter2', 'api.token': 'abc' });
    expect(readFileSync(file, 'utf8')).not.toContain('hunter2');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('persists across instances and keeps projects apart', () => {
    const file = fileIn();
    createSecretStore(file, cipher).set(P1, 'k', 'v');
    const again = createSecretStore(file, cipher);
    expect(again.get(P1)).toEqual({ k: 'v' });
    expect(again.list(P2)).toEqual([]);
  });

  it('removes a secret', () => {
    const store = createSecretStore(fileIn(), cipher);
    store.set(P1, 'k', 'v');
    store.remove(P1, 'k');
    expect(store.list(P1)).toEqual([]);
  });

  it('rejects bad names, non-uuid projects and non-string values', () => {
    const store = createSecretStore(fileIn(), cipher);
    expect(() => store.set(P1, 'has space', 'v')).toThrow();
    expect(() => store.set('__proto__', 'k', 'v')).toThrow();
    expect(() => store.set(P1, 'k', 42 as unknown as string)).toThrow();
    expect(({} as Record<string, unknown>).k).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run apps/desktop/src/main/secrets.test.ts`
Expected: FAIL. `./secrets.ts` can't be resolved.

- [ ] **Step 3: Implement the store.** Create `apps/desktop/src/main/secrets.ts`:

```ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Cipher {
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

type Stored = Record<string, Record<string, string>>; // projectId -> name -> base64 ciphertext

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z0-9_.-]+$/;

export function createSecretStore(file: string, cipher: Cipher) {
  const load = (): Stored => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Stored;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
  };
  const save = (s: Stored) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
  };
  const checkProject = (projectId: unknown) => {
    if (typeof projectId !== 'string' || !UUID.test(projectId)) throw new Error('Invalid project id');
  };
  const checkName = (key: unknown) => {
    if (typeof key !== 'string' || !NAME.test(key)) throw new Error(`Invalid secret name "${String(key)}"`);
  };

  return {
    list(projectId: string): string[] {
      checkProject(projectId);
      return Object.keys(load()[projectId] ?? {}).sort();
    },
    get(projectId: string): Record<string, string> {
      checkProject(projectId);
      const entries = Object.entries(load()[projectId] ?? {});
      return Object.fromEntries(entries.map(([k, v]) => [k, cipher.decrypt(Buffer.from(v, 'base64'))]));
    },
    set(projectId: string, key: string, value: string): void {
      checkProject(projectId);
      checkName(key);
      if (typeof value !== 'string') throw new Error('Secret value must be a string');
      const s = load();
      (s[projectId] ??= {})[key] = cipher.encrypt(value).toString('base64');
      save(s);
    },
    remove(projectId: string, key: string): void {
      checkProject(projectId);
      checkName(key);
      const s = load();
      if (s[projectId]) {
        delete s[projectId][key];
        save(s);
      }
    },
  };
}
```

Run `npx vitest run apps/desktop/src/main/secrets.test.ts` and confirm all 4 tests pass.

- [ ] **Step 4: Wire IPC.** In `apps/desktop/src/main/main.ts`, change the electron import to `import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';`. Add `import { createSecretStore } from './secrets.ts';`. Replace `app.whenReady().then(createWindow);` with:

```ts
app.whenReady().then(() => {
  const secrets = createSecretStore(join(app.getPath('userData'), 'secrets.json'), {
    encrypt: (plain) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is not available on this computer');
      return safeStorage.encryptString(plain);
    },
    decrypt: (data) => safeStorage.decryptString(data),
  });
  // Renderer may list names, set and remove; it can never read a value back.
  ipcMain.handle('secrets:list', (_e, projectId: unknown) => secrets.list(projectId as string));
  ipcMain.handle('secrets:set', (_e, projectId: unknown, key: unknown, value: unknown) =>
    secrets.set(projectId as string, key as string, value as string),
  );
  ipcMain.handle('secrets:remove', (_e, projectId: unknown, key: unknown) => secrets.remove(projectId as string, key as string));
  createWindow();
});
```

Replace the whole of `apps/desktop/src/main/preload.ts`:
```ts
import { contextBridge, ipcRenderer } from 'electron';

const api = {
  secrets: {
    list: (projectId: string) => ipcRenderer.invoke('secrets:list', projectId) as Promise<string[]>,
    set: (projectId: string, key: string, value: string) => ipcRenderer.invoke('secrets:set', projectId, key, value) as Promise<void>,
    remove: (projectId: string, key: string) => ipcRenderer.invoke('secrets:remove', projectId, key) as Promise<void>,
  },
};

export type E2EApi = typeof api;
contextBridge.exposeInMainWorld('e2e', api);
```

- [ ] **Step 5: Write the failing integration test.** Append to `data.int.test.ts`. Extend the `./data.ts` import with `deleteVariable, listVariables, setVariable`.

```ts
describe('project variables', () => {
  it('sets, upserts, lists and deletes', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const { id: projectId } = await createProject(db, teamId, 'Web', 'http://localhost:3000/');
    await setVariable(db, projectId, 'email', 'a@b.com');
    await setVariable(db, projectId, 'email', 'c@d.com');
    await setVariable(db, projectId, 'base.path', '/app');
    expect(await listVariables(db, projectId)).toEqual([
      { key: 'base.path', value: '/app' },
      { key: 'email', value: 'c@d.com' },
    ]);
    await deleteVariable(db, projectId, 'email');
    expect((await listVariables(db, projectId)).map((v) => v.key)).toEqual(['base.path']);
  });

  it('rejects names the {{var}} syntax cannot use', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const { id: projectId } = await createProject(db, teamId, 'Web', 'http://localhost:3000/');
    await expect(setVariable(db, projectId, 'has space', 'x')).rejects.toThrow();
  });
});
```

- [ ] **Step 6: Implement the variable data functions.** Append to `data.ts`:

```ts
export interface Variable { key: string; value: string }

export const listVariables = (db: SupabaseClient, projectId: string) =>
  q<Variable[]>(db.from('project_variables').select('key, value').eq('project_id', projectId).order('key'));

export async function setVariable(db: SupabaseClient, projectId: string, key: string, value: string): Promise<void> {
  await q(db.from('project_variables').upsert({ project_id: projectId, key, value }));
}

export async function deleteVariable(db: SupabaseClient, projectId: string, key: string): Promise<void> {
  await q(db.from('project_variables').delete().eq('project_id', projectId).eq('key', key));
}
```

- [ ] **Step 7: Write the failing e2e test.** Append inside `describe` in `app.e2e.test.ts`:

```ts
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

    await page.getByRole('button', { name: 'Delete secret password' }).click();
    await page.getByRole('button', { name: 'Delete secret password' }).waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Tests' }).click();
  });
```

Run `npm run test:app`. Expected: the new e2e test fails, because there is no "Variables" tab. The integration tests pass.

- [ ] **Step 8: Implement the UI.** Create `apps/desktop/src/renderer/VariablesPanel.tsx`:

```tsx
import { useEffect, useState, type FormEvent } from 'react';
import { deleteVariable, listVariables, setVariable, type Variable } from './data.ts';
import { db } from './supabase.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function VariablesPanel({ projectId }: { projectId: string }) {
  const [vars, setVars] = useState<Variable[]>([]);
  const [secretNames, setSecretNames] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reload = () =>
    Promise.all([listVariables(db, projectId), window.e2e.secrets.list(projectId)])
      .then(([v, s]) => {
        setVars(v);
        setSecretNames(s);
        setError(null);
      })
      .catch((e) => setError(messageOf(e)));

  useEffect(() => {
    void reload();
  }, [projectId]);

  const act = (p: Promise<unknown>) => p.then(reload).catch((e) => setError(messageOf(e)));

  return (
    <section>
      {error && <p role="alert" className="error">{error}</p>}
      <h2>Variables</h2>
      <p className="muted">Use as {'{{name}}'} in steps. Shared with your team.</p>
      <table>
        <tbody>
          {vars.map((v) => (
            <tr key={v.key}>
              <td><code>{v.key}</code></td>
              <td>{v.value}</td>
              <td>
                <button aria-label={`Delete variable ${v.key}`} onClick={() => void act(deleteVariable(db, projectId, v.key))}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddForm kind="Variable" onAdd={(k, v) => act(setVariable(db, projectId, k, v))} />

      <h2>Secrets</h2>
      <p className="muted">Encrypted on this computer only. Values are never shown or uploaded.</p>
      <ul>
        {secretNames.map((k) => (
          <li key={k} className="row">
            <code>{k}</code>
            <button aria-label={`Delete secret ${k}`} onClick={() => void act(window.e2e.secrets.remove(projectId, k))}>✕</button>
          </li>
        ))}
      </ul>
      <AddForm kind="Secret" onAdd={(k, v) => act(window.e2e.secrets.set(projectId, k, v))} />
    </section>
  );
}

function AddForm({ kind, onAdd }: { kind: 'Variable' | 'Secret'; onAdd: (key: string, value: string) => Promise<unknown> }) {
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    await onAdd(key.trim(), value);
    setKey('');
    setValue('');
  }
  return (
    <form className="row" onSubmit={submit}>
      <input aria-label={`${kind} name`} placeholder="name" required pattern="[A-Za-z0-9_.\-]+" value={key} onChange={(e) => setKey(e.target.value)} />
      <input
        aria-label={`${kind} value`}
        placeholder="value"
        type={kind === 'Secret' ? 'password' : 'text'}
        autoComplete="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit">Add {kind.toLowerCase()}</button>
    </form>
  );
}
```

Replace the whole of `apps/desktop/src/renderer/ProjectView.tsx`:
```tsx
import { useEffect, useState } from 'react';
import type { Project } from './data.ts';
import { TestsPane } from './TestsPane.tsx';
import { VariablesPanel } from './VariablesPanel.tsx';

export function ProjectView({ project }: { project: Project }) {
  const [tab, setTab] = useState<'tests' | 'variables'>('tests');
  useEffect(() => setTab('tests'), [project.id]);

  return (
    <>
      <section>
        <h1>{project.name}</h1>
        <p className="muted">{project.base_url}</p>
        <div role="tablist" className="row">
          <button role="tab" aria-selected={tab === 'tests'} className={tab === 'tests' ? 'active' : ''} onClick={() => setTab('tests')}>
            Tests
          </button>
          <button
            role="tab"
            aria-selected={tab === 'variables'}
            className={tab === 'variables' ? 'active' : ''}
            onClick={() => setTab('variables')}
          >
            Variables
          </button>
        </div>
      </section>
      {tab === 'tests' ? <TestsPane project={project} /> : <VariablesPanel projectId={project.id} />}
    </>
  );
}
```

- [ ] **Step 9: Run all tests**

Run: `npm run test:app && npm test && npm run typecheck`
Expected:
- 10 integration tests and 6 e2e tests pass.
- The unit tests pass: Plan 1, stepForm and secrets.
- Typecheck is clean.

If macOS shows a Keychain prompt during the e2e test and blocks it, stop and report BLOCKED. Do not add a plaintext fallback.

- [ ] **Step 10: Commit**

```bash
git add apps/desktop
git commit -m "feat(desktop): shared project variables and keychain-encrypted local secrets"
```
