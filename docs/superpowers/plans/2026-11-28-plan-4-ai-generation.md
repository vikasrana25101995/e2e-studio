# Plan 4: AI Test Generation, Crawl, Record and Manual Fallback, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the desktop app, a user can create tests in four ways:
- generate them with Claude from a description, a crawled page or a requirements doc;
- record clicks into a test with Playwright codegen;
- when the AI budget is used up or AI is unavailable, continue in manual mode with the original input and the crawled elements beside the editor;
- see month-to-date AI usage against the team limit.

**Architecture:**
- **Generation:** the renderer calls the existing `generate-tests` Edge Function through `db.functions.invoke`. Every valid test it returns is saved at once as a `draft` with `source = 'ai'`. The user reviews a draft in the existing editor and presses Save.
- **Crawl:** main forks the existing `dist/runner.cjs` `utilityProcess` with a `crawl` request. It opens the page and returns `locator('body').ariaSnapshot()` plus an element list (`"Email textbox"`, …).
- **Record:** main forks Playwright's own `cli.js codegen` as a `utilityProcess`, waits for the user to close the browser, then parses the JavaScript output with `parseCodegen`. While parsing it:
  - makes URLs relative to `base_url`;
  - turns typed passwords into `{{placeholders}}`;
  - warns on lines it cannot map.

  The result is saved as a `draft` with `source = 'recorded'`.
- **Fallback:** a `BUDGET_EXCEEDED` / `AI_UNAVAILABLE` error, or a team limit of 0, shows a banner with "Continue manually". That opens the step editor with an aside holding the input text and a palette of the crawled elements.

**Tech Stack:**
- Electron 45 `utilityProcess`, Playwright 1.65 (`ariaSnapshot`, `codegen`)
- React 19, supabase-js 2 (`functions.invoke`), Zod 4
- Vitest 5, Playwright `_electron` (with `context().route` to fake the Edge Function)

**Spec:** `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`, §6.1, §6.2 and §6.4. Also read:
- `docs/superpowers/plans/2026-11-27-plan-1-followups.md`, items m3, m4 and m5, and the T3 codegen rows;
- `docs/superpowers/plans/2026-11-27-plan-2-followups.md`, "Notes for Plan 3": detect "AI not enabled" from `ai_budget` (limit = 0), not from the message text.

## Global Constraints

