import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { utilityProcess } from 'electron';
import { z } from 'zod';
import { parseCodegen, type Step } from '@e2e-studio/steps';

export const RecordRequestSchema = z.object({ baseUrl: z.url({ protocol: /^https?$/ }) });
export type RecordStart = z.infer<typeof RecordRequestSchema>;
export interface Recording { steps: Step[]; warnings: string[] }

// Same signal as the runner's launchBrowser fallback (packages/runner/src/run.ts); kept here so main never loads playwright.
const MISSING_BROWSER = /Executable doesn't exist|does not support/i;

export const codegenArgs = (baseUrl: string, outFile: string, channel?: string) => [
  'codegen', '--target', 'javascript', '-o', outFile, ...(channel ? ['--channel', channel] : []), baseUrl,
];

function runCodegen(cliPath: string, args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = utilityProcess.fork(cliPath, args, { stdio: 'pipe', serviceName: 'Playwright recorder' });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('exit', (code) => resolve({ code, stderr }));
  });
}

export function createRecordHost(opts: { cliPath: string; tmpDir: string; fixture?: string }) {
  let active = false;
  return {
    async record(raw: unknown): Promise<Recording> {
      const { baseUrl } = RecordRequestSchema.parse(raw);
      if (active) throw new Error('A recording is already in progress');
      active = true;
      // The recording may hold typed passwords: it lives only in this temp dir and is deleted below.
      const dir = await mkdtemp(join(opts.tmpDir, 'e2e-record-')).catch((e) => {
        active = false;
        throw e;
      });
      try {
        let source: string;
        if (opts.fixture) {
          source = await readFile(opts.fixture, 'utf8');
        } else {
          const out = join(dir, 'recording.js');
          const channel = process.env.E2E_BROWSER_CHANNEL;
          let r = await runCodegen(opts.cliPath, codegenArgs(baseUrl, out, channel));
          if (r.code !== 0 && !channel && MISSING_BROWSER.test(r.stderr)) {
            r = await runCodegen(opts.cliPath, codegenArgs(baseUrl, out, 'chrome'));
          }
          if (r.code !== 0) throw new Error(`Recorder failed: ${r.stderr.trim().split('\n')[0] || `exit code ${r.code}`}`);
          source = await readFile(out, 'utf8').catch(() => '');
        }
        return parseCodegen(source, { baseUrl });
      } finally {
        active = false;
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
