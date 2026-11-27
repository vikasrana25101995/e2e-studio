import { defineConfig } from 'vitest/config';

// Needs the local Supabase stack and a built desktop app; run via `npm run test:app`.
export default defineConfig({
  test: {
    include: ['apps/**/*.int.test.ts', 'apps/**/*.e2e.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
