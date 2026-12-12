// Test-only bindings that vitest.config.mts adds on top of the
// wrangler.toml bindings in worker-configuration.d.ts.
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
  }
}
