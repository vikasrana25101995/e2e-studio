import { describe, it, expect } from 'vitest';
import { substitute, findMissingVars, substituteStep, hasMalformedPlaceholder } from './vars.ts';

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
