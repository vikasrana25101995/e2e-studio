import { describe, expect, it } from 'vitest';
import { ACTIONS, changeAction, emptyStep, fieldsFor, parseTags, parseGroup, groupTests, parseTestVars, formatTestVars, parseTestJson, parseTimeout, setField, validateSteps } from './stepForm.ts';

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

describe('validateSteps placeholders', () => {
  it('rejects malformed placeholders with the step and field', () => {
    const r = validateSteps('T', [
      { action: 'goto', url: 'login' },
      { action: 'fill', target: 'Email', value: '{{ bad name }}' },
    ]);
    expect(r).toEqual({ ok: false, errors: ['Step 2 value: malformed {{…}} placeholder'] });
  });
  it('accepts well-formed placeholders', () => {
    expect(validateSteps('T', [{ action: 'fill', target: 'Email', value: '{{email}}' }]).ok).toBe(true);
  });
});

describe('parseTimeout', () => {
  it('maps blank to the default and seconds to ms', () => {
    expect(parseTimeout('')).toEqual({ ok: true, ms: null });
    expect(parseTimeout('  ')).toEqual({ ok: true, ms: null });
    expect(parseTimeout('2')).toEqual({ ok: true, ms: 2000 });
    expect(parseTimeout('1.5')).toEqual({ ok: true, ms: 1500 });
    expect(parseTimeout('120')).toEqual({ ok: true, ms: 120_000 });
  });
  it('rejects out-of-range or non-numeric input', () => {
    for (const raw of ['0', '0.5', '121', 'abc', '-3']) {
      expect(parseTimeout(raw)).toEqual({ ok: false, error: 'Step timeout must be between 1 and 120 seconds' });
    }
  });
});

describe('parseTags', () => {
  it('trims, drops empty and repeated tags, and caps count and length', () => {
    expect(parseTags('')).toEqual([]);
    expect(parseTags(' smoke, Dashboard ,,smoke, SMOKE ,login')).toEqual(['smoke', 'Dashboard', 'login']);
    expect(parseTags('x'.repeat(40))).toEqual(['x'.repeat(30)]);
    expect(parseTags(Array.from({ length: 25 }, (_, i) => `t${i}`).join(','))).toHaveLength(20);
  });
});

describe('parseGroup', () => {
  it('trims, maps blank to null, and caps length', () => {
    expect(parseGroup('')).toBeNull();
    expect(parseGroup('   ')).toBeNull();
    expect(parseGroup('  Communication ')).toBe('Communication');
    expect(parseGroup('x'.repeat(80))).toBe('x'.repeat(60));
  });
});

describe('groupTests', () => {
  const t = (title: string, group_name: string | null) => ({ title, group_name });
  it('groups by name A-Z, case-insensitively, keeps list order inside, and puts ungrouped last', () => {
    const groups = groupTests([t('a', 'Login'), t('b', null), t('c', 'communication'), t('d', 'Communication'), t('e', 'Login')]);
    expect(groups.map((g) => [g.name, g.tests.map((x) => x.title)])).toEqual([
      ['communication', ['c', 'd']],
      ['Login', ['a', 'e']],
      [null, ['b']],
    ]);
  });
  it('returns nothing for no tests', () => {
    expect(groupTests([])).toEqual([]);
  });
});

describe('parseTestVars', () => {
  it('reads key=value lines, trims keys, keeps values as typed after the first =', () => {
    expect(parseTestVars('')).toEqual({ ok: true, vars: {} });
    expect(parseTestVars(' searchText = inbox \n\nurl=a=b\n')).toEqual({ ok: true, vars: { searchText: ' inbox ', url: 'a=b' } });
  });
  it('rejects lines without =, bad keys and repeated keys', () => {
    expect(parseTestVars('justtext')).toEqual({ ok: false, error: 'Line 1: expected key=value' });
    expect(parseTestVars('bad key=x')).toEqual({ ok: false, error: 'Line 1: "bad key" can only use letters, digits, _ . -' });
    expect(parseTestVars('a=1\na=2')).toEqual({ ok: false, error: 'Line 2: "a" is set twice' });
  });
  it('round-trips through formatTestVars', () => {
    const vars = { a: '1', 'b.c': 'x=y' };
    expect(parseTestVars(formatTestVars(vars))).toEqual({ ok: true, vars });
  });
});

describe('parseTestJson', () => {
  it('fills only the keys given', () => {
    expect(parseTestJson('{"title":"T","tags":["a","b"],"group":"G","variables":{"q":"x=1"},"code":["l1","l2"]}')).toEqual({
      ok: true,
      fields: { title: 'T', tags: 'a, b', group: 'G', testVars: 'q=x=1', code: 'l1\nl2' },
    });
    expect(parseTestJson('{"description":"d","tags":"a, b","code":"c"}')).toEqual({ ok: true, fields: { description: 'd', tags: 'a, b', code: 'c' } });
  });
  it('rejects bad JSON and bad shapes', () => {
    expect(parseTestJson('{nope').ok).toBe(false);
    expect(parseTestJson('[]')).toEqual({ ok: false, error: 'JSON must be an object like { "title": … }' });
    expect(parseTestJson('{"groups":"x"}')).toMatchObject({ ok: false, error: expect.stringContaining('Unknown JSON key: groups') });
    expect(parseTestJson('{"title":1}')).toEqual({ ok: false, error: '"title" must be a string' });
    expect(parseTestJson('{"variables":{"a":1}}').ok).toBe(false);
    expect(parseTestJson('{"variables":{"bad key":"x"}}')).toEqual({ ok: false, error: '"variables": "bad key" can only use letters, digits, _ . -' });
  });
});
