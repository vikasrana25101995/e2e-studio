import { describe, it, expect } from 'vitest';
import { substitute, findMissingVars, substituteStep, hasMalformedPlaceholder, findSecretMisuse, sameOrigin, usesSecret } from './vars.ts';

describe('vars', () => {
  it('substitute replaces known vars, keeps unknown ones', () => {
    expect(substitute('{{a}}-{{ b }}-{{c}}', { a: '1', b: '2' })).toBe('1-2-{{c}}');
  });

  it('findMissingVars returns unique missing names in order', () => {
    expect(
      findMissingVars(
        [
          { action: 'fill', target: '{{f}}', value: '{{x}}' },
          { action: 'goto', url: '{{x}}/{{baseUrl}}' },
        ],
        { baseUrl: 'u' },
      ),
    ).toEqual(['f', 'x']);
  });

  it('does not treat prototype keys as defined', () => {
    expect(findMissingVars([{ action: 'press', key: '{{toString}}' }], {})).toEqual(['toString']);
    expect(substitute('{{toString}}', {})).toBe('{{toString}}');
  });

  it('substituteStep replaces strings only, never the action', () => {
    expect(substituteStep({ action: 'wait', ms: 5 }, {})).toEqual({ action: 'wait', ms: 5 });
    expect(substituteStep({ action: 'fill', target: 'Email', value: '{{e}}' }, { e: 'a@b.com' })).toEqual({
      action: 'fill',
      target: 'Email',
      value: 'a@b.com',
    });
  });
});

describe('hasMalformedPlaceholder', () => {
  it('accepts plain text and well-formed placeholders', () => {
    expect(hasMalformedPlaceholder('hello')).toBe(false);
    expect(hasMalformedPlaceholder('{{email}} and {{ base.path }}')).toBe(false);
  });
  it('flags leftovers the {{var}} syntax cannot use', () => {
    expect(hasMalformedPlaceholder('{{ bad name }}')).toBe(true);
    expect(hasMalformedPlaceholder('{{}}')).toBe(true);
    expect(hasMalformedPlaceholder('a}}b')).toBe(true);
    expect(hasMalformedPlaceholder('{{email')).toBe(true);
  });
});

describe('secret confinement', () => {
  const keys = ['password'];

  it('allows a secret as a fill or select value', () => {
    expect(findSecretMisuse([
      { action: 'goto', url: 'login' },
      { action: 'fill', target: 'Password', value: '{{password}}' },
      { action: 'select', target: 'Pin', value: '{{ password }}' },
    ], keys)).toBeNull();
  });

  it('rejects a secret anywhere else, naming the step', () => {
    expect(findSecretMisuse([{ action: 'goto', url: 'login?p={{password}}' }], keys)).toBe(
      'Step 1: secret "password" can only be used as a fill or select value',
    );
    expect(findSecretMisuse([
      { action: 'goto', url: 'login' },
      { action: 'expectText', target: 'Email', value: '{{password}}' },
    ], keys)).toMatch(/^Step 2: /);
    expect(findSecretMisuse([{ action: 'fill', target: '{{password}}', value: 'x' }], keys)).toMatch(/^Step 1: /);
  });

  it('ignores shared variables with no secret of that name', () => {
    expect(findSecretMisuse([{ action: 'goto', url: '{{path}}' }], keys)).toBeNull();
  });

  it('tells whether a step uses a secret', () => {
    expect(usesSecret({ action: 'fill', target: 'Password', value: '{{password}}' }, keys)).toBe(true);
    expect(usesSecret({ action: 'fill', target: 'Email', value: '{{email}}' }, keys)).toBe(false);
  });

  it('compares origins, never matching opaque ones', () => {
    expect(sameOrigin('http://127.0.0.1:3000/login', 'http://127.0.0.1:3000/')).toBe(true);
    expect(sameOrigin('http://evil.test/login', 'http://127.0.0.1:3000/')).toBe(false);
    expect(sameOrigin('about:blank', 'http://127.0.0.1:3000/')).toBe(false);
    expect(sameOrigin('file:///a.html', 'file:///b/')).toBe(false);
  });
});
