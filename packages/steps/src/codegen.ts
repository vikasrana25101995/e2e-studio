import type { Step } from './schema.ts';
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
    title ??= TEST_START.exec(line)?.[2];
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
