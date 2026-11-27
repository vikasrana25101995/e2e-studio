import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { createSecretStore } from './secrets.ts';

if (!app.isPackaged && process.env.E2E_USER_DATA) app.setPath('userData', process.env.E2E_USER_DATA);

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
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  const devUrl = !app.isPackaged ? process.env.E2E_RENDERER_URL : undefined;
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  const secrets = createSecretStore(join(app.getPath('userData'), 'secrets.json'), {
    encrypt: (plain) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is not available on this computer');
      return safeStorage.encryptString(plain);
    },
    decrypt: (data) => safeStorage.decryptString(data),
  });
  // Renderer may list names, set and remove; it can never read a value back.
  ipcMain.handle('secrets:list', (_e, projectId: unknown) => secrets.list(projectId as string));
  ipcMain.handle('secrets:set', (_e, projectId: unknown, key: unknown, value: unknown) =>
    secrets.set(projectId as string, key as string, value as string),
  );
  ipcMain.handle('secrets:remove', (_e, projectId: unknown, key: unknown) => secrets.remove(projectId as string, key as string));
  createWindow();
});
app.on('window-all-closed', () => app.quit());
