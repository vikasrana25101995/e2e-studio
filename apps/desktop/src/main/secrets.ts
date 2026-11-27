import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Cipher {
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

type Stored = Record<string, Record<string, string>>; // projectId -> name -> base64 ciphertext

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z0-9_.-]+$/;

export function createSecretStore(file: string, cipher: Cipher) {
  const unreadable = (why: string) => new Error(`Secrets file ${file} is unreadable: ${why}`);
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const load = (): Stored => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw unreadable(e instanceof Error ? e.message : String(e));
    }
    if (!isObj(parsed) || !Object.values(parsed).every((p) => isObj(p) && Object.values(p).every((v) => typeof v === 'string'))) {
      throw unreadable('unexpected format');
    }
    return parsed as Stored;
  };
  const save = (s: Stored) => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  };
  const checkProject = (projectId: unknown) => {
    if (typeof projectId !== 'string' || !UUID.test(projectId)) throw new Error('Invalid project id');
  };
  const checkName = (key: unknown) => {
    if (typeof key !== 'string' || key.length > 128 || !NAME.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error(`Invalid secret name "${String(key)}"`);
  };

  return {
    list(projectId: string): string[] {
      checkProject(projectId);
      return Object.keys(load()[projectId] ?? {}).sort();
    },
    get(projectId: string): Record<string, string> {
      checkProject(projectId);
      const entries = Object.entries(load()[projectId] ?? {});
      return Object.fromEntries(entries.map(([k, v]) => [k, cipher.decrypt(Buffer.from(v, 'base64'))]));
    },
    set(projectId: string, key: string, value: string): void {
      checkProject(projectId);
      checkName(key);
      if (typeof value !== 'string' || value.length > 65536) throw new Error('Secret value must be a string of at most 64 KiB');
      const s = load();
      (s[projectId] ??= {})[key] = cipher.encrypt(value).toString('base64');
      save(s);
    },
    remove(projectId: string, key: string): void {
      checkProject(projectId);
      checkName(key);
      const s = load();
      if (s[projectId]) {
        delete s[projectId][key];
        save(s);
      }
    },
  };
}
