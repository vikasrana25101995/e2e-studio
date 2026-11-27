import { describe, expect, it } from 'vitest';
import { ACTIONS, changeAction, emptyStep, fieldsFor, setField, validateSteps } from './stepForm.ts';

describe('stepForm', () => {
  it('derives the action list from the schema', () => {
    expect(ACTIONS).toEqual([
      'goto', 'click', 'hover', 'fill', 'select', 'press',
      'expectVisible', 'expectHidden', 'expectText', 'expectUrl', 'wait', 'screenshot',
    ]);
  });

  it('lists the fields of each action', () => {
    expect(fieldsFor('goto')).toEqual(['url']);
    expect(fieldsFor('fill')).toEqual(['target', 'value']);
    expect(fieldsFor('wait')).toEqual(['ms']);
    expect(fieldsFor('screenshot')).toEqual(['name']);
  });

  it('builds empty steps', () => {
    expect(emptyStep('fill')).toEqual({ action: 'fill', target: '', value: '' });
    expect(emptyStep('wait')).toEqual({ action: 'wait', ms: 1000 });
    expect(emptyStep('screenshot')).toEqual({ action: 'screenshot' });
  });

  it('keeps shared fields when the action changes', () => {
    expect(changeAction({ action: 'click', target: 'Login button' }, 'fill')).toEqual({
      action: 'fill',
      target: 'Login button',
      value: '',
    });
    expect(changeAction({ action: 'fill', target: 'Email', value: 'x' }, 'goto')).toEqual({ action: 'goto', url: '' });
  });

  it('sets fields from raw input', () => {
    expect(setField({ action: 'wait', ms: 1000 }, 'ms', '250')).toEqual({ action: 'wait', ms: 250 });
    expect(setField({ action: 'screenshot', name: 'home' }, 'name', '')).toEqual({ action: 'screenshot' });
    expect(setField({ action: 'goto', url: '' }, 'url', 'login')).toEqual({ action: 'goto', url: 'login' });
  });

  it('validates with readable messages', () => {
    const bad = validateSteps('  ', [{ action: 'click', target: '' }]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.some((e) => e.startsWith('Title'))).toBe(true);
      expect(bad.errors.some((e) => e.startsWith('Step 1 target'))).toBe(true);
    }
    const good = validateSteps(' Login ', [{ action: 'goto', url: 'login' }]);
    expect(good).toEqual({ ok: true, test: { title: 'Login', steps: [{ action: 'goto', url: 'login' }] } });
  });
});
