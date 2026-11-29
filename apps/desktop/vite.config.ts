import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { cspFor } from './csp.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, here('.'), 'VITE_');
  // Production only: the dev server needs inline HMR scripts and its own websocket.
  const csp: Plugin = {
    name: 'csp',
    apply: 'build',
    transformIndexHtml: (html) => {
      if (!env.VITE_SUPABASE_URL) throw new Error('VITE_SUPABASE_URL must be set to build the renderer');
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${cspFor(env.VITE_SUPABASE_URL)}" />`);
    },
  };
  return {
    root: here('./src/renderer'),
    base: './',
    envDir: here('.'),
    plugins: [react(), csp],
    build: { outDir: here('./dist/renderer'), emptyOutDir: true },
  };
});
