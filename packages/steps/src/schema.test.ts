import { describe, it, expect } from 'vitest';
import { StepSchema, TestCaseSchema, describeStep } from './schema.ts';

describe('StepSchema', () => {
  it('accepts every action', () => {
    const steps = [
      { action: 'goto', url: '/' },
      { action: 'click', target: 'Login button' },
      { action: 'hover', target: 'Menu' },
      { action: 'fill', target: 'Email', value: 'a@b.com' },
      { action: 'select', target: 'Country', value: 'IN' },
      { action: 'press', key: 'Enter' },
      { action: 'expectVisible', target: 'Welcome heading' },
      { action: 'expectHidden', target: 'Spinner' },
      { action: 'expectText', target: 'h1', value: 'Hi' },
      { action: 'expectUrl', value: '/dashboard' },
      { action: 'wait', ms: 500 },
      { action: 'screenshot' },
      { action: 'screenshot', name: 'home' },
    ];
    for (const s of steps) expect(StepSchema.safeParse(s).success, JSON.stringify(s)).toBe(true);
  });

  it('rejects bad steps', () => {
    const bad = [
      { action: 'click' },
      { action: 'click', target: '' },
      { action: 'teleport', target: 'x' },
      { action: 'wait', ms: -1 },
      { action: 'wait', ms: 1.5 },
      { action: 'expectText', target: 'h1' },
    ];
    for (const s of bad) expect(StepSchema.safeParse(s).success, JSON.stringify(s)).toBe(false);
  });
});

describe('TestCaseSchema', () => {
  it('requires a title and at least one step', () => {
    expect(TestCaseSchema.safeParse({ title: 't', steps: [] }).success).toBe(false);
    expect(TestCaseSchema.safeParse({ title: '', steps: [{ action: 'press', key: 'Enter' }] }).success).toBe(false);
    expect(TestCaseSchema.safeParse({ title: 't', steps: [{ action: 'press', key: 'Enter' }] }).success).toBe(true);
  });
});

describe('describeStep', () => {
  it('formats action and fields', () => {
    expect(describeStep({ action: 'fill', target: 'Email', value: 'x' })).toBe('fill "Email" "x"');
    expect(describeStep({ action: 'wait', ms: 500 })).toBe('wait 500');
  });
});
