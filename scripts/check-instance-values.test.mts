// Tests for scripts/check-instance-values.mts and the readers in
// scripts/instance-values.mts. Every id and name below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { checkWorker, masksFor } from './check-instance-values.mts';
import {
  instanceId,
  instanceVar,
  logsDestinations,
  PLACEHOLDER,
  WORKERS,
} from './instance-values.mts';

const SCRIPT = join(import.meta.dirname, 'check-instance-values.mts');
const D1 = '2f6c0b1e-1234-4abc-8def-0123456789ab';
const KV = '0123456789abcdef0123456789abcdef';
const REDIRECT = {
  CLOUDFLARE_D1_DATABASE_ID: D1,
  CLOUDFLARE_KV_LINKS_NAMESPACE_ID: KV,
};
const ADMIN = {
  ...REDIRECT,
  CLOUDFLARE_KV_OAUTH_NAMESPACE_ID: 'fedcba9876543210fedcba9876543210',
  CLOUDFLARE_ACCOUNT_ID: '00112233445566778899aabbccddeeff',
  CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'links.example.com',
};

test('unset and empty values fall back', () => {
  for (const env of [{}, { CLOUDFLARE_D1_DATABASE_ID: '', OAUTH_GITHUB_CLIENT_ID: '', CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: '' }]) {
    assert.equal(instanceId('CLOUDFLARE_D1_DATABASE_ID', env), PLACEHOLDER);
    assert.equal(instanceVar('OAUTH_GITHUB_CLIENT_ID', env), '');
    assert.deepEqual(logsDestinations(env), {});
  }
});

test('set values are returned', () => {
  assert.equal(instanceId('CLOUDFLARE_D1_DATABASE_ID', REDIRECT), D1);
  assert.equal(instanceVar('CLOUDFLARE_WORKER_ADMIN_HOSTNAME', ADMIN), 'links.example.com');
  assert.deepEqual(logsDestinations({ CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: 'azure-logs' }), {
    destinations: ['azure-logs'],
  });
});

test('an unknown name throws, so a config cannot read an unlisted value', () => {
  assert.throws(() => instanceVar('CLOUDFLARE_API_TOKEN', {}), /is not an instance value/);
});

const BAD: Array<[string, string[]]> = [
  ['CLOUDFLARE_D1_DATABASE_ID', ['not-a-uuid', D1.toUpperCase(), `${D1}\n`]],
  ['CLOUDFLARE_KV_LINKS_NAMESPACE_ID', ['abc', `${KV}0`, 'F'.repeat(32), PLACEHOLDER]],
  ['CLOUDFLARE_WORKER_ADMIN_HOSTNAME', ['a\nb', 'a\n::warning::b', 'é']],
  ['CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION', ['a"b', '-x', '_x', 'a b', 'a\nb', 'a'.repeat(65)]],
];
for (const [name, values] of BAD) {
  test(`${name}: a malformed value fails without being printed`, () => {
    for (const value of values) {
      assert.throws(
        () => checkWorker('admin', { ...ADMIN, [name]: value }),
        (err: unknown) =>
          err instanceof Error && err.message.startsWith(`${name} must be`) && !err.message.includes(value),
        JSON.stringify(value),
      );
    }
  });
}

test('every required value must be set, and all problems are named', () => {
  for (const [worker, env] of [['admin', ADMIN], ['redirect', REDIRECT]] as const) {
    assert.deepEqual(checkWorker(worker, env).set, WORKERS[worker]?.required);
    for (const name of WORKERS[worker]?.required ?? []) {
      assert.throws(() => checkWorker(worker, { ...env, [name]: '' }), { message: `${name} is not set` });
    }
  }
  assert.throws(() => checkWorker('redirect', {}), {
    message: 'CLOUDFLARE_D1_DATABASE_ID is not set; CLOUDFLARE_KV_LINKS_NAMESPACE_ID is not set',
  });
});

test('masks the 37-character prefix from 40 characters', () => {
  assert.deepEqual(masksFor('a'.repeat(39)), ['a'.repeat(39)]);
  assert.deepEqual(masksFor('a'.repeat(40)), ['a'.repeat(40), 'a'.repeat(37)]);
});

const run = (args: string[], env: Record<string, string>) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });

test('CLI masks every value first under GitHub Actions', () => {
  const r = run(['redirect'], { ...REDIRECT, GITHUB_ACTIONS: 'true' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    `::add-mask::${D1}\n::add-mask::${KV}\n` +
      'check-instance-values: set CLOUDFLARE_D1_DATABASE_ID, CLOUDFLARE_KV_LINKS_NAMESPACE_ID\n' +
      'check-instance-values: not set CLOUDFLARE_WORKER_ADMIN_HOSTNAME, CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME, CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION\n',
  );
});

test('CLI never prints a value outside GitHub Actions', () => {
  const r = run(['admin'], ADMIN);
  assert.equal(r.status, 0, r.stderr);
  for (const value of Object.values(ADMIN)) assert.ok(!(r.stdout + r.stderr).includes(value));
});

test('CLI exits 1 and prints no command on a bad value or worker', () => {
  const bad = run(['redirect'], { ...REDIRECT, GITHUB_ACTIONS: 'true', CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'a\n::x::b' });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  for (const args of [[], ['core'], ['toString']]) {
    const r = run(args, { ...REDIRECT });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /usage: node scripts\/check-instance-values\.mts <admin\|redirect>/);
  }
});
