import type { Locator, Page } from 'playwright';
import { ROLE_WORDS } from '@e2e-studio/steps';

type Role = Parameters<Page['getByRole']>[0];

export type Candidate =
  | { kind: 'role'; role: Role; name: string }
  | { kind: 'label'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'css'; selector: string };

export function candidates(target: string): Candidate[] {
  const t = target.trim();
  const words = t.split(/\s+/);
  const role = ROLE_WORDS.get(words[words.length - 1].toLowerCase());
  const out: Candidate[] = [];
  if (role) out.push({ kind: 'role', role: role as Role, name: words.slice(0, -1).join(' ') });
  out.push({ kind: 'label', text: t }, { kind: 'text', text: t }, { kind: 'css', selector: t });
  return out;
}

export function describeCandidate(c: Candidate): string {
  switch (c.kind) {
    case 'role':
      return c.name ? `getByRole('${c.role}', { name: '${c.name}' })` : `getByRole('${c.role}')`;
    case 'label':
      return `getByLabel('${c.text}')`;
    case 'text':
      return `getByText('${c.text}')`;
    case 'css':
      return `locator('${c.selector}')`;
  }
}

function toLocator(page: Page, c: Candidate): Locator {
  switch (c.kind) {
    case 'role':
      return page.getByRole(c.role, c.name ? { name: c.name } : {});
    case 'label':
      return page.getByLabel(c.text);
    case 'text':
      return page.getByText(c.text);
    case 'css':
      return page.locator(c.selector);
  }
}

export async function findLocator(page: Page, target: string, timeoutMs: number): Promise<Locator | null> {
  const cands = candidates(target);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const c of cands) {
      const loc = toLocator(page, c).first();
      // Invalid CSS throws on count(); treat as "no match".
      if ((await loc.count().catch(() => 0)) > 0) return loc;
    }
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(100);
  }
}

export async function resolveTarget(page: Page, target: string, timeoutMs: number): Promise<Locator> {
  const loc = await findLocator(page, target, timeoutMs);
  if (!loc) {
    const tried = candidates(target).map(describeCandidate).join(', ');
    throw new Error(`Target "${target}" not found after ${timeoutMs}ms. Tried: ${tried}`);
  }
  return loc;
}
