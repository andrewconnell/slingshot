// Guards the public-repo rule: no Cloudflare instance values in
// packages/*/wrangler.*. Ids are PLACEHOLDER_SET_BY_BOOTSTRAP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findCommittedIds,
  formatViolation,
  REPO_ROOT,
  trackedWranglerFiles,
} from './no-committed-ids.mts';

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

test('a real KV preview_id is a violation', () => {
  const body = PLACEHOLDER_FILE.replace(
    '\nid = "PLACEHOLDER_SET_BY_BOOTSTRAP"\n',
    '\nid = "PLACEHOLDER_SET_BY_BOOTSTRAP"\n' +
      'preview_id = "0f2ac7d1e2f3a4b5c6d7e8f901234567"\n',
  );
  assert.deepEqual(check(body), [
    { file: 'wrangler.toml', line: 17, reason: 'kv_id' },
  ]);
  const ok = body.replace(
    '0f2ac7d1e2f3a4b5c6d7e8f901234567',
    'PLACEHOLDER_SET_BY_BOOTSTRAP',
  );
  assert.deepEqual(check(ok), []);
  assert.deepEqual(
    check(
      '{"kv_namespaces":[{"binding":"A","id":"PLACEHOLDER_SET_BY_BOOTSTRAP","preview_id":"real"}]}',
      'wrangler.json',
    ),
    [{ file: 'wrangler.json', line: 1, reason: 'kv_id' }],
  );
});

test('a real D1 preview_database_id is a violation', () => {
  const body = PLACEHOLDER_FILE.replace(
    'migrations_dir',
    'preview_database_id = "2f6c0b1e-1111-4222-8333-444455556666"\n' +
      'migrations_dir',
  );
  assert.deepEqual(check(body), [
    { file: 'wrangler.toml', line: 12, reason: 'database_id' },
  ]);
  const ok = body.replace(
    '2f6c0b1e-1111-4222-8333-444455556666',
    'PLACEHOLDER_SET_BY_BOOTSTRAP',
  );
  assert.deepEqual(check(ok), []);
});

