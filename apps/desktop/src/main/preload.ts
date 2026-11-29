import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CrawlResult } from '@e2e-studio/runner';
import type { CrawlStart } from './crawl.ts';
import type { RecordStart, Recording } from './record.ts';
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
  crawl: {
    start: (req: CrawlStart) => ipcRenderer.invoke('crawl:start', req) as Promise<CrawlResult>,
  },
  browser: { install: () => ipcRenderer.invoke('browser:install') as Promise<void> },
  record: {
    start: (req: RecordStart) => ipcRenderer.invoke('record:start', req) as Promise<Recording>,
  },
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
