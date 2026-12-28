# @andrewconnell/slingshot-core

Shared library for the Slingshot Workers and CLI: types, validation schemas, slug rules, D1 queries, the KV record shape, and the D1 migrations in `migrations/`. It is not a Worker and has no `cloudflare.config.ts`; its tests run in the Workers runtime against a local D1 database declared in `vitest.config.mts`.
