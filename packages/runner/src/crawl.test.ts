import { describe, expect, it } from 'vitest';
import { crawlPage, elementsFromSnapshot, MAX_SNAPSHOT } from './crawl.ts';

const fixtures = new URL('../test/fixtures/', import.meta.url).href;

describe('elementsFromSnapshot', () => {
  it('turns role + name lines into targets, once each, in order', () => {
    const snapshot = [
      '- heading "Welcome" [level=1]',
      '- text: Email',
      '- textbox "Email"',
      '- button "Say \\"hi\\""',
      '- link "Pricing":',
      '  - /url: /pricing',
      '- button "Say \\"hi\\""',
      '- paragraph: hello',
      '- button ""',
    ].join('\n');
    expect(elementsFromSnapshot(snapshot)).toEqual(['Welcome heading', 'Email textbox', 'Say "hi" button', 'Pricing link']);
  });
});

describe('crawlPage', () => {
  it('snapshots a real page and lists its elements', async () => {
    const r = await crawlPage(fixtures + 'login.html');
    expect(r.snapshot).toContain('button "Login"');
    expect(r.elements).toEqual(expect.arrayContaining(['Email textbox', 'Login button']));
    expect(r.snapshot.length).toBeLessThanOrEqual(MAX_SNAPSHOT);
  });
});
