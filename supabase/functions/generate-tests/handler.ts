import { z } from 'zod';
import { TestCaseSchema, type TestCase } from '@e2e-studio/steps';
import { InputSchema, buildPrompt } from './prompt.ts';

export interface Usage { inputTokens: number; outputTokens: number }
export interface GenerateResult { output: unknown; usage: Usage }
export interface Budget { used: number; limit: number }
export interface Rejected { title?: string; error: string }

export interface Deps {
  getUserId(token: string): Promise<string | null>;
  /** null when the caller is not a member of the team. */
  getBudget(token: string, teamId: string): Promise<Budget | null>;
  /** The team's own Anthropic key (Team settings), or null to use the server's key. */
  getApiKey(teamId: string): Promise<string | null>;
  generate(prompt: string, apiKey: string | null): Promise<GenerateResult>;
  recordUsage(teamId: string, userId: string, usage: Usage): Promise<void>;
}

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

const RequestSchema = z.object({ teamId: z.uuid(), input: InputSchema });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
const fail = (status: number, code: string, message: string) => json(status, { error: { code, message } });

export function splitTests(output: unknown): { tests: TestCase[]; rejected: Rejected[] } {
  const shape = z.object({ tests: z.array(z.unknown()) }).safeParse(output);
  if (!shape.success) return { tests: [], rejected: [{ error: 'AI output was not of the form { tests: [...] }' }] };
  const tests: TestCase[] = [];
  const rejected: Rejected[] = [];
  for (const item of shape.data.tests) {
    const r = TestCaseSchema.safeParse(item);
    if (r.success) {
      tests.push(r.data);
      continue;
    }
    const title = (item as { title?: unknown } | null)?.title;
    const error = z.prettifyError(r.error);
    rejected.push(typeof title === 'string' ? { title, error } : { error });
  }
  return { tests, rejected };
}

const retryPrompt = (prompt: string, rejected: Rejected[]) =>
  `${prompt}\n\nYour previous answer contained invalid test cases. Fix these problems and answer again with the full set:\n` +
  rejected.map((r) => `- ${r.title ?? '(untitled)'}: ${r.error}`).join('\n');

async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'Use POST');

  const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  const userId = token ? await deps.getUserId(token) : null;
  if (!token || !userId) return fail(401, 'UNAUTHORIZED', 'Sign in first');

  const body = RequestSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(400, 'BAD_REQUEST', z.prettifyError(body.error));
  const { teamId, input } = body.data;

  const budget = await deps.getBudget(token, teamId);
  if (!budget) return fail(403, 'FORBIDDEN', 'You are not a member of this team');
  if (budget.limit === 0) return fail(402, 'BUDGET_EXCEEDED', 'AI is not enabled for this team');
  if (budget.used >= budget.limit) {
    return fail(402, 'BUDGET_EXCEEDED', `Monthly AI token limit reached (${budget.used}/${budget.limit})`);
  }

  // Usage recording is best-effort: a failed insert must not discard a paid result.
  const record = (usage: Usage) =>
    deps.recordUsage(teamId, userId, usage).catch((e) =>
      console.error('ai_usage insert failed', { teamId, userId, ...usage }, e));

  const prompt = buildPrompt(input);
  let apiKey: string | null;
  let first: GenerateResult;
  try {
    apiKey = await deps.getApiKey(teamId);
    first = await deps.generate(prompt, apiKey);
  } catch (e) {
    console.error('generate-tests AI call failed', e);
    return fail(503, 'AI_UNAVAILABLE', 'AI service unavailable');
  }
  await record(first.usage);
  let result = splitTests(first.output);

  if (result.rejected.length > 0) {
    const second = await deps.generate(retryPrompt(prompt, result.rejected), apiKey).catch(() => null);
    if (second) {
      await record(second.usage);
      result = splitTests(second.output);
    }
  }
  return json(200, result);
}

export async function handleGenerate(req: Request, deps: Deps): Promise<Response> {
  try {
    return await handle(req, deps);
  } catch (e) {
    console.error('generate-tests failed', e);
    return fail(500, 'INTERNAL', 'Internal error');
  }
}
