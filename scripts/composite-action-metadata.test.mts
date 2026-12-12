import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { load as yamlLoad } from 'js-yaml';

// Guard against expressions in composite action metadata.
//
// GitHub evaluates `${{ ... }}` expressions inside an action.yml's own
// metadata (name/description/inputs.*.description/outputs.*.description),
// not just inside its steps. In the andrewconnell.com repo, a cache
// action's description quoted `if: ${{ !cancelled() }}` as
// documentation, and `cancelled()` is not a valid function in that
// evaluation context, so GitHub refused to load the action at all:
// every job step that referenced it failed before running. `actionlint`
// (npm run lint:workflows) never catches this — it only lints
// .github/workflows/*.yml and reads a local action.yml solely to
// type-check `uses:` step input names, never its own metadata text.
// This test is the only local guard against a `${{` sequence creeping
// back into an action's documentation.

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const ACTIONS_DIR = join(REPO_ROOT, '.github', 'actions');

interface ActionIo {
  description?: unknown;
}
interface ActionDoc {
  description?: string;
  inputs?: Record<string, ActionIo | null>;
  outputs?: Record<string, ActionIo | null>;
}

// With no .github/actions directory yet, there is nothing to check.
const actionNames = existsSync(ACTIONS_DIR)
  ? readdirSync(ACTIONS_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
  : [];

for (const name of actionNames) {
  const path = join(ACTIONS_DIR, name, 'action.yml');
  const doc = yamlLoad(readFileSync(path, 'utf8')) as ActionDoc;

  test(`${name}/action.yml: top-level description has no expression`, () => {
    assert.ok(
      typeof doc.description === 'string' && doc.description.trim().length > 0,
      `${name}/action.yml is missing a top-level description`
    );
    assert.ok(
      !doc.description.includes('${{'),
      `${name}/action.yml description contains "\${{" — GitHub evaluates ` +
        'expressions in action metadata and rejects unsupported functions ' +
        '(e.g. cancelled()) at load time'
    );
  });

  for (const [ioKind, section] of [
    ['inputs', doc.inputs],
    ['outputs', doc.outputs],
  ]) {
    if (!section) continue;
    for (const [key, def] of Object.entries(section)) {
      if (!def || typeof def.description !== 'string') continue;

      test(`${name}/action.yml: ${ioKind}.${key}.description has no expression`, () => {
        assert.ok(
          !def.description.includes('${{'),
          `${name}/action.yml ${ioKind}.${key}.description contains "\${{" — ` +
            'expressions are evaluated in action metadata (unlike ' +
            'outputs.<name>.value, which legitimately uses them)'
        );
      });
    }
  }
}
