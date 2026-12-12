import { join } from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// The D1 migrations live in core (wrangler.toml's migrations_dir). The
// setup file applies them to DB before each test file.
const migrations = await readD1Migrations(
  join(import.meta.dirname, '../core/migrations'),
);

// Runs the tests inside the Workers runtime with the bindings from
// wrangler.toml, plus the test-only TEST_MIGRATIONS.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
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
      // measured coverage, floored; a drop fails test:coverage and so
      // the PR (ADR 0006)
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
