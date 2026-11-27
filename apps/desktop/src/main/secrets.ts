import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Cipher {
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

type Stored = Record<string, Record<string, string>>; // projectId -> name -> base64 ciphertext

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z0-9_.-]+$/;

export function createSecretStore(file: string, cipher: Cipher) {
  const load = (): Stored => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Stored;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
  };
  const save = (s: Stored) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
  };
  const checkProject = (projectId: unknown) => {
    if (typeof projectId !== 'string' || !UUID.test(projectId)) throw new Error('Invalid project id');
  };
  const checkName = (key: unknown) => {
    if (typeof key !== 'string' || !NAME.test(key)) throw new Error(`Invalid secret name "${String(key)}"`);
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
      if (typeof value !== 'string') throw new Error('Secret value must be a string');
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
