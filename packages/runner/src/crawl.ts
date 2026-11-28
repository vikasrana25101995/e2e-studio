import { ROLE_TO_WORD } from '@e2e-studio/steps';
import { launchBrowser } from './run.ts';

/** The generate-tests Edge Function rejects longer input. */
export const MAX_SNAPSHOT = 100_000;

const LINE = /^\s*- ([a-z]+) "((?:[^"\\]|\\.)*)"/;

export function elementsFromSnapshot(snapshot: string): string[] {
  const out = new Set<string>();
  for (const line of snapshot.split('\n')) {
    const m = LINE.exec(line);
    const word = m ? ROLE_TO_WORD.get(m[1]) : undefined;
    if (m && word && m[2]) out.add(`${m[2].replace(/\\(.)/g, '$1')} ${word}`);
  }
  return [...out];
}

export interface CrawlResult { snapshot: string; elements: string[] }

export async function crawlPage(url: string, opts: { headless?: boolean; timeoutMs?: number } = {}): Promise<CrawlResult> {
  const browser = await launchBrowser(opts.headless ?? true);
  try {
    const page = await browser.newPage();
    await page.goto(url, { timeout: opts.timeoutMs ?? 30_000 });
    const snapshot = (await page.locator('body').ariaSnapshot()).slice(0, MAX_SNAPSHOT);
    return { snapshot, elements: elementsFromSnapshot(snapshot) };
  } finally {
    await browser.close();
  }
}
