import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load as yamlLoad } from 'js-yaml';

// Forks have no release-please GitHub App, so without this guard the
// job fails at the token step on every push to their `main`.

const WORKFLOW = resolve(import.meta.dirname, '../.github/workflows/release-please.yml');

interface Workflow {
  jobs: Record<string, { if?: unknown }>;
}

const workflow = yamlLoad(readFileSync(WORKFLOW, 'utf8')) as Workflow;

test('release-please runs only where its App is configured', () => {
  assert.equal(workflow.jobs['release-please'].if, "vars.CI_RELEASE_PLEASE_APP_CLIENT_ID != ''");
});
