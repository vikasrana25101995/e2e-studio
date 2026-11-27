import { describe, it, expect } from 'vitest';
import { parseCodegen } from './codegen.ts';

const SAMPLE = `const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({
    headless: false
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('http://localhost:3000/login');
  await page.getByRole('textbox', { name: 'Email' }).fill('a@b.com');
  await page.getByLabel('Password').fill('it\\'s secret');
  await page.getByLabel('Password').press('Enter');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.getByText('Remember me').first().click();
  await page.getByPlaceholder('Search').fill('abc');
  await expect(page.getByRole('heading')).toContainText('Welcome');
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page).toHaveURL('http://localhost:3000/dashboard');

  // ---------------------
  await context.close();
  await browser.close();
})();`;

describe('parseCodegen', () => {
  it('maps known codegen lines to steps', () => {
    const { steps } = parseCodegen(SAMPLE);
    expect(steps).toEqual([
      { action: 'goto', url: 'http://localhost:3000/login' },
      { action: 'fill', target: 'Email textbox', value: 'a@b.com' },
      { action: 'fill', target: 'Password', value: "it's secret" },
      { action: 'press', key: 'Enter' },
      { action: 'click', target: 'Log in button' },
      { action: 'expectText', target: 'heading', value: 'Welcome' },
      { action: 'expectVisible', target: '#toast' },
      { action: 'expectUrl', value: 'http://localhost:3000/dashboard' },
    ]);
  });

  it('warns on unsupported lines with line numbers', () => {
    const { warnings } = parseCodegen(SAMPLE);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^Line 14: .*first\(\)/);
    expect(warnings[1]).toMatch(/^Line 15: .*getByPlaceholder/);
  });
});
