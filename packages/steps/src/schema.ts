import { z } from 'zod';

const target = z.string().min(1);

export const StepSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('goto'), url: z.string().min(1) }),
  z.object({ action: z.literal('click'), target }),
  z.object({ action: z.literal('hover'), target }),
  z.object({ action: z.literal('fill'), target, value: z.string() }),
  z.object({ action: z.literal('select'), target, value: z.string() }),
  z.object({ action: z.literal('press'), key: z.string().min(1) }),
  z.object({ action: z.literal('expectVisible'), target }),
  z.object({ action: z.literal('expectHidden'), target }),
  z.object({ action: z.literal('expectText'), target, value: z.string().min(1) }),
  z.object({ action: z.literal('expectUrl'), value: z.string().min(1) }),
  z.object({ action: z.literal('wait'), ms: z.number().int().min(0).max(60_000) }),
  z.object({ action: z.literal('screenshot'), name: z.string().optional() }),
]);

export const TestCaseSchema = z.object({
  title: z.string().min(1),
  steps: z.array(StepSchema).min(1),
});

export type Step = z.infer<typeof StepSchema>;
export type TestCase = z.infer<typeof TestCaseSchema>;

export function describeStep(step: Step): string {
  const fields = Object.entries(step)
    .filter(([k]) => k !== 'action')
    .map(([, v]) => JSON.stringify(v));
  return [step.action, ...fields].join(' ');
}
