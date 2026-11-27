import type { Step } from './schema.ts';
import { ROLE_TO_WORD } from './roles.ts';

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
