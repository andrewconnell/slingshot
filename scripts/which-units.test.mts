import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  loadUnits,
  isExcluded,
  pickOwner,
  resolveUnits,
  parseConventional,
  bumpLevel,
  nextVersion,
  describePlan,
  renderComment,
  checkManifestParity,
  tagFor,
  pendingBump,
} from './which-units.mts';

const units = loadUnits(readFileSync('release-please-config.json', 'utf8'));

// Fixture manifest for the version-arithmetic assertions below,
// deliberately NOT read from .release-please-manifest.json. That file's
// `.` entry advances the moment the release PR merges, which would break
// these assertions for a reason that is not a regression. Ownership tests
// and --check-paths still read the real release-please-config.json.
const manifest = { '.': '1.4.0' };

const bump = (title: string, files: string[], body = '') =>
  describePlan({ files, title, body, units, manifest });

test('reads exactly one component, slingshot, at the root', () => {
  assert.equal(units.length, 1);
  assert.equal(units[0]!.component, 'slingshot');
  assert.equal(units[0]!.path, '');
});

test('loadUnits reads the exclude-paths from the config', () => {
  assert.deepEqual([...units[0]!.excludePaths].sort(), ['.claude', '.superpowers', 'docs', 'site']);
});

test('isExcluded matches a directory prefix but not a partial name', () => {
  assert.equal(isExcluded('docs/adrs/x.md', ['docs']), true);
  assert.equal(isExcluded('docsify/file.ts', ['docs']), false);
});

test('isExcluded never matches a root file by equality (mirrors release-please)', () => {
  // release-please's commit-exclude.js `isRelevant` only tests
  // `file.indexOf(path + '/') === 0`; a bare file entry never excludes
  // itself. A file-equality arm here would make the advisor lie.
  assert.equal(isExcluded('CLAUDE.md', ['CLAUDE.md']), false);
  assert.equal(isExcluded('README.md', ['README.md']), false);
});

test('a root-level README.md change is owned by slingshot, not excluded', () => {
  assert.equal(pickOwner('README.md', units)?.component, 'slingshot');
  assert.equal(pickOwner('CLAUDE.md', units)?.component, 'slingshot');
});

test('package sources and root build files are owned by slingshot', () => {
  for (const f of ['packages/core/src/x.ts', 'package.json', '.github/workflows/ci.yml']) {
    assert.equal(pickOwner(f, units)?.component, 'slingshot', f);
  }
});

test('docs, .claude, .superpowers and site changes own nothing', () => {
  for (const f of ['docs/build-code-release.md', '.claude/settings.json', '.superpowers/x.md', 'site/src/main.tsx']) {
    assert.equal(pickOwner(f, units), null, f);
  }
});

test('resolveUnits dedupes to the single unit', () => {
  const affected = resolveUnits(
    ['packages/core/src/x.ts', 'packages/admin/src/y.ts', 'docs/x.md'],
    units,
  ).map((u) => u.component);
  assert.deepEqual(affected, ['slingshot']);
});

test('parseConventional extracts type, scope and breaking marker', () => {
  assert.deepEqual(parseConventional('feat(core): add thing'), {
    type: 'feat',
    scope: 'core',
    breaking: false,
    subject: 'add thing',
  });
  assert.equal(parseConventional('feat(core)!: drop old api')!.breaking, true);
  assert.equal(parseConventional('fix: plain')!.scope, null);
});

test('parseConventional tolerates the (PR #N) suffix squash-merge appends', () => {
  const parsed = parseConventional('fix(core): handle empty slug (PR #42)');
  assert.equal(parsed!.type, 'fix');
  assert.equal(parsed!.scope, 'core');
});

test('parseConventional returns null on a non-conventional title', () => {
  assert.equal(parseConventional('Update the thing'), null);
  assert.equal(parseConventional(''), null);
});

test('bumpLevel maps types to levels and honours breaking markers', () => {
  assert.equal(bumpLevel(parseConventional('feat: x')), 'minor');
  assert.equal(bumpLevel(parseConventional('fix: x')), 'patch');
  assert.equal(bumpLevel(parseConventional('perf: x')), 'patch');
  assert.equal(bumpLevel(parseConventional('feat!: x')), 'major');
  assert.equal(bumpLevel(parseConventional('feat: x'), 'BREAKING CHANGE: nope'), 'major');
});

