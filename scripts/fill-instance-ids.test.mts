// Tests for scripts/fill-instance-ids.mts. The UUID and KV id below are
// made-up fixtures, not real Cloudflare ids.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fillInstanceIds } from './fill-instance-ids.mts';

const SCRIPT = join(import.meta.dirname, 'fill-instance-ids.mts');
const REPO_ROOT = join(import.meta.dirname, '..');
const D1 = '2f6c0b1e-1234-4abc-8def-0123456789ab';
const KV = '0123456789abcdef0123456789abcdef';
const IDS = { d1DatabaseId: D1, kvLinksId: KV };
const PLACEHOLDER = 'PLACEHOLDER_SET_BY_BOOTSTRAP';
// quoted: the files' header comments name the placeholder unquoted
const QUOTED = `"${PLACEHOLDER}"`;
const DB_LINE = `database_id = "${PLACEHOLDER}"`;
const KV_LINE = `id = "${PLACEHOLDER}"`;

const KV_OAUTH = 'fedcba9876543210fedcba9876543210';
const ALL_IDS = { ...IDS, kvOauthId: KV_OAUTH };
const D1_BLOCK = `[[d1_databases]]\nbinding = "DB"\n${DB_LINE}\n`;
const LINKS_BLOCK = `[[kv_namespaces]]\nbinding = "LINKS"\n${KV_LINE}\n`;
const BASE = `${D1_BLOCK}\n${LINKS_BLOCK}`;

function readToml(pkg: string): string {
  return readFileSync(join(REPO_ROOT, 'packages', pkg, 'wrangler.toml'), 'utf8');
}

test('fills both ids in packages/redirect/wrangler.toml', () => {
  const out = fillInstanceIds(readToml('redirect'), IDS);
  assert.ok(out.includes(`database_id = "${D1}"`));
  assert.ok(out.includes(`id = "${KV}"`));
  assert.ok(!out.includes(QUOTED));
});

test('fills each KV block of packages/admin/wrangler.toml', () => {
  const out = fillInstanceIds(readToml('admin'), ALL_IDS);
  assert.ok(out.includes(`database_id = "${D1}"`));
  assert.ok(
    out.includes(`binding = "LINKS"\nid = "${KV}"`),
    'LINKS block holds the links id',
  );
  assert.ok(
    out.includes(`binding = "OAUTH_KV"\nid = "${KV_OAUTH}"`),
    'OAUTH_KV block holds the oauth id',
  );
  assert.ok(!out.includes(QUOTED));
});

test('the admin file needs a valid kvOauthId', () => {
  for (const bad of [undefined, 'XYZ', KV_OAUTH.toUpperCase(), '']) {
    assert.throws(
      () => fillInstanceIds(readToml('admin'), { ...IDS, kvOauthId: bad }),
      /CLOUDFLARE_KV_OAUTH_NAMESPACE_ID/,
    );
  }
});

test('rejects a malformed kvOauthId even without an OAUTH_KV block', () => {
  assert.throws(
    () => fillInstanceIds(BASE, { ...IDS, kvOauthId: 'XYZ' }),
    /CLOUDFLARE_KV_OAUTH_NAMESPACE_ID must be 32 lowercase hex/,
  );
});

test('ignores a kvOauthId when there is no OAUTH_KV block', () => {
  const out = fillInstanceIds(BASE, ALL_IDS);
  assert.ok(!out.includes(KV_OAUTH));
  assert.ok(out.includes(`id = "${KV}"`));
});

test('fills a LINKS block whose binding follows its id', () => {
  const toml = `${D1_BLOCK}\n[[kv_namespaces]]\n${KV_LINE}\nbinding = "LINKS"\n`;
  const out = fillInstanceIds(toml, IDS);
  assert.ok(out.includes(`id = "${KV}"\nbinding = "LINKS"`));
});

test('rejects a D1 id that is not a lowercase UUID', () => {
  for (const bad of ['', 'not-a-uuid', D1.toUpperCase()]) {
    assert.throws(
      () => fillInstanceIds(BASE, { ...IDS, d1DatabaseId: bad }),
      /CLOUDFLARE_D1_DATABASE_ID/,
    );
  }
});

test('rejects a KV id that is not 32 lowercase hex', () => {
  for (const bad of ['', 'abc', KV.toUpperCase(), `${KV}0`]) {
    assert.throws(
      () => fillInstanceIds(BASE, { ...IDS, kvLinksId: bad }),
      /CLOUDFLARE_KV_LINKS_NAMESPACE_ID/,
    );
  }
});

test('throws when the D1 placeholder is missing or duplicated', () => {
  assert.throws(() => fillInstanceIds(LINKS_BLOCK, IDS), /database_id/);
  assert.throws(
    () => fillInstanceIds(`${D1_BLOCK}${D1_BLOCK}${LINKS_BLOCK}`, IDS),
    /database_id/,
  );
});

