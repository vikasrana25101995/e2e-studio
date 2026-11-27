import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { TestCaseSchema, describeStep, type Vars } from '@e2e-studio/steps';
import { runTest } from './run.ts';

const USAGE = 'Usage: e2e <test.json> [--base-url URL] [--headed] [--var k=v ...] [--out dir]';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'base-url': { type: 'string' },
    headed: { type: 'boolean', default: false },
    var: { type: 'string', multiple: true, default: [] },
    out: { type: 'string', default: 'runs/latest' },
  },
});

const file = positionals[0];
if (!file) {
  console.error(USAGE);
  process.exit(2);
}

const vars: Vars = {};
for (const kv of values.var ?? []) {
  const i = kv.indexOf('=');
  if (i < 1) {
    console.error(`Bad --var "${kv}", expected key=value\n${USAGE}`);
    process.exit(2);
  }
  vars[kv.slice(0, i)] = kv.slice(i + 1);
}

const test = TestCaseSchema.parse(JSON.parse(await readFile(file, 'utf8')));
const baseUrl = values['base-url'] ?? pathToFileURL(dirname(resolve(file)) + '/').href;

const result = await runTest(test, {
  baseUrl,
  vars,
  headless: !values.headed,
  outDir: resolve(values.out ?? 'runs/latest'),
  onStep: (r) => {
    const mark = r.status === 'passed' ? '✓' : '✗';
    const err = r.error ? ` — ${r.error}` : '';
    console.log(`${mark} ${r.index + 1}. ${describeStep(test.steps[r.index])}${err}`);
    if (r.screenshotPath) console.log(`  screenshot: ${r.screenshotPath}`);
  },
});

console.log(result.status === 'passed' ? `PASSED in ${result.durationMs}ms` : `FAILED: ${result.error}`);
process.exit(result.status === 'passed' ? 0 : 1);
