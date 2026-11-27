import { contextBridge, ipcRenderer } from 'electron';

const api = {
  secrets: {
    list: (projectId: string) => ipcRenderer.invoke('secrets:list', projectId) as Promise<string[]>,
    set: (projectId: string, key: string, value: string) => ipcRenderer.invoke('secrets:set', projectId, key, value) as Promise<void>,
    remove: (projectId: string, key: string) => ipcRenderer.invoke('secrets:remove', projectId, key) as Promise<void>,
  },
};

export type E2EApi = typeof api;
contextBridge.exposeInMainWorld('e2e', api);
