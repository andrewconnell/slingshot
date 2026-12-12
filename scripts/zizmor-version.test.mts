import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load as yamlLoad } from 'js-yaml';

// Guard for ADR 0007: zizmor is pinned twice — in package.json's
// `lint:workflows:security` (local, through uvx) and as the `version`
// input of the zizmor job in test-scripts.yml (CI, through
// zizmor-action). Dependabot bumps neither, and two versions disagree on
// which findings exist, so a run that passes locally could fail in CI.

const ROOT = join(import.meta.dirname, '..');
const WORKFLOW = '.github/workflows/test-scripts.yml';

function localVersion(): string | undefined {
  const pkg: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const scripts = (pkg as { scripts?: Record<string, string> }).scripts ?? {};
  return /\bzizmor@(\d+\.\d+\.\d+)\b/.exec(scripts['lint:workflows:security'] ?? '')?.[1];
}

function readWorkflow(): string {
  return readFileSync(join(ROOT, WORKFLOW), 'utf8');
}

interface Step {
  uses?: unknown;
  with?: { version?: unknown } | null;
}
interface Workflow {
  jobs?: Record<string, { steps?: Step[] } | null>;
}

/**
 * The `version` input of every zizmor-action step in the workflow, in
 * order. A step with no `version` yields undefined, which fails the
 * equality test below. Parses the YAML instead of matching text, so
 * the upload step and the gating step are each checked.
 */
function ciVersions(wf: string): (string | undefined)[] {
  const doc = yamlLoad(wf) as Workflow;
  return Object.values(doc.jobs ?? {})
    .flatMap((job) => job?.steps ?? [])
    .filter(
      (s) =>
        typeof s.uses === 'string' &&
        s.uses.startsWith('zizmorcore/zizmor-action@'),
    )
    .map((s) => {
      const v = s.with?.version;
      return v === undefined ? undefined : String(v);
    });
}

test('package.json pins an exact zizmor version', () => {
  assert.match(localVersion() ?? '', /^\d+\.\d+\.\d+$/);
});

test(`${WORKFLOW} has the upload step and the gating step`, () => {
  assert.ok(
    ciVersions(readWorkflow()).length >= 2,
    `expected at least 2 zizmor-action steps in ${WORKFLOW}`,
  );
});

test('every CI zizmor step runs the package.json zizmor version', () => {
  const local = localVersion();
  assert.ok(local !== undefined, 'package.json has no zizmor pin');
  const versions = ciVersions(readWorkflow());
  versions.forEach((v, i) => {
    assert.equal(v, local, `zizmor-action step ${i + 1} in ${WORKFLOW}`);
  });
});

test('a version drift in the gating step alone is caught', () => {
  const wf = readWorkflow();
  const gate = wf.lastIndexOf('zizmorcore/zizmor-action@');
  const drifted =
    wf.slice(0, gate) +
    wf.slice(gate).replace(/version: \S+/, 'version: 1.99.0');
  assert.ok(ciVersions(drifted).includes('1.99.0'));
});
