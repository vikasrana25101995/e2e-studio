import { z } from 'zod';
import { TestCaseSchema, type Step } from '@e2e-studio/steps';

// Everything from the renderer is untrusted input: validate before it reaches the runner.
export const RunRequestSchema = z.object({
  runId: z.uuid(),
  projectId: z.uuid(),
  test: TestCaseSchema,
  baseUrl: z.url({ protocol: /^https?$/ }),
  vars: z
    // zod's record drops an own `__proto__` key silently, so reject it on the raw input first.
    .unknown()
    .refine((v) => typeof v !== 'object' || v === null || !Object.keys(v).some((k) => ['__proto__', 'constructor', 'prototype'].includes(k)))
    .pipe(z.record(z.string().max(128).regex(/^[A-Za-z0-9_.-]+$/), z.string())),
  headed: z.boolean(),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
});
export type RunRequest = z.infer<typeof RunRequestSchema>;

/** Local secrets win over shared variables with the same name; the runner sets `baseUrl` last. */
export const mergeVars = (vars: Record<string, string>, secrets: Record<string, string>) => ({ ...vars, ...secrets });

/** Masks secret values in text that leaves main (error messages). Longest first, so no fragment survives. */
export function redact(text: string | undefined, secrets: Record<string, string>): string | undefined {
  if (text === undefined) return undefined;
  const values = Object.values(secrets).filter(Boolean).sort((a, b) => b.length - a.length);
  return values.reduce((out, v) => out.split(v).join('***'), text);
}

/** Watchdog budget: each step may take 2 × timeout (target resolution + action, Plan 1 m1); wait steps take their ms; plus a minute for launch. */
export const runBudgetMs = (steps: Step[], timeoutMs = 10_000) =>
  60_000 + steps.reduce((n, s) => n + (s.action === 'wait' ? s.ms : 2 * timeoutMs), 0);
