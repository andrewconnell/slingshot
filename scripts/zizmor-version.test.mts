import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Guard for ADR 0007: zizmor is pinned twice — in package.json's
// `lint:workflows:security` (local, through uvx) and as the `version`
// input of the zizmor job in test-scripts.yml (CI, through
// zizmor-action). Dependabot bumps neither, and two versions disagree on
// which findings exist, so a run that passes locally could fail in CI.

const ROOT = join(import.meta.dirname, '..');

function localVersion(): string | undefined {
  const pkg: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const scripts = (pkg as { scripts?: Record<string, string> }).scripts ?? {};
  return /\bzizmor@(\d+\.\d+\.\d+)\b/.exec(scripts['lint:workflows:security'] ?? '')?.[1];
}

function ciVersion(): string | undefined {
  const wf = readFileSync(join(ROOT, '.github/workflows/test-scripts.yml'), 'utf8');
  const step = /uses: zizmorcore\/zizmor-action@[\s\S]*?\n\s+version:\s*['"]?(\d+\.\d+\.\d+)/.exec(wf);
  return step?.[1];
}

test('package.json pins an exact zizmor version', () => {
  assert.match(localVersion() ?? '', /^\d+\.\d+\.\d+$/);
});

test('the CI zizmor job pins an exact zizmor version', () => {
  assert.match(ciVersion() ?? '', /^\d+\.\d+\.\d+$/);
});

test('local and CI run the same zizmor version', () => {
  assert.equal(ciVersion(), localVersion());
});
