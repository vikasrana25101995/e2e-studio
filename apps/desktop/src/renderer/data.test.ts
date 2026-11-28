import { FunctionsFetchError, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { AiError, generateTests } from './data.ts';

const fakeDb = (result: { data: unknown; error: unknown }) => {
  const invoke = vi.fn(async () => result);
  return { db: { functions: { invoke } } as unknown as SupabaseClient, invoke };
};
const input = { kind: 'description' as const, text: 'login works', baseUrl: 'http://localhost:3000/' };

describe('generateTests', () => {
  it('posts teamId and input and returns tests and rejected', async () => {
    const body = { tests: [{ title: 'A', steps: [{ action: 'goto', url: 'a' }] }], rejected: [] };
    const { db, invoke } = fakeDb({ data: body, error: null });
    await expect(generateTests(db, 'team-1', input)).resolves.toEqual(body);
    expect(invoke).toHaveBeenCalledWith('generate-tests', { body: { teamId: 'team-1', input } });
  });

  it('maps a malformed 200 body to AI_UNAVAILABLE', async () => {
    for (const data of [null, {}, { tests: 'x', rejected: [] }, { tests: [] }]) {
      await expect(generateTests(fakeDb({ data, error: null }).db, 't', input)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: 'AI service unavailable' });
    }
  });

  it("throws AiError with the server's code and message", async () => {
    const res = new Response(JSON.stringify({ error: { code: 'BUDGET_EXCEEDED', message: 'Monthly AI token limit reached (10/10)' } }), { status: 402 });
    const { db } = fakeDb({ data: null, error: new FunctionsHttpError(res) });
    const err = await generateTests(db, 't', input).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ code: 'BUDGET_EXCEEDED', message: 'Monthly AI token limit reached (10/10)' });
  });

  it('maps a network failure or unreadable body to AI_UNAVAILABLE', async () => {
    const a = fakeDb({ data: null, error: new FunctionsFetchError(new Error('offline')) });
    await expect(generateTests(a.db, 't', input)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: 'AI service unavailable' });
    const b = fakeDb({ data: null, error: new FunctionsHttpError(new Response('<html>', { status: 502 })) });
    await expect(generateTests(b.db, 't', input)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
  });
});
