import { join } from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// The setup file applies these to DB before each test file.
const migrations = await readD1Migrations(
  join(import.meta.dirname, 'migrations'),
);

// core is a library, not a Worker: it has no cloudflare.config.ts, so its
// tests run in the Workers runtime with bindings declared here. DB is
// a local D1 database, as the Workers bind it.
export default defineConfig({
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: '2026-12-08',
        d1Databases: ['DB'],
        bindings: { TEST_MIGRATIONS: migrations },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/apply-migrations.ts'],
    coverage: {
      // the default v8 provider does not work in the Workers runtime
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      reportsDirectory: '.build/coverage',
      reporter: ['text-summary', 'cobertura', 'lcov'],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
