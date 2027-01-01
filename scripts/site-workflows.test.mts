import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load as yamlLoad } from 'js-yaml';

// Guards for the site workflows, and for who may write to Pages in any
// workflow. What the scans do is in site-scans.test.mts.

const WORKFLOWS = resolve(import.meta.dirname, '../.github/workflows');

type Permissions = Record<string, string> | 'read-all' | 'write-all';
interface Job {
  if?: unknown;
  permissions?: Permissions;
}
interface Workflow {
  on: Record<string, { paths?: string[] } | null>;
  permissions?: Permissions;
  jobs: Record<string, Job>;
}

// Read inside each test, so a missing workflow fails the tests by name.
const load = (file: string) => yamlLoad(readFileSync(resolve(WORKFLOWS, file), 'utf8')) as Workflow;

const TEST = 'test-site.yml';
const PAGES = 'site-pages.yml';
const SCANS = ['site-scan-monthly.yml', 'site-scan-scanners.yml', 'site-scan-rollcall.yml'];

// Nothing publishes or scans the site until the owner turns
// the switch on. Every job carries it, the reusable workflow's caller
// too, so each run on main is a clean skip while it is off.
const SWITCH = "vars.CI_SITE_DEPLOY_ENABLED == 'true'";
const CONDITIONS: Record<string, string> = {
  // main only, so a dispatch from a branch cannot publish it
  [PAGES]: `${SWITCH} && github.ref == 'refs/heads/main'`,
  ...Object.fromEntries(SCANS.map((file) => [file, SWITCH])),
};

const workflowFiles = () => readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));

// A new site workflow must come here, with its condition, or it could
// publish or scan with the switch off.
test('every site-*.yml workflow is covered here', () => {
  const site = workflowFiles().filter((file) => file.startsWith('site-'));
  assert.deepEqual(site.sort(), Object.keys(CONDITIONS).sort());
});

for (const [file, condition] of Object.entries(CONDITIONS)) {
  test(`${file}: every job waits for the publishing switch`, () => {
    const jobs = Object.entries(load(file).jobs);
    assert.ok(jobs.length > 0);
    // a job may add to the condition, never take from it
    for (const [name, job] of jobs) {
      const own = String(job.if);
      assert.ok(own === condition || own.startsWith(`${condition} && `), `job "${name}": ${own}`);
      assert.ok(!own.includes('||'), `job "${name}": ${own}`);
    }
  });
}

test('the site is tested whether or not it is published', () => {
  const { jobs } = load(TEST);
  assert.deepEqual(Object.keys(jobs), ['unit', 'visual']);
  for (const [name, job] of Object.entries(jobs)) assert.equal(job.if, undefined, `job "${name}"`);
});

test('only the deploy job can write', () => {
  const writes: Record<string, string[]> = {};
  for (const file of [TEST, PAGES, ...SCANS]) {
    const { permissions, jobs } = load(file);
    assert.deepEqual(permissions, { contents: 'read' }, file);
    for (const [name, job] of Object.entries(jobs)) {
      const granted = Object.entries(job.permissions ?? {}).filter(([, level]) => level !== 'read');
      if (granted.length > 0) writes[`${file} ${name}`] = granted.map(([scope, level]) => `${scope}: ${level}`).sort();
    }
  }
  assert.deepEqual(writes, {
    [`${PAGES} deploy`]: ['id-token: write', 'pages: write'],
  });
});

// A job without its own permissions gets the workflow's.
test('no other job in any workflow can write to Pages', () => {
  const writers = workflowFiles().flatMap((file) => {
    const workflow = load(file);
    return Object.entries(workflow.jobs)
      .filter(([, job]) => {
        const granted = job.permissions ?? workflow.permissions;
        return granted === 'write-all' || (typeof granted === 'object' && granted?.pages === 'write');
      })
      .map(([name]) => `${file} ${name}`);
  });
  assert.deepEqual(writers, [`${PAGES} deploy`]);
});

// The files outside site/ that its tests check it against. A change to
// one can break them with no change under site/.
test('test-site.yml runs when a file the site is checked against changes', () => {
  const { on } = load(TEST);
  const paths = on.pull_request?.paths ?? [];
  for (const path of [
    'site/**',
    'package.json',
    'README.md',
    'docs/setup.md',
    'docs/site.md',
    'scripts/doc-includes.mts',
    'packages/admin/README.md',
    'packages/cli/README.md',
    'CHANGELOG.md',
    'LICENSE',
    'SECURITY.md',
    '.github/workflows/deploy-slingshot-admin.yml',
    '.github/workflows/deploy-slingshot-redirect.yml',
    `.github/workflows/${TEST}`,
  ]) {
    assert.ok(paths.includes(path), `pull_request paths miss ${path}`);
  }
  assert.deepEqual(on.push?.paths, paths, 'push and pull_request paths differ');
});

test('site-pages.yml runs when a file the site is built from changes', () => {
  const paths = load(PAGES).on.push?.paths ?? [];
  for (const path of ['site/**', 'package.json', 'docs/setup.md', 'scripts/doc-includes.mts', `.github/workflows/${PAGES}`]) {
    assert.ok(paths.includes(path), `push paths miss ${path}`);
  }
});
