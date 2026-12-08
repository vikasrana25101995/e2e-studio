import { hasMalformedPlaceholder, StepSchema, TestCaseSchema, type Step, type TestCase } from '@e2e-studio/steps';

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
  if (!r.success) {
    return { ok: false, errors: r.error.issues.map((i) => (i.path.length ? `${label(i.path)}: ${i.message}` : i.message)) };
  }
  const bad = r.data.steps.flatMap((s, i) =>
    Object.entries(s)
      .filter(([k, v]) => k !== 'action' && typeof v === 'string' && hasMalformedPlaceholder(v))
      .map(([k]) => `Step ${i + 1} ${k}: malformed {{…}} placeholder`),
  );
  return bad.length ? { ok: false, errors: bad } : { ok: true, test: r.data };
}

const TIMEOUT_ERROR = 'Step timeout must be between 1 and 120 seconds';

/** Editor "Step timeout (seconds)": blank = runner default (10s). */
export function parseTimeout(raw: string): { ok: true; ms: number | null } | { ok: false; error: string } {
  if (raw.trim() === '') return { ok: true, ms: null };
  const s = Number(raw);
  return Number.isFinite(s) && s >= 1 && s <= 120 ? { ok: true, ms: Math.round(s * 1000) } : { ok: false, error: TIMEOUT_ERROR };
}

/** Editor "Tags": comma-separated; trimmed, empty and repeated (case-insensitive) dropped, at most 20 of 30 chars. */
export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  return raw
    .split(',')
    .map((t) => t.trim().slice(0, 30))
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
    .slice(0, 20);
}

/** Same rule as project_variables.key. */
const VAR_KEY = /^[A-Za-z0-9_.-]+$/;

/** One `key=value` per line (blank lines skipped); the value is everything after the first `=`, kept as typed. */
export function parseTestVars(raw: string): { ok: true; vars: Record<string, string> } | { ok: false; error: string } {
  const vars: Record<string, string> = {};
  const lines = raw.split('\n');
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const eq = line.indexOf('=');
    if (eq < 0) return { ok: false, error: `Line ${i + 1}: expected key=value` };
    const key = line.slice(0, eq).trim();
    if (!VAR_KEY.test(key)) return { ok: false, error: `Line ${i + 1}: "${key}" can only use letters, digits, _ . -` };
    if (key in vars) return { ok: false, error: `Line ${i + 1}: "${key}" is set twice` };
    vars[key] = line.slice(eq + 1);
  }
  return { ok: true, vars };
}

export const formatTestVars = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n');

/** A test's one group: trimmed, blank = none, at most 60 chars (the column's check). */
export function parseGroup(raw: string): string | null {
  return raw.trim().slice(0, 60) || null;
}

/** Tests by group, A-Z (case-insensitive, first spelling wins), list order kept inside; ungrouped last. */
export function groupTests<T extends { group_name: string | null }>(tests: T[]): { name: string | null; tests: T[] }[] {
  const byKey = new Map<string, { name: string | null; tests: T[] }>();
  for (const t of tests) {
    const key = t.group_name?.toLowerCase() ?? '';
    if (!byKey.has(key)) byKey.set(key, { name: t.group_name, tests: [] });
    byKey.get(key)!.tests.push(t);
  }
  return [...byKey.values()].sort((a, b) => (a.name === null ? 1 : b.name === null ? -1 : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })));
}
