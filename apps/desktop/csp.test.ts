import { describe, expect, it } from 'vitest';
import { cspFor } from './csp.ts';

describe('cspFor', () => {
  it('allows only the configured Supabase origin, over http and ws', () => {
    expect(cspFor('http://127.0.0.1:54321')).toContain("connect-src 'self' http://127.0.0.1:54321 ws://127.0.0.1:54321");
    expect(cspFor('http://127.0.0.1:54321')).toContain("img-src 'self' data: blob: http://127.0.0.1:54321");
  });

  it('uses wss for an https project and drops any path', () => {
    const csp = cspFor('https://abc.supabase.co/');
    expect(csp).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co");
    expect(csp).not.toContain('*');
  });

  it('locks down objects, base URLs and form posts', () => {
    const csp = cspFor('https://abc.supabase.co');
    for (const d of ["object-src 'none'", "base-uri 'none'", "form-action 'none'", "default-src 'self'", "script-src 'self'"]) {
      expect(csp).toContain(d);
    }
  });

  it('refuses a non-http URL', () => {
    expect(() => cspFor('ftp://x')).toThrow('VITE_SUPABASE_URL must be an http(s) URL');
  });
});
