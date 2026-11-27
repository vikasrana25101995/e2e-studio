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
