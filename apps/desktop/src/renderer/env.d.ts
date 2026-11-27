/// <reference types="vite/client" />
import type { E2EApi } from '../main/preload.ts';

declare global {
  interface Window {
    e2e: E2EApi;
  }
}

export {};
