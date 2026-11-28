import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let forkError: Error | undefined;
const children: (EventEmitter & { postMessage: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> })[] = [];
vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      if (forkError) {
        const e = forkError;
        forkError = undefined;
        throw e;
      }
      const c = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
      children.push(c);
      return c;
    },
  },
}));

import { crawlUrl, createCrawlHost } from './crawl.ts';

const req = { baseUrl: 'http://127.0.0.1:3000/app', path: 'login' };

beforeEach(() => {
  children.length = 0;
});

describe('crawlUrl', () => {
  it('resolves a path against the base URL', () => {
    expect(crawlUrl('http://127.0.0.1:3000/app', 'login')).toBe('http://127.0.0.1:3000/app/login');
    expect(crawlUrl('http://127.0.0.1:3000/', '')).toBe('http://127.0.0.1:3000/');
  });
  it('rejects non-http(s) URLs', () => {
    expect(() => crawlUrl('http://127.0.0.1:3000/', 'file:///etc/passwd')).toThrow('Crawl URL must start with http:// or https://');
  });
});

describe('createCrawlHost', () => {
  it('sends a crawl request and resolves with the result', async () => {
    const host = createCrawlHost({ runnerPath: 'r' });
    const p = host.crawl(req);
    expect(children[0].postMessage).toHaveBeenCalledWith({ kind: 'crawl', url: 'http://127.0.0.1:3000/app/login', headless: true });
    children[0].emit('message', { type: 'crawled', snapshot: '- button "Go"', elements: ['Go button'] });
    await expect(p).resolves.toEqual({ snapshot: '- button "Go"', elements: ['Go button'] });
    expect(children[0].kill).toHaveBeenCalled();
  });

  it('rejects with the crawl error, and on a crash', async () => {
    const host = createCrawlHost({ runnerPath: 'r' });
    const a = host.crawl(req);
    children[0].emit('message', { type: 'crawlFailed', error: 'net::ERR_CONNECTION_REFUSED' });
    await expect(a).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
    const b = host.crawl(req);
    children[1].emit('exit', 3);
    await expect(b).rejects.toThrow('Crawler crashed (exit code 3)');
  });

  it('resets the in-progress flag when fork throws', async () => {
    const host = createCrawlHost({ runnerPath: 'r' });
    forkError = new Error('fork failed');
    await expect(host.crawl(req)).rejects.toThrow('fork failed');
    const b = host.crawl(req);
    children[0].emit('message', { type: 'crawled', snapshot: '', elements: [] });
    await expect(b).resolves.toEqual({ snapshot: '', elements: [] });
  });

  it('allows one crawl at a time and times out', async () => {
    const host = createCrawlHost({ runnerPath: 'r', timeoutMs: 20 });
    const a = host.crawl(req);
    await expect(host.crawl(req)).rejects.toThrow('A crawl is already in progress');
    await expect(a).rejects.toThrow('Crawl timed out');
    expect(children[0].kill).toHaveBeenCalled();
    const b = host.crawl(req);
    children[1].emit('message', { type: 'crawled', snapshot: '', elements: [] });
    await expect(b).resolves.toEqual({ snapshot: '', elements: [] });
  });
});
