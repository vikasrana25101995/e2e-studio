import { assert, assertEquals } from '@std/assert';
import { handleGenerate, type Deps } from './handler.ts';

const TEAM = crypto.randomUUID();
const valid = (title: string) => ({
  title,
  steps: [{ action: 'goto', url: 'login' }, { action: 'expectVisible', target: 'Email textbox' }],
});
const invalid = { title: 'Broken', steps: [{ action: 'teleport' }] };
const goodBody = { teamId: TEAM, input: { kind: 'description', text: 'Users can log in', baseUrl: 'http://localhost:3000/' } };

function setup(opts: { outputs?: unknown[]; deps?: Partial<Deps> } = {}) {
  const outputs = [...(opts.outputs ?? [{ tests: [valid('A'), valid('B')] }])];
  const calls = { prompts: [] as string[], usage: [] as unknown[], keys: [] as (string | null)[] };
  const deps: Deps = {
    getUserId: async (token) => (token === 'good' ? 'user-1' : null),
    getBudget: async () => ({ used: 0, limit: 1000 }),
    getApiKey: async () => null,
    generate: async (prompt, apiKey) => {
      calls.prompts.push(prompt);
      calls.keys.push(apiKey);
      const output = outputs.shift();
      if (output instanceof Error) throw output;
      return { output, usage: { inputTokens: 10, outputTokens: 5 } };
    },
    recordUsage: async (team, user, u) => {
      calls.usage.push({ team, user, ...u });
    },
    ...opts.deps,
  };
  return { deps, calls };
}

const post = (body: unknown, token: string | null = 'good') =>
  new Request('http://local/generate-tests', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

Deno.test('OPTIONS answers the CORS preflight', async () => {
  const r = await handleGenerate(new Request('http://local', { method: 'OPTIONS' }), setup().deps);
  assertEquals(r.status, 204);
  assertEquals(r.headers.get('access-control-allow-origin'), '*');
});

Deno.test('401 without a token or with an unknown token', async () => {
  for (const token of [null, 'bad']) {
    const r = await handleGenerate(post(goodBody, token), setup().deps);
    assertEquals(r.status, 401);
    assertEquals((await r.json()).error.code, 'UNAUTHORIZED');
  }
});

Deno.test('400 on an invalid body', async () => {
  const r = await handleGenerate(post({ teamId: 'nope' }), setup().deps);
  assertEquals(r.status, 400);
  assertEquals((await r.json()).error.code, 'BAD_REQUEST');
});

Deno.test('403 when the caller is not in the team', async () => {
  const r = await handleGenerate(post(goodBody), setup({ deps: { getBudget: async () => null } }).deps);
  assertEquals(r.status, 403);
  assertEquals((await r.json()).error.code, 'FORBIDDEN');
});

Deno.test('402 says AI is not enabled when the limit is 0', async () => {
  const { deps } = setup({ deps: { getBudget: async () => ({ used: 0, limit: 0 }) } });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 402);
  const err = (await r.json()).error;
  assertEquals(err.code, 'BUDGET_EXCEEDED');
  assertEquals(err.message, 'AI is not enabled for this team');
});

Deno.test('402 at the budget limit, without calling Claude', async () => {
  const { deps, calls } = setup({ deps: { getBudget: async () => ({ used: 1000, limit: 1000 }) } });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 402);
  assertEquals((await r.json()).error.code, 'BUDGET_EXCEEDED');
  assertEquals(calls.prompts.length, 0);
});

Deno.test('200 with valid tests; usage recorded once', async () => {
  const { deps, calls } = setup();
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 200);
  const body = await r.json();
  assertEquals(body.tests.length, 2);
  assertEquals(body.rejected, []);
  assertEquals(calls.usage, [{ team: TEAM, user: 'user-1', inputTokens: 10, outputTokens: 5 }]);
  assert(calls.prompts[0].includes('Users can log in'));
  assert(calls.prompts[0].includes('Base URL: http://localhost:3000/'));
});

