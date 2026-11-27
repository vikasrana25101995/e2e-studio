# Plan 1: Core Engine (steps + runner) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working test engine: a shared Zod step schema, variable substitution, a Playwright codegen parser, and a runner that executes a JSON test case in Chromium, from code or a CLI.

**Architecture:** npm-workspaces monorepo. `packages/steps` is pure TypeScript (no browser), the single source of truth for the step format. `packages/runner` depends on it and drives Playwright: target resolution (role → label → text → CSS), per-step execution, and a sequential `runTest` that stops at the first failure with a screenshot. No build step: TS runs through `tsx` and Vitest.

**Tech Stack:** Node ≥ 20, TypeScript (strict, ESM), Zod, Playwright (Chromium), Vitest, tsx.

**Spec:** `docs/superpowers/specs/2026-11-27-e2e-studio-design.md` (§5 Step format, §6.4 Record mode parser, §6.5 Running tests, §7 Run errors, §8.1–8.2 Testing)

## Global Constraints

- Node ≥ 20; `"type": "module"` everywhere; TypeScript `strict: true`.
- One Step schema only, in `packages/steps/src/schema.ts`. Nothing else may redefine step shapes.
- Supported actions are exactly: `goto, click, hover, fill, select, press, expectVisible, expectHidden, expectText, expectUrl, wait, screenshot`.
- Target resolution order: role + name → `getByLabel` → `getByText` → CSS; first match wins; the failure message lists every locator tried.
- Default step timeout: 10 000 ms.
- First failing step: take a screenshot, mark the remaining steps `skipped`, and mark the run `failed`.
- Missing `{{vars}}` fail the run before the browser launches.
- Tests run sequentially; Chromium only.
- Deviation from spec, deliberate: in this plan the CLI takes a **JSON file path**. The `--test <id>` form needs Supabase and arrives in Plan 3.

## Roadmap (later plans, written after this one ships)

| Plan | Delivers | Depends on |
|---|---|---|
| **1. Core engine** (this) | `packages/steps`, `packages/runner`, CLI | — |
| 2. Supabase backend | migrations + RLS, `generate-tests` Edge Function (budget, Claude tool call, retry, `ai_usage`), `supabase test db` + function tests | Plan 1 (`StepSchema`) |
| 3. Electron shell + manual mode | app shell, auth, projects, step editor, variables + `safeStorage`, run via `utilityProcess`, Realtime run view, heartbeat/interrupted runs, offline queue | Plans 1–2 |
| 4. AI + crawl + record | AI generator UI (4 inputs), `ariaSnapshot` crawl, `playwright codegen` record → `parseCodegen`, draft review, budget banner + manual fallback, usage meter | Plans 1–3 |

## File Structure

```
package.json                       workspaces, scripts (test, typecheck)
tsconfig.json                      strict, Bundler resolution, noEmit
vitest.config.ts                   include packages/**/*.test.ts
.gitignore
packages/steps/
  package.json                     @e2e-studio/steps, exports ./src/index.ts
  src/index.ts                     re-exports
  src/schema.ts                    StepSchema, TestCaseSchema, Step, TestCase, describeStep
  src/vars.ts                      substitute, findMissingVars, substituteStep
  src/roles.ts                     ROLE_WORDS, ROLE_TO_WORD
  src/codegen.ts                   parseCodegen
  src/*.test.ts
packages/runner/
  package.json                     @e2e-studio/runner
  src/target.ts                    candidates, describeCandidate, findLocator, resolveTarget
  src/execute.ts                   executeStep
  src/run.ts                       runTest + result types
  src/cli.ts                       CLI entry
  src/*.test.ts
  test/fixtures/login.html         fixture page
  test/fixtures/login.test.json    example test for the CLI
```

---

### Task 1: Workspace scaffold + step schema

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Create: `packages/steps/package.json`, `packages/steps/src/index.ts`, `packages/steps/src/schema.ts`
- Test: `packages/steps/src/schema.test.ts`

**Interfaces:**
- Produces: `StepSchema` (Zod), `TestCaseSchema` (Zod), `type Step`, `type TestCase = { title: string; steps: Step[] }`, `describeStep(step: Step): string`, all exported from `@e2e-studio/steps`.

- [ ] **Step 1: Create root config files**

`package.json`:
```json
{
  "name": "e2e-studio",
  "private": true,
  "type": "module",
  "workspaces": ["packages/*"],
  "engines": { "node": ">=20" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc -p tsconfig.json"
  }
}
```

`tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM"],
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["packages", "vitest.config.ts"]
}
```

`vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['packages/**/*.test.ts'], testTimeout: 30_000 },
});
```

`.gitignore`:
```
node_modules/
runs/
```

`packages/steps/package.json`:
```json
{
  "name": "@e2e-studio/steps",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" }
}
```

Run:
```bash
cd /Users/poplify/Documents/GitHub/e2e-studio
npm install -D typescript vitest tsx @types/node
npm install zod -w @e2e-studio/steps
```

- [ ] **Step 2: Write the failing test** — `packages/steps/src/schema.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { StepSchema, TestCaseSchema, describeStep } from './schema';

describe('StepSchema', () => {
  it('accepts every action', () => {
    const steps = [
      { action: 'goto', url: '/' },
      { action: 'click', target: 'Login button' },
      { action: 'hover', target: 'Menu' },
      { action: 'fill', target: 'Email', value: 'a@b.com' },
      { action: 'select', target: 'Country', value: 'IN' },
      { action: 'press', key: 'Enter' },
      { action: 'expectVisible', target: 'Welcome heading' },
      { action: 'expectHidden', target: 'Spinner' },
      { action: 'expectText', target: 'h1', value: 'Hi' },
      { action: 'expectUrl', value: '/dashboard' },
      { action: 'wait', ms: 500 },
      { action: 'screenshot' },
      { action: 'screenshot', name: 'home' },
    ];
    for (const s of steps) expect(StepSchema.safeParse(s).success, JSON.stringify(s)).toBe(true);
  });

  it('rejects bad steps', () => {
    const bad = [
      { action: 'click' },
      { action: 'click', target: '' },
      { action: 'teleport', target: 'x' },
      { action: 'wait', ms: -1 },
      { action: 'wait', ms: 1.5 },
      { action: 'expectText', target: 'h1' },
    ];
    for (const s of bad) expect(StepSchema.safeParse(s).success, JSON.stringify(s)).toBe(false);
  });
});

describe('TestCaseSchema', () => {
  it('requires a title and at least one step', () => {
    expect(TestCaseSchema.safeParse({ title: 't', steps: [] }).success).toBe(false);
    expect(TestCaseSchema.safeParse({ title: '', steps: [{ action: 'press', key: 'Enter' }] }).success).toBe(false);
    expect(TestCaseSchema.safeParse({ title: 't', steps: [{ action: 'press', key: 'Enter' }] }).success).toBe(true);
  });
});

describe('describeStep', () => {
  it('formats action and fields', () => {
    expect(describeStep({ action: 'fill', target: 'Email', value: 'x' })).toBe('fill "Email" "x"');
    expect(describeStep({ action: 'wait', ms: 500 })).toBe('wait 500');
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run packages/steps/src/schema.test.ts`
Expected: FAIL — cannot resolve `./schema`.

- [ ] **Step 4: Implement** — `packages/steps/src/schema.ts`

```ts
import { z } from 'zod';

const target = z.string().min(1);

export const StepSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('goto'), url: z.string().min(1) }),
  z.object({ action: z.literal('click'), target }),
  z.object({ action: z.literal('hover'), target }),
  z.object({ action: z.literal('fill'), target, value: z.string() }),
  z.object({ action: z.literal('select'), target, value: z.string() }),
  z.object({ action: z.literal('press'), key: z.string().min(1) }),
  z.object({ action: z.literal('expectVisible'), target }),
  z.object({ action: z.literal('expectHidden'), target }),
  z.object({ action: z.literal('expectText'), target, value: z.string().min(1) }),
  z.object({ action: z.literal('expectUrl'), value: z.string().min(1) }),
  z.object({ action: z.literal('wait'), ms: z.number().int().min(0).max(60_000) }),
  z.object({ action: z.literal('screenshot'), name: z.string().optional() }),
]);

export const TestCaseSchema = z.object({
  title: z.string().min(1),
  steps: z.array(StepSchema).min(1),
});

export type Step = z.infer<typeof StepSchema>;
export type TestCase = z.infer<typeof TestCaseSchema>;

export function describeStep(step: Step): string {
  const fields = Object.entries(step)
    .filter(([k]) => k !== 'action')
    .map(([, v]) => JSON.stringify(v));
  return [step.action, ...fields].join(' ');
}
```

`packages/steps/src/index.ts`:
```ts
export * from './schema';
```

