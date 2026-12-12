/**
 * Shared unit resolver (ADR 0002, ADR 0003).
 *
 * Maps changed paths to the owning versioned unit and predicts the version
 * each would move to, given a Conventional Commit title.
 *
 * `release-please-config.json` is the ONE source of truth for path→unit
 * ownership — this module reads it rather than keeping a second map. That is
 * why a folder rename flows through both advisor layers for free.
 *
 * CLI:
 *   node scripts/which-units.mts --base <ref> --head <ref> --title "<title>"
 *   node scripts/which-units.mts --check-paths
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const CONFIG_FILE = 'release-please-config.json';
const MANIFEST_FILE = '.release-please-manifest.json';

/**
 * Types that produce a release, and at what level. These are the four
 * VISIBLE default changelog sections (feat, fix, perf, revert) in the
 * `conventional-changelog-conventionalcommits` preset's type table — the
 * preset that release-please's `DefaultChangelogNotes.buildNotes` delegates
 * to when rendering release notes. (A separate, same-shaped table lives in
 * release-please's own `util/filter-commits.js`, but that one only feeds
 * the `changelog.json` artifact updater — not used by this config.)
 *
 * Types marked hidden in that type table — chore, docs, style, refactor,
 * test, build, ci — plus any unknown type render an
 * empty changelog, and release-please then skips the release outright
 * (strategies/base.js: `changelogEmpty` → return undefined). So "not in this
 * map" means "no release", not "patch by default".
 *
 * A breaking marker (`!` or BREAKING CHANGE:) overrides all of this and forces
 * major, because the breaking note renders regardless of type.
 *
 * Re-check this map against release-please's defaults on a major upgrade.
 */
const BUMPING_TYPES: Record<string, BumpLevel> = {
  feat: 'minor',
  fix: 'patch',
  perf: 'patch',
  revert: 'patch',
};

export type BumpLevel = 'patch' | 'minor' | 'major';

/** One versioned unit, as resolved from release-please-config.json. */
export interface Unit {
  path: string;
  component: string;
  excludePaths: string[];
}

/** `.release-please-manifest.json`: config path key → released version. */
export type Manifest = Record<string, string>;

export interface ParsedConventional {
  type: string;
  scope: string | null;
  breaking: boolean;
  subject: string;
}

export interface PlanEntry {
  component: string;
  from: string;
  to: string | null;
  level: BumpLevel;
}

export interface Plan {
  entries: PlanEntry[];
  affected: string[];
  parseError: boolean;
  nonBumpingType: string | null;
}

export interface CommitInfo {
  title: string;
  body: string;
  files: string[];
}

export interface PendingResult {
  pending: boolean;
  level?: BumpLevel;
  title?: string;
}

interface ReleasePleaseConfig {
  packages: Record<string, { component: string; 'exclude-paths'?: string[] }>;
}

export function loadUnits(configText: string): Unit[] {
  const cfg = JSON.parse(configText) as ReleasePleaseConfig;
  return Object.entries(cfg.packages).map(([path, pkg]) => ({
    path: path === '.' ? '' : path.replace(/\/$/, ''),
    component: pkg.component,
    excludePaths: (pkg['exclude-paths'] ?? []).map((e) => e.replace(/\/$/, '')),
  }));
}

export function isExcluded(file: string, excludePaths: string[]): boolean {
  // Directory-prefix only — mirrors release-please's own
  // util/commit-exclude.js `isRelevant`, which tests `file.indexOf(path + '/')
  // === 0` and has no equality arm. A root-level file entry (e.g. `README.md`)
  // therefore never excludes itself in release-please either; don't add an
  // `file === ex` arm here or this resolver will disagree with the engine.
  return excludePaths.some((ex) => file.startsWith(`${ex}/`));
}

export function pickOwner(file: string, units: Unit[]): Unit | null {
  const candidates = units
    .filter((u) => u.path === '' || file === u.path || file.startsWith(`${u.path}/`))
    .sort((a, b) => b.path.length - a.path.length);
  for (const u of candidates) {
    if (isExcluded(file, u.excludePaths)) continue;
    return u;
  }
  return null;
}

