import { describe, it, expect } from 'vitest';
import { withTrailingSlash } from './run.ts';

describe('withTrailingSlash', () => {
  it('adds a trailing slash', () => {
    expect(withTrailingSlash('https://app.com/staging')).toBe('https://app.com/staging/');
  });
  it('leaves slashed URLs unchanged', () => {
    expect(withTrailingSlash('https://app.com/staging/')).toBe('https://app.com/staging/');
  });
  it('keeps the base path for relative goto', () => {
    expect(new URL('login.html', withTrailingSlash('https://app.com/staging')).href).toBe(
      'https://app.com/staging/login.html',
    );
  });
});
