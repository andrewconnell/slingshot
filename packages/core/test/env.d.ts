// core is a library, not a Worker, so it has no cloudflare.config.ts and no
// generated binding types. vitest.config.mts declares these bindings
// for its tests: DB is the D1 database the Workers bind, and
// TEST_MIGRATIONS holds the migrations under migrations/.
declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
  }
}
