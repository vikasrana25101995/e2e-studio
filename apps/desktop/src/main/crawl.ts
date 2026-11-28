import { utilityProcess } from 'electron';
import { z } from 'zod';
import type { CrawlEvent, CrawlRequest, CrawlResult } from '@e2e-studio/runner';

export const CrawlRequestSchema = z.object({ baseUrl: z.url({ protocol: /^https?$/ }), path: z.string().max(2000) });
export type CrawlStart = z.infer<typeof CrawlRequestSchema>;

export function crawlUrl(baseUrl: string, path: string): string {
  const u = new URL(path, baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Crawl URL must start with http:// or https://');
  return u.href;
}

export function createCrawlHost(opts: { runnerPath: string; timeoutMs?: number }) {
  let active = false;
  return {
    crawl(raw: unknown): Promise<CrawlResult> {
      const req = CrawlRequestSchema.parse(raw);
      const url = crawlUrl(req.baseUrl, req.path);
      if (active) return Promise.reject(new Error('A crawl is already in progress'));
      active = true;
      return new Promise<CrawlResult>((resolve, reject) => {
        let settled = false;
        let child: ReturnType<typeof utilityProcess.fork>;
        try {
          child = utilityProcess.fork(opts.runnerPath, [], { serviceName: 'E2E crawler' });
        } catch (err) {
          active = false;
          reject(err);
          return;
        }
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          active = false;
          clearTimeout(timer);
          child.kill();
          fn();
        };
        const timer = setTimeout(() => settle(() => reject(new Error('Crawl timed out'))), opts.timeoutMs ?? 60_000);
        child.on('message', (e: CrawlEvent) =>
          settle(() =>
            e.type === 'crawled' ? resolve({ snapshot: e.snapshot, elements: e.elements }) : reject(new Error(e.error)),
          ),
        );
        child.on('exit', (code) => settle(() => reject(new Error(`Crawler crashed (exit code ${code})`))));
        try {
          const msg: CrawlRequest = { kind: 'crawl', url, headless: true };
          child.postMessage(msg);
        } catch (err) {
          settle(() => reject(err));
        }
      });
    },
  };
}
