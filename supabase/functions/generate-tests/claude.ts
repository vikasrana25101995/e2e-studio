import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { TestCaseSchema } from '@e2e-studio/steps';
import { SYSTEM_PROMPT } from './prompt.ts';
import type { GenerateResult } from './handler.ts';

export const MODEL = 'claude-opus-5-5';

// Structured output keeps Claude on the step format; handler.ts still validates every test.
const OutputSchema = z.object({ tests: z.array(TestCaseSchema) });

export function makeGenerate(client: Anthropic) {
  return async (prompt: string): Promise<GenerateResult> => {
    // create (not parse): parse throws on Zod-invalid output, which would lose usage and the retry.
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: zodOutputFormat(OutputSchema) },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }],
    });
    const usage = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
    // Refusal, truncation or bad JSON: output null, handler rejects/retries; usage is always returned.
    let output: unknown = null;
    const block = res.stop_reason === 'refusal' ? undefined : res.content.find((b) => b.type === 'text');
    if (block && block.type === 'text') {
      try {
        output = JSON.parse(block.text);
      } catch { /* output stays null */ }
    }
    return { output, usage };
  };
}
