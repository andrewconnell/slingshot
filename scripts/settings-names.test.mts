import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { checkSettings, loadRepoInputs } from './settings-names/check.mts';

// The settings-names guard over the real .github/ tree. A failure lists every
// problem at once; fix the workflow or .github/settings-names.json.
// Convention: docs/ci-naming-conventions.md.

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');

test('repo settings follow docs/ci-naming-conventions.md', () => {
  const errors = checkSettings(loadRepoInputs(ROOT));
  assert.deepEqual(errors, [], `\n${errors.join('\n')}\n`);
});
