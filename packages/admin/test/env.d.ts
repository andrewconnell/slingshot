// Test-only bindings that vitest.config.mts adds on top of the
// bindings that cloudflare.config.ts declares.
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
  }
}
