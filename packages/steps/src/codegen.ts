import type { Step, TestCase } from './schema.ts';
import { ROLE_TO_WORD, ROLE_WORDS } from './roles.ts';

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

// Scaffolding around the steps: codegen's JavaScript target and @playwright/test files.
const TEST_START = /^test(?:\.only)?\(\s*(['"`])(.*)\1\s*,\s*async\s*\(\s*\{[^}]*\}\s*\)\s*=>\s*\{$/;
const BOILERPLATE = [
  /^$/,
  /^\/\//,
  /^const \{ [\w, ]+ \} = require\('(@playwright\/test|playwright)'\);?$/,
  /^import \{ [\w, ]+ \} from '(@playwright\/test|playwright)';?$/,
  TEST_START,
  /^\(async \(\) => \{$/,
  /^const browser = await \w+\.launch\(/,
  /^(headless|channel): .*$/,
  /^\}\)(\(\))?;$/,
  /^const context = await browser\.newContext\(/,
  /^const page = await context\.newPage\(\);$/,
  /^await (context|browser)\.close\(\);$/,
];

const SENSITIVE = /password|passcode|passphrase|secret|token|\bpin\b|\botp\b|\bkey\b|api[-_ ]?key|cvc|cvv|card|\bssn\b/i;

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

export function parseCodegen(source: string, opts: { baseUrl?: string } = {}): { steps: Step[]; warnings: string[]; title?: string } {
  const steps: Step[] = [];
  const warnings: string[] = [];
  let title: string | undefined;
  source.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    const start = TEST_START.exec(line);
    if (start) title ??= unquote(start[2]);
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
  return { steps, warnings, title };
}

// ---------- steps → Playwright code (the reverse of parseCodegen) ----------

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const LOOKS_CSS = /[#.[\]>:=*]/;

/** A target as the Playwright locator the runner tries first: a role, else CSS-looking text as a selector, else text. */
function locatorFor(target: string): string {
  const words = target.trim().split(/\s+/);
  const role = ROLE_WORDS.get(words.at(-1)!.toLowerCase());
  if (role) {
    const name = words.slice(0, -1).join(' ');
    return name ? `page.getByRole('${role}', { name: ${quote(name)} })` : `page.getByRole('${role}')`;
  }
  // ponytail: the runner also tries getByLabel before text; the code shows the likelier match, not every fallback.
  return LOOKS_CSS.test(target) ? `page.locator(${quote(target)})` : `page.getByText(${quote(target)})`;
}

function lineFor(step: Step): string {
  switch (step.action) {
    case 'goto':
      return `await page.goto(${quote(step.url)});`;
    case 'click':
      return `await ${locatorFor(step.target)}.click();`;
    case 'hover':
      return `await ${locatorFor(step.target)}.hover();`;
    case 'fill':
      return `await ${locatorFor(step.target)}.fill(${quote(step.value)});`;
    case 'select':
      return `await ${locatorFor(step.target)}.selectOption(${quote(step.value)});`;
    case 'press':
      return `await page.keyboard.press(${quote(step.key)});`;
    case 'expectVisible':
      return `await expect(${locatorFor(step.target)}).toBeVisible();`;
    case 'expectHidden':
      return `await expect(${locatorFor(step.target)}).toBeHidden();`;
    case 'expectText':
      return `await expect(${locatorFor(step.target)}).toContainText(${quote(step.value)});`;
    case 'expectUrl':
      return `await expect(page).toHaveURL(${quote(step.value)});`;
    case 'wait':
      return `await page.waitForTimeout(${step.ms});`;
    case 'screenshot':
      return `await page.screenshot({ path: ${quote(`${step.name ?? 'screenshot'}.png`)} });`;
  }
}

/**
 * A test as a @playwright/test file in E2E Studio's dialect: URLs are relative to the project's base URL,
 * toHaveURL means "contains", and {{name}} variables stay as written. Pasting it back gives the same steps.
 */
export function toPlaywright(test: TestCase): string {
  const body = test.steps.map((s) => `  ${lineFor(s)}`).join('\n');
  return `import { test, expect } from '@playwright/test';\n\ntest(${quote(test.title)}, async ({ page }) => {\n${body}\n});\n`;
}
