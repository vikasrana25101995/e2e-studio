import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { RunRequest } from './runRequest.ts';
import type { RunEvent } from './runs.ts';

const api = {
  secrets: {
    list: (projectId: string) => ipcRenderer.invoke('secrets:list', projectId) as Promise<string[]>,
    set: (projectId: string, key: string, value: string) => ipcRenderer.invoke('secrets:set', projectId, key, value) as Promise<void>,
    remove: (projectId: string, key: string) => ipcRenderer.invoke('secrets:remove', projectId, key) as Promise<void>,
  },
  auth: {
    getItem: (key: string) => ipcRenderer.invoke('auth:get', key) as Promise<string | null>,
    setItem: (key: string, value: string) => ipcRenderer.invoke('auth:set', key, value) as Promise<void>,
    removeItem: (key: string) => ipcRenderer.invoke('auth:remove', key) as Promise<void>,
  },
  browser: { install: () => ipcRenderer.invoke('browser:install') as Promise<void> },
  runs: {
    start: (req: RunRequest) => ipcRenderer.invoke('runs:start', req) as Promise<void>,
    onEvent: (runId: string, cb: (e: RunEvent) => void) => {
      const listener = (_: IpcRendererEvent, id: string, e: RunEvent) => {
        if (id === runId) cb(e);
      };
      ipcRenderer.on('runs:event', listener);
      return () => {
        ipcRenderer.removeListener('runs:event', listener);
      };
    },
  },
};

export type E2EApi = typeof api;
contextBridge.exposeInMainWorld('e2e', api);
