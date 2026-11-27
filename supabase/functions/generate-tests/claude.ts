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
    const res = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: zodOutputFormat(OutputSchema) },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }],
    });
    if (res.stop_reason === 'refusal') throw new Error('Claude declined to generate tests for this input');
    return {
      output: res.parsed_output ?? null,
      usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
    };
  };
}