Deno.test('retries once with the validation errors when a test is invalid', async () => {
  const { deps, calls } = setup({ outputs: [{ tests: [valid('A'), invalid] }, { tests: [valid('A'), valid('B')] }] });
  const body = await (await handleGenerate(post(goodBody), deps)).json();
  assertEquals(body.tests.length, 2);
  assertEquals(body.rejected, []);
  assertEquals(calls.prompts.length, 2);
  assert(calls.prompts[1].includes('Broken'));
  assertEquals(calls.usage.length, 2);
});

Deno.test('after a still-invalid retry, returns valid tests plus rejected ones', async () => {
  const { deps } = setup({ outputs: [{ tests: [invalid] }, { tests: [valid('A'), invalid] }] });
  const body = await (await handleGenerate(post(goodBody), deps)).json();
  assertEquals(body.tests.map((t: { title: string }) => t.title), ['A']);
  assertEquals(body.rejected.length, 1);
  assertEquals(body.rejected[0].title, 'Broken');
});

Deno.test('keeps the first attempt when the retry call fails', async () => {
  const { deps, calls } = setup({ outputs: [{ tests: [valid('A'), invalid] }, new Error('boom')] });
  const body = await (await handleGenerate(post(goodBody), deps)).json();
  assertEquals(body.tests.length, 1);
  assertEquals(body.rejected.length, 1);
  assertEquals(calls.usage.length, 1);
});

Deno.test('503 AI_UNAVAILABLE when Claude fails; no usage recorded', async () => {
  const { deps, calls } = setup({ outputs: [new Error('rate limited')] });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 503);
  const err = (await r.json()).error;
  assertEquals(err.code, 'AI_UNAVAILABLE');
  assertEquals(err.message, 'AI service unavailable');
  assertEquals(calls.usage.length, 0);
});

Deno.test('200 with tests even when usage recording always throws', async () => {
  const { deps } = setup({
    deps: {
      recordUsage: async () => {
        throw new Error('ai_usage insert failed');
      },
    },
  });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 200);
  const body = await r.json();
  assertEquals(body.tests.length, 2);
  assertEquals(body.rejected, []);
});

Deno.test('retry-path recordUsage failure still returns the result', async () => {
  let n = 0;
  const { deps } = setup({
    outputs: [{ tests: [valid('A'), invalid] }, { tests: [valid('A'), valid('B')] }],
    deps: { recordUsage: async () => { if (++n === 2) throw new Error('insert failed'); } },
  });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 200);
  const body = await r.json();
  assertEquals(body.tests.length, 2);
  assertEquals(n, 2);
});

Deno.test('non-object output is fully rejected', async () => {
  const { deps } = setup({ outputs: ['oops', 'still oops'] });
  const body = await (await handleGenerate(post(goodBody), deps)).json();
  assertEquals(body.tests, []);
  assertEquals(body.rejected.length, 1);
});

Deno.test('500 INTERNAL when a dependency throws unexpectedly', async () => {
  const { deps } = setup({ deps: { getBudget: async () => { throw new Error('db down'); } } });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 500);
  assertEquals((await r.json()).error.code, 'INTERNAL');
});

Deno.test("uses the team's own key for every call, including the retry", async () => {
  const { deps, calls } = setup({ outputs: [{ tests: [invalid] }, { tests: [valid('A')] }], deps: { getApiKey: async () => 'sk-team' } });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 200);
  assertEquals(calls.keys, ['sk-team', 'sk-team']);
});

Deno.test('AI_UNAVAILABLE when the team key cannot be read', async () => {
  const { deps } = setup({ deps: { getApiKey: async () => { throw new Error('db down'); } } });
  const r = await handleGenerate(post(goodBody), deps);
  assertEquals(r.status, 503);
  assertEquals((await r.json()).error.code, 'AI_UNAVAILABLE');
});
