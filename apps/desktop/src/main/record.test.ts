import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Child = EventEmitter & { stderr: EventEmitter; kill: ReturnType<typeof vi.fn>; args: string[] };
const children: Child[] = [];
vi.mock('electron', () => ({
  utilityProcess: {
    fork: (_path: string, args: string[]) => {
      const c = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: vi.fn(), args });
      children.push(c);
      return c;
    },
  },
}));

import { NO_BROWSER } from '@e2e-studio/steps';
import { codegenArgs, createRecordHost } from './record.ts';

const SOURCE = [
  "await page.goto('http://127.0.0.1:3000/login');",
  "await page.getByLabel('Password').fill('hunter2');",
].join('\n');
let tmpDir: string;

const nextChild = async (n: number) => {
  await vi.waitFor(() => expect(children.length).toBeGreaterThanOrEqual(n));
  return children[n - 1];
};
const outFile = (c: Child) => c.args[c.args.indexOf('-o') + 1];

beforeEach(async () => {
  children.length = 0;
  delete process.env.E2E_BROWSER_CHANNEL;
  tmpDir = await mkdtemp(join(tmpdir(), 'rec-test-'));
});

describe('codegenArgs', () => {
  it('builds the codegen command line', () => {
    expect(codegenArgs('http://x/', '/t/o.js')).toEqual(['codegen', '--target', 'javascript', '-o', '/t/o.js', 'http://x/']);
    expect(codegenArgs('http://x/', '/t/o.js', 'chrome')).toEqual(['codegen', '--target', 'javascript', '-o', '/t/o.js', '--channel', 'chrome', 'http://x/']);
  });
});

describe('createRecordHost', () => {
  it('parses the recording relative to the base URL, masks passwords and removes the temp file', async () => {
    const host = createRecordHost({ cliPath: () => 'cli.js', tmpDir });
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    const c = await nextChild(1);
    await writeFile(outFile(c), SOURCE);
    c.emit('exit', 0);
    const r = await p;
    expect(r.steps).toEqual([
      { action: 'goto', url: 'login' },
      { action: 'fill', target: 'Password', value: '{{password}}' },
    ]);
    expect(r.warnings).toHaveLength(1);
    expect(await readdir(tmpDir)).toEqual([]);
  });

  it('retries with installed Chrome when the bundled browser is missing', async () => {
    const host = createRecordHost({ cliPath: () => 'cli.js', tmpDir });
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    const first = await nextChild(1);
    first.stderr.emit('data', Buffer.from("browserType.launch: Executable doesn't exist at /x\n"));
    first.emit('exit', 1);
    const second = await nextChild(2);
    expect(second.args).toContain('--channel');
    second.emit('exit', 0);
    await expect(p).resolves.toEqual({ steps: [], warnings: [] });
  });

  it('reports NO_BROWSER when neither bundled Chromium nor Chrome exists', async () => {
    const host = createRecordHost({ cliPath: () => 'cli.js', tmpDir });
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    const first = await nextChild(1);
    first.stderr.emit('data', Buffer.from("browserType.launch: Executable doesn't exist at /x\n"));
    first.emit('exit', 1);
    const second = await nextChild(2);
    second.stderr.emit('data', Buffer.from("Chromium distribution 'chrome' is not found\n"));
    second.emit('exit', 1);
    await expect(p).rejects.toThrow(NO_BROWSER);
  });

  it('reports other failures and allows one recording at a time', async () => {
    const host = createRecordHost({ cliPath: () => 'cli.js', tmpDir });
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    await expect(host.record({ baseUrl: 'http://127.0.0.1:3000/' })).rejects.toThrow('A recording is already in progress');
    const c = await nextChild(1);
    c.stderr.emit('data', Buffer.from('Error: something broke\nstack\n'));
    c.emit('exit', 2);
    await expect(p).rejects.toThrow('Recorder failed: Error: something broke');
    expect(children).toHaveLength(1);
  });

  it('rejects with a clear message when playwright cannot be resolved, and resets', async () => {
    let fail = true;
    const host = createRecordHost({ cliPath: () => { if (fail) throw new Error('Cannot find module'); return 'cli.js'; }, tmpDir });
    await expect(host.record({ baseUrl: 'http://127.0.0.1:3000/' })).rejects.toThrow('Recorder unavailable: Playwright could not be found');
    expect(await readdir(tmpDir)).toEqual([]);
    fail = false;
    const p = host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    (await nextChild(1)).emit('exit', 0);
    await expect(p).resolves.toBeDefined();
  });

  it('reads a fixture instead of launching codegen when given one', async () => {
    const fixture = join(tmpDir, 'fixture.js');
    await writeFile(fixture, SOURCE);
    const host = createRecordHost({ cliPath: () => 'cli.js', tmpDir, fixture });
    const r = await host.record({ baseUrl: 'http://127.0.0.1:3000/' });
    expect(r.steps[0]).toEqual({ action: 'goto', url: 'login' });
    expect(children).toHaveLength(0);
  });

  it('rejects a non-http base URL', async () => {
    const host = createRecordHost({ cliPath: () => 'cli.js', tmpDir });
    await expect(host.record({ baseUrl: 'file:///etc' })).rejects.toThrow();
  });
});
