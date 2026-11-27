import { join } from 'node:path';
import type { Page } from 'playwright';
import type { Step } from '@e2e-studio/steps';
import { findLocator, resolveTarget } from './target.ts';

export interface StepContext {
  baseUrl: string;
  timeoutMs: number;
  outDir: string;
  index: number;
}

export async function executeStep(page: Page, step: Step, ctx: StepContext): Promise<void> {
  const t = ctx.timeoutMs;
  switch (step.action) {
    case 'goto':
      await page.goto(new URL(step.url, ctx.baseUrl).href, { timeout: t });
      return;
    case 'click':
      await (await resolveTarget(page, step.target, t)).click({ timeout: t });
      return;
    case 'hover':
      await (await resolveTarget(page, step.target, t)).hover({ timeout: t });
      return;
    case 'fill':
      await (await resolveTarget(page, step.target, t)).fill(step.value, { timeout: t });
      return;
    case 'select':
      await (await resolveTarget(page, step.target, t)).selectOption(step.value, { timeout: t });
      return;
    case 'press':
      await page.keyboard.press(step.key);
      return;
    case 'expectVisible':
      await (await resolveTarget(page, step.target, t)).waitFor({ state: 'visible', timeout: t });
      return;
    case 'expectHidden': {
      const loc = await findLocator(page, step.target, 0);
      if (loc) await loc.waitFor({ state: 'hidden', timeout: t });
      return;
    }
    case 'expectText': {
      const loc = await resolveTarget(page, step.target, t);
      try {
        await loc.filter({ hasText: step.value }).waitFor({ timeout: t });
      } catch {
        const actual = ((await loc.textContent().catch(() => null)) ?? '').trim().slice(0, 200);
        throw new Error(`Expected "${step.target}" to contain "${step.value}", got "${actual}"`);
      }
      return;
    }
    case 'expectUrl': {
      const deadline = Date.now() + t;
      while (!page.url().includes(step.value)) {
        if (Date.now() >= deadline) throw new Error(`Expected URL to contain "${step.value}", got "${page.url()}"`);
        await page.waitForTimeout(100);
      }
      return;
    }
    case 'wait':
      await page.waitForTimeout(step.ms);
      return;
    case 'screenshot': {
      const name = (step.name ?? 'screenshot').replace(/[^\w-]+/g, '_');
      await page.screenshot({ path: join(ctx.outDir, `${ctx.index}-${name}.png`) });
      return;
    }
  }
}
