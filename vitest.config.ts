import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    exclude: [...configDefaults.exclude, '**/*.int.test.ts', '**/*.e2e.test.ts'],
    testTimeout: 30_000,
  },
});
