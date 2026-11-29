import childProcess from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installChromium, shimOopFork } from './installBrowser.ts';

const req = createRequire(import.meta.url);
const realFork = childProcess.fork;
afterEach(() => {
  childProcess.fork = realFork;
});

// Stands in for playwright-core/lib/entry/oopBrowserDownload.js: same name, same process.* protocol.
const oopDir = mkdtempSync(join(tmpdir(), 'oop-'));
const oopPath = join(oopDir, 'oopBrowserDownload.js');
writeFileSync(
  oopPath,
  `process.on('message', (m) => {
    process.send({ method: 'log', params: { message: 'got ' + m.method } });
    if (m.method === 'download') process.exit(0);
    if (m.method === 'fail') { console.error(new Error('Download failed: boom')); process.exit(1); }
  });`,
);

describe('shimOopFork', () => {
  it('passes other forks to the original fork', () => {
    const original = vi.fn(() => 'real child');
    childProcess.fork = original as unknown as typeof childProcess.fork;
    shimOopFork(req);
    expect(childProcess.fork('/x/other.js', ['a'])).toBe('real child');
    expect(original).toHaveBeenCalledWith('/x/other.js', ['a']);
  });

  it('runs the oop downloader in-process and relays messages both ways', async () => {
    const original = vi.fn();
    childProcess.fork = original as unknown as typeof childProcess.fork;
    shimOopFork(req);
    const child = childProcess.fork(oopPath);
    expect(original).not.toHaveBeenCalled();
    const messages: unknown[] = [];
    child.on('message', (m) => messages.push(m));
    const exited = once(child, 'exit');
    child.send({ method: 'download', params: {} });
    expect(await exited).toEqual([0, null]);
    await new Promise((r) => setImmediate(r));
    expect(messages).toEqual([{ method: 'log', params: { message: 'got download' } }]);
  });

  it('reports a logged failure as the child error', async () => {
    childProcess.fork = vi.fn() as unknown as typeof childProcess.fork;
    shimOopFork(req);
    const child = childProcess.fork(oopPath);
    const errored = once(child, 'error');
    child.send({ method: 'fail' });
    const [error] = await errored;
    expect((error as Error).message).toBe('Download failed: boom');
  });
});

describe('installChromium', () => {
  it('runs the real Playwright install through the shim and fails fast on a 404 host', async () => {
    const server = createServer((_q, res) => res.writeHead(404).end('nope'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    process.env.PLAYWRIGHT_DOWNLOAD_HOST = `http://127.0.0.1:${port}`;
    process.env.PLAYWRIGHT_BROWSERS_PATH = mkdtempSync(join(tmpdir(), 'pw-browsers-'));
    // A fixed platform Playwright 1.65 has Chromium builds for, so the run does not depend on the host OS (e.g. macOS 13).
    process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = 'ubuntu24.04-x64';
    childProcess.fork = (() => {
      throw new Error('real fork attempted');
    }) as unknown as typeof childProcess.fork;
    try {
      const started = Date.now();
      await expect(installChromium(req)).rejects.toThrow(/Download failed: server returned code 404/);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(childProcess.fork).not.toBe(realFork); // the shim restored the throwing fork it wrapped
    } finally {
      server.close();
      delete process.env.PLAYWRIGHT_DOWNLOAD_HOST;
      delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      delete process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE;
    }
  });
});
