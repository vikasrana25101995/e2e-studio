import { assert, assertEquals } from '@std/assert';
import type Anthropic from '@anthropic-ai/sdk';
import { makeGenerate } from './claude.ts';

const usage = { input_tokens: 7, output_tokens: 3 };
function fake(res: Record<string, unknown>) {
  const reqs: Record<string, unknown>[] = [];
  const client = {
    beta: { messages: { create: async (req: Record<string, unknown>) => (reqs.push(req), { usage, ...res }) } },
  } as unknown as Anthropic;
  return { generate: makeGenerate(client), reqs };
}
const text = (t: string) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });

Deno.test('valid JSON text gives parsed output and usage; request is pinned', async () => {
  const { generate, reqs } = fake(text('{"tests":[{"title":"t"}]}'));
  const r = await generate('p');
  assertEquals(r.output, { tests: [{ title: 't' }] });
  assertEquals(r.usage, { inputTokens: 7, outputTokens: 3 });
  assertEquals(reqs[0].model, 'claude-opus-5-5');
  assertEquals(reqs[0].fallbacks, 'default');
  assert(reqs[0].max_tokens === 16000);
});

Deno.test('invalid JSON text gives null output and usage', async () => {
  const r = await fake(text('{"tests": [')).generate('p');
  assertEquals(r.output, null);
  assertEquals(r.usage, { inputTokens: 7, outputTokens: 3 });
});

Deno.test('refusal gives null output and usage without throwing', async () => {
  const r = await fake({ stop_reason: 'refusal', content: [] }).generate('p');
  assertEquals(r.output, null);
  assertEquals(r.usage, { inputTokens: 7, outputTokens: 3 });
});
