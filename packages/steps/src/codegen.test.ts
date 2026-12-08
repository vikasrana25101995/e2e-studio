import { describe, it, expect } from 'vitest';
import { parseCodegen, toPlaywright } from './codegen.ts';
import type { Step } from './schema.ts';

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
  it('maps known codegen lines to steps and masks typed passwords', () => {
    const { steps } = parseCodegen(SAMPLE);
    expect(steps).toEqual([
      { action: 'goto', url: 'http://localhost:3000/login' },
      { action: 'fill', target: 'Email textbox', value: 'a@b.com' },
      { action: 'fill', target: 'Password', value: '{{password}}' },
      { action: 'press', key: 'Enter' },
      { action: 'click', target: 'Log in button' },
      { action: 'expectText', target: 'heading', value: 'Welcome' },
      { action: 'expectVisible', target: '#toast' },
      { action: 'expectUrl', value: 'http://localhost:3000/dashboard' },
    ]);
  });

  it('warns on unsupported lines with line numbers, then on masked values', () => {
    const { warnings } = parseCodegen(SAMPLE);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/^Line 14: .*first\(\)/);
    expect(warnings[1]).toMatch(/^Line 15: .*getByPlaceholder/);
    expect(warnings[2]).toBe(
      'Step 3: replaced the typed value for "Password" with {{password}}. Add a secret named "password" before running.',
    );
  });

  it('masks key, card and cvc style targets but not ordinary fields', () => {
    const src = (label: string) => `await page.getByLabel('${label}').fill('x');`;
    const fill = (label: string) => parseCodegen(src(label)).steps[0];
    expect(fill('API key')).toEqual({ action: 'fill', target: 'API key', value: '{{api_key}}' });
    expect(fill('Card number')).toEqual({ action: 'fill', target: 'Card number', value: '{{card_number}}' });
    expect(fill('CVC')).toEqual({ action: 'fill', target: 'CVC', value: '{{cvc}}' });
    expect(fill('Shipping address')).toEqual({ action: 'fill', target: 'Shipping address', value: 'x' });
  });

  it('warns on non-boilerplate lines that are not page or expect calls', () => {
    const src = SAMPLE.replace(
      "  await page.goto('http://localhost:3000/login');",
      "  page.once('dialog', dialog => {\n    dialog.dismiss().catch(() => {});\n  });\n  await page.goto('http://localhost:3000/login');",
    );
    const { warnings } = parseCodegen(src);
    expect(warnings[0]).toBe("Line 9: page.once('dialog', dialog => {");
    expect(warnings[1]).toBe('Line 10: dialog.dismiss().catch(() => {});');
    expect(warnings[2]).toMatch(/^Line 17: .*first\(\)/);
  });

  it('makes URLs relative to the base URL', () => {
    const { steps } = parseCodegen(SAMPLE, { baseUrl: 'http://localhost:3000' });
    expect(steps[0]).toEqual({ action: 'goto', url: 'login' });
    expect(steps.at(-1)).toEqual({ action: 'expectUrl', value: 'dashboard' });
  });

  it('keeps other origins absolute and maps the base itself to ./', () => {
    const src = [
      "await page.goto('http://localhost:3000/');",
      "await page.goto('https://other.example/x');",
      "await expect(page).toHaveURL('http://localhost:3000/');",
    ].join('\n');
    expect(parseCodegen(src, { baseUrl: 'http://localhost:3000/' }).steps).toEqual([
      { action: 'goto', url: './' },
      { action: 'goto', url: 'https://other.example/x' },
      { action: 'expectUrl', value: 'http://localhost:3000/' },
    ]);
  });

  it('derives the placeholder name from the target and keeps existing placeholders', () => {
    const src = [
      "await page.getByRole('textbox', { name: 'Confirm password' }).fill('x');",
      "await page.getByLabel('API token').fill('{{api_token}}');",
      "await page.locator('#pin').fill('1234');",
    ].join('\n');
    const { steps, warnings } = parseCodegen(src);
    expect(steps).toEqual([
      { action: 'fill', target: 'Confirm password textbox', value: '{{confirm_password}}' },
      { action: 'fill', target: 'API token', value: '{{api_token}}' },
      { action: 'fill', target: '#pin', value: '{{pin}}' },
    ]);
    expect(warnings).toHaveLength(2);
  });

  it('reads a @playwright/test file and takes the title from test()', () => {
    const src = [
      "import { test, expect } from '@playwright/test';",
      '',
      "test('User can sign in', async ({ page }) => {",
      "  await page.goto('http://localhost:3000/login');",
      "  await page.getByRole('button', { name: 'Login' }).click();",
      '});',
    ].join('\n');
    expect(parseCodegen(src, { baseUrl: 'http://localhost:3000' })).toEqual({
      steps: [{ action: 'goto', url: 'login' }, { action: 'click', target: 'Login button' }],
      warnings: [],
      title: 'User can sign in',
    });
  });
});

describe('toPlaywright', () => {
  const steps: Step[] = [
    { action: 'goto', url: 'welcome?token={{admin_token}}' },
    { action: 'expectVisible', target: '[data-testid="activities-page"]' },
    { action: 'expectUrl', value: 'clients/activities' },
    { action: 'click', target: 'MY ACCOUNT button' },
    { action: 'fill', target: 'Email textbox', value: "it's me" },
    { action: 'select', target: 'Country combobox', value: 'India' },
    { action: 'hover', target: 'li#jobs' },
    { action: 'expectText', target: 'Welcome', value: 'Ajit' },
    { action: 'expectHidden', target: 'Loading' },
    { action: 'click', target: 'button' },
  ];

  it('pastes back into the same steps', () => {
    const code = toPlaywright({ title: "Ajit's dashboard", steps });
    const back = parseCodegen(code);
    expect(back.warnings).toEqual([]);
    expect(back.title).toBe("Ajit's dashboard");
    expect(back.steps).toEqual(steps);
  });

  it('writes locators, keys, waits and screenshots as Playwright calls', () => {
    const code = toPlaywright({
      title: 'T',
      steps: [
        { action: 'click', target: 'Log in button' },
        { action: 'click', target: '[data-testid="x"]' },
        { action: 'click', target: 'Remember me' },
        { action: 'press', key: 'Enter' },
        { action: 'wait', ms: 500 },
        { action: 'screenshot', name: 'home' },
      ],
    });
    expect(code).toContain(`await page.getByRole('button', { name: 'Log in' }).click();`);
    expect(code).toContain(`await page.locator('[data-testid="x"]').click();`);
    expect(code).toContain(`await page.getByText('Remember me').click();`);
    expect(code).toContain(`await page.keyboard.press('Enter');`);
    expect(code).toContain(`await page.waitForTimeout(500);`);
    expect(code).toContain(`await page.screenshot({ path: 'home.png' });`);
  });
});
