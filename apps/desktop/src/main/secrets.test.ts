import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSecretStore, type Cipher } from './secrets.ts';

const cipher: Cipher = {
  encrypt: (s) => Buffer.from([...s].reverse().join(''), 'utf8'),
  decrypt: (b) => [...b.toString('utf8')].reverse().join(''),
};
const P1 = crypto.randomUUID();
const P2 = crypto.randomUUID();
const fileIn = () => join(mkdtempSync(join(tmpdir(), 'secrets-')), 'secrets.json');

describe('secret store', () => {
  it('stores values encrypted and lists names only', () => {
    const file = fileIn();
    const store = createSecretStore(file, cipher);
    store.set(P1, 'password', 'hunter2');
    store.set(P1, 'api.token', 'abc');
    expect(store.list(P1)).toEqual(['api.token', 'password']);
    expect(store.get(P1)).toEqual({ password: 'hunter2', 'api.token': 'abc' });
    expect(readFileSync(file, 'utf8')).not.toContain('hunter2');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('persists across instances and keeps projects apart', () => {
    const file = fileIn();
    createSecretStore(file, cipher).set(P1, 'k', 'v');
    const again = createSecretStore(file, cipher);
    expect(again.get(P1)).toEqual({ k: 'v' });
    expect(again.list(P2)).toEqual([]);
  });

  it('removes a secret', () => {
    const store = createSecretStore(fileIn(), cipher);
    store.set(P1, 'k', 'v');
    store.remove(P1, 'k');
    expect(store.list(P1)).toEqual([]);
  });

  it('rejects bad names, non-uuid projects and non-string values', () => {
    const store = createSecretStore(fileIn(), cipher);
    expect(() => store.set(P1, 'has space', 'v')).toThrow();
    expect(() => store.set('__proto__', 'k', 'v')).toThrow();
    expect(() => store.set(P1, '__proto__', 'v')).toThrow();
    expect(() => store.set(P1, 'constructor', 'v')).toThrow();
    expect(() => store.set(P1, 'a'.repeat(129), 'v')).toThrow();
    expect(() => store.set(P1, 'k', 'x'.repeat(65537))).toThrow();
    expect(() => store.set(P1, 'k', 42 as unknown as string)).toThrow();
    expect(({} as Record<string, unknown>).k).toBeUndefined();
  });

  it('forces 0600 on a pre-existing wider file', () => {
    const file = fileIn();
    writeFileSync(file, '{}', { mode: 0o644 });
    chmodSync(file, 0o644);
    createSecretStore(file, cipher).set(P1, 'k', 'v');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('gives clear errors for corrupt or wrong-shape files without touching them', () => {
    const file = fileIn();
    writeFileSync(file, '{not json');
    const store = createSecretStore(file, cipher);
    expect(() => store.set(P1, 'k', 'v')).toThrow('is unreadable');
    expect(readFileSync(file, 'utf8')).toBe('{not json');
    writeFileSync(file, JSON.stringify({ [P1]: 'str' }));
    expect(() => store.list(P1)).toThrow('unexpected format');
  });
});
