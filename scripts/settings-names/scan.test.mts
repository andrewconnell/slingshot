import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanText } from './scan.mts';

const WF = [
  'env:',
  '  ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}',
  '  NOTIFY: ${{ vars.CI_NOTIFY_ENABLED || \'false\' }}',
  '  # OLD: ${{ vars.SHOULD_BE_IGNORED }}',
  'jobs:',
  '  x:',
  '    if: vars.CI_E2E_ENABLED != \'false\'',
  '    steps:',
  '      - uses: actions/create-github-app-token@v2',
  '        with:',
  '          client-id: ${{ vars.CI_RELEASE_PLEASE_APP_CLIENT_ID }}',
  '          token: ${{ secrets.GITHUB_TOKEN }}',
  '      - run: echo',
  '        env:',
  '          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }} # wrangler reads it',
  '',
].join('\n');

test('every vars./secrets. reference is found with kind and line', () => {
  const { refs } = scanText('wf.yml', WF);
  assert.deepEqual(
    refs.map((r) => `${r.kind}:${r.name}@${r.line}`),
    [
      'var:CLOUDFLARE_ACCOUNT_ID@2',
      'var:CI_NOTIFY_ENABLED@3',
      'var:CI_E2E_ENABLED@7',
      'var:CI_RELEASE_PLEASE_APP_CLIENT_ID@11',
      'secret:CLOUDFLARE_API_TOKEN@15',
    ],
  );
});

test('commented-out lines and GITHUB_TOKEN are ignored', () => {
  const { refs } = scanText('wf.yml', WF);
  assert.ok(!refs.some((r) => r.name === 'SHOULD_BE_IGNORED'));
  assert.ok(!refs.some((r) => r.name === 'GITHUB_TOKEN'));
});

test('uppercase mappings are captured, including || fallbacks and trailing comments', () => {
  const { mappings } = scanText('wf.yml', WF);
  assert.deepEqual(
    mappings.map((m) => `${m.key}<-${m.name}`),
    [
      'ACCOUNT_ID<-CLOUDFLARE_ACCOUNT_ID',
      'NOTIFY<-CI_NOTIFY_ENABLED',
      'CLOUDFLARE_API_TOKEN<-CLOUDFLARE_API_TOKEN',
    ],
  );
});

test('lowercase action inputs are not mappings', () => {
  const { mappings } = scanText('wf.yml', WF);
  assert.ok(!mappings.some((m) => m.key === 'client-id'));
});

test('a composite action.yml is scanned the same way', () => {
  const text = 'runs:\n  using: composite\n  steps:\n    - shell: bash\n      env:\n        NODE_VERSION: ${{ vars.CI_NODE_VERSION }}\n';
  const { refs, mappings } = scanText('.github/actions/x/action.yml', text);
  assert.equal(refs.length, 1);
  assert.equal(mappings[0]?.key, 'NODE_VERSION');
});

test('a file name that ends in secrets.json is not a reference', () => {
  const r = scanText('w.yml', '        run: cat "$RUNNER_TEMP/admin-secrets.json" > x\n        if: secrets.REAL\n');
  assert.deepEqual(r.refs.map((x) => x.name), ['REAL']);
});
