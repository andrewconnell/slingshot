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

for (const pkg of ['redirect', 'admin']) {
  test(`fills both ids in packages/${pkg}/wrangler.toml`, () => {
    const toml = readFileSync(
      join(REPO_ROOT, 'packages', pkg, 'wrangler.toml'),
      'utf8',
    );
    const out = fillInstanceIds(toml, IDS);
    assert.ok(out.includes(`database_id = "${D1}"`));
    assert.ok(out.includes(`id = "${KV}"`));
    assert.ok(!out.includes(QUOTED));
  });
}

test('rejects a D1 id that is not a lowercase UUID', () => {
  for (const bad of ['', 'not-a-uuid', D1.toUpperCase()]) {
    assert.throws(
      () => fillInstanceIds(`${DB_LINE}\n${KV_LINE}\n`, { ...IDS, d1DatabaseId: bad }),
      /CLOUDFLARE_D1_DATABASE_ID/,
    );
  }
});

test('rejects a KV id that is not 32 lowercase hex', () => {
  for (const bad of ['', 'abc', KV.toUpperCase(), `${KV}0`]) {
    assert.throws(
      () => fillInstanceIds(`${DB_LINE}\n${KV_LINE}\n`, { ...IDS, kvLinksId: bad }),
      /CLOUDFLARE_KV_LINKS_NAMESPACE_ID/,
    );
  }
});

test('throws when a placeholder line is missing or duplicated', () => {
  assert.throws(() => fillInstanceIds(`${KV_LINE}\n`, IDS), /database_id/);
  assert.throws(
    () => fillInstanceIds(`${DB_LINE}\n${DB_LINE}\n${KV_LINE}\n`, IDS),
    /database_id/,
  );
  assert.throws(() => fillInstanceIds(`${DB_LINE}\n`, IDS), /\bid\b/);
  assert.throws(
    () => fillInstanceIds(`${DB_LINE}\n${KV_LINE}\n${KV_LINE}\n`, IDS),
    /\bid\b/,
  );
});

test('throws on a leftover preview_id placeholder', () => {
  assert.throws(
    () =>
      fillInstanceIds(
        `${DB_LINE}\n${KV_LINE}\npreview_id = "${PLACEHOLDER}"\n`,
        IDS,
      ),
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

test('CLI rewrites the file in place when both env vars are set', () => {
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

function runWithEnv(extra: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-ids-'));
  try {
    const file = join(dir, 'wrangler.toml');
    copyFileSync(join(REPO_ROOT, 'packages/redirect/wrangler.toml'), file);
    return spawnSync(process.execPath, [SCRIPT, file], {
      env: {
        CLOUDFLARE_D1_DATABASE_ID: D1,
        CLOUDFLARE_KV_LINKS_NAMESPACE_ID: KV,
        ...extra,
      },
      encoding: 'utf8',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI masks both ids when GITHUB_ACTIONS is true', () => {
  const r = runWithEnv({ GITHUB_ACTIONS: 'true' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`::add-mask::${D1}\n`));
  assert.ok(r.stdout.includes(`::add-mask::${KV}\n`));
});

test('CLI prints no mask lines outside GitHub Actions', () => {
  const r = runWithEnv({});
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes('::add-mask::'));
});
