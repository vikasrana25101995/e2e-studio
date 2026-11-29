import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Child = EventEmitter & { stderr: EventEmitter; args: string[] };
const children: Child[] = [];
let forkError: Error | null = null;
vi.mock('electron', () => ({
  utilityProcess: {
    fork: (path: string, args: string[]) => {
      if (forkError) throw forkError;
      const c = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), args: [path, ...args] });
      children.push(c);
      return c;
    },
  },
}));

import { createBrowserHost } from './browser.ts';

beforeEach(() => {
  children.length = 0;
  forkError = null;
});

describe('createBrowserHost', () => {
  it('forks the in-process install entry and resolves on exit 0', async () => {
    const host = createBrowserHost({ entryPath: '/app/dist/install-browser.cjs' });
    const done = host.install();
    expect(children[0].args).toEqual(['/app/dist/install-browser.cjs']);
    children[0].emit('exit', 0);
    await expect(done).resolves.toBeUndefined();
  });

  it('shares one download between concurrent clicks', async () => {
    const host = createBrowserHost({ entryPath: '/app/dist/install-browser.cjs' });
    const a = host.install();
    const b = host.install();
    expect(children).toHaveLength(1);
    children[0].emit('exit', 0);
    await Promise.all([a, b]);
  });

  it('rejects with the last stderr line on failure, then allows a retry', async () => {
    const host = createBrowserHost({ entryPath: '/app/dist/install-browser.cjs' });
    const done = host.install();
    children[0].stderr.emit('data', Buffer.from('Downloading…\nError: getaddrinfo ENOTFOUND cdn\n'));
    children[0].emit('exit', 1);
    await expect(done).rejects.toThrow('Browser download failed: Error: getaddrinfo ENOTFOUND cdn');
    void host.install();
    expect(children).toHaveLength(2);
  });

  it('rejects when the utility process cannot start', async () => {
    forkError = new Error('spawn failed');
    const host = createBrowserHost({ entryPath: '/app/dist/install-browser.cjs' });
    await expect(host.install()).rejects.toThrow('spawn failed');
  });
});