export function resolveUnits(files: string[], units: Unit[]): Unit[] {
  const hits = new Map<string, Unit>();
  for (const file of files) {
    const owner = pickOwner(file, units);
    if (owner) hits.set(owner.component, owner);
  }
  return [...hits.values()];
}

export function parseConventional(title: string | null | undefined): ParsedConventional | null {
  const m = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/.exec((title ?? '').trim());
  if (!m) return null;
  return { type: m[1]!, scope: m[2] ?? null, breaking: m[3] === '!', subject: m[4]! };
}

export function bumpLevel(
  parsed: ParsedConventional | null,
  body: string | null | undefined = '',
): BumpLevel | null {
  if (!parsed) return null;
  if (parsed.breaking || /^BREAKING[ -]CHANGE:/m.test(body ?? '')) return 'major';
  return BUMPING_TYPES[parsed.type] ?? null;
}

export function nextVersion(current: string, level: BumpLevel | null): string | null {
  if (!level) return null;
  const [maj, min, pat] = current.split('.').map(Number) as [number, number, number];
  if (level === 'major') return `${maj + 1}.0.0`;
  if (level === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

export function describePlan({
  files,
  title,
  body,
  units,
  manifest,
}: {
  files: string[];
  title: string | null | undefined;
  body?: string | null;
  units: Unit[];
  manifest: Manifest;
}): Plan {
  const affected = resolveUnits(files, units);
  const parsed = parseConventional(title);
  const level = bumpLevel(parsed, body);

  const versionOf = (component: string): string => {
    const unit = units.find((u) => u.component === component)!;
    const key = unit.path === '' ? '.' : unit.path;
    return manifest[key]!;
  };

  const entries = !level
    ? []
    : affected.map((u) => {
        const from = versionOf(u.component);
        return { component: u.component, from, to: nextVersion(from, level), level };
      });

  return {
    entries,
    affected: affected.map((u) => u.component),
    parseError: affected.length > 0 && parsed === null,
    nonBumpingType: affected.length > 0 && parsed !== null && !level ? parsed.type : null,
  };
}

export function renderComment(plan: Plan): string {
  if (plan.parseError) {
    return [
      '### 🔖 Version advisor',
      '',
      `⛔ This PR changes versionable paths (**${plan.affected.join('**, **')}**) but the title is not a Conventional Commit, so release-please would cut **nothing**.`,
      '',
      'Retitle as `type(scope): subject` — e.g. `fix(theme): 🐛 …`.',
    ].join('\n');
  }
  if (plan.affected.length === 0) {
    return ['### 🔖 Version advisor', '', 'No unit versions affected.'].join('\n');
  }
  if (plan.entries.length === 0) {
    return [
      '### 🔖 Version advisor',
      '',
      `Touches **${plan.affected.join('**, **')}**, but \`${plan.nonBumpingType}:\` does not bump. No version change on merge.`,
    ].join('\n');
  }
  // Deliberately phrased as a contribution, not a final version: `from` is
  // read off .release-please-manifest.json, which only advances when a
  // release PR merges, and `to` is computed from this PR's title alone.
  // release-please instead takes the MAX level across every commit not yet
  // released — a standing release PR can already be higher than `from`, and
  // this PR may land below the level that actually ships. Asserting a
  // specific `from → to` here would state a prediction as fact.
  const moves = plan.entries
    .map(
      (e) =>
        `- \`${e.component}\` contributes a **${e.level}** bump (currently ${e.from})`,
    )
    .join('\n');
  return [
    '### 🔖 Version advisor',
    '',
    '**This PR contributes:**',
    '',
    moves,
    '',
    '_A standing release PR for a unit above may already be higher — release-please takes the maximum level across all unreleased commits, not just this one._',
  ].join('\n');
}

/**
 * Config↔manifest key parity. A unit whose `release-please-config.json`
 * path has no matching key in `.release-please-manifest.json` (or vice
 * versa) isn't caught by `--check-paths`' existsSync check — the path can
 * exist on disk and still be missing from the manifest. Left unguarded,
 * `describePlan`'s `versionOf` reads `manifest[key]` as `undefined` and
 * `nextVersion(undefined, level)` throws `TypeError: Cannot read properties
 * of undefined (reading 'split')` deep inside the CLI — a crash that
 * `version-advisor.yml`'s `set +e` / non-zero-exit gate reports as "title is
 * not a Conventional Commit", which is the wrong diagnosis entirely.
 */
export function checkManifestParity(units: Unit[], manifest: Manifest): string[] {
  const problems: string[] = [];
  for (const u of units) {
    const key = u.path === '' ? '.' : u.path;
    if (!(key in manifest)) {
      problems.push(
        `${u.component} → config key "${key}" has no entry in .release-please-manifest.json`,
      );
    }
  }
  const unitKeys = new Set(units.map((u) => (u.path === '' ? '.' : u.path)));
  for (const key of Object.keys(manifest)) {
    if (!unitKeys.has(key)) {
      problems.push(
        `.release-please-manifest.json key "${key}" has no matching package in release-please-config.json`,
      );
    }
  }
  return problems;
}

/**
 * The release tag for a unit at its currently-released version. Shape follows
 * release-please-config.json: `include-component-in-tag`, `tag-separator: "@"`,
 * `include-v-in-tag: false` → `cf-cspsink@1.0.1`.
 *
 * `unitPath` is the value `loadUnits` produces — '' for the root unit, which
 * maps back to the manifest's '.' key.
 */
export function tagFor(unitPath: string, component: string, manifest: Manifest): string | null {
  const key = unitPath === '' ? '.' : unitPath;
  const version = manifest[key];
  return version ? `${component}@${version}` : null;
}

const BUMP_RANK: Record<BumpLevel, number> = { patch: 1, minor: 2, major: 3 };

/**
 * Does this unit sit on unreleased commits that would bump it?
 *
 * This is deliberately NOT "did the most recent push bump it". A bumping
 * commit followed by a non-bumping one would let the non-bumping commit ship
 * the bumping change at the old version — the leak this gate exists to close.
 * The question is always asked over the whole range since the unit's last
 * release tag.
 *
 * release-please itself takes the MAX bump level across every unreleased
 * commit (see `renderComment`'s comment above), not just the newest one or
 * the first match — a `feat:` two commits back still cuts a minor release
 * even if the tip of the range is a `fix:`. This scans the whole range and
 * returns the highest-ranked level found, along with the title of the
 * commit that produced it.
 *
 * `commits` are plain objects so this stays pure and testable without git.
 */
export function pendingBump({
  commits,
  component,
  units,
}: {
  commits: CommitInfo[];
  component: string;
  units: Unit[];
}): PendingResult {
  let best: { level: BumpLevel; title: string } | null = null;
  for (const c of commits) {
    const level = bumpLevel(parseConventional(c.title), c.body);
    if (!level) continue;
    const affected = resolveUnits(c.files, units);
    if (!affected.some((u) => u.component === component)) continue;
    if (!best || BUMP_RANK[level] > BUMP_RANK[best.level]) {
      best = { level, title: c.title };
    }
  }
  return best ? { pending: true, ...best } : { pending: false };
}

function arg(name: string): string | null | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : process.argv[i + 1];
}

function main(): void {
  const units = loadUnits(readFileSync(CONFIG_FILE, 'utf8'));

  if (process.argv.includes('--check-paths')) {
    const missing = units
      .filter((u) => u.path !== '' && !existsSync(u.path))
      .map((u) => `${u.component} → ${u.path}`);
    if (missing.length > 0) {
      console.error('release-please config points at paths that no longer exist:');
      for (const m of missing) console.error(`  ✗ ${m}`);
      console.error('\nA stale path key does not error in release-please — the unit');
      console.error('silently stops releasing. Update release-please-config.json and');
      console.error('.release-please-manifest.json (see docs/build-code-release.md).');
      process.exit(1);
    }

    const manifest = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'));
    const parityProblems = checkManifestParity(units, manifest);
    if (parityProblems.length > 0) {
      console.error('release-please-config.json and .release-please-manifest.json keys disagree:');
      for (const p of parityProblems) console.error(`  ✗ ${p}`);
      console.error('\nA missing manifest key crashes describePlan with a TypeError deep');
      console.error('inside nextVersion, not a clear message — fix the key mismatch above.');
      process.exit(1);
    }

    console.log(`✓ all ${units.length} configured unit paths exist`);
    console.log(`✓ config and manifest keys match for all ${units.length} units`);
    return;
  }

  if (process.argv.includes('--pending')) {
    const unitPath = arg('unit');
    if (!unitPath) {
      console.error('--pending requires --unit <release-please-config path key>');
      process.exit(2);
    }
    const lookup = unitPath === '.' ? '' : unitPath.replace(/\/$/, '');
    const unit = units.find((u) => u.path === lookup);
    if (!unit) {
      console.error(`no unit configured for path "${unitPath}"`);
      process.exit(2);
    }

    const manifest = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'));
    const tag = tagFor(unit.path, unit.component, manifest);
    if (!tag) {
      console.error(`no manifest entry for "${unitPath}"`);
      process.exit(2);
    }

    // Fail loud rather than guessing. A missing tag means the unit is
    // versioned on main but unreleased (ADR 0003) — deploying would forfeit the
    // invariant, and skipping would block production silently. Capture
    // stderr rather than discarding it (stdio: 'ignore' on the whole call
    // would hide the real cause — a shallow clone or an uninvocable git —
    // behind a misleading "does not exist" diagnosis).
    try {
      execFileSync('git', ['rev-parse', '--verify', `${tag}^{commit}`], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (e) {
      // reason: execFileSync errors carry an optional stderr Buffer
      const err = e as Error & { stderr?: Buffer };
      const detail = (err.stderr ? err.stderr.toString() : err.message || String(err)).trim();
      console.error(`could not verify tag ${tag}: ${detail}`);
      console.error('Cut the missing release before deploying (see ADR 0003).');
      process.exit(2);
    }

    const shas = execFileSync('git', ['rev-list', `${tag}..HEAD`], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter(Boolean);
    const commits = shas.map((sha) => ({
      title: execFileSync('git', ['show', '-s', '--format=%s', sha], { encoding: 'utf8' }).trim(),
      body: execFileSync('git', ['show', '-s', '--format=%b', sha], { encoding: 'utf8' }).trim(),
      // `git show --name-only` prints NO file list for a true merge commit
      // (it has two parents, so a plain diff is ambiguous) — a bumping merge
      // commit would silently resolve to zero affected units and the gate
      // would deploy when it should skip, the worst failure class here. This
      // repo squash-merges by convention, but `main` contains at least one
      // true merge, so the convention alone doesn't protect this walk.
      // `diff-tree -m --first-parent` resolves a merge the same way a normal
      // commit resolves against its single parent — diffing against the
      // first parent only — while remaining a no-op reformulation of `show`
      // for an ordinary, single-parent commit. `-M` is required for that
      // equivalence: `git show`/`git log` enable rename detection by
      // default (porcelain), but `git diff-tree` does not (plumbing) —
      // without `-M` a renamed file would list under both its old and new
      // path instead of collapsing to one entry, changing which units a
      // rename-only commit resolves to. Verified byte-for-byte identical
      // (modulo ordering) against `git show --name-only --format=` across
      // recent ordinary commits, including a large bulk-rename commit; a
      // true merge commit is the case `git show` cannot handle at all.
      files: execFileSync(
        'git',
        ['diff-tree', '-r', '-m', '-M', '--first-parent', '--no-commit-id', '--name-only', sha],
        { encoding: 'utf8' },
      )
        .trim()
        .split('\n')
        .filter(Boolean),
    }));

    const result = pendingBump({ commits, component: unit.component, units });
    console.log(
      JSON.stringify({ unit: unitPath, component: unit.component, base: tag, ...result })
    );
    return;
  }

  const base = arg('base') ?? 'main';
  const head = arg('head') ?? 'HEAD';
  const title = arg('title') ?? '';
  const body = arg('body') ?? '';

  const raw = execFileSync('git', ['diff', '--name-only', `${base}...${head}`], {
    encoding: 'utf8',
  }).trim();
  const files = raw ? raw.split('\n').filter(Boolean) : [];
  const manifest = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'));
  const plan = describePlan({ files, title, body, units, manifest });

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(plan, null, 2));
  } else {
    console.log(renderComment(plan));
  }
  if (plan.parseError) process.exit(1);
}

if (import.meta.main) {
  main();
}
