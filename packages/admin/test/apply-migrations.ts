// Vitest setup file: applies the D1 migrations that vitest.config.mts
// read into the TEST_MIGRATIONS binding. applyD1Migrations skips the
// ones already applied, so it is safe to run before every test file.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
