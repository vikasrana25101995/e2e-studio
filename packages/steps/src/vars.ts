import type { Step } from './schema.ts';

export type Vars = Record<string, string>;

const VAR = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** True when `{{` or `}}` is left after removing every well-formed `{{name}}` (e.g. `{{ a b }}`, `{{}}`). */
export const hasMalformedPlaceholder = (s: string) => /\{\{|\}\}/.test(s.replace(VAR, ''));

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
/** Spec §7: the one message every "no browser" failure carries, so the UI can offer "Download browser". */
export const NO_BROWSER = 'No browser found: download one with the Download browser button, or install Google Chrome';

export function sameOrigin(pageUrl: string, baseUrl: string): boolean {
  const origin = new URL(pageUrl).origin;
  return origin !== 'null' && origin === new URL(baseUrl).origin;
}
