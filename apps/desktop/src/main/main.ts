import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';

if (process.env.E2E_USER_DATA) app.setPath('userData', process.env.E2E_USER_DATA);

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

  const devUrl = process.env.E2E_RENDERER_URL;
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
