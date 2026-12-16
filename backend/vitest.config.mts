import { defineConfig } from 'vitest/config';
import { TEST_ENV } from './tests/env.mts';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/globalSetup.ts'],
    setupFiles: ['tests/setup.ts'],
    env: TEST_ENV,
    // All integration tests share one in-memory Postgres, so test files run one after another.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
