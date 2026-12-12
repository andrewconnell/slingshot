import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings, targetName } from './check.mts';
import type { Registry } from './check.mts';
import type { Mapping, Ref, SettingKind } from './scan.mts';

const ref = (name: string, kind: SettingKind = 'var', line = 1): Ref => ({ name, kind, path: 'wf.yml', line });
const map = (key: string, name: string, kind: SettingKind = 'var', line = 1): Mapping => ({ key, name, kind, path: 'wf.yml', line });
// settings stay unknown[] so tests can feed deliberately malformed registries
const run = (settings: unknown[], refs: Ref[], mappings: Mapping[] = []) =>
  checkSettings({ registry: { settings } as Registry, refs, mappings });

test('a clean registry passes', () => {
  assert.deepEqual(
    run(
      [{ name: 'CI_RELEASE_PLEASE_APP_CLIENT_ID', kind: 'var', envKeys: ['APP_CLIENT_ID'] }],
      [ref('CI_RELEASE_PLEASE_APP_CLIENT_ID')],
      [map('APP_CLIENT_ID', 'CI_RELEASE_PLEASE_APP_CLIENT_ID')],
    ),
    [],
  );
});

test('targetName prefers legacy', () => {
  assert.equal(targetName({ name: 'OLD_X', legacy: 'CLOUDFLARE_X_Y' }), 'CLOUDFLARE_X_Y');
  assert.equal(targetName({ name: 'CLOUDFLARE_X_Y' }), 'CLOUDFLARE_X_Y');
});

test('check 1: unregistered reference', () => {
  assert.match(run([], [ref('CLOUDFLARE_ACCOUNT_ID')]).join('\n'), /wf\.yml:1: vars\.CLOUDFLARE_ACCOUNT_ID is not in/);
});

test('check 1: kind mismatch', () => {
  const errs = run(
    [{ name: 'CI_RELEASE_PLEASE_APP_PRIVATE_KEY', kind: 'secret', source: 'release-please GitHub App' }],
    [ref('CI_RELEASE_PLEASE_APP_PRIVATE_KEY', 'var')],
  );
  assert.match(errs.join('\n'), /used as a var but registered as a secret/);
});

test('check 2: orphan entry', () => {
  assert.match(run([{ name: 'CLOUDFLARE_X_Y', kind: 'var' }], []).join('\n'), /CLOUDFLARE_X_Y \(var\) is referenced nowhere/);
});

test('check 3: target names must conform, so legacy entries are judged by their target', () => {
  assert.deepEqual(run([{ name: 'CF_ACCOUNT_ID', kind: 'var', legacy: 'CLOUDFLARE_ACCOUNT_ID' }], [ref('CF_ACCOUNT_ID')]), []);
  assert.match(run([{ name: 'CF_ACCOUNT_ID', kind: 'var' }], [ref('CF_ACCOUNT_ID')]).join('\n'), /banned word 'CF'/);
  assert.match(run([{ name: 'X_OLD', kind: 'var', legacy: 'CLOUDFLARE_THINGID' }], [ref('X_OLD')]).join('\n'), /run-together/);
});

test('check 3: twins are checked across target names', () => {
  const errs = run(
    [{ name: 'CLOUDFLARE_LIVE_ZONE_ID', kind: 'var', legacy: 'CLOUDFLARE_ZONE_ID_PRODUCTION', envKeys: ['CLOUDFLARE_ZONE_ID'] }],
    [ref('CLOUDFLARE_LIVE_ZONE_ID')],
  );
  assert.match(errs.join('\n'), /has no twin CLOUDFLARE_ZONE_ID_PREVIEW/);
});

test('check 3: two entries may not share a target name and kind', () => {
  const errs = run(
    [
      { name: 'OLD_A', kind: 'var', legacy: 'CLOUDFLARE_X_NAME' },
      { name: 'OLD_B', kind: 'var', legacy: 'CLOUDFLARE_X_NAME' },
    ],
    [ref('OLD_A'), ref('OLD_B')],
  );
  assert.match(errs.join('\n'), /CLOUDFLARE_X_NAME \(var\) is the target of more than one entry/);
});

test('check 4: an env key must be the R5 mirror or listed in envKeys', () => {
  const settings = [{ name: 'CLOUDFLARE_ACCOUNT_ID_PRODUCTION', kind: 'var' }, { name: 'CLOUDFLARE_ACCOUNT_ID_PREVIEW', kind: 'var' }];
  const refs = [ref('CLOUDFLARE_ACCOUNT_ID_PRODUCTION'), ref('CLOUDFLARE_ACCOUNT_ID_PREVIEW')];
  assert.deepEqual(run(settings, refs, [map('CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_ACCOUNT_ID_PRODUCTION')]), []);
  assert.match(
    run(settings, refs, [map('ACCOUNT_ID', 'CLOUDFLARE_ACCOUNT_ID_PRODUCTION', 'var', 9)]).join('\n'),
    /wf\.yml:9: ACCOUNT_ID carries CLOUDFLARE_ACCOUNT_ID_PRODUCTION; R5 expects CLOUDFLARE_ACCOUNT_ID/,
  );
});

test('registry shape: secrets need a source; kinds are var|secret', () => {
  assert.match(run([{ name: 'CLOUDFLARE_X_KEY', kind: 'secret' }], []).join('\n'), /needs a "source"/);
  assert.match(run([{ name: 'CLOUDFLARE_X_KEY', kind: 'token' }], []).join('\n'), /kind var\|secret/);
});
