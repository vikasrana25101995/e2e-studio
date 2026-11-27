import { assert, assertEquals } from '@std/assert';
import { ROLE_TO_WORD } from '@e2e-studio/steps';
import { InputSchema, SYSTEM_PROMPT, buildPrompt } from './prompt.ts';

Deno.test('buildPrompt carries base URL, input type and the text as data', () => {
  const p = buildPrompt({ kind: 'crawl', text: '- button "Login"', baseUrl: 'http://localhost:3000/' });
  assert(p.includes('Base URL: http://localhost:3000/'));
  assert(p.includes('Accessibility snapshot'));
  assert(p.includes('<input>\n- button "Login"\n</input>'));
});

Deno.test('SYSTEM_PROMPT lists every canonical role word', () => {
  for (const word of ROLE_TO_WORD.values()) assert(SYSTEM_PROMPT.includes(word), word);
});

Deno.test('InputSchema rejects unknown kinds, empty text and bad URLs', () => {
  const ok = { kind: 'doc', text: 'x', baseUrl: 'http://localhost:3000/' };
  assertEquals(InputSchema.safeParse(ok).success, true);
  assertEquals(InputSchema.safeParse({ ...ok, kind: 'video' }).success, false);
  assertEquals(InputSchema.safeParse({ ...ok, text: '' }).success, false);
  assertEquals(InputSchema.safeParse({ ...ok, baseUrl: 'not a url' }).success, false);
});
