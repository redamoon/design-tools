import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // CLIを何度も起動するテストは、CIでは標準の5秒を超えることがある
    testTimeout: 30_000,
  },
});

