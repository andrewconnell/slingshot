import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { load as yamlLoad } from 'js-yaml';

// Guard for ADR 0006: test-packages.yml is the only place package tests
// run on a PR, and it only runs the packages it knows about. A package
// missing from its lists, or without a test:coverage script, would
// merge with no coverage gate and nothing would say so.

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const WORKFLOW = '.github/workflows/test-packages.yml';
const PACKAGES = join(REPO_ROOT, 'packages');

interface PackageJson {
  scripts?: Record<string, string>;
}

interface Step {
  id?: string;
  run?: string;
  with?: Record<string, string>;
}

interface Workflow {
  on: {
    pull_request: { paths?: string[] } | null;
    push: { paths?: string[] } | null;
  };
  env: { ALL_PACKAGES: string };
  jobs: { 'detect-changes': { steps: Step[] } };
}

type Filters = Record<string, string[]>;

interface Loaded {
  wf: Workflow;
  all: string[];
  filterStep: Step;
  filters: Filters;
  split: string;
}

function readJson(path: string): PackageJson {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageJson;
}

// Packages with a `test` script. git does not track an empty folder, so
// packages/ may not exist on a fresh checkout.
function packagesWithTests(): string[] {
  if (!existsSync(PACKAGES)) return [];
  return readdirSync(PACKAGES)
    .filter((d) => {
      const pkg = join(PACKAGES, d, 'package.json');
      return existsSync(pkg) && Boolean(readJson(pkg).scripts?.test);
    })
    .sort();
}

function stepById(steps: Step[], id: string): Step {
  const step = steps.find((s) => s.id === id);
  assert.ok(step, `${WORKFLOW} has no step with id ${id}`);
  return step;
}

// The workflow is our own checked-in file, so the casts below trust its
// shape; a missing key surfaces as an assertion or a failing test.
function loadWorkflow(): Loaded {
  const wf = yamlLoad(readFileSync(join(REPO_ROOT, WORKFLOW), 'utf8')) as Workflow;
  const steps = wf.jobs['detect-changes'].steps;
  const filterStep = stepById(steps, 'filter');
  const split = stepById(steps, 'split').run;
  assert.ok(filterStep.with?.filters, 'filter step has no filters');
  assert.ok(split, 'split step has no run script');
  return {
    wf,
    all: JSON.parse(wf.env.ALL_PACKAGES) as string[],
    filterStep,
    filters: yamlLoad(filterStep.with.filters) as Filters,
    split,
  };
}

// The filters that are not packages: the workflow itself, the root
// lockfile and the root build inputs all re-test every package.
const SHARED = ['lockfile', 'root', 'workflow'];

// Root files every package builds or tests with: the workspace
// manifest, the tsconfig every package extends and the module both
// Worker configs import. package-lock.json has its own `lockfile`
// filter.
const ROOT_FILES = ['package.json', 'tsconfig.base.json', 'scripts/instance-values.mts'];
// Under `every` a filter's patterns must all match one file, so the
// root files share one brace pattern instead of a pattern each.
const ROOT_PATTERN = `{${ROOT_FILES.join(',')}}`;

function packageFilters(filters: Filters): Filters {
  return Object.fromEntries(
    Object.entries(filters).filter(([k]) => !SHARED.includes(k)),
  );
}

// Run the workflow's own split step the way Actions would, and read
// back what it wrote to GITHUB_OUTPUT.
function runSplit(event: string, changes: string[]): string[] {
  const { wf, split } = loadWorkflow();
  const out = join(mkdtempSync(join(tmpdir(), 'package-split-')), 'out');
  const r = spawnSync('bash', ['-c', split], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      EVENT: event,
      CHANGES: JSON.stringify(changes),
      ALL_PACKAGES: wf.env.ALL_PACKAGES,
      GITHUB_OUTPUT: out,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  const line = readFileSync(out, 'utf8')
    .trim()
    .split('\n')
    .find((l) => l.startsWith('packages='));
  assert.ok(line, 'split wrote no packages output');
  return JSON.parse(line.slice('packages='.length)) as string[];
}

test('ALL_PACKAGES lists exactly the packages that have tests', () => {
  assert.deepEqual([...loadWorkflow().all].sort(), packagesWithTests());
});

test('every package in ALL_PACKAGES has a test:coverage script', () => {
  for (const name of loadWorkflow().all) {
    const pkg = join(PACKAGES, name, 'package.json');
    assert.ok(existsSync(pkg), `packages/${name} has no package.json`);
    assert.ok(readJson(pkg).scripts?.['test:coverage'], `packages/${name} has no test:coverage script`);
  }
});

test('the package filters name exactly ALL_PACKAGES, plus the shared filters', () => {
  const { all, filters } = loadWorkflow();
  assert.deepEqual(Object.keys(packageFilters(filters)).sort(), [...all].sort());
  assert.deepEqual(filters.workflow, [WORKFLOW]);
  assert.deepEqual(filters.lockfile, ['package-lock.json']);
  assert.deepEqual(filters.root, [ROOT_PATTERN]);
});

// A push to main that changes only a root build input must still
// re-test every package, so the push trigger's paths name each one.
test('the push trigger paths cover the lockfile, the root files and the workflow', () => {
  const paths = loadWorkflow().wf.on.push?.paths ?? [];
  for (const p of ['packages/**', 'package-lock.json', WORKFLOW, ...ROOT_FILES]) {
    assert.ok(paths.includes(p), `push paths miss ${p}`);
  }
});

// dorny/paths-filter's default quantifier is `some`, under which a
// `!…/*.md` pattern matches every other file in the repo and marks
// every package changed. Only `every` makes the negation an exclusion.
test('filters use predicate-quantifier every', () => {
  assert.equal(loadWorkflow().filterStep.with?.['predicate-quantifier'], 'every');
});

// Under `every` a file must match all of a filter's patterns, so any
// second positive pattern (say, `packages/core/**` on every package)
// would make the filter match nothing. Core's reach is the split
// step's job instead.
test('each package filter is its folder minus markdown, and nothing else', () => {
  for (const [name, paths] of Object.entries(packageFilters(loadWorkflow().filters))) {
    assert.deepEqual(paths, [`packages/${name}/**`, `!packages/${name}/**/*.md`], name);
  }
});

// A required check must report on every PR, so the PR trigger cannot
// be path-filtered; detect-changes decides what runs.
test('the pull_request trigger is not path-filtered', () => {
  assert.equal(loadWorkflow().wf.on.pull_request?.paths, undefined);
});

test('split: nothing changed runs nothing', () => {
  assert.deepEqual(runSplit('pull_request', []), []);
});

test('split: one package runs only that package', () => {
  assert.deepEqual(runSplit('pull_request', ['cli']), ['cli']);
  assert.deepEqual(runSplit('push', ['admin', 'redirect']), ['admin', 'redirect']);
});

test('split: a core change runs every package', () => {
  const { all } = loadWorkflow();
  assert.deepEqual(runSplit('pull_request', ['core']), [...all].sort());
});

test('split: a workflow, lockfile or root change, or a dispatch, runs every package', () => {
  const expected = [...loadWorkflow().all].sort();
  assert.deepEqual(runSplit('pull_request', ['workflow']), expected);
  assert.deepEqual(runSplit('push', ['lockfile']), expected);
  assert.deepEqual(runSplit('pull_request', ['root']), expected);
  assert.deepEqual(runSplit('push', ['root']), expected);
  assert.deepEqual(runSplit('workflow_dispatch', []), expected);
});
