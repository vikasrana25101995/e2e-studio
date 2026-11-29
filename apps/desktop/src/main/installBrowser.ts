import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';

type Listener = (...args: unknown[]) => void;
type FakeChild = EventEmitter & { send(msg: unknown): boolean; kill(signal?: string): boolean };

const OOP_ENTRY = 'oopBrowserDownload.js';

// ponytail: tied to Playwright internals (1.65): registry.install forks lib/entry/oopBrowserDownload.js and
// speaks {method:'download'} in, {method:'log'|'progress'} out via process.send, then process.exit(code).
// The RunAsNode fuse is off, so a real fork of the app binary cannot run it; we run that module in this
// process instead. Recheck the file name and message protocol on every Playwright upgrade.
// One download at a time (Playwright installs executables sequentially).
/** Routes forks of Playwright's out-of-process downloader into this process; other forks pass through. Returns an undo. */
export function shimOopFork(req: NodeJS.Require): () => void {
  const original = childProcess.fork;
  childProcess.fork = ((modulePath: string | URL, ...rest: unknown[]) =>
    String(modulePath).endsWith(OOP_ENTRY)
      ? inProcessChild(req, String(modulePath))
      : (original as (...a: unknown[]) => unknown)(modulePath, ...rest)) as typeof childProcess.fork;
  return () => {
    childProcess.fork = original;
  };
}

function inProcessChild(req: NodeJS.Require, modulePath: string): FakeChild {
  const toModule: Record<'message' | 'disconnect', Listener[]> = { message: [], disconnect: [] };
  const child = new EventEmitter() as FakeChild;
  let exited = false;
  let lastError: unknown;
  const emitExit = (code: number | null, signal: string | null) => {
    if (exited) return;
    exited = true;
    // A failure the module logged before exiting carries the real reason ("server returned code 404");
    // Playwright treats a child 'error' as that attempt's error.
    setImmediate(() => (code && lastError instanceof Error ? child.emit('error', lastError) : child.emit('exit', code, signal)));
  };

  // The module's process.on('message'|'disconnect') listeners become the fake child's inbox.
  const on = process.on;
  process.on = ((event: string, fn: Listener) =>
    event === 'message' || event === 'disconnect' ? (toModule[event].push(fn), process) : on.call(process, event, fn)) as typeof process.on;
  try {
    delete req.cache[req.resolve(modulePath)];
    req(modulePath);
  } finally {
    process.on = on;
  }

  // While it runs, its process.send / process.exit / console.error belong to the fake child.
  const saved = { send: process.send, exit: process.exit, error: console.error };
  process.send = ((msg: unknown) => (setImmediate(() => child.emit('message', msg)), true)) as typeof process.send;
  process.exit = ((code?: number) => {
    Object.assign(process, { send: saved.send, exit: saved.exit });
    console.error = saved.error;
    emitExit(code ?? 0, null);
  }) as typeof process.exit;
  console.error = (...args: unknown[]) => {
    lastError = args.find((a) => a instanceof Error) ?? lastError;
    saved.error(...args);
  };

  child.send = (msg) => (setImmediate(() => toModule.message.forEach((fn) => fn(msg))), true);
  child.kill = (signal = 'SIGTERM') => (emitExit(null, signal), true);
  return child;
}

/** `playwright install chromium`, run in this process through the shim. Rejects with Playwright's error. */
export async function installChromium(req: NodeJS.Require): Promise<void> {
  const undo = shimOopFork(req);
  try {
    // Same call as `playwright install chromium` (cli installBrowsers), minus argv parsing and its process.exit.
    const { registry } = req('playwright-core/lib/coreBundle').registry;
    await registry.install(registry.resolveBrowsers(['chromium'], {}));
  } finally {
    undo();
  }
}
