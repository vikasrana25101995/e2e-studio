import { contextBridge } from 'electron';

const api = {};

export type E2EApi = typeof api;
contextBridge.exposeInMainWorld('e2e', api);