test('bumpLevel returns null for types release-please does not bump', () => {
  for (const t of ['chore', 'docs', 'refactor', 'style', 'test', 'ci', 'build']) {
    assert.equal(bumpLevel(parseConventional(`${t}: x`)), null, t);
  }
});

test('nextVersion applies the level', () => {
  assert.equal(nextVersion('1.4.0', 'minor'), '1.5.0');
  assert.equal(nextVersion('1.4.0', 'patch'), '1.4.1');
  assert.equal(nextVersion('1.4.0', 'major'), '2.0.0');
  assert.equal(nextVersion('1.4.0', null), null);
});

test('feat: touching packages/core/src/x.ts is a minor bump', () => {
  const out = bump('feat: add thing', ['packages/core/src/x.ts']);
  assert.equal(out.parseError, false);
  assert.deepEqual(out.entries, [
    { component: 'slingshot', from: '1.4.0', to: '1.5.0', level: 'minor' },
  ]);
});

test('feat!: touching packages/core/src/x.ts is a major bump', () => {
  const out = bump('feat!: drop old api', ['packages/core/src/x.ts']);
  assert.deepEqual(out.entries, [
    { component: 'slingshot', from: '1.4.0', to: '2.0.0', level: 'major' },
  ]);
});

test('docs: touching docs/ bumps nothing', () => {
  const out = bump('docs: explain the gate', ['docs/build-code-release.md']);
  assert.deepEqual(out.entries, []);
  assert.deepEqual(out.affected, []);
});

test('fix: touching only docs/ bumps nothing (excluded path)', () => {
  const out = bump('fix: correct a typo', ['docs/build-code-release.md', 'docs/adrs/README.md']);
  assert.deepEqual(out.entries, []);
  assert.deepEqual(out.affected, []);
  assert.equal(out.parseError, false);
});

test('fix: touching docs/ and a package still bumps patch', () => {
  const out = bump('fix: handle empty slug', ['docs/x.md', 'packages/redirect/src/y.ts']);
  assert.equal(out.entries.length, 1);
  assert.equal(out.entries[0]!.level, 'patch');
});

test('docs: touching packages/ is a non-bumping type, not an error', () => {
  const out = bump('docs: jsdoc', ['packages/core/src/x.ts']);
  assert.deepEqual(out.entries, []);
  assert.equal(out.nonBumpingType, 'docs');
  assert.equal(out.parseError, false);
});

test('a non-conventional title touching packages/ is an error', () => {
  const out = bump('Update the components', ['packages/core/src/x.ts']);
  assert.equal(out.parseError, true);
  assert.equal(out.entries.length, 0);
});

test('a non-conventional title touching only docs/ is not an error', () => {
  assert.equal(bump('Update a doc', ['docs/x.md']).parseError, false);
});

test('renderComment describes a contribution, not a final version', () => {
  const comment = renderComment(bump('feat: add thing', ['packages/core/src/x.ts']));
  assert.match(comment, /contributes a \*\*minor\*\* bump/);
  assert.match(comment, /currently 1\.4\.0/);
  // must not assert a specific resulting version: release-please takes the
  // max level across all unreleased commits, which this advisor cannot see.
  assert.doesNotMatch(comment, /1\.5\.0/);
  assert.doesNotMatch(comment, /→/);
});

test('renderComment reports no unit versions affected', () => {
  const comment = renderComment(bump('docs: x', ['docs/x.md']));
  assert.match(comment, /No unit versions affected/);
});

test('renderComment reports the parse-error branch', () => {
  const comment = renderComment(bump('Update the components', ['packages/core/src/x.ts']));
  assert.match(comment, /is not a Conventional Commit/);
  assert.match(comment, /\*\*slingshot\*\*/);
  assert.match(comment, /e\.g\. `fix\(redirect\): handle trailing slash`/);
});

test('checkManifestParity is clean against the real config + manifest', () => {
  const realManifest = JSON.parse(readFileSync('.release-please-manifest.json', 'utf8'));
  assert.deepEqual(checkManifestParity(units, realManifest), []);
});

test('checkManifestParity names the unit missing from the manifest', () => {
  const problems = checkManifestParity(units, {});
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /slingshot/);
});

test('checkManifestParity names an orphaned manifest key', () => {
  const problems = checkManifestParity(units, { ...manifest, 'packages/nope': '1.0.0' });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /packages\/nope/);
});

test('tagFor uses the "." manifest key and builds slingshot@x.y.z', () => {
  assert.equal(tagFor('', 'slingshot', manifest), 'slingshot@1.4.0');
});

