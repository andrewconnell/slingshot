import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conventionViolations, stripEnvSuffix, twinViolations } from './convention.mts';

test('stripEnvSuffix removes only a trailing environment word', () => {
  assert.equal(stripEnvSuffix('CLOUDFLARE_ACCOUNT_ID_PRODUCTION'), 'CLOUDFLARE_ACCOUNT_ID');
  assert.equal(stripEnvSuffix('CLOUDFLARE_D1_DATABASE_ID_PREVIEW'), 'CLOUDFLARE_D1_DATABASE_ID');
  assert.equal(stripEnvSuffix('CLOUDFLARE_ACCOUNT_ID'), 'CLOUDFLARE_ACCOUNT_ID');
});

test('conforming names pass', () => {
  for (const n of [
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_D1_DATABASE_ID_PRODUCTION',
    'CLOUDFLARE_WORKER_ADMIN_SESSION_MODE',
    'NPM_PUBLISH_TOKEN',
    'CI_RELEASE_PLEASE_APP_CLIENT_ID',
    'CI_RELEASE_PLEASE_APP_PRIVATE_KEY',
    'OAUTH_GITHUB_CLIENT_SECRET',
  ]) {
    assert.deepEqual(conventionViolations(n), [], n);
  }
});

test('shape: lowercase, single words and double underscores fail', () => {
  assert.equal(conventionViolations('cloudflare_thing').length, 1);
  assert.equal(conventionViolations('CLOUDFLARE').length, 1);
  assert.equal(conventionViolations('CLOUDFLARE__THING').length, 1);
});

test('prefix must be a vendor or namespace', () => {
  assert.match(conventionViolations('UPSTREAM_CLIENT_ID_GITHUB').join(), /prefix/);
  assert.match(conventionViolations('E2E_VISUALS').join(), /prefix/);
  assert.match(conventionViolations('AZURE_TENANT_ID').join(), /prefix/);
});

test('banned words', () => {
  assert.match(conventionViolations('CF_ACCOUNT_ID').join(), /'CF'/);
  assert.match(conventionViolations('CLOUDFLARE_CF_THING').join(), /'CF'/);
  assert.match(conventionViolations('CI_SLINGSHOT_THING').join(), /'SLINGSHOT'/);
  assert.match(conventionViolations('CLOUDFLARE_LIVE_ZONE_ID').join(), /'LIVE'/);
});

test('run-together ID words fail; UUID and GUID do not', () => {
  assert.match(conventionViolations('CLOUDFLARE_OIDC_CLIENTID').join(), /CLIENT_ID/);
  assert.deepEqual(conventionViolations('CLOUDFLARE_THING_UUID'), []);
});

test('environment word must be last', () => {
  assert.match(conventionViolations('CLOUDFLARE_PREVIEW_ACCOUNT_ID').join(), /last word/);
});

test('OAUTH names have a fixed shape', () => {
  assert.match(conventionViolations('OAUTH_GITHUB_ID').join(), /OAUTH_<PROVIDER>/);
  assert.match(conventionViolations('OAUTH_APPLE_SIGNING_KEY').join(), /OAUTH_<PROVIDER>/);
});

test('OAUTH allows the Apple signing ids beside the client id and secret', () => {
  for (const name of ['OAUTH_APPLE_CLIENT_ID', 'OAUTH_APPLE_CLIENT_SECRET', 'OAUTH_APPLE_TEAM_ID', 'OAUTH_APPLE_KEY_ID']) {
    assert.deepEqual(conventionViolations(name), [], name);
  }
});

test('twins: a suffixed name needs its counterpart', () => {
  assert.deepEqual(twinViolations(['A_B_PRODUCTION', 'A_B_PREVIEW', 'C_D']), []);
  assert.deepEqual(twinViolations(['A_B_PRODUCTION']), ['R4 A_B_PRODUCTION has no twin A_B_PREVIEW']);
});