test('throws when the LINKS block is missing or duplicated', () => {
  assert.throws(
    () => fillInstanceIds(D1_BLOCK, IDS),
    /CLOUDFLARE_KV_LINKS_NAMESPACE_ID/,
  );
  assert.throws(
    () => fillInstanceIds(`${BASE}\n${LINKS_BLOCK}`, IDS),
    /CLOUDFLARE_KV_LINKS_NAMESPACE_ID/,
  );
});

test('throws on a placeholder id under another binding', () => {
  const other = `[[kv_namespaces]]\nbinding = "OTHER"\n${KV_LINE}\n`;
  assert.throws(() => fillInstanceIds(`${BASE}\n${other}`, IDS), /OTHER/);
});

test('throws on a placeholder id in a KV block with no binding', () => {
  const bare = `[[kv_namespaces]]\n${KV_LINE}\n`;
  assert.throws(() => fillInstanceIds(`${BASE}\n${bare}`, IDS), /binding/);
});

test('throws on a placeholder id outside any KV block', () => {
  assert.throws(() => fillInstanceIds(`${KV_LINE}\n${BASE}`, IDS), /outside/);
});

test('throws on a leftover preview_id placeholder', () => {
  assert.throws(
    () => fillInstanceIds(`${BASE}preview_id = "${PLACEHOLDER}"\n`, IDS),
    /remains/,
  );
});

test('CLI exits 1 with no env vars', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-ids-'));
  try {
    const file = join(dir, 'wrangler.toml');
    copyFileSync(join(REPO_ROOT, 'packages/redirect/wrangler.toml'), file);
    const r = spawnSync(process.execPath, [SCRIPT, file], {
      env: {},
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /CLOUDFLARE_D1_DATABASE_ID/);
    assert.ok(readFileSync(file, 'utf8').includes(QUOTED));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exits 1 without a file argument', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { env: {}, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage/i);
});

test('CLI rewrites the redirect file in place when both env vars are set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-ids-'));
  try {
    const file = join(dir, 'wrangler.toml');
    copyFileSync(join(REPO_ROOT, 'packages/redirect/wrangler.toml'), file);
    const r = spawnSync(process.execPath, [SCRIPT, file], {
      env: {
        CLOUDFLARE_D1_DATABASE_ID: D1,
        CLOUDFLARE_KV_LINKS_NAMESPACE_ID: KV,
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(file, 'utf8');
    assert.ok(out.includes(`database_id = "${D1}"`));
    assert.ok(out.includes(`id = "${KV}"`));
    assert.ok(!out.includes(QUOTED));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runAdmin(extra: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-ids-'));
  try {
    const file = join(dir, 'wrangler.toml');
    copyFileSync(join(REPO_ROOT, 'packages/admin/wrangler.toml'), file);
    const result = spawnSync(process.execPath, [SCRIPT, file], {
      env: {
        CLOUDFLARE_D1_DATABASE_ID: D1,
        CLOUDFLARE_KV_LINKS_NAMESPACE_ID: KV,
        ...extra,
      },
      encoding: 'utf8',
    });
    return { result, out: readFileSync(file, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI fills both KV blocks of the admin file', () => {
  const { result, out } = runAdmin({ CLOUDFLARE_KV_OAUTH_NAMESPACE_ID: KV_OAUTH });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(out.includes(`binding = "LINKS"\nid = "${KV}"`));
  assert.ok(out.includes(`binding = "OAUTH_KV"\nid = "${KV_OAUTH}"`));
});

test('CLI treats an empty oauth id as unset and leaves the admin file alone', () => {
  const { result, out } = runAdmin({ CLOUDFLARE_KV_OAUTH_NAMESPACE_ID: '' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLOUDFLARE_KV_OAUTH_NAMESPACE_ID/);
  assert.equal(out, readToml('admin'));
});

test('CLI exits 1 for the admin file without the oauth id', () => {
  const { result, out } = runAdmin({});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLOUDFLARE_KV_OAUTH_NAMESPACE_ID/);
  assert.equal(out, readToml('admin'));
});

test('CLI masks every id when GITHUB_ACTIONS is true', () => {
  const { result } = runAdmin({
    GITHUB_ACTIONS: 'true',
    CLOUDFLARE_KV_OAUTH_NAMESPACE_ID: KV_OAUTH,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(`::add-mask::${D1}\n`));
  assert.ok(result.stdout.includes(`::add-mask::${KV}\n`));
  assert.ok(result.stdout.includes(`::add-mask::${KV_OAUTH}\n`));
});

test('CLI prints no mask lines outside GitHub Actions', () => {
  const { result: r } = runAdmin({ CLOUDFLARE_KV_OAUTH_NAMESPACE_ID: KV_OAUTH });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes('::add-mask::'));
});
