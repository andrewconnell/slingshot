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
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'example.test',
          CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES:
            'github:1001, microsoft:9188040d-6c67-4c5b-b112-36a304b66dad/00000000-0000-0000-1111-222233334444, microsoft:11111111-2222-3333-4444-555555555555/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          OAUTH_GITHUB_CLIENT_ID: 'test-github-client',
          OAUTH_GITHUB_CLIENT_SECRET: 'test-github-secret',
          OAUTH_MICROSOFT_CLIENT_ID: '22222222-3333-4444-5555-666666666666',
          OAUTH_MICROSOFT_CLIENT_SECRET: 'test-microsoft-secret',
          CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
          CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN: 'test-analytics-token',
        },
      },
    }),
  ],
  test: {
    restoreMocks: true,
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/apply-migrations.ts', './test/no-network.ts', './test/setup-kv-timing.ts'],
    coverage: {
      // the default v8 provider does not work in the Workers runtime
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      // views.gen.ts is the generated HTML of the views (build-apps.mts)
      exclude: ['src/**/*.gen.ts'],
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
