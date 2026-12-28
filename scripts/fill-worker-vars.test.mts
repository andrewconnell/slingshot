// Tests for scripts/fill-worker-vars.mts. Every value is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fillWorkerVars, masksFor } from './fill-worker-vars.mts';

const SCRIPT = join(import.meta.dirname, 'fill-worker-vars.mts');
const REPO_ROOT = join(import.meta.dirname, '..');
const HOST = 'links.example.com';
const VARS: Record<string, string[]> = {
  admin: [
    'CLOUDFLARE_WORKER_ADMIN_HOSTNAME',
    'OAUTH_GITHUB_CLIENT_ID',
    'OAUTH_MICROSOFT_CLIENT_ID',
    'CLOUDFLARE_ACCOUNT_ID',
  ],
  redirect: [
    'CLOUDFLARE_WORKER_ADMIN_HOSTNAME',
    'CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME',
  ],
};

const readToml = (pkg: string) =>
  readFileSync(join(REPO_ROOT, 'packages', pkg, 'wrangler.toml'), 'utf8');

for (const [pkg, names] of Object.entries(VARS)) {
  test(`packages/${pkg}: no environment leaves the file byte-identical`, () => {
    const out = fillWorkerVars(readToml(pkg), {});
    assert.equal(out.toml, readToml(pkg));
    assert.deepEqual(out.filled, []);
    assert.deepEqual(out.empty, names);
  });

  test(`packages/${pkg}: fills every var and changes no other line`, () => {
    const env = Object.fromEntries(names.map((n) => [n, `value-of-${n}`]));
    const out = fillWorkerVars(readToml(pkg), { ...env, UNRELATED: 'x' });
    assert.deepEqual(out.filled, names);
    const before = readToml(pkg).split('\n');
    const changed = out.toml.split('\n').filter((l, i) => l !== before[i]);
    assert.deepEqual(changed, names.map((n) => `${n} = "value-of-${n}"`));
  });
}

test('an empty value leaves the var empty', () => {
  const out = fillWorkerVars('[vars]\nA = ""\nB = ""\n', { A: HOST, B: '' });
  assert.equal(out.toml, `[vars]\nA = "${HOST}"\nB = ""\n`);
  assert.deepEqual(out.empty, ['B']);
});

test('stops at the next table', () => {
  const toml = '[vars]\nA = ""\n\n[other]\nB = ""\n';
  assert.equal(
    fillWorkerVars(toml, { A: 'a', B: 'b' }).toml,
    '[vars]\nA = "a"\n\n[other]\nB = ""\n',
  );
});

test('rejects a value that could break out of the string or the log line', () => {
  for (const bad of ['a"b', 'a\\b', 'a\nb', 'a\rb', 'é']) {
    assert.throws(
      () => fillWorkerVars('[vars]\nA = ""\n', { A: bad }),
      (err: unknown) =>
        err instanceof Error && /^A must be/.test(err.message) && !err.message.includes(bad),
    );
  }
});

test('rejects a committed value without printing it', () => {
  assert.throws(() => fillWorkerVars('[vars]\nA = "secret"\n', {}), {
    message: 'line 2: expected NAME = "" under [vars]',
  });
});

test('needs exactly one [vars] table with at least one var', () => {
  assert.throws(() => fillWorkerVars('', {}), /found 0/);
  assert.throws(() => fillWorkerVars('[vars]\nA = ""\n[vars]\nB = ""\n', {}), /found 2/);
  assert.throws(() => fillWorkerVars('[vars]\n', {}), /declares no vars/);
});

test('masks the 37-character prefix from 40 characters', () => {
  assert.deepEqual(masksFor('a'.repeat(39)), ['a'.repeat(39)]);
  assert.deepEqual(masksFor('a'.repeat(40)), ['a'.repeat(40), 'a'.repeat(37)]);
});

function runCli(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-vars-'));
  try {
    const file = join(dir, 'wrangler.toml');
    copyFileSync(join(REPO_ROOT, 'packages/redirect/wrangler.toml'), file);
    const result = spawnSync(process.execPath, [SCRIPT, file], { env, encoding: 'utf8' });
    return { result, out: readFileSync(file, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI masks each value first under GitHub Actions', () => {
  const { result, out } = runCli({
    GITHUB_ACTIONS: 'true',
    CLOUDFLARE_WORKER_ADMIN_HOSTNAME: HOST,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `::add-mask::${HOST}\n` +
      'fill-worker-vars: set CLOUDFLARE_WORKER_ADMIN_HOSTNAME\n' +
      'fill-worker-vars: left empty CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME\n',
  );
  assert.ok(out.includes(`CLOUDFLARE_WORKER_ADMIN_HOSTNAME = "${HOST}"`));
});

test('CLI never prints a value outside GitHub Actions', () => {
  const { result } = runCli({ CLOUDFLARE_WORKER_ADMIN_HOSTNAME: HOST });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes(HOST));
});

test('CLI exits 1 on a bad value, prints no command and keeps the file', () => {
  const { result, out } = runCli({
    GITHUB_ACTIONS: 'true',
    CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'a\n::warning::b',
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(out, readToml('redirect'));
});

test('CLI exits 1 without a file argument', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { env: {}, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^fill-worker-vars: usage/);
});