- TypeScript strict and ESM everywhere. Workspace imports use explicit `.ts` specifiers (`import { x } from './file.ts'`).
- No new third-party dependencies. Everything needed (`playwright`, `zod`, `@supabase/supabase-js`) is already installed.
- The Claude API key never reaches the desktop app. AI is reached only through the `generate-tests` Edge Function. **No test may call Claude.** Integration tests use a team whose limit is 0, and the app e2e fakes the function with `app.context().route(...)`.
- Nothing AI-generated or recorded is saved with `status = 'saved'`. New tests from the AI or the recorder are always `status = 'draft'`.
- Secret values never reach Supabase. A recorded `fill` into a password-like field is saved as a `{{placeholder}}`, never as the typed text. The codegen output file is deleted after it is parsed.
- The renderer stays `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. It only gets narrow preload functions, and every new IPC handler goes through `handle()` (the sender-frame guard).
- Crawl and record each run one at a time. A crawl or recording never runs in main's event loop or in the renderer.
- Every task ends with these passing: `npm test`, `npm run typecheck`, and the task's own suite (`npm run test:app` for Tasks 4–5).
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Deliberately out of scope** (record in `docs/superpowers/plans/2026-11-28-plan-4-followups.md`, Task 6):
- "Run till here" / try-run of unsaved editor steps (carried from the 3b follow-ups).
- Crawling pages behind a login: the crawl uses a fresh browser with no session.
- Crawling more than one page.
- A separate Settings screen: usage is shown in the Generate panel instead.
- The approved live `generate-tests` call (Plan 2 follow-up). It costs money and needs the user's go-ahead.
- PDF requirement docs (out of scope in the spec).
- Google auth, Realtime and the other 3b follow-ups.

---

## File map

| File | Responsibility |
|---|---|
| `packages/steps/src/codegen.ts` (+ test) | `parseCodegen(source, { baseUrl })`: boilerplate-aware warnings, relative URLs, masked password fills |
| `packages/runner/src/crawl.ts` (+ test) | `elementsFromSnapshot`, `crawlPage` |
| `packages/runner/src/run.ts` | export `launchBrowser` |
| `packages/runner/src/worker.ts` (+ test) | `CrawlRequest`, `CrawlEvent`, `crawlForWorker` |
| `packages/runner/src/index.ts` | export crawl |
| `apps/desktop/src/runner/entry.ts` | Dispatch run vs crawl requests |
| `apps/desktop/src/main/crawl.ts` (+ test) | Crawl host: validate, fork runner, timeout |
| `apps/desktop/src/main/record.ts` (+ test) | Record host: fork codegen, Chrome fallback, parse, delete temp file |
| `apps/desktop/src/main/main.ts`, `preload.ts` | `crawl:start`, `record:start` IPC; `window.e2e.crawl`, `window.e2e.record` |
| `apps/desktop/scripts/build-main.mjs` | `playwright` external in main bundle |
| `apps/desktop/src/renderer/data.ts` (+ `data.test.ts`, `data.int.test.ts`) | `generateTests`, `AiError`, `getAiBudget`, `saveTest` `source` |
| `apps/desktop/src/renderer/GeneratePanel.tsx` | Inputs, usage line, generate, record, fallback banner |
| `apps/desktop/src/renderer/TestsPane.tsx` | "Generate with AI" button; editor aside (input + element palette) |
| `apps/desktop/src/renderer/styles.css` | banner, aside, palette, textarea |
| `scripts/with-supabase-env.mjs` | export `SUPABASE_SERVICE_ROLE_KEY` for tests only |
| `apps/desktop/test/app.e2e.test.ts` | AI-off fallback with crawl palette, fake AI success, AI unavailable, record |
| spec, `2026-11-28-plan-4-followups.md` | Docs |

---

### Task 1: Codegen parser: boilerplate warnings, relative URLs, masked passwords

**Files:**
- Modify: `packages/steps/src/codegen.ts`
- Modify: `packages/steps/src/codegen.test.ts`

**Interfaces:**
- Produces: `parseCodegen(source: string, opts?: { baseUrl?: string }): { steps: Step[]; warnings: string[] }`. It is still exported from `@e2e-studio/steps`, and its behaviour without `opts` is unchanged except for the new warnings and the masking.
  - **Relative URLs:** a `goto` URL or `expectUrl` value that starts with `baseUrl` (with a trailing `/` added) has that prefix stripped.
    - If stripping leaves an empty `goto` URL, it becomes `./`.
    - If stripping leaves an empty `expectUrl` value, the value stays absolute.
  - **Masking:** a `fill` whose target matches `/password|passcode|passphrase|secret|token|\bpin\b|\botp\b/i` and whose value is not already exactly a `{{name}}` gets value `{{<slug>}}`. The slug is the target with a trailing role word removed, lowercased, with non-alphanumerics turned into `_` and trimmed. An empty slug becomes `secret`. It also adds the warning ``Step <n>: replaced the typed value for "<target>" with {{<slug>}}. Add a secret named "<slug>" before running.`` (n is 1-based). Masking warnings come after line warnings.
  - **Warnings:** every non-empty line that is not boilerplate and not a recognised `await page…` / `await expect…` line becomes `Line <n>: <trimmed line>`.

- [ ] **Step 1: Update and extend the tests** in `packages/steps/src/codegen.test.ts`. Keep `SAMPLE` as it is. Replace the two existing `it` blocks and add the new ones:

```ts
describe('parseCodegen', () => {
  it('maps known codegen lines to steps and masks typed passwords', () => {
    const { steps } = parseCodegen(SAMPLE);
    expect(steps).toEqual([
      { action: 'goto', url: 'http://localhost:3000/login' },
      { action: 'fill', target: 'Email textbox', value: 'a@b.com' },
      { action: 'fill', target: 'Password', value: '{{password}}' },
      { action: 'press', key: 'Enter' },
      { action: 'click', target: 'Log in button' },
      { action: 'expectText', target: 'heading', value: 'Welcome' },
      { action: 'expectVisible', target: '#toast' },
      { action: 'expectUrl', value: 'http://localhost:3000/dashboard' },
    ]);
  });

  it('warns on unsupported lines with line numbers, then on masked values', () => {
    const { warnings } = parseCodegen(SAMPLE);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/^Line 14: .*first\(\)/);
    expect(warnings[1]).toMatch(/^Line 15: .*getByPlaceholder/);
    expect(warnings[2]).toBe(
      'Step 3: replaced the typed value for "Password" with {{password}}. Add a secret named "password" before running.',
    );
  });

  it('warns on non-boilerplate lines that are not page or expect calls', () => {
    const src = SAMPLE.replace(
      "  await page.goto('http://localhost:3000/login');",
      "  page.once('dialog', dialog => {\n    dialog.dismiss().catch(() => {});\n  });\n  await page.goto('http://localhost:3000/login');",
    );
    const { warnings } = parseCodegen(src);
    expect(warnings[0]).toBe("Line 9: page.once('dialog', dialog => {");
    expect(warnings[1]).toBe('Line 10: dialog.dismiss().catch(() => {});');
    expect(warnings[2]).toMatch(/^Line 17: .*first\(\)/);
  });

  it('makes URLs relative to the base URL', () => {
    const { steps } = parseCodegen(SAMPLE, { baseUrl: 'http://localhost:3000' });
    expect(steps[0]).toEqual({ action: 'goto', url: 'login' });
    expect(steps.at(-1)).toEqual({ action: 'expectUrl', value: 'dashboard' });
  });

  it('keeps other origins absolute and maps the base itself to ./', () => {
    const src = [
      "await page.goto('http://localhost:3000/');",
      "await page.goto('https://other.example/x');",
      "await expect(page).toHaveURL('http://localhost:3000/');",
    ].join('\n');
    expect(parseCodegen(src, { baseUrl: 'http://localhost:3000/' }).steps).toEqual([
      { action: 'goto', url: './' },
      { action: 'goto', url: 'https://other.example/x' },
      { action: 'expectUrl', value: 'http://localhost:3000/' },
    ]);
  });

  it('derives the placeholder name from the target and keeps existing placeholders', () => {
    const src = [
      "await page.getByRole('textbox', { name: 'Confirm password' }).fill('x');",
      "await page.getByLabel('API token').fill('{{api_token}}');",
      "await page.locator('#pin').fill('1234');",
    ].join('\n');
    const { steps, warnings } = parseCodegen(src);
    expect(steps).toEqual([
      { action: 'fill', target: 'Confirm password textbox', value: '{{confirm_password}}' },
      { action: 'fill', target: 'API token', value: '{{api_token}}' },
      { action: 'fill', target: '#pin', value: '{{pin}}' },
    ]);
    expect(warnings).toHaveLength(2);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run packages/steps/src/codegen.test.ts`
Expected: FAIL (password not masked, no relative URLs, no non-boilerplate warnings).

- [ ] **Step 3: Implement** in `packages/steps/src/codegen.ts`.
  - Add `ROLE_WORDS` to the import from `./roles.ts`.
  - Add these helpers above `parseCodegen`:

```ts
// Codegen's JavaScript-target scaffolding around the recorded lines.
const BOILERPLATE = [
  /^$/,
  /^\/\//,
  /^const \{ [\w, ]+ \} = require\('playwright'\);$/,
  /^\(async \(\) => \{$/,
  /^const browser = await \w+\.launch\(/,
  /^(headless|channel): .*$/,
  /^\}\)(\(\))?;$/,
  /^const context = await browser\.newContext\(/,
  /^const page = await context\.newPage\(\);$/,
  /^await (context|browser)\.close\(\);$/,
];

const SENSITIVE = /password|passcode|passphrase|secret|token|\bpin\b|\botp\b/i;

const withSlash = (u: string) => (u.endsWith('/') ? u : u + '/');

function relative(url: string, baseUrl: string | undefined): string {
  if (!baseUrl) return url;
  const base = withSlash(baseUrl);
  return url.startsWith(base) ? url.slice(base.length) : url;
}

function slugOf(target: string): string {
  const words = target.trim().split(/\s+/);
  if (words.length > 1 && ROLE_WORDS.has(words.at(-1)!.toLowerCase())) words.pop();
  return words.join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'secret';
}
```

  - Replace `parseCodegen` with:

```ts
export function parseCodegen(source: string, opts: { baseUrl?: string } = {}): { steps: Step[]; warnings: string[] } {
  const steps: Step[] = [];
  const warnings: string[] = [];
  source.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (BOILERPLATE.some((re) => re.test(line))) return;
    const step = /^await (page|expect)/.test(line) ? parseLine(line) : null;
    if (step) steps.push(step);
    else warnings.push(`Line ${i + 1}: ${line}`);
  });

  steps.forEach((step, i) => {
    if (step.action === 'goto') step.url = relative(step.url, opts.baseUrl) || './';
    if (step.action === 'expectUrl') step.value = relative(step.value, opts.baseUrl) || step.value;
    // Spec §4: secrets never reach Supabase, so a typed password must not survive into the saved test.
    if (step.action === 'fill' && SENSITIVE.test(step.target) && !/^\{\{\s*[\w.-]+\s*\}\}$/.test(step.value)) {
      const name = slugOf(step.target);
      step.value = `{{${name}}}`;
      warnings.push(`Step ${i + 1}: replaced the typed value for "${step.target}" with {{${name}}}. Add a secret named "${name}" before running.`);
    }
  });
  return { steps, warnings };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run packages/steps/src/codegen.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/steps/src/codegen.ts packages/steps/src/codegen.test.ts
git commit -m "feat(steps): codegen warnings for unknown lines, relative URLs, masked passwords

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Runner crawl

**Files:**
- Create: `packages/runner/src/crawl.ts`
- Create: `packages/runner/src/crawl.test.ts`
- Modify: `packages/runner/src/run.ts` (export `launchBrowser`)
- Modify: `packages/runner/src/worker.ts`
- Modify: `packages/runner/src/worker.test.ts`
- Modify: `packages/runner/src/index.ts`
- Modify: `apps/desktop/src/runner/entry.ts`

**Interfaces:**
- Consumes: `ROLE_TO_WORD` from `@e2e-studio/steps`. `launchBrowser(headless)` in `run.ts` already exists; it tries bundled Chromium and falls back to Chrome.
- Produces:
  - `MAX_SNAPSHOT = 100_000`. This is the Edge Function's input limit.
  - `elementsFromSnapshot(snapshot: string): string[]`. It returns unique `"<name> <roleWord>"` targets in document order, for roles in `ROLE_TO_WORD`, and skips empty names.
  - `interface CrawlResult { snapshot: string; elements: string[] }`.
  - `crawlPage(url: string, opts?: { headless?: boolean; timeoutMs?: number }): Promise<CrawlResult>`.
  - `interface CrawlRequest { kind: 'crawl'; url: string; headless: boolean }`.
  - `type CrawlEvent = { type: 'crawled'; snapshot: string; elements: string[] } | { type: 'crawlFailed'; error: string }`.
  - `crawlForWorker(req: CrawlRequest, post: (e: CrawlEvent) => void): Promise<void>`. It never rejects and posts exactly one event.
  - The runner entry runs a crawl when `data.kind === 'crawl'`, and a test otherwise.

- [ ] **Step 1: Write the failing tests.** Create `packages/runner/src/crawl.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { crawlPage, elementsFromSnapshot, MAX_SNAPSHOT } from './crawl.ts';

const fixtures = new URL('../test/fixtures/', import.meta.url).href;

describe('elementsFromSnapshot', () => {
  it('turns role + name lines into targets, once each, in order', () => {
    const snapshot = [
      '- heading "Welcome" [level=1]',
      '- text: Email',
      '- textbox "Email"',
      '- button "Say \\"hi\\""',
      '- link "Pricing":',
      '  - /url: /pricing',
      '- button "Say \\"hi\\""',
      '- paragraph: hello',
      '- button ""',
    ].join('\n');
    expect(elementsFromSnapshot(snapshot)).toEqual(['Welcome heading', 'Email textbox', 'Say "hi" button', 'Pricing link']);
  });
});

describe('crawlPage', () => {
  it('snapshots a real page and lists its elements', async () => {
    const r = await crawlPage(fixtures + 'login.html');
    expect(r.snapshot).toContain('button "Login"');
    expect(r.elements).toEqual(expect.arrayContaining(['Email textbox', 'Login button']));
    expect(r.snapshot.length).toBeLessThanOrEqual(MAX_SNAPSHOT);
  });
});
```

Append to `packages/runner/src/worker.test.ts`, merging the import with the existing one from `./worker.ts`:

```ts
import { crawlForWorker, type CrawlEvent } from './worker.ts';

describe('crawlForWorker', () => {
  it('posts crawlFailed instead of throwing', async () => {
    const events: CrawlEvent[] = [];
    await crawlForWorker({ kind: 'crawl', url: 'http://127.0.0.1:9/nothing', headless: true }, (e) => events.push(e));
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('crawlFailed');
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run packages/runner/src/crawl.test.ts packages/runner/src/worker.test.ts`
Expected: FAIL (module `./crawl.ts` not found).

- [ ] **Step 3: Implement**
  - In `packages/runner/src/run.ts`, change `async function launchBrowser` to `export async function launchBrowser`.
  - Create `packages/runner/src/crawl.ts`:

```ts
import { ROLE_TO_WORD } from '@e2e-studio/steps';
import { launchBrowser } from './run.ts';

/** The generate-tests Edge Function rejects longer input. */
export const MAX_SNAPSHOT = 100_000;

const LINE = /^\s*- ([a-z]+) "((?:[^"\\]|\\.)*)"/;

export function elementsFromSnapshot(snapshot: string): string[] {
  const out = new Set<string>();
  for (const line of snapshot.split('\n')) {
    const m = LINE.exec(line);
    const word = m ? ROLE_TO_WORD.get(m[1]) : undefined;
    if (m && word && m[2]) out.add(`${m[2].replace(/\\(.)/g, '$1')} ${word}`);
  }
  return [...out];
}

export interface CrawlResult { snapshot: string; elements: string[] }

export async function crawlPage(url: string, opts: { headless?: boolean; timeoutMs?: number } = {}): Promise<CrawlResult> {
  const browser = await launchBrowser(opts.headless ?? true);
  try {
    const page = await browser.newPage();
    await page.goto(url, { timeout: opts.timeoutMs ?? 30_000 });
    const snapshot = (await page.locator('body').ariaSnapshot()).slice(0, MAX_SNAPSHOT);
    return { snapshot, elements: elementsFromSnapshot(snapshot) };
  } finally {
    await browser.close();
  }
}
```

  - In `packages/runner/src/worker.ts`, add an import of `crawlPage` from `./crawl.ts` and append:

```ts
export interface CrawlRequest { kind: 'crawl'; url: string; headless: boolean }
export type CrawlEvent = { type: 'crawled'; snapshot: string; elements: string[] } | { type: 'crawlFailed'; error: string };

/** Crawls one page. Never rejects; posts exactly one event. */
export async function crawlForWorker(req: CrawlRequest, post: (e: CrawlEvent) => void): Promise<void> {
  try {
    const r = await crawlPage(req.url, { headless: req.headless });
    post({ type: 'crawled', ...r });
  } catch (e) {
    post({ type: 'crawlFailed', error: (e instanceof Error ? e.message : String(e)).split('\n')[0] });
  }
}
```

  - `packages/runner/src/index.ts`: add `export * from './crawl.ts';`.
  - Replace `apps/desktop/src/runner/entry.ts` with:

```ts
// utilityProcess entry: one request in (a test run or a page crawl), events out. Main kills this process when done.
import { crawlForWorker, runForWorker, type CrawlRequest, type WorkerRequest } from '@e2e-studio/runner';

process.parentPort.once('message', (e) => {
  const req = e.data as WorkerRequest | CrawlRequest;
  const post = (ev: unknown) => process.parentPort.postMessage(ev);
  if ('kind' in req && req.kind === 'crawl') void crawlForWorker(req, post);
  else void runForWorker(req as WorkerRequest, post);
});
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run packages/runner && npm test && npm run typecheck && npm run build -w @e2e-studio/desktop`
Expected: PASS. If the `ariaSnapshot` output for the fixture differs from the sample shape (for example a password input not listed as `textbox`), keep the assertions limited to `Email textbox` and `Login button` as written. Do not loosen `elementsFromSnapshot`.

- [ ] **Step 5: Commit**

```bash
git add packages/runner apps/desktop/src/runner/entry.ts
git commit -m "feat(runner): crawl a page into an ARIA snapshot and element list

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Main-process crawl and record hosts, IPC and preload

**Files:**
- Create: `apps/desktop/src/main/crawl.ts`
- Create: `apps/desktop/src/main/crawl.test.ts`
- Create: `apps/desktop/src/main/record.ts`
- Create: `apps/desktop/src/main/record.test.ts`
- Modify: `apps/desktop/src/main/main.ts`
- Modify: `apps/desktop/src/main/preload.ts`
- Modify: `apps/desktop/scripts/build-main.mjs`

**Interfaces:**
- Consumes:
  - `CrawlRequest`, `CrawlEvent` and `CrawlResult` (types only) from `@e2e-studio/runner`.
  - `parseCodegen` from `@e2e-studio/steps` (Task 1).
  - `handle()` in `main.ts`.
- Produces:
  - **Crawl:**
    - `CrawlRequestSchema = z.object({ baseUrl: z.url({ protocol: /^https?$/ }), path: z.string().max(2000) })`, and `type CrawlStart = z.infer<…>`.
    - `crawlUrl(baseUrl: string, path: string): string`. It resolves `path` against `baseUrl` with a trailing slash. It throws `Crawl URL must start with http:// or https://` for other schemes.
    - `createCrawlHost({ runnerPath, timeoutMs = 60_000 }).crawl(raw: unknown): Promise<CrawlResult>`. Only one crawl runs at a time (`A crawl is already in progress`). It times out with `Crawl timed out` and kills the child. A crash rejects with `Crawler crashed (exit code N)`, and `crawlFailed` rejects with its error.
  - **Record:**
    - `RecordRequestSchema = z.object({ baseUrl: z.url({ protocol: /^https?$/ }) })`, and `type RecordStart`.
    - `codegenArgs(baseUrl, outFile, channel?)`.
    - `createRecordHost({ cliPath, tmpDir, fixture? }).record(raw: unknown): Promise<{ steps: Step[]; warnings: string[] }>`. Only one recording runs at a time (`A recording is already in progress`). It retries once with `--channel chrome` when the first attempt fails on a missing or unsupported bundled browser and `E2E_BROWSER_CHANNEL` is unset. Any other failure rejects with `Recorder failed: <first stderr line or exit code>`. The temp dir is always removed.
  - **IPC:** `crawl:start` and `record:start`. In the preload:
    - `window.e2e.crawl.start(req: CrawlStart): Promise<CrawlResult>`;
    - `window.e2e.record.start(req: RecordStart): Promise<{ steps: Step[]; warnings: string[] }>`.
  - **Test hook:** when `!app.isPackaged` and `E2E_RECORD_FIXTURE` is set, the record host reads that file instead of launching codegen. This is the same pattern as `E2E_USER_DATA`.

- [ ] **Step 1: Write the failing tests.** Create `apps/desktop/src/main/crawl.test.ts`:

```ts
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const children: (EventEmitter & { postMessage: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> })[] = [];
vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      const c = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
      children.push(c);
      return c;
    },
  },
}));

import { crawlUrl, createCrawlHost } from './crawl.ts';

const req = { baseUrl: 'http://127.0.0.1:3000/app', path: 'login' };

beforeEach(() => {
  children.length = 0;
});

describe('crawlUrl', () => {
  it('resolves a path against the base URL', () => {
    expect(crawlUrl('http://127.0.0.1:3000/app', 'login')).toBe('http://127.0.0.1:3000/app/login');
    expect(crawlUrl('http://127.0.0.1:3000/', '')).toBe('http://127.0.0.1:3000/');
  });
  it('rejects non-http(s) URLs', () => {
    expect(() => crawlUrl('http://127.0.0.1:3000/', 'file:///etc/passwd')).toThrow('Crawl URL must start with http:// or https://');
  });
});

describe('createCrawlHost', () => {
  it('sends a crawl request and resolves with the result', async () => {
    const host = createCrawlHost({ runnerPath: 'r' });
    const p = host.crawl(req);
    expect(children[0].postMessage).toHaveBeenCalledWith({ kind: 'crawl', url: 'http://127.0.0.1:3000/app/login', headless: true });
    children[0].emit('message', { type: 'crawled', snapshot: '- button "Go"', elements: ['Go button'] });
    await expect(p).resolves.toEqual({ snapshot: '- button "Go"', elements: ['Go button'] });
    expect(children[0].kill).toHaveBeenCalled();
  });

  it('rejects with the crawl error, and on a crash', async () => {
    const host = createCrawlHost({ runnerPath: 'r' });
    const a = host.crawl(req);
    children[0].emit('message', { type: 'crawlFailed', error: 'net::ERR_CONNECTION_REFUSED' });
    await expect(a).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
    const b = host.crawl(req);
    children[1].emit('exit', 3);
    await expect(b).rejects.toThrow('Crawler crashed (exit code 3)');
  });

  it('allows one crawl at a time and times out', async () => {
    const host = createCrawlHost({ runnerPath: 'r', timeoutMs: 20 });
    const a = host.crawl(req);
    await expect(host.crawl(req)).rejects.toThrow('A crawl is already in progress');
    await expect(a).rejects.toThrow('Crawl timed out');
    expect(children[0].kill).toHaveBeenCalled();
    const b = host.crawl(req);
    children[1].emit('message', { type: 'crawled', snapshot: '', elements: [] });
    await expect(b).resolves.toEqual({ snapshot: '', elements: [] });
  });
});
```

Create `apps/desktop/src/main/record.test.ts`:

```ts
import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Child = EventEmitter & { stderr: EventEmitter; kill: ReturnType<typeof vi.fn>; args: string[] };
const children: Child[] = [];
vi.mock('electron', () => ({
  utilityProcess: {
    fork: (_path: string, args: string[]) => {
      const c = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: vi.fn(), args });
      children.push(c);
      return c;
    },
  },
}));

import { codegenArgs, createRecordHost } from './record.ts';

const SOURCE = [
  "await page.goto('http://127.0.0.1:3000/login');",
  "await page.getByLabel('Password').fill('hunter2');",
].join('\n');
let tmpDir: string;

const nextChild = async (n: number) => {
  await vi.waitFor(() => expect(children.length).toBeGreaterThanOrEqual(n));
  return children[n - 1];
};
const outFile = (c: Child) => c.args[c.args.indexOf('-o') + 1];

beforeEach(async () => {
  children.length = 0;
  delete process.env.E2E_BROWSER_CHANNEL;
  tmpDir = await mkdtemp(join(tmpdir(), 'rec-test-'));
});

describe('codegenArgs', () => {
  it('builds the codegen command line', () => {
    expect(codegenArgs('http://x/', '/t/o.js')).toEqual(['codegen', '--target', 'javascript', '-o', '/t/o.js', 'http://x/']);
    expect(codegenArgs('http://x/', '/t/o.js', 'chrome')).toEqual(['codegen', '--target', 'javascript', '-o', '/t/o.js', '--channel', 'chrome', 'http://x/']);
  });
});

describe('createRecordHost', () => {
  it('parses the recording relative to the base URL, masks passwords and removes the temp file', async () => {
    const host = createRecordHost({ cliPath: 'cli.js', tmpDir });
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    const c = await nextChild(1);
    await writeFile(outFile(c), SOURCE);
    c.emit('exit', 0);
    const r = await p;
    expect(r.steps).toEqual([
      { action: 'goto', url: 'login' },
      { action: 'fill', target: 'Password', value: '{{password}}' },
    ]);
    expect(r.warnings).toHaveLength(1);
    expect(await readdir(tmpDir)).toEqual([]);
  });

  it('retries with installed Chrome when the bundled browser is missing', async () => {
    const host = createRecordHost({ cliPath: 'cli.js', tmpDir });
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    const first = await nextChild(1);
    first.stderr.emit('data', Buffer.from("browserType.launch: Executable doesn't exist at /x\n"));
    first.emit('exit', 1);
    const second = await nextChild(2);
    expect(second.args).toContain('--channel');
    second.emit('exit', 0);
    await expect(p).resolves.toEqual({ steps: [], warnings: [] });
  });

  it('reports other failures and allows one recording at a time', async () => {
    const host = createRecordHost({ cliPath: 'cli.js', tmpDir });
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    await expect(host.record({ baseUrl: 'http://127.0.0.1:3000/' })).rejects.toThrow('A recording is already in progress');
    const c = await nextChild(1);
    c.stderr.emit('data', Buffer.from('Error: something broke\nstack\n'));
    c.emit('exit', 2);
    await expect(p).rejects.toThrow('Recorder failed: Error: something broke');
    expect(children).toHaveLength(1);
  });

  it('reads a fixture instead of launching codegen when given one', async () => {
    const fixture = join(tmpDir, 'fixture.js');
    await writeFile(fixture, SOURCE);
    const host = createRecordHost({ cliPath: 'cli.js', tmpDir, fixture });
    const r = await host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    expect(r.steps[0]).toEqual({ action: 'goto', url: 'login' });
    expect(children).toHaveLength(0);
  });

  it('rejects a non-http base URL', async () => {
    const host = createRecordHost({ cliPath: 'cli.js', tmpDir });
    await expect(host.record({ baseUrl: 'file:///etc' })).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run apps/desktop/src/main/crawl.test.ts apps/desktop/src/main/record.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement.** Create `apps/desktop/src/main/crawl.ts`:

```ts
import { utilityProcess } from 'electron';
import { z } from 'zod';
import type { CrawlEvent, CrawlRequest, CrawlResult } from '@e2e-studio/runner';

export const CrawlRequestSchema = z.object({ baseUrl: z.url({ protocol: /^https?$/ }), path: z.string().max(2000) });
export type CrawlStart = z.infer<typeof CrawlRequestSchema>;

export function crawlUrl(baseUrl: string, path: string): string {
  const u = new URL(path, baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Crawl URL must start with http:// or https://');
  return u.href;
}

export function createCrawlHost(opts: { runnerPath: string; timeoutMs?: number }) {
  let active = false;
  return {
    crawl(raw: unknown): Promise<CrawlResult> {
      const req = CrawlRequestSchema.parse(raw);
      const url = crawlUrl(req.baseUrl, req.path);
      if (active) return Promise.reject(new Error('A crawl is already in progress'));
      active = true;
      return new Promise<CrawlResult>((resolve, reject) => {
        let settled = false;
        const child = utilityProcess.fork(opts.runnerPath, [], { serviceName: 'E2E crawler' });
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          active = false;
          clearTimeout(timer);
          child.kill();
          fn();
        };
        const timer = setTimeout(() => settle(() => reject(new Error('Crawl timed out'))), opts.timeoutMs ?? 60_000);
        child.on('message', (e: CrawlEvent) =>
          settle(() =>
            e.type === 'crawled' ? resolve({ snapshot: e.snapshot, elements: e.elements }) : reject(new Error(e.error)),
          ),
        );
        child.on('exit', (code) => settle(() => reject(new Error(`Crawler crashed (exit code ${code})`))));
        try {
          const msg: CrawlRequest = { kind: 'crawl', url, headless: true };
          child.postMessage(msg);
        } catch (err) {
          settle(() => reject(err));
        }
      });
    },
  };
}
```

Create `apps/desktop/src/main/record.ts`:

```ts
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { utilityProcess } from 'electron';
import { z } from 'zod';
import { parseCodegen, type Step } from '@e2e-studio/steps';

export const RecordRequestSchema = z.object({ baseUrl: z.url({ protocol: /^https?$/ }) });
export type RecordStart = z.infer<typeof RecordRequestSchema>;
export interface Recording { steps: Step[]; warnings: string[] }

// Same signal as the runner's launchBrowser fallback (packages/runner/src/run.ts); kept here so main never loads playwright.
const MISSING_BROWSER = /Executable doesn't exist|does not support/i;

export const codegenArgs = (baseUrl: string, outFile: string, channel?: string) => [
  'codegen', '--target', 'javascript', '-o', outFile, ...(channel ? ['--channel', channel] : []), baseUrl,
];

function runCodegen(cliPath: string, args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = utilityProcess.fork(cliPath, args, { stdio: 'pipe', serviceName: 'Playwright recorder' });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('exit', (code) => resolve({ code, stderr }));
  });
}

export function createRecordHost(opts: { cliPath: string; tmpDir: string; fixture?: string }) {
  let active = false;
  return {
    async record(raw: unknown): Promise<Recording> {
      const { baseUrl } = RecordRequestSchema.parse(raw);
      if (active) throw new Error('A recording is already in progress');
      active = true;
      // The recording may hold typed passwords: it lives only in this temp dir and is deleted below.
      const dir = await mkdtemp(join(opts.tmpDir, 'e2e-record-')).catch((e) => {
        active = false;
        throw e;
      });
      try {
        let source: string;
        if (opts.fixture) {
          source = await readFile(opts.fixture, 'utf8');
        } else {
          const out = join(dir, 'recording.js');
          const channel = process.env.E2E_BROWSER_CHANNEL;
          let r = await runCodegen(opts.cliPath, codegenArgs(baseUrl, out, channel));
          if (r.code !== 0 && !channel && MISSING_BROWSER.test(r.stderr)) {
            r = await runCodegen(opts.cliPath, codegenArgs(baseUrl, out, 'chrome'));
          }
          if (r.code !== 0) throw new Error(`Recorder failed: ${r.stderr.trim().split('\n')[0] || `exit code ${r.code}`}`);
          source = await readFile(out, 'utf8').catch(() => '');
        }
        return parseCodegen(source, { baseUrl });
      } finally {
        active = false;
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
```

In `apps/desktop/src/main/main.ts`:
- Change the `node:path` import to `import { dirname, join } from 'node:path';`.
- Add imports:

```ts
import { createCrawlHost } from './crawl.ts';
import { createRecordHost } from './record.ts';
```

- After `const runs = createRunHost({...});` add:

```ts
  const crawler = createCrawlHost({ runnerPath: join(__dirname, 'runner.cjs') });
  const recorder = createRecordHost({
    // playwright's package exports do not expose cli.js; resolve it next to its package.json.
    cliPath: join(dirname(require.resolve('playwright/package.json')), 'cli.js'),
    tmpDir: app.getPath('temp'),
    fixture: !app.isPackaged ? process.env.E2E_RECORD_FIXTURE : undefined,
  });
```

- After the `runs:start` handler add:

```ts
  handle('crawl:start', (_e, req) => crawler.crawl(req));
  handle('record:start', (_e, req) => recorder.record(req));
```

In `apps/desktop/src/main/preload.ts`, add type imports:

```ts
import type { CrawlResult } from '@e2e-studio/runner';
import type { CrawlStart } from './crawl.ts';
import type { RecordStart, Recording } from './record.ts';
```

and add to `api`:

```ts
  crawl: {
    start: (req: CrawlStart) => ipcRenderer.invoke('crawl:start', req) as Promise<CrawlResult>,
  },
  record: {
    start: (req: RecordStart) => ipcRenderer.invoke('record:start', req) as Promise<Recording>,
  },
```

In `apps/desktop/scripts/build-main.mjs`, make the main entry keep playwright external, so `require.resolve('playwright/package.json')` runs at runtime and is not inlined:

```js
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs', external: ['electron', 'playwright', 'playwright-core'] });
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run apps/desktop/src/main && npm test && npm run typecheck && npm run test:app`
Expected: PASS. The existing app tests still pass, because the runner entry handles runs exactly as before.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main apps/desktop/scripts/build-main.mjs
git commit -m "feat(desktop): crawl and record hosts in main with IPC

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Renderer data: generate, budget, test source

**Files:**
- Modify: `apps/desktop/src/renderer/data.ts`
- Create: `apps/desktop/src/renderer/data.test.ts`
- Modify: `apps/desktop/src/renderer/data.int.test.ts`

**Interfaces:**
- Consumes: the `generate-tests` Edge Function contract (`supabase/functions/generate-tests/handler.ts`):
  - POST `{ teamId, input: { kind, text, baseUrl } }`;
  - 200 → `{ tests: TestCase[]; rejected: { title?: string; error: string }[] }`;
  - errors → `{ error: { code, message } }`.

  Also the `ai_budget(p_team)` rpc, which returns rows `{ used, monthly_limit }`, or no row for a non-member.
- Produces:
  - `type AiInputKind = 'description' | 'crawl' | 'doc' | 'recording'`
  - `interface AiInput { kind: AiInputKind; text: string; baseUrl: string }`
  - `interface Rejected { title?: string; error: string }`
  - `class AiError extends Error { code: string }`
  - `generateTests(db, teamId, input): Promise<{ tests: TestCase[]; rejected: Rejected[] }>`. On failure it throws `AiError`:
    - with the server's code and message when the function answered;
    - with `AI_UNAVAILABLE` / `AI service unavailable` when it did not (network or relay error, unreadable body).
  - `interface AiBudget { used: number; limit: number }`, and `getAiBudget(db, teamId): Promise<AiBudget | null>`.
  - `SaveTestInput.source?: 'ai' | 'manual' | 'recorded'`. It is used on insert only, defaults to `'manual'`, and an update never changes it.

- [ ] **Step 1: Write the failing tests.** Create `apps/desktop/src/renderer/data.test.ts`:

```ts
import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { AiError, generateTests } from './data.ts';

const fakeDb = (result: { data: unknown; error: unknown }) => {
  const invoke = vi.fn(async () => result);
  return { db: { functions: { invoke } } as unknown as SupabaseClient, invoke };
};
const input = { kind: 'description' as const, text: 'login works', baseUrl: 'http://localhost:3000/' };

describe('generateTests', () => {
  it('posts teamId and input and returns tests and rejected', async () => {
    const body = { tests: [{ title: 'A', steps: [{ action: 'goto', url: 'a' }] }], rejected: [] };
    const { db, invoke } = fakeDb({ data: body, error: null });
    await expect(generateTests(db, 'team-1', input)).resolves.toEqual(body);
    expect(invoke).toHaveBeenCalledWith('generate-tests', { body: { teamId: 'team-1', input } });
  });

  it("throws AiError with the server's code and message", async () => {
    const res = new Response(JSON.stringify({ error: { code: 'BUDGET_EXCEEDED', message: 'Monthly AI token limit reached (10/10)' } }), { status: 402 });
    const { db } = fakeDb({ data: null, error: new FunctionsHttpError(res) });
    const err = await generateTests(db, 't', input).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ code: 'BUDGET_EXCEEDED', message: 'Monthly AI token limit reached (10/10)' });
  });

  it('maps a network failure or unreadable body to AI_UNAVAILABLE', async () => {
    const a = fakeDb({ data: null, error: new FunctionsFetchError(new Error('offline')) });
    await expect(generateTests(a.db, 't', input)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: 'AI service unavailable' });
    const b = fakeDb({ data: null, error: new FunctionsHttpError(new Response('<html>', { status: 502 })) });
    await expect(generateTests(b.db, 't', input)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
  });
});
```

Append to `apps/desktop/src/renderer/data.int.test.ts`, adding `generateTests`, `getAiBudget` and `AiError` to the existing import from `./data.ts`:

```ts
describe('AI', () => {
  it('reports the budget for members and null for outsiders', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'T');
    expect(await getAiBudget(a.db, teamId)).toEqual({ used: 0, limit: 0 });
    expect(await getAiBudget(b.db, teamId)).toBeNull();
  });

  it('gets BUDGET_EXCEEDED from the real function when AI is not enabled (no Claude call)', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const err = await generateTests(db, teamId, { kind: 'description', text: 'login', baseUrl: 'http://localhost:3000/' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ code: 'BUDGET_EXCEEDED', message: 'AI is not enabled for this team' });
  });

  it('saves AI tests as drafts with source ai and keeps the source on update', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const { id: projectId } = await createProject(db, teamId, 'Web', 'http://localhost:3000/');
    const id = await saveTest(db, { projectId, title: 'AI', steps: [{ action: 'goto', url: 'a' }], status: 'draft', source: 'ai' });
    await saveTest(db, { id, projectId, title: 'AI 2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect(await listTests(db, projectId)).toMatchObject([{ id, title: 'AI 2', status: 'saved', source: 'ai' }]);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run apps/desktop/src/renderer/data.test.ts`
Expected: FAIL (`generateTests` / `AiError` not exported).

- [ ] **Step 3: Implement** in `apps/desktop/src/renderer/data.ts`.
  - Change the imports to:

```ts
import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js';
import { TestCaseSchema, type Step, type TestCase } from '@e2e-studio/steps';
```

  - Change `SaveTestInput` to:

```ts
export interface SaveTestInput {
  id?: string;
  projectId: string;
  title: string;
  steps: Step[];
  status: 'draft' | 'saved';
  /** Insert only; an update never changes where a test came from. */
  source?: TestSummary['source'];
}
```

  - In `saveTest`'s insert, replace `source: 'manual'` with `source: input.source ?? 'manual'`.
  - Append:

```ts
export type AiInputKind = 'description' | 'crawl' | 'doc' | 'recording';
export interface AiInput { kind: AiInputKind; text: string; baseUrl: string }
export interface Rejected { title?: string; error: string }

export class AiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'AiError';
  }
}

export async function generateTests(db: SupabaseClient, teamId: string, input: AiInput): Promise<{ tests: TestCase[]; rejected: Rejected[] }> {
  const { data, error } = await db.functions.invoke('generate-tests', { body: { teamId, input } });
  if (!error) return data as { tests: TestCase[]; rejected: Rejected[] };
  if (error instanceof FunctionsHttpError) {
    const body = await (error.context as Response).json().catch(() => null);
    const e = body?.error as { code?: unknown; message?: unknown } | undefined;
    if (typeof e?.code === 'string') throw new AiError(e.code, String(e.message ?? e.code));
  }
  // Network, relay or an unreadable reply: spec §7 treats it as AI unavailable → manual fallback.
  throw new AiError('AI_UNAVAILABLE', 'AI service unavailable');
}

export interface AiBudget { used: number; limit: number }

export async function getAiBudget(db: SupabaseClient, teamId: string): Promise<AiBudget | null> {
  const rows = await q<{ used: number; monthly_limit: number }[] | null>(db.rpc('ai_budget', { p_team: teamId }));
  const row = rows?.[0];
  return row ? { used: Number(row.used), limit: Number(row.monthly_limit) } : null;
}
```

  Note: `saveTest` still validates each test with `TestCaseSchema` before insert, so a malformed AI test throws rather than being stored.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run apps/desktop/src/renderer/data.test.ts && npm test && npm run typecheck && npm run test:app`
Expected: PASS. The `BUDGET_EXCEEDED` integration test needs the local Edge Runtime, which `supabase start` serves (`[edge_runtime] enabled = true`; `npm run smoke:fn` uses the same path). If it returns a relay or 404 error, run `supabase functions serve` in another terminal. Report that, and do not change the test.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/data.ts apps/desktop/src/renderer/data.test.ts apps/desktop/src/renderer/data.int.test.ts
git commit -m "feat(desktop): generate-tests client, AI budget and test source

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Generate panel, manual fallback, record UI and app e2e

**Files:**
- Create: `apps/desktop/src/renderer/GeneratePanel.tsx`
- Modify: `apps/desktop/src/renderer/TestsPane.tsx`
- Modify: `apps/desktop/src/renderer/styles.css`
- Modify: `scripts/with-supabase-env.mjs`
- Modify: `apps/desktop/test/app.e2e.test.ts`

**Interfaces:**
- Consumes:
  - From Task 4: `generateTests`, `AiError`, `getAiBudget`, `saveTest` with `source`, and `Rejected`.
  - From Task 3: `window.e2e.crawl.start`, `window.e2e.record.start`, and the `E2E_RECORD_FIXTURE` hook.
  - `describeStep` from `@e2e-studio/steps`.
- Produces (UI contract; the e2e relies on these accessible names):
  - The tests header has a "Generate with AI" button. It toggles a `section` labelled "Generate tests", which has:
    - tabs "Description", "Page crawl", "Requirements doc" and "Recording";
    - for Description and Requirements doc: a textarea with label "What should be tested?" or "Requirements";
    - on the Requirements doc tab: a file input labelled "Load a .txt or .md file";
    - for Page crawl: a "Page path or URL" input with a "Crawl" button, then "Found N elements.";
    - for Recording: a "Record" button;
    - a primary button "Generate", which reads "Add assertions with AI" on the Recording tab;
    - when the limit is above 0: `AI usage this month: <used> / <limit> tokens`, with " (over 80%)" and the `error` class at ≥ 80%;
    - a `role="alert"` banner `AI unavailable: <reason> Continue in manual mode.` with a "Continue manually" button. It shows when the limit is 0 (reason `AI is not enabled for this team.`), or after a `BUDGET_EXCEEDED` / `AI_UNAVAILABLE` error (reason: the error message plus `.`);
    - a result `role="status"` that reads `Saved N draft test(s). Open each one to review it, then press Save.`, followed by lists labelled "Warnings" and "Not generated".
  - "Continue manually" opens the new-test editor with an `aside` labelled "Manual mode help". It holds "Your input" (the current tab's text) and an "Elements" palette. Each element is a button named after the element and appends `{ action: 'click', target }`.

- [ ] **Step 1: Write the failing e2e tests**
  - In `scripts/with-supabase-env.mjs`, add `SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY,` to `extra`. It is for tests only and has no `VITE_` prefix, so it never reaches the renderer bundle.
  - In `apps/desktop/test/app.e2e.test.ts`:
    - add `import { createClient } from '@supabase/supabase-js';`;
    - add `let recordFixture: string;` beside the other `let`s;
    - in `beforeAll`, after `userData = await mkdtemp(...)`, write the codegen fixture;
    - pass `E2E_RECORD_FIXTURE: recordFixture` in the launch `env`.

```ts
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
```

  Change the launch line to:

```ts
  app = await electron.launch({ args: [appDir], env: { ...env, E2E_USER_DATA: userData, E2E_RECORD_FIXTURE: recordFixture } as Record<string, string> });
```

  Append these tests at the end of the `describe('desktop app')` block. They continue in the "Fixture" project that earlier tests left selected, which already has the secret `password` and variable `email`.

```ts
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
    await app.context().unroute(FN);
  });

  it('falls back to manual mode when AI is unavailable, keeping the input', async () => {
    await fakeFunction(503, { error: { code: 'AI_UNAVAILABLE', message: 'AI service unavailable' } });
    await page.getByLabel('What should be tested?').fill('Checkout with a coupon');
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    const banner = page.getByRole('alert').filter({ hasText: 'AI unavailable: AI service unavailable.' });
    await banner.waitFor();
    await banner.getByRole('button', { name: 'Continue manually' }).click();
    await page.getByRole('complementary', { name: 'Manual mode help' }).getByText('Checkout with a coupon').waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await app.context().unroute(FN);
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
```

- [ ] **Step 2: Run the e2e to verify it fails**

Run: `npm run test:app`
Expected: the four new tests FAIL (no "Generate with AI" button). The earlier tests pass.

- [ ] **Step 3: Implement the UI.** Create `apps/desktop/src/renderer/GeneratePanel.tsx`:

```tsx
import { useEffect, useState } from 'react';
import { describeStep } from '@e2e-studio/steps';
import { AiError, generateTests, getAiBudget, saveTest, type AiBudget, type AiInputKind, type Project, type Rejected } from './data.ts';
import { db } from './supabase.ts';

export interface Assist { text: string; elements: string[] }

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const KINDS: { kind: AiInputKind; label: string }[] = [
  { kind: 'description', label: 'Description' },
  { kind: 'crawl', label: 'Page crawl' },
  { kind: 'doc', label: 'Requirements doc' },
  { kind: 'recording', label: 'Recording' },
];
// Spec §6.2: these two mean "continue by hand"; anything else is an ordinary error.
const FALLBACK = new Set(['BUDGET_EXCEEDED', 'AI_UNAVAILABLE']);
const EMPTY: Record<AiInputKind, string> = { description: '', crawl: '', doc: '', recording: '' };

interface Result { saved: number; rejected: Rejected[]; warnings: string[] }

export function GeneratePanel(props: { project: Project; onSaved: () => void; onManual: (a: Assist) => void; onClose: () => void }) {
  const { project } = props;
  const [kind, setKind] = useState<AiInputKind>('description');
  const [texts, setTexts] = useState(EMPTY);
  const [path, setPath] = useState('');
  const [elements, setElements] = useState<string[]>([]);
  const [budget, setBudget] = useState<AiBudget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const text = texts[kind];
  const setText = (k: AiInputKind, v: string) => setTexts((t) => ({ ...t, [k]: v }));
  const loadBudget = () => getAiBudget(db, project.team_id).then(setBudget, (e) => setError(messageOf(e)));

  useEffect(() => {
    void loadBudget();
  }, [project.team_id]);

  const aiOff = budget?.limit === 0;
  const reason = aiOff ? 'AI is not enabled for this team.' : unavailable;

  async function act(label: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    setResult(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof AiError && FALLBACK.has(e.code)) setUnavailable(`${e.message}.`);
      else setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  const crawl = () =>
    act('Crawling…', async () => {
      const r = await window.e2e.crawl.start({ baseUrl: project.base_url, path });
      setText('crawl', r.snapshot);
      setElements(r.elements);
    });

  const record = () =>
    act('Recording… close the browser window to finish.', async () => {
      const r = await window.e2e.record.start({ baseUrl: project.base_url });
      if (r.steps.length === 0) throw new Error('Nothing was recorded.');
      const title = `Recorded ${new Date().toLocaleString()}`;
      await saveTest(db, { projectId: project.id, title, steps: r.steps, status: 'draft', source: 'recorded' });
      setText('recording', r.steps.map(describeStep).join('\n'));
      setResult({ saved: 1, rejected: [], warnings: r.warnings });
      props.onSaved();
    });

  const generate = () =>
    act('Generating…', async () => {
      const r = await generateTests(db, project.team_id, { kind, text, baseUrl: project.base_url });
      setUnavailable(null);
      const rejected = [...r.rejected];
      let saved = 0;
      // A paid result must not vanish on one failed insert: save each, report the rest.
      for (const t of r.tests) {
        try {
          await saveTest(db, { projectId: project.id, title: t.title, steps: t.steps, status: 'draft', source: 'ai' });
          saved++;
        } catch (e) {
          rejected.push({ title: t.title, error: `Not saved: ${messageOf(e)}` });
        }
      }
      setResult({ saved, rejected, warnings: [] });
      props.onSaved();
      void loadBudget();
    });

  return (
    <section aria-label="Generate tests">
      <div className="row">
        <h2>Generate tests</h2>
        <span className="spacer" />
        {budget && !aiOff && <UsageLine budget={budget} />}
        <button onClick={props.onClose}>Close</button>
      </div>
      {reason && (
        <div role="alert" className="banner">
          <span>AI unavailable: {reason} Continue in manual mode.</span>
          <button onClick={() => props.onManual({ text, elements })}>Continue manually</button>
        </div>
      )}
      <div role="tablist" className="row">
        {KINDS.map((k) => (
          <button key={k.kind} role="tab" aria-selected={kind === k.kind} className={kind === k.kind ? 'active' : ''} onClick={() => setKind(k.kind)}>
            {k.label}
          </button>
        ))}
      </div>
      {kind === 'description' && (
        <label>
          What should be tested?
          <textarea rows={6} value={text} onChange={(e) => setText('description', e.target.value)} />
        </label>
      )}
      {kind === 'doc' && (
        <>
          <label>
            Requirements
            <textarea rows={10} value={text} onChange={(e) => setText('doc', e.target.value)} />
          </label>
          <label>
            Load a .txt or .md file
            <input
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void f.text().then((t) => setText('doc', t), (err) => setError(messageOf(err)));
              }}
            />
          </label>
        </>
      )}
      {kind === 'crawl' && (
        <>
          <div className="row">
            <label>
              Page path or URL
              <input value={path} placeholder="login" onChange={(e) => setPath(e.target.value)} />
            </label>
            <button disabled={!!busy} onClick={() => void crawl()}>Crawl</button>
          </div>
          {text && <p className="muted">Found {elements.length} elements.</p>}
        </>
      )}
      {kind === 'recording' && (
        <div className="row">
          <button disabled={!!busy} onClick={() => void record()}>Record</button>
          <span className="muted">Recording works without AI.</span>
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={!!busy || aiOff || !text.trim()} onClick={() => void generate()}>
          {kind === 'recording' ? 'Add assertions with AI' : 'Generate'}
        </button>
        {busy && <span className="muted">{busy}</span>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {result && (
        <div role="status">
          <p>Saved {result.saved} draft test(s). Open each one to review it, then press Save.</p>
          {result.warnings.length > 0 && (
            <ul aria-label="Warnings">
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          {result.rejected.length > 0 && (
            <ul aria-label="Not generated" className="error">
              {result.rejected.map((r, i) => (
                <li key={i}>{r.title ?? '(untitled)'}: {r.error}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function UsageLine({ budget }: { budget: AiBudget }) {
  const high = budget.used >= budget.limit * 0.8;
  return (
    <span className={high ? 'error' : 'muted'}>
      AI usage this month: {budget.used.toLocaleString('en-US')} / {budget.limit.toLocaleString('en-US')} tokens{high ? ' (over 80%)' : ''}
    </span>
  );
}
```

In `apps/desktop/src/renderer/TestsPane.tsx`:
- Add `import { GeneratePanel, type Assist } from './GeneratePanel.tsx';`.
- In `TestsPane`, add state:

```tsx
  const [generating, setGenerating] = useState(false);
  const [assist, setAssist] = useState<Assist | null>(null);
```

- Replace the `if (editing) { return (<TestEditor ... />); }` block with:

```tsx
  if (editing) {
    return (
      <TestEditor
        projectId={project.id}
        testId={editing === 'new' ? null : editing}
        assist={editing === 'new' ? assist : null}
        onDone={() => {
          setEditing(null);
          setAssist(null);
          void reload();
        }}
      />
    );
  }
```

- In the header row, before the "New test" button, add:

```tsx
          <button onClick={() => setGenerating((g) => !g)}>Generate with AI</button>
```

- Just before `<section>` (the tests list), add a `{generating && …}` block. The returned fragment then starts with this panel:

```tsx
      {generating && (
        <GeneratePanel
          project={project}
          onSaved={() => void reload()}
          onManual={(a) => {
            setAssist(a);
            setGenerating(false);
            setEditing('new');
          }}
          onClose={() => setGenerating(false)}
        />
      )}
```

- Change the `TestEditor` signature to:

```tsx
function TestEditor({ projectId, testId, assist, onDone }: { projectId: string; testId: string | null; assist: Assist | null; onDone: () => void }) {
```

- Rename the final `return (<section>…</section>);` of `TestEditor` to `const editor = (<section>…</section>);`, leaving the content unchanged, and follow it with:

```tsx
  if (!assist) return editor;
  return (
    <div className="with-aside">
      {editor}
      <aside aria-label="Manual mode help">
        <h3>Your input</h3>
        <pre className="input">{assist.text || '(none)'}</pre>
        {assist.elements.length > 0 && (
          <>
            <h3>Elements</h3>
            <p className="muted">Click one to add a click step; change the action if needed.</p>
            <div className="palette">
              {assist.elements.map((el) => (
                <button key={el} onClick={() => setSteps((s) => [...s, { action: 'click', target: el }])}>{el}</button>
              ))}
            </div>
          </>
        )}
      </aside>
    </div>
  );
```

Append to `apps/desktop/src/renderer/styles.css`, and add `textarea` to the selector lists of the existing `button, input, select { font… }` and `input, select { padding… }` rules:

```css
textarea { width: 100%; resize: vertical; }
.banner { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border: 1px solid var(--danger); border-radius: 6px; }
.with-aside { display: grid; grid-template-columns: 1fr 280px; gap: 16px; align-items: start; }
aside pre.input { white-space: pre-wrap; max-height: 300px; overflow: auto; margin: 0; }
.palette { display: flex; flex-wrap: wrap; gap: 6px; }
```

- [ ] **Step 4: Run all suites to verify they pass**

Run: `npm test && npm run typecheck && npm run test:app`
Expected: PASS. That is all earlier app tests plus the four new e2e tests.
- If `app.context().route` does not intercept the renderer's request, the fallback is `page.route(...)` (same handler, `page.unroute`). Use it and note the change in the report.
- If Chromium does not send a preflight, the `OPTIONS` branch is simply unused.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer scripts/with-supabase-env.mjs apps/desktop/test/app.e2e.test.ts
git commit -m "feat(desktop): AI generate panel, crawl, record and manual fallback

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Spec and follow-ups

**Files:**
- Modify: `docs/superpowers/specs/2026-11-27-e2e-studio-design.md`
- Create: `docs/superpowers/plans/2026-11-28-plan-4-followups.md`

- [ ] **Step 1: Update the spec**
  - **§6.1:** after "Results are saved as `status = draft`." add:

    > The desktop app saves every valid generated test as a draft as soon as the function answers, so a paid result is never lost. The user reviews a draft in the step editor and presses Save to mark it `saved`. Crawl runs in the runner `utilityProcess` on a fresh browser (no login), on one page, and the snapshot is capped at 100,000 characters.
  - **§6.2:** replace "Settings shows month-to-date usage vs. limit; warning at 80%." with:

    > The Generate panel shows month-to-date usage vs. limit from `ai_budget`, and warns at 80%. A limit of 0 shows "AI is not enabled for this team" with the manual-mode banner, without calling the function.
  - **§6.4:** after "Unrecognised lines are listed as warnings for manual handling." add:

    > Main runs Playwright's own `cli.js codegen` as a `utilityProcess`, and falls back to installed Chrome like the runner does. URLs under `base_url` become relative. A fill into a password-like target (password, passcode, passphrase, secret, token, pin, otp) is saved as a `{{name}}` placeholder with a warning, never as the typed text. The codegen output file is deleted after parsing.

- [ ] **Step 2: Write** `docs/superpowers/plans/2026-11-28-plan-4-followups.md`:

```markdown
# Plan 4 follow-ups

## Deferred from the spec
- "Run till here" / try-run of unsaved editor steps (§6.3), and running a selection (§6.5).
- Crawl behind a login (reuse a recorded session's storage state), and multi-page crawl.
- A Settings screen; usage lives in the Generate panel today.
- PDF requirement docs (spec out of scope).

## Before a hosted launch
- One approved live `generate-tests` call, to confirm the real SDK accepts `zodOutputFormat(...)` in `beta.messages.create` (Plan 2 follow-up). No test calls Claude.
- The packaged build must ship Playwright's `cli.js` and a browser for record mode (same packaging item as the runner).

## Minors
- Password masking is a name heuristic. A secret typed into a field without a password-like name is saved as typed; the user sees every recorded value in the editor before pressing Save.
- `locator.press('Enter')` still becomes a page-level press (Plan 1 m5, a spec limitation).
- `check` still maps to click, `exact` is dropped, and `toHaveText` / `toContainText` both map to `expectText` (Plan 1 T3).
- A crawl snapshot over 100,000 characters is cut off, not summarised.
- The element palette always inserts a click step.
- Usage refreshes after each generate call, not live for teammates.
```

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-11-27-e2e-studio-design.md docs/superpowers/plans/2026-11-28-plan-4-followups.md
git commit -m "docs: Plan 4 behaviour in spec; follow-ups

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
