import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, safeStorage, session, type IpcMainInvokeEvent } from 'electron';
import { createCrawlHost } from './crawl.ts';
import { createBrowserHost } from './browser.ts';
import { createRecordHost } from './record.ts';
import { createRunHost } from './runs.ts';
import { createSecretStore } from './secrets.ts';

if (!app.isPackaged && process.env.E2E_USER_DATA) app.setPath('userData', process.env.E2E_USER_DATA);
// Packaged: browsers live in userData, shared by runs, codegen and "Download browser" (forks inherit process.env).
if (app.isPackaged) process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(app.getPath('userData'), 'browsers');
// One window per user profile: a second launch focuses the first instead of racing it for secrets.json / auth.json.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

// Every web contents, current or future: no new windows, no navigation away, no <webview>.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('will-attach-webview', (e) => e.preventDefault());
});
const devUrl = !app.isPackaged ? process.env.E2E_RENDERER_URL : undefined;
const rendererDir = join(__dirname, 'renderer');

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'E2E Studio',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The renderer's run heartbeat must keep its 15s pace while the window is minimised (Plan 3b follow-up).
      backgroundThrottling: false,
    },
  });

  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(rendererDir, 'index.html'));
}

/** Only the app's own renderer may call main. */
function fromApp(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return devUrl ? url.startsWith(new URL(devUrl).origin + '/') : url.startsWith(pathToFileURL(rendererDir).href + '/');
}

function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!fromApp(e)) throw new Error('Blocked IPC call from an untrusted frame');
    return fn(e, ...args);
  });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  // The app needs no camera, mic, notifications, geolocation, clipboard-read…: deny them all.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const cipher = {
    encrypt: (plain: string) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is not available on this computer');
      // Linux with no keyring falls back to "basic_text", which is not encryption: refuse rather than store secrets in the clear.
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
        throw new Error('No OS keyring found: install and unlock one (e.g. GNOME Keyring) to store secrets');
      }
      return safeStorage.encryptString(plain);
    },
    decrypt: (data: Buffer) => safeStorage.decryptString(data),
  };
  const secrets = createSecretStore(join(app.getPath('userData'), 'secrets.json'), cipher);
  // supabase-js session storage, encrypted like secrets. One fixed slot: the store is keyed by a UUID.
  const AUTH_SLOT = '00000000-0000-4000-8000-000000000000';
  const authFile = join(app.getPath('userData'), 'auth.json');
  const auth = createSecretStore(authFile, cipher);
  // The session is a cache: if the file is corrupt or undecryptable, drop it (user signs in again) instead of locking them out.
  const recover = <T>(fn: () => T, fallback: () => T): T => {
    try {
      return fn();
    } catch {
      rmSync(authFile, { force: true });
      return fallback();
    }
  };
  const runs = createRunHost({
    runnerPath: join(__dirname, 'runner.cjs'),
    runsDir: join(app.getPath('userData'), 'runs'),
    getSecrets: (projectId) => secrets.get(projectId),
  });
  const crawler = createCrawlHost({ runnerPath: join(__dirname, 'runner.cjs') });
  // playwright's package exports do not expose cli.js; resolve it next to its package.json.
  const playwrightCli = () => join(dirname(require.resolve('playwright/package.json')), 'cli.js');
  const browsers = createBrowserHost({ entryPath: join(__dirname, 'install-browser.cjs') });
  const recorder = createRecordHost({
    cliPath: playwrightCli,
    tmpDir: app.getPath('temp'),
    fixture: !app.isPackaged ? process.env.E2E_RECORD_FIXTURE : undefined,
  });

  // Renderer may list names, set and remove; it can never read a secret value back.
  handle('secrets:list', (_e, projectId) => secrets.list(projectId as string));
  handle('secrets:set', (_e, projectId, key, value) => secrets.set(projectId as string, key as string, value as string));
  handle('secrets:remove', (_e, projectId, key) => secrets.remove(projectId as string, key as string));
  handle('auth:get', (_e, key) =>
    recover(
      () => {
        const entries = auth.get(AUTH_SLOT);
        return Object.hasOwn(entries, key as string) ? entries[key as string] : null;
      },
      () => null,
    ),
  );
  handle('auth:set', (_e, key, value) => {
    const run = () => auth.set(AUTH_SLOT, key as string, value as string);
    recover(run, run);
  });
  handle('auth:remove', (_e, key) => {
    const run = () => auth.remove(AUTH_SLOT, key as string);
    recover(run, run);
  });
  handle('runs:start', (e, req) => runs.start(e.sender, req));
  handle('crawl:start', (_e, req) => crawler.crawl(req));
  handle('browser:install', () => browsers.install());
  handle('record:start', (_e, req) => recorder.record(req));
  createWindow();
});
app.on('window-all-closed', () => app.quit());
