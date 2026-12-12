// Guards the public-repo rule: no Cloudflare instance values in
// packages/*/wrangler.*. Ids are PLACEHOLDER_SET_BY_BOOTSTRAP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findCommittedIds, trackedWranglerFiles } from './no-committed-ids.mts';

function withFile(
  name: string,
  body: string,
  run: (path: string) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), 'wrangler-ids-'));
  try {
    const path = join(dir, name);
    writeFileSync(path, body);
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const check = (body: string, name = 'wrangler.toml') => {
  let out: ReturnType<typeof findCommittedIds> = [];
  withFile(name, body, (p) => {
    out = findCommittedIds([p]).map((v) => ({ ...v, file: name }));
  });
  return out;
};

const PLACEHOLDER_FILE = `name = "redirect"
main = "src/index.ts"
compatibility_date = "2026-01-01"

[observability]
enabled = true

[[d1_databases]]
binding = "DB"
database_name = "slingshot"
database_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"
migrations_dir = "../core/migrations"

[[kv_namespaces]]
binding = "LINKS"
id = "PLACEHOLDER_SET_BY_BOOTSTRAP"
`;

test('placeholder ids in realistic tables pass', () => {
  assert.deepEqual(check(PLACEHOLDER_FILE), []);
});

test('a real D1 database_id is a violation', () => {
  const body = PLACEHOLDER_FILE.replace(
    'PLACEHOLDER_SET_BY_BOOTSTRAP"\nmigrations_dir',
    '2f6c0b1e-1111-4222-8333-444455556666"\nmigrations_dir',
  );
  assert.deepEqual(check(body), [
    { file: 'wrangler.toml', line: 11, reason: 'database_id' },
  ]);
});

test('a real KV namespace id is a violation', () => {
  const body = PLACEHOLDER_FILE.replace(
    '\nid = "PLACEHOLDER_SET_BY_BOOTSTRAP"',
    '\nid = "0123456789abcdef0123456789abcdef"',
  );
  assert.deepEqual(check(body), [
    { file: 'wrangler.toml', line: 16, reason: 'kv_id' },
  ]);
});

test('id outside a kv_namespaces table is not a kv_id', () => {
  const body = `[[d1_databases]]\nid = "anything"\n\n[vars]\nid = "x"\n`;
  assert.deepEqual(check(body), []);
});

test('kv id after another table starts is not flagged', () => {
  const body = `[[kv_namespaces]]\nbinding = "A"\nid = "PLACEHOLDER_SET_BY_BOOTSTRAP"\n\n[[d1_databases]]\nid = "other"\n`;
  assert.deepEqual(check(body), []);
});

test('account_id is a violation', () => {
  assert.deepEqual(check('account_id = "abc123"\n'), [
    { file: 'wrangler.toml', line: 1, reason: 'account_id' },
  ]);
});

test('a [[routes]] table is a violation', () => {
  assert.deepEqual(check('name = "x"\n\n[[routes]]\npattern = "a/*"\n'), [
    { file: 'wrangler.toml', line: 3, reason: 'routes' },
  ]);
});

test('zone_name is a violation', () => {
  assert.deepEqual(check('[[routes]]\nzone_name = "example.com"\n'), [
    { file: 'wrangler.toml', line: 1, reason: 'routes' },
    { file: 'wrangler.toml', line: 2, reason: 'zone_name' },
  ]);
});

test('a routes key and JSONC keys are violations', () => {
  assert.deepEqual(check('routes = [{ pattern = "a" }]\n'), [
    { file: 'wrangler.toml', line: 1, reason: 'routes' },
  ]);
  const jsonc = '{\n  "account_id": "abc",\n  "routes": []\n}\n';
  assert.deepEqual(check(jsonc, 'wrangler.jsonc'), [
    { file: 'wrangler.jsonc', line: 2, reason: 'account_id' },
    { file: 'wrangler.jsonc', line: 3, reason: 'routes' },
  ]);
});

test('commented-out keys are ignored', () => {
  assert.deepEqual(check('# account_id = "abc"\n'), []);
});

test('tracked packages/*/wrangler.* files hold no instance ids', () => {
  assert.deepEqual(findCommittedIds(trackedWranglerFiles()), []);
});
