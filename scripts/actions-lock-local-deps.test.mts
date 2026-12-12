import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { load as yamlLoad } from 'js-yaml';

// Guard for ADR 0008. gh actions-lock never follows a `./`
// action, so the remote actions a composite action calls get no
// lockfile entry from it, and an onboarded job then fails at that step.
// Each workflow that calls such an action carries a never-run
// `lock-local-deps` job listing those refs instead. `--verify` cannot
// see inside `./` actions either, so a Dependabot bump to an
// action.yml that left the job behind would pass it; this test fails.

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const WORKFLOWS = join(REPO_ROOT, '.github/workflows');
const LOCK_JOB = 'lock-local-deps';
const LOCAL = /^\.\/(\.github\/actions\/[\w.-]+)$/;
const NOT_REMOTE = /^(?:\.\/|docker:\/\/)/;

interface Step {
  uses?: string;
}
interface Job {
  if?: unknown;
  steps?: Step[];
}
interface Workflow {
  jobs?: Record<string, Job>;
}
interface Action {
  runs?: { steps?: Step[] };
}

const load = <T,>(path: string): T => yamlLoad(readFileSync(path, 'utf8')) as T;

// Remote refs a local action calls, following nested local actions.
function remoteDeps(actionDir: string, seen = new Set<string>()): Set<string> {
  const deps = new Set<string>();
  if (seen.has(actionDir)) return deps;
  seen.add(actionDir);
  for (const { uses } of load<Action>(join(REPO_ROOT, actionDir, 'action.yml')).runs?.steps ?? []) {
    if (!uses) continue;
    const local = LOCAL.exec(uses);
    if (local?.[1]) remoteDeps(local[1], seen).forEach((d) => deps.add(d));
    else if (!NOT_REMOTE.test(uses)) deps.add(uses);
  }
  return deps;
}

// With no .github/workflows directory yet, there is nothing to check.
const workflows = (existsSync(WORKFLOWS) ? readdirSync(WORKFLOWS) : [])
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ file: f, wf: load<Workflow>(join(WORKFLOWS, f)) }));

function needed(wf: Workflow): string[] {
  const deps = new Set<string>();
  for (const [name, job] of Object.entries(wf.jobs ?? {})) {
    if (name === LOCK_JOB) continue;
    for (const { uses } of job.steps ?? []) {
      const local = uses ? LOCAL.exec(uses) : null;
      if (local?.[1]) remoteDeps(local[1]).forEach((d) => deps.add(d));
    }
  }
  return [...deps].sort();
}

// Floors, so the per-workflow checks below cannot pass vacuously.
// Measured when the first workflows landed: 4 workflows, 2 of them
// (test-scripts, version-advisor) calling setup-build-env.
test('finds workflows whose composite actions call remote actions', () => {
  assert.ok(workflows.length >= 4);
  assert.ok(workflows.filter(({ wf }) => needed(wf).length > 0).length >= 2);
});

for (const { file, wf } of workflows) {
  const deps = needed(wf);
  const job = wf.jobs?.[LOCK_JOB];
  if (deps.length === 0) {
    test(`${file}: has no ${LOCK_JOB} job (its local actions call no remote actions)`, () => {
      assert.equal(job, undefined);
    });
    continue;
  }
  test(`${file}: ${LOCK_JOB} lists exactly the remote actions its local actions call`, () => {
    assert.ok(job, `add a never-run ${LOCK_JOB} job listing: ${deps.join(', ')}`);
    assert.equal(job.if, false, `${LOCK_JOB} must be \`if: false\``);
    const listed = (job.steps ?? []).map((s) => s.uses ?? '').sort();
    assert.deepEqual(listed, deps);
  });
}
