import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Guard for the pinning rule (ADR 0007): the repository only runs
// actions pinned to a full commit SHA, so GitHub refuses any job with
// a `uses:` on a tag or branch, and it says so only when that job
// starts. A tag-pinned action in a rarely-run workflow would go
// unnoticed until it ran.

const ROOTS = ['.github/workflows', '.github/actions'];

// Local actions (`./…`) and container images (`docker://…`) are not
// subject to the rule.
const EXEMPT = /^(?:\.\/|docker:\/\/)/;

// `owner/repo[/path]@<40 hex> # v<version>`: the comment keeps the
// release readable and is what Dependabot rewrites on a bump.
const PINNED = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d[\w.-]*$/;

function yamlFiles(dir: string): string[] {
  // A root that does not exist yet has nothing to check.
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => join(dir, f));
}

interface Use {
  where: string;
  ref: string;
}

function usesLines(): Use[] {
  const found: Use[] = [];
  for (const file of ROOTS.flatMap(yamlFiles)) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const m = /^\s*(?:-\s+)?uses:\s*(.+?)\s*$/.exec(line);
        if (m?.[1]) found.push({ where: `${file}:${i + 1}`, ref: m[1] });
      });
  }
  return found;
}

// Floors, so the pin check below cannot pass vacuously: a moved
// directory or a broken file walk would otherwise find nothing to
// check and report success. Measured when the first workflows landed
// (4 workflows, 20 `uses:` lines); raise them as workflows are added.
test('finds the workflows and composite actions to check', () => {
  assert.ok(yamlFiles('.github/workflows').length >= 4);
  assert.ok(usesLines().length >= 20);
});

test('every remote action is pinned to a full commit SHA with a version comment', () => {
  const unpinned = usesLines()
    .filter((u) => !EXEMPT.test(u.ref) && !PINNED.test(u.ref))
    .map((u) => `${u.where}  ${u.ref}`);
  assert.deepEqual(unpinned, []);
});
