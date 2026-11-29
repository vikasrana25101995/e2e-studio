import { utilityProcess } from 'electron';

/**
 * Spec §7 "Download browser": Playwright's own installer, into PLAYWRIGHT_BROWSERS_PATH (set by main when packaged).
 * `entryPath` is dist/install-browser.cjs, which runs the download in-process (the RunAsNode fuse is off).
 */
export function createBrowserHost(opts: { entryPath: string }) {
  let active: Promise<void> | null = null;
  return {
    install(): Promise<void> {
      active ??= new Promise<void>((resolve, reject) => {
        const child = utilityProcess.fork(opts.entryPath, [], { stdio: ['ignore', 'ignore', 'pipe'], serviceName: 'Browser download' });
        let stderr = '';
        child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
        child.on('exit', (code) => {
          if (code === 0) return resolve();
          const last = stderr.trim().split('\n').pop();
          reject(new Error(`Browser download failed: ${last || `exit code ${code}`}`));
        });
      }).finally(() => {
        active = null;
      });
      return active;
    },
  };
}
