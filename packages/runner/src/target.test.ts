import { describe, it, expect } from 'vitest';
import { candidates, describeCandidate } from './target.ts';

describe('candidates', () => {
  it('tries role first when the last word is a role word', () => {
    expect(candidates('Login button')).toEqual([
      { kind: 'role', role: 'button', name: 'Login' },
      { kind: 'label', text: 'Login button' },
      { kind: 'text', text: 'Login button' },
      { kind: 'css', selector: 'Login button' },
    ]);
  });

  it('maps aliases and allows a bare role', () => {
    expect(candidates('Country dropdown')[0]).toEqual({ kind: 'role', role: 'combobox', name: 'Country' });
    expect(candidates('button')[0]).toEqual({ kind: 'role', role: 'button', name: '' });
  });

  it('skips role when the last word is not a role word', () => {
    expect(candidates('Email').map((c) => c.kind)).toEqual(['label', 'text', 'css']);
    expect(candidates('Foo constructor').map((c) => c.kind)).toEqual(['label', 'text', 'css']);
  });

  it('describes candidates as Playwright calls', () => {
    expect(describeCandidate({ kind: 'role', role: 'button', name: 'Login' })).toBe(
      "getByRole('button', { name: 'Login' })",
    );
    expect(describeCandidate({ kind: 'css', selector: '#id' })).toBe("locator('#id')");
  });
});