test('preview_id outside a kv_namespaces table is not a kv_id', () => {
  assert.deepEqual(check('[vars]\npreview_id = "x"\n'), []);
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

const v = (line: number, reason: string, file = 'wrangler.toml') => ({
  file,
  line,
  reason,
});

test('env-scoped routes tables are flagged', () => {
  assert.deepEqual(check('[[env.production.routes]]\npattern = "a/*"\n'), [
    v(1, 'routes'),
  ]);
  assert.deepEqual(check('[env.production]\n[env.production.routes]\n'), [
    v(2, 'routes'),
  ]);
});

test('env-scoped kv_namespaces ids are checked', () => {
  const real = '[[env.production.kv_namespaces]]\nid = "realid"\n';
  assert.deepEqual(check(real), [v(2, 'kv_id')]);
  const ok = real.replace('realid', 'PLACEHOLDER_SET_BY_BOOTSTRAP');
  assert.deepEqual(check(ok), []);
});

test('a trailing comment on a table header does not hide it', () => {
  assert.deepEqual(check('[[kv_namespaces]] # kv\nid = "real"\n'), [
    v(2, 'kv_id'),
  ]);
  assert.deepEqual(check('[[routes]] # r\n'), [v(1, 'routes')]);
});

test('TOML inline tables are scanned', () => {
  assert.deepEqual(
    check('kv_namespaces = [{ binding = "A", id = "real" }]\n'),
    [v(1, 'kv_id')],
  );
  assert.deepEqual(
    check(
      'kv_namespaces = [{ binding = "A", id = "PLACEHOLDER_SET_BY_BOOTSTRAP" }]\n',
    ),
    [],
  );
  assert.deepEqual(
    check('d1_databases = [{ binding = "DB", database_id = "real" }]\n'),
    [v(1, 'database_id')],
  );
});

test('minified and one-line JSON entries are scanned', () => {
  const f = 'wrangler.json';
  assert.deepEqual(check('{"account_id":"abc"}', f), [
    v(1, 'account_id', f),
  ]);
  const multi =
    '{\n  "kv_namespaces": [\n    { "binding": "A", "id": "real" }\n  ],\n  "vars": { "id": "x" }\n}\n';
  assert.deepEqual(check(multi, f), [v(3, 'kv_id', f)]);
  assert.deepEqual(
    check('{"kv_namespaces":[{"binding":"A","id":"real"}],"vars":{"id":"x"}}', f),
    [v(1, 'kv_id', f)],
  );
});

test('zone_id, singular route and inline routes are flagged', () => {
  assert.deepEqual(check('[[routes]]\nzone_id = "z"\n'), [
    v(1, 'routes'),
    v(2, 'zone_id'),
  ]);
  assert.deepEqual(check('route = "a.example.com/*"\n'), [v(1, 'routes')]);
  assert.deepEqual(check('routes = ["a.example.com/*"]\n'), [
    v(1, 'routes'),
  ]);
});

test('observability tables, migrations_dir and comments stay clean', () => {
  const body = `[observability]\nenabled = true\n[observability.logs]\nenabled = true\n\n[[d1_databases]] # d1\nbinding = "DB"\ndatabase_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"\nmigrations_dir = "../core/migrations"\n\n# routes = []\n[vars]\nid = "x"\n`;
  assert.deepEqual(check(body), []);
});

test('tracked packages/*/wrangler.* files hold no instance ids', () => {
  assert.deepEqual(findCommittedIds(trackedWranglerFiles()), []);
});

test('a zone_id violation reports zone_id, not zone_name', () => {
  assert.deepEqual(check('zone_id = "z"\n'), [v(1, 'zone_id')]);
  assert.deepEqual(check('zone_name = "z"\n'), [v(1, 'zone_name')]);
});

test('JSONC block comments are skipped', () => {
  const f = 'wrangler.jsonc';
  assert.deepEqual(check('{\n  /* "account_id": "abc" */\n}\n', f), []);
  assert.deepEqual(
    check('{\n  /*\n  "account_id": "abc",\n  "zone_id": "z"\n  */\n}\n', f),
    [],
  );
  assert.deepEqual(
    check('{ /* note */ "account_id": "abc" /* tail */ }\n', f),
    [v(1, 'account_id', f)],
  );
  // The scanner resumes after a multi-line comment closes.
  assert.deepEqual(
    check('{\n  /* a\n b */ "account_id": "abc"\n}\n', f),
    [v(3, 'account_id', f)],
  );
});

test('a /* inside a string does not open a comment', () => {
  const f = 'wrangler.jsonc';
  assert.deepEqual(
    check('{\n  "pattern": "a.example.com/*",\n  "account_id": "abc"\n}\n', f),
    [v(3, 'account_id', f)],
  );
  assert.deepEqual(
    check('{ "x": "say \\"/*\\"", "account_id": "abc" }\n', f),
    [v(1, 'account_id', f)],
  );
});

test('formatViolation prints a repo-relative path', () => {
  const file = join(REPO_ROOT, 'packages', 'redirect', 'wrangler.jsonc');
  assert.equal(
    formatViolation({ file, line: 4, reason: 'zone_id' }),
    'packages/redirect/wrangler.jsonc:4: zone_id must not be committed',
  );
});

test('a /* in a TOML comment or single-quoted string hides nothing', () => {
  assert.deepEqual(
    check('# matches /* everything\naccount_id = "abc"\n'),
    [v(2, 'account_id')],
  );
  assert.deepEqual(
    check("pattern = 'a.com/*'\naccount_id = \"abc\"\n"),
    [v(2, 'account_id')],
  );
});

test('a /* in a JSONC // comment hides nothing', () => {
  const f = 'wrangler.jsonc';
  assert.deepEqual(
    check('{\n  // see /* here\n  "account_id": "abc"\n}\n', f),
    [v(3, 'account_id', f)],
  );
  assert.deepEqual(check('{\n  // "account_id": "abc"\n}\n', f), []);
  assert.deepEqual(
    check('{ "url": "a//b", "account_id": "abc" }\n', f),
    [v(1, 'account_id', f)],
  );
});
