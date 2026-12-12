import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';

const FILE = '.github/workflows/deploy-slingshot-admin.yml';
const text = readFileSync(FILE, 'utf8');

type Step = { name?: string; run?: string; env?: Record<string, string>; if?: string };
type Workflow = {
  on: { push: { paths: string[] } };
  jobs: { deploy: { if: string; steps: Step[] } };
};
const wf = load(text) as Workflow;
const steps = wf.jobs.deploy.steps;

test('the deploy job runs only when enabled and on main', () => {
  assert.equal(wf.jobs.deploy.if, "vars.CI_DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main'");
});

test('only CI_DEPLOY_ENABLED is read from vars', () => {
  const names = [...text.matchAll(/\bvars\.([A-Z0-9_]+)/g)].map((m) => m[1]);
  assert.ok(names.length > 0);
  for (const n of names) assert.equal(n, 'CI_DEPLOY_ENABLED');
});

test('only the public identifiers reach the Worker as plain-text vars', () => {
  const passed = new Set<string>();
  for (const s of steps) {
    for (const m of (s.run ?? '').matchAll(/--var "([A-Z0-9_]+):/g)) passed.add(m[1] as string);
  }
  assert.deepEqual(
    [...passed].sort(),
    ['CLOUDFLARE_WORKER_ADMIN_HOSTNAME', 'OAUTH_GITHUB_CLIENT_ID', 'OAUTH_MICROSOFT_CLIENT_ID'],
  );
});

test('the secrets file is written from env only, without the API token', () => {
  const writers = steps.filter((s) => (s.run ?? '').includes('admin-secret-values.json') && /jq\b/.test(s.run ?? ''));
  assert.equal(writers.length, 1);
  const step = steps.find((s) => s.name?.includes('Write Worker secrets file'));
  assert.ok(step);
  assert.deepEqual(Object.keys(step.env ?? {}).sort(), [
    'CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES',
    'OAUTH_GITHUB_CLIENT_SECRET',
    'OAUTH_MICROSOFT_CLIENT_SECRET',
  ]);
  const run = step.run ?? '';
  assert.doesNotMatch(run, /--arg/);
  assert.doesNotMatch(run, /\$\{?(OAUTH_|CLOUDFLARE_)/);
  for (const w of writers) assert.ok(!('CLOUDFLARE_API_TOKEN' in (w.env ?? {})));
});

test('push paths include tsconfig.base.json and end with the markdown negation', () => {
  const paths = wf.on.push.paths;
  assert.ok(paths.includes('tsconfig.base.json'));
  assert.equal(paths.at(-1), '!**/*.md');
});
