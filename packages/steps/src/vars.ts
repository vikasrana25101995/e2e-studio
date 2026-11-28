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
