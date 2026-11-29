import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
};
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs', external: ['electron', 'playwright', 'playwright-core'] });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' });
// Playwright stays external: it ships browsers/drivers resolved from node_modules at runtime.
await build({
  ...common,
  entryPoints: ['src/runner/entry.ts'],
  outfile: 'dist/runner.cjs',
  external: ['electron', 'playwright', 'playwright-core'],
});
// "Download browser": Playwright's installer run in-process (see installBrowser.ts).
await build({
  ...common,
  entryPoints: ['src/main/installBrowserEntry.ts'],
  outfile: 'dist/install-browser.cjs',
  external: ['electron', 'playwright', 'playwright-core'],
});