test('tagFor returns null when the manifest has no entry', () => {
  assert.equal(tagFor('packages/nope', 'nope', manifest), null);
});

test('pendingBump reports a pending bump for a bumping commit', () => {
  const commits = [{ title: 'fix: stamp version', body: '', files: ['packages/core/src/a.ts'] }];
  const result = pendingBump({ commits, component: 'slingshot', units });
  assert.equal(result.pending, true);
  assert.equal(result.level, 'patch');
  assert.equal(result.title, 'fix: stamp version');
});

test('pendingBump ignores non-bumping types', () => {
  const commits = [
    { title: 'chore: bump wrangler', body: '', files: ['package.json'] },
    { title: 'docs: tweak readme', body: '', files: ['README.md'] },
  ];
  assert.equal(pendingBump({ commits, component: 'slingshot', units }).pending, false);
});

test('pendingBump ignores a bumping commit that touches only docs/', () => {
  const commits = [{ title: 'feat: document it', body: '', files: ['docs/x.md'] }];
  assert.equal(pendingBump({ commits, component: 'slingshot', units }).pending, false);
});

test('pendingBump treats an empty range as not pending', () => {
  assert.equal(pendingBump({ commits: [], component: 'slingshot', units }).pending, false);
});

test('pendingBump honours a BREAKING CHANGE body as major', () => {
  const commits = [
    { title: 'fix: rework', body: 'BREAKING CHANGE: drops a param', files: ['packages/core/src/a.ts'] },
  ];
  assert.equal(pendingBump({ commits, component: 'slingshot', units }).level, 'major');
});

test('pendingBump returns the MAX level across the range, not the first match', () => {
  // Newest first, matching git rev-list order: the fix: is newer but the
  // feat: further back is what release-please would actually cut (minor).
  const commits = [
    { title: 'fix: patch bug', body: '', files: ['packages/core/src/a.ts'] },
    { title: 'feat: add feature', body: '', files: ['packages/core/src/a.ts'] },
  ];
  const result = pendingBump({ commits, component: 'slingshot', units });
  assert.equal(result.level, 'minor');
  assert.equal(result.title, 'feat: add feature');
});

// Regression guard for the "true merge commits are invisible" failure class.
// `git show --name-only --format=` prints NO file list for a merge commit
// (two parents make a plain diff ambiguous), so a bumping merge commit would
// resolve to zero affected units and the gate would deploy when it should
// skip. The `--pending` CLI path shells out to `git diff-tree -r -m -M
// --first-parent --no-commit-id --name-only` instead. This asserts that git
// behavior against a throwaway repo with a real merge commit.
test('git diff-tree -m --first-parent sees files on a true merge commit that git show misses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'which-units-'));
  try {
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
        { cwd: dir, encoding: 'utf8' },
      ).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'a.txt'), 'a');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    git('checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'b.txt'), 'b');
    git('add', '.');
    git('commit', '-q', '-m', 'side');
    git('checkout', '-q', 'main');
    writeFileSync(join(dir, 'c.txt'), 'c');
    git('add', '.');
    git('commit', '-q', '-m', 'main work');
    git('merge', '-q', '--no-ff', '-m', 'merge side', 'side');

    assert.equal(git('log', '-1', '--format=%P').split(' ').length, 2, 'must be a merge');
    assert.equal(git('show', '--name-only', '--format=', 'HEAD'), '');

    const files = git(
      'diff-tree', '-r', '-m', '-M', '--first-parent', '--no-commit-id', '--name-only', 'HEAD',
    )
      .split('\n')
      .filter(Boolean);
    // git lists the merge's changes against each parent, so the side
    // branch's file is always present (it may list more; never fewer).
    assert.ok(files.includes('b.txt'), `diff-tree listed: ${files.join(', ')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Regression guard for the exit-code contract: a missing tag must exit
// non-zero (2), and the composite action branches on that status. Uses a
// unit path that is structurally absent from release-please-config.json.
test('CLI --pending exits 2 for a unit with no matching config entry', () => {
  const result = spawnSync(
    process.execPath,
    ['scripts/which-units.mts', '--pending', '--unit', 'packages/does-not-exist'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /no unit configured for path/);
});

test('CLI --check-paths passes against the real config and manifest', () => {
  const result = spawnSync(process.execPath, ['scripts/which-units.mts', '--check-paths'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
});
