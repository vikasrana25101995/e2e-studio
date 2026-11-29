// Utility-process entry for "Download browser" (bundled to dist/install-browser.cjs).
import { installChromium } from './installBrowser.ts';

installChromium(require).then(
  () => process.exit(0),
  (e: unknown) => {
    // One line, no stack frames: the host shows the last stderr line ("Failed to download … caused by Error: …").
    const message = (e instanceof Error ? e.message : String(e)).split('\n').filter((l) => l.trim() && !/^\s+at /.test(l));
    process.stderr.write(`\n${message.join(' ')}\n`);
    process.exit(1);
  },
);