- [ ] **Step 5: Run tests + typecheck**

Run: `npx vitest run packages/steps && npm run typecheck`
Expected: all PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore packages/steps
git commit -m "feat(steps): workspace scaffold and Zod step schema"
```

---

### Task 2: Variable substitution

**Files:**
- Create: `packages/steps/src/vars.ts`
- Modify: `packages/steps/src/index.ts`
- Test: `packages/steps/src/vars.test.ts`

**Interfaces:**
- Consumes: `Step` from Task 1.
- Produces: `type Vars = Record<string, string>`, `substitute(s: string, vars: Vars): string`, `findMissingVars(steps: Step[], vars: Vars): string[]` (unique, first-seen order), `substituteStep(step: Step, vars: Vars): Step`.

- [ ] **Step 1: Write the failing test** — `packages/steps/src/vars.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { substitute, findMissingVars, substituteStep } from './vars';

describe('vars', () => {
  it('substitute replaces known vars, keeps unknown ones', () => {
    expect(substitute('{{a}}-{{ b }}-{{c}}', { a: '1', b: '2' })).toBe('1-2-{{c}}');
  });

  it('findMissingVars returns unique missing names in order', () => {
    expect(
      findMissingVars(
        [
          { action: 'fill', target: '{{f}}', value: '{{x}}' },
          { action: 'goto', url: '{{x}}/{{baseUrl}}' },
        ],
        { baseUrl: 'u' },
      ),
    ).toEqual(['f', 'x']);
  });

  it('does not treat prototype keys as defined', () => {
    expect(findMissingVars([{ action: 'press', key: '{{toString}}' }], {})).toEqual(['toString']);
    expect(substitute('{{toString}}', {})).toBe('{{toString}}');
  });

  it('substituteStep replaces strings only, never the action', () => {
    expect(substituteStep({ action: 'wait', ms: 5 }, {})).toEqual({ action: 'wait', ms: 5 });
    expect(substituteStep({ action: 'fill', target: 'Email', value: '{{e}}' }, { e: 'a@b.com' })).toEqual({
      action: 'fill',
      target: 'Email',
      value: 'a@b.com',
    });
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/steps/src/vars.test.ts`
Expected: FAIL — cannot resolve `./vars`.

- [ ] **Step 3: Implement** — `packages/steps/src/vars.ts`

```ts
import type { Step } from './schema';

export type Vars = Record<string, string>;

const VAR = /\{\{\s*([\w.-]+)\s*\}\}/g;

export function substitute(s: string, vars: Vars): string {
  return s.replace(VAR, (match, name: string) => (Object.hasOwn(vars, name) ? vars[name] : match));
}

export function findMissingVars(steps: Step[], vars: Vars): string[] {
  const missing = new Set<string>();
  for (const step of steps) {
    for (const value of Object.values(step)) {
      if (typeof value !== 'string') continue;
      for (const m of value.matchAll(VAR)) if (!Object.hasOwn(vars, m[1])) missing.add(m[1]);
    }
  }
  return [...missing];
}

export function substituteStep(step: Step, vars: Vars): Step {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(step)) {
    out[k] = k !== 'action' && typeof v === 'string' ? substitute(v, vars) : v;
  }
  return out as Step;
}
```

Append to `packages/steps/src/index.ts`:
```ts
export * from './vars';
```

- [ ] **Step 4: Run tests + typecheck**

Run: `npx vitest run packages/steps && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/steps
git commit -m "feat(steps): {{var}} substitution and missing-var detection"
```

---

### Task 3: Role words + Playwright codegen parser

**Files:**
- Create: `packages/steps/src/roles.ts`, `packages/steps/src/codegen.ts`
- Modify: `packages/steps/src/index.ts`
- Test: `packages/steps/src/codegen.test.ts`

**Interfaces:**
- Consumes: `Step` from Task 1.
- Produces:
  - `ROLE_WORDS: Map<string, string>` — trailing target word → ARIA role (used by the runner in Task 4).
  - `ROLE_TO_WORD: Map<string, string>` — ARIA role → canonical word.
  - `parseCodegen(source: string): { steps: Step[]; warnings: string[] }` — warnings look like `Line <n>: <trimmed line>`.

Parser rules:
- Only lines starting with `await page` or `await expect` are considered; everything else is ignored silently (boilerplate).
- Locators: `getByRole('<role>'[, { name: '<n>'[, exact: true] }])` becomes `"<n> <word>"` (or just `"<word>"` without a name); `getByLabel/getByText/locator('<s>'[, { exact: true }])` becomes `"<s>"`.
- Anything else (chained `.first()`, `getByPlaceholder`, `page1`, regex URLs, `dblclick`) becomes a warning.

- [ ] **Step 1: Write the failing test** — `packages/steps/src/codegen.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { parseCodegen } from './codegen';

const SAMPLE = `const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({
    headless: false
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('http://localhost:3000/login');
  await page.getByRole('textbox', { name: 'Email' }).fill('a@b.com');
  await page.getByLabel('Password').fill('it\\'s secret');
  await page.getByLabel('Password').press('Enter');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.getByText('Remember me').first().click();
  await page.getByPlaceholder('Search').fill('abc');
  await expect(page.getByRole('heading')).toContainText('Welcome');
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page).toHaveURL('http://localhost:3000/dashboard');

  // ---------------------
  await context.close();
  await browser.close();
})();`;

describe('parseCodegen', () => {
  it('maps known codegen lines to steps', () => {
    const { steps } = parseCodegen(SAMPLE);
    expect(steps).toEqual([
      { action: 'goto', url: 'http://localhost:3000/login' },
      { action: 'fill', target: 'Email textbox', value: 'a@b.com' },
      { action: 'fill', target: 'Password', value: "it's secret" },
      { action: 'press', key: 'Enter' },
      { action: 'click', target: 'Log in button' },
      { action: 'expectText', target: 'heading', value: 'Welcome' },
      { action: 'expectVisible', target: '#toast' },
      { action: 'expectUrl', value: 'http://localhost:3000/dashboard' },
    ]);
  });

  it('warns on unsupported lines with line numbers', () => {
    const { warnings } = parseCodegen(SAMPLE);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^Line 14: .*first\(\)/);
    expect(warnings[1]).toMatch(/^Line 15: .*getByPlaceholder/);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/steps/src/codegen.test.ts`
Expected: FAIL — cannot resolve `./codegen`.

- [ ] **Step 3: Implement roles** — `packages/steps/src/roles.ts`

```ts
// Trailing word in a target → ARIA role. Canonical words first, aliases after.
export const ROLE_WORDS = new Map<string, string>([
  ['button', 'button'],
  ['link', 'link'],
  ['textbox', 'textbox'],
  ['checkbox', 'checkbox'],
  ['radio', 'radio'],
  ['heading', 'heading'],
  ['tab', 'tab'],
  ['option', 'option'],
  ['combobox', 'combobox'],
  ['menuitem', 'menuitem'],
  ['img', 'img'],
  ['field', 'textbox'],
  ['input', 'textbox'],
  ['dropdown', 'combobox'],
  ['image', 'img'],
]);

export const ROLE_TO_WORD = new Map<string, string>();
for (const [word, role] of ROLE_WORDS) if (!ROLE_TO_WORD.has(role)) ROLE_TO_WORD.set(role, word);
```

- [ ] **Step 4: Implement parser** — `packages/steps/src/codegen.ts`

```ts
import type { Step } from './schema';
import { ROLE_TO_WORD } from './roles';

// ponytail: regex line parser for codegen's JavaScript target; swap for a TS AST parse if warnings get common.
const Q = String.raw`'((?:[^'\\]|\\.)*)'`;
const LOCATOR = String.raw`page\.(getByRole|getByLabel|getByText|locator)\((.*?)\)`;
const ACTION_RE = new RegExp(String.raw`^await ${LOCATOR}\.(click|check|hover|fill|press|selectOption)\((.*)\);$`);
const EXPECT_RE = new RegExp(String.raw`^await expect\(${LOCATOR}\)\.(toBeVisible|toBeHidden|toContainText|toHaveText)\((.*)\);$`);
const GOTO_RE = new RegExp(String.raw`^await page\.goto\(${Q}\);$`);
const URL_RE = new RegExp(String.raw`^await expect\(page\)\.toHaveURL\(${Q}\);$`);
const ROLE_ARGS = new RegExp(String.raw`^${Q}(?:,\s*\{\s*name:\s*${Q}(?:,\s*exact:\s*true)?\s*\})?$`);
const ONE_ARG = new RegExp(String.raw`^${Q}(?:,\s*\{\s*exact:\s*true\s*\})?$`);

const unquote = (s: string) => s.replace(/\\(.)/g, '$1');

function arg(args: string): string | null {
  const m = ONE_ARG.exec(args);
  return m ? unquote(m[1]) : null;
}

function toTarget(method: string, args: string): string | null {
  if (method === 'getByRole') {
    const m = ROLE_ARGS.exec(args);
    const word = m ? ROLE_TO_WORD.get(unquote(m[1])) : undefined;
    if (!m || !word) return null;
    return m[2] === undefined ? word : `${unquote(m[2])} ${word}`;
  }
  return arg(args);
}

function parseLine(line: string): Step | null {
  let m = GOTO_RE.exec(line);
  if (m) return { action: 'goto', url: unquote(m[1]) };

  m = URL_RE.exec(line);
  if (m) return { action: 'expectUrl', value: unquote(m[1]) };

  m = ACTION_RE.exec(line);
  if (m) {
    const target = toTarget(m[1], m[2]);
    if (!target) return null;
    const action = m[3];
    const rest = m[4];
    if (action === 'click' || action === 'check') return rest === '' ? { action: 'click', target } : null;
    if (action === 'hover') return rest === '' ? { action: 'hover', target } : null;
    const value = arg(rest);
    if (value === null) return null;
    if (action === 'fill') return { action: 'fill', target, value };
    if (action === 'selectOption') return { action: 'select', target, value };
    return { action: 'press', key: value };
  }

  m = EXPECT_RE.exec(line);
  if (m) {
    const target = toTarget(m[1], m[2]);
    if (!target) return null;
    if (m[3] === 'toBeVisible') return m[4] === '' ? { action: 'expectVisible', target } : null;
    if (m[3] === 'toBeHidden') return m[4] === '' ? { action: 'expectHidden', target } : null;
    const value = arg(m[4]);
    return value === null ? null : { action: 'expectText', target, value };
  }

  return null;
}

export function parseCodegen(source: string): { steps: Step[]; warnings: string[] } {
  const steps: Step[] = [];
  const warnings: string[] = [];
  source.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!/^await (page|expect)/.test(line)) return;
    const step = parseLine(line);
    if (step) steps.push(step);
    else warnings.push(`Line ${i + 1}: ${line}`);
  });
  return { steps, warnings };
}
```

Append to `packages/steps/src/index.ts`:
```ts
export * from './roles';
export * from './codegen';
```

- [ ] **Step 5: Run tests + typecheck**

Run: `npx vitest run packages/steps && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/steps
git commit -m "feat(steps): playwright codegen parser with role-word mapping"
```

---

### Task 4: Runner package + target resolver

**Files:**
- Create: `packages/runner/package.json`, `packages/runner/src/target.ts`
- Test: `packages/runner/src/target.test.ts`

**Interfaces:**
- Consumes: `ROLE_WORDS` from `@e2e-studio/steps`.
- Produces:
  - `type Candidate = { kind: 'role'; role: Role; name: string } | { kind: 'label'; text: string } | { kind: 'text'; text: string } | { kind: 'css'; selector: string }`
  - `candidates(target: string): Candidate[]`
  - `describeCandidate(c: Candidate): string`
  - `findLocator(page: Page, target: string, timeoutMs: number): Promise<Locator | null>` — polls every 100 ms; with `timeoutMs = 0` it checks once.
  - `resolveTarget(page: Page, target: string, timeoutMs: number): Promise<Locator>` — throws `Target "<t>" not found after <n>ms. Tried: <list>`.

- [ ] **Step 1: Create package and install Playwright**

`packages/runner/package.json`:
```json
{
  "name": "@e2e-studio/runner",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "dependencies": { "@e2e-studio/steps": "*" }
}
```

Run:
```bash
npm install playwright -w @e2e-studio/runner
npx playwright install chromium
```

- [ ] **Step 2: Write the failing test** — `packages/runner/src/target.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { candidates, describeCandidate } from './target';

describe('candidates', () => {
  it('tries role first when the last word is a role word', () => {
    expect(candidates('Login button')).toEqual([
      { kind: 'role', role: 'button', name: 'Login' },
      { kind: 'label', text: 'Login button' },
      { kind: 'text', text: 'Login button' },
      { kind: 'css', selector: 'Login button' },
    ]);
  });

  it('maps aliases and allows a bare role', () => {
    expect(candidates('Country dropdown')[0]).toEqual({ kind: 'role', role: 'combobox', name: 'Country' });
    expect(candidates('button')[0]).toEqual({ kind: 'role', role: 'button', name: '' });
  });

  it('skips role when the last word is not a role word', () => {
    expect(candidates('Email').map((c) => c.kind)).toEqual(['label', 'text', 'css']);
    expect(candidates('Foo constructor').map((c) => c.kind)).toEqual(['label', 'text', 'css']);
  });

  it('describes candidates as Playwright calls', () => {
    expect(describeCandidate({ kind: 'role', role: 'button', name: 'Login' })).toBe(
      "getByRole('button', { name: 'Login' })",
    );
    expect(describeCandidate({ kind: 'css', selector: '#id' })).toBe("locator('#id')");
  });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `npx vitest run packages/runner/src/target.test.ts`
Expected: FAIL — cannot resolve `./target`.

- [ ] **Step 4: Implement** — `packages/runner/src/target.ts`

```ts
import type { Locator, Page } from 'playwright';
import { ROLE_WORDS } from '@e2e-studio/steps';

type Role = Parameters<Page['getByRole']>[0];

export type Candidate =
  | { kind: 'role'; role: Role; name: string }
  | { kind: 'label'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'css'; selector: string };

export function candidates(target: string): Candidate[] {
  const t = target.trim();
  const words = t.split(/\s+/);
  const role = ROLE_WORDS.get(words[words.length - 1].toLowerCase());
  const out: Candidate[] = [];
  if (role) out.push({ kind: 'role', role: role as Role, name: words.slice(0, -1).join(' ') });
  out.push({ kind: 'label', text: t }, { kind: 'text', text: t }, { kind: 'css', selector: t });
  return out;
}

export function describeCandidate(c: Candidate): string {
  switch (c.kind) {
    case 'role':
      return c.name ? `getByRole('${c.role}', { name: '${c.name}' })` : `getByRole('${c.role}')`;
    case 'label':
      return `getByLabel('${c.text}')`;
    case 'text':
      return `getByText('${c.text}')`;
    case 'css':
      return `locator('${c.selector}')`;
  }
}

function toLocator(page: Page, c: Candidate): Locator {
  switch (c.kind) {
    case 'role':
      return page.getByRole(c.role, c.name ? { name: c.name } : {});
    case 'label':
      return page.getByLabel(c.text);
    case 'text':
      return page.getByText(c.text);
    case 'css':
      return page.locator(c.selector);
  }
}

export async function findLocator(page: Page, target: string, timeoutMs: number): Promise<Locator | null> {
  const cands = candidates(target);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const c of cands) {
      const loc = toLocator(page, c).first();
      // Invalid CSS throws on count(); treat as "no match".
      if ((await loc.count().catch(() => 0)) > 0) return loc;
    }
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(100);
  }
}

export async function resolveTarget(page: Page, target: string, timeoutMs: number): Promise<Locator> {
  const loc = await findLocator(page, target, timeoutMs);
  if (!loc) {
    const tried = candidates(target).map(describeCandidate).join(', ');
    throw new Error(`Target "${target}" not found after ${timeoutMs}ms. Tried: ${tried}`);
  }
  return loc;
}
```

- [ ] **Step 5: Run tests + typecheck**

Run: `npx vitest run packages/runner && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add package-lock.json packages/runner
git commit -m "feat(runner): target resolver (role, label, text, css)"
```

---

### Task 5: Step execution + runTest (browser integration)

**Files:**
- Create: `packages/runner/src/execute.ts`, `packages/runner/src/run.ts`, `packages/runner/test/fixtures/login.html`
- Test: `packages/runner/src/run.test.ts`

**Interfaces:**
- Consumes: `Step`, `TestCase`, `Vars`, `findMissingVars`, `substituteStep` from `@e2e-studio/steps`; `findLocator`, `resolveTarget` from Task 4.
- Produces:
  - `executeStep(page: Page, step: Step, ctx: StepContext): Promise<void>` with `StepContext = { baseUrl: string; timeoutMs: number; outDir: string; index: number }`
  - `type StepStatus = 'passed' | 'failed' | 'skipped'`
  - `interface StepResult { index: number; status: StepStatus; error?: string; screenshotPath?: string }`
  - `interface RunResult { status: 'passed' | 'failed'; error?: string; steps: StepResult[]; durationMs: number }`
  - `interface RunOptions { baseUrl: string; vars?: Vars; headless?: boolean; timeoutMs?: number; outDir: string; onStep?: (r: StepResult) => void }`
  - `runTest(test: TestCase, opts: RunOptions): Promise<RunResult>`. `baseUrl` is also exposed as `{{baseUrl}}`. Relative `goto` URLs resolve against `baseUrl`, which must end with `/`.

- [ ] **Step 1: Create the fixture** — `packages/runner/test/fixtures/login.html`

```html
<!doctype html>
<html>
  <body>
    <form onsubmit="return false">
      <label for="email">Email</label>
      <input id="email" />
      <label for="pw">Password</label>
      <input id="pw" type="password" />
      <button type="button" id="login">Login</button>
    </form>
    <script>
      document.getElementById('login').onclick = () => {
        const email = document.getElementById('email').value;
        if (!email) return;
        const h = document.createElement('h1');
        h.textContent = 'Welcome ' + email;
        document.body.append(h);
        location.hash = 'dashboard';
      };
    </script>
  </body>
</html>
```

- [ ] **Step 2: Write the failing test** — `packages/runner/src/run.test.ts`

```ts
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestCase } from '@e2e-studio/steps';
import { runTest, type StepResult } from './run';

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
```

- [ ] **Step 3: Run to verify it fails**

Run: `npx vitest run packages/runner/src/run.test.ts`
Expected: FAIL — cannot resolve `./run`.

- [ ] **Step 4: Implement step execution** — `packages/runner/src/execute.ts`

```ts
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Step } from '@e2e-studio/steps';
import { findLocator, resolveTarget } from './target';

export interface StepContext {
  baseUrl: string;
  timeoutMs: number;
  outDir: string;
  index: number;
}

export async function executeStep(page: Page, step: Step, ctx: StepContext): Promise<void> {
  const t = ctx.timeoutMs;
  switch (step.action) {
    case 'goto':
      await page.goto(new URL(step.url, ctx.baseUrl).href, { timeout: t });
      return;
    case 'click':
      await (await resolveTarget(page, step.target, t)).click({ timeout: t });
      return;
    case 'hover':
      await (await resolveTarget(page, step.target, t)).hover({ timeout: t });
      return;
    case 'fill':
      await (await resolveTarget(page, step.target, t)).fill(step.value, { timeout: t });
      return;
    case 'select':
      await (await resolveTarget(page, step.target, t)).selectOption(step.value, { timeout: t });
      return;
    case 'press':
      await page.keyboard.press(step.key);
      return;
    case 'expectVisible':
      await (await resolveTarget(page, step.target, t)).waitFor({ state: 'visible', timeout: t });
      return;
    case 'expectHidden': {
      const loc = await findLocator(page, step.target, 0);
      if (loc) await loc.waitFor({ state: 'hidden', timeout: t });
      return;
    }
    case 'expectText': {
      const loc = await resolveTarget(page, step.target, t);
      try {
        await loc.filter({ hasText: step.value }).waitFor({ timeout: t });
      } catch {
        const actual = ((await loc.textContent().catch(() => null)) ?? '').trim().slice(0, 200);
        throw new Error(`Expected "${step.target}" to contain "${step.value}", got "${actual}"`);
      }
      return;
    }
    case 'expectUrl': {
      const deadline = Date.now() + t;
      while (!page.url().includes(step.value)) {
        if (Date.now() >= deadline) throw new Error(`Expected URL to contain "${step.value}", got "${page.url()}"`);
        await page.waitForTimeout(100);
      }
      return;
    }
    case 'wait':
      await page.waitForTimeout(step.ms);
      return;
    case 'screenshot': {
      const name = (step.name ?? 'screenshot').replace(/[^\w-]+/g, '_');
      await page.screenshot({ path: join(ctx.outDir, `${ctx.index}-${name}.png`) });
      return;
    }
  }
}
```

- [ ] **Step 5: Implement runTest** — `packages/runner/src/run.ts`

```ts
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { findMissingVars, substituteStep, type TestCase, type Vars } from '@e2e-studio/steps';
import { executeStep } from './execute';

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
  onStep?: (r: StepResult) => void;
}

const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0];

export async function runTest(test: TestCase, opts: RunOptions): Promise<RunResult> {
  const start = Date.now();
  const vars: Vars = { ...opts.vars, baseUrl: opts.baseUrl };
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

  await mkdir(opts.outDir, { recursive: true });
  const browser = await chromium.launch({ headless: opts.headless ?? true });
  try {
    const page = await browser.newPage();
    for (let i = 0; i < test.steps.length; i++) {
      const step = substituteStep(test.steps[i], vars);
      try {
        await executeStep(page, step, { baseUrl: opts.baseUrl, timeoutMs, outDir: opts.outDir, index: i });
        steps[i] = { index: i, status: 'passed' };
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
```

- [ ] **Step 6: Run tests + typecheck**

Run: `npx vitest run packages/runner && npm run typecheck`
Expected: all 4 `runTest` tests + target tests PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/runner
git commit -m "feat(runner): step execution and sequential runTest with failure screenshots"
```

---

### Task 6: CLI

**Files:**
- Create: `packages/runner/src/cli.ts`, `packages/runner/test/fixtures/login.test.json`
- Modify: `package.json` (add `run` script)

**Interfaces:**
- Consumes: `TestCaseSchema`, `describeStep`, `Vars` from `@e2e-studio/steps`; `runTest` from Task 5.
- Produces: `npm run e2e -- <test.json> [--base-url URL] [--headed] [--var k=v ...] [--out dir]`. Exit code 0 = passed, 1 = failed, 2 = usage error. The default `--base-url` is the test file's directory as a `file://` URL.

- [ ] **Step 1: Create the example test** — `packages/runner/test/fixtures/login.test.json`

```json
{
  "title": "Login shows welcome",
  "steps": [
    { "action": "goto", "url": "login.html" },
    { "action": "fill", "target": "Email", "value": "{{email}}" },
    { "action": "fill", "target": "Password", "value": "secret" },
    { "action": "click", "target": "Login button" },
    { "action": "expectVisible", "target": "Welcome heading" },
    { "action": "expectUrl", "value": "#dashboard" }
  ]
}
```

- [ ] **Step 2: Implement** — `packages/runner/src/cli.ts`

```ts
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { TestCaseSchema, describeStep, type Vars } from '@e2e-studio/steps';
import { runTest } from './run';

const USAGE = 'Usage: e2e <test.json> [--base-url URL] [--headed] [--var k=v ...] [--out dir]';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'base-url': { type: 'string' },
    headed: { type: 'boolean', default: false },
    var: { type: 'string', multiple: true, default: [] },
    out: { type: 'string', default: 'runs/latest' },
  },
});

const file = positionals[0];
if (!file) {
  console.error(USAGE);
  process.exit(2);
}

const vars: Vars = {};
for (const kv of values.var ?? []) {
  const i = kv.indexOf('=');
  if (i < 1) {
    console.error(`Bad --var "${kv}", expected key=value\n${USAGE}`);
    process.exit(2);
  }
  vars[kv.slice(0, i)] = kv.slice(i + 1);
}

const test = TestCaseSchema.parse(JSON.parse(await readFile(file, 'utf8')));
const baseUrl = values['base-url'] ?? pathToFileURL(dirname(resolve(file)) + '/').href;

const result = await runTest(test, {
  baseUrl,
  vars,
  headless: !values.headed,
  outDir: resolve(values.out ?? 'runs/latest'),
  onStep: (r) => {
    const mark = r.status === 'passed' ? '✓' : '✗';
    const err = r.error ? ` — ${r.error}` : '';
    console.log(`${mark} ${r.index + 1}. ${describeStep(test.steps[r.index])}${err}`);
    if (r.screenshotPath) console.log(`  screenshot: ${r.screenshotPath}`);
  },
});

console.log(result.status === 'passed' ? `PASSED in ${result.durationMs}ms` : `FAILED: ${result.error}`);
process.exit(result.status === 'passed' ? 0 : 1);
```

Add to the root `package.json` `scripts`:
```json
"e2e": "tsx packages/runner/src/cli.ts"
```

- [ ] **Step 3: Verify the passing run**

Run: `npm run e2e -- packages/runner/test/fixtures/login.test.json --var email=a@b.com`
Expected: 6 lines starting `✓`, then `PASSED in <n>ms`; exit code 0 (`echo $?` → `0`).

- [ ] **Step 4: Verify the failing paths**

Run: `npm run e2e -- packages/runner/test/fixtures/login.test.json`
Expected: `FAILED: Missing variables: email`, exit code 1.

Run: `npm run e2e`
Expected: the usage line, exit code 2.

- [ ] **Step 5: Full suite + typecheck**

Run: `npm test && npm run typecheck`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json packages/runner
git commit -m "feat(runner): CLI to run a JSON test case"
```
