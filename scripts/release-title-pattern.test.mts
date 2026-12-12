import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression guard for release-please's title round trip.
//
// release-please must be able to re-parse its OWN generated release PR title
// when that PR merges — that is how it recovers the version and cuts the tag
// + GitHub release. If the reverse-parse fails it logs `Bad pull request
// title`, skips the tag, leaves the PR labelled `autorelease: pending`, and
// then re-finds and re-fails on that same PR on every later run. The release
// train stalls permanently, and because the workflow still reports `success`
// nothing surfaces as a failed check.
//
// The andrewconnell.com repo hit exactly that: its title pattern carried TWO
// bracket groups. The parser below escapes only the FIRST `[` and the FIRST
// `]` — `String.prototype.replace(string, string)` replaces a single
// occurrence — so the trailing group survived unescaped and compiled as a
// regex CHARACTER CLASS. The anchored pattern could then never match the
// title it had just generated.
//
// The bug is upstream and still unfixed in every published action release
// (v4, v4.4.0, v5.0.0 all ship the first-occurrence escaping; only
// release-please's unreleased `main` uses `/\[/g`). So we cannot upgrade our
// way out of it. This repo's rule is stricter than "at most one group": the
// pattern carries no bracket at all (docs/build-code-release.md, ADR 0003).

const CONFIG_PATH = 'release-please-config.json';

/**
 * Verbatim port of `generateMatchPattern` from the release-please build
 * bundled in googleapis/release-please-action@v4 (dist/index.js).
 *
 * Do NOT "clean this up" to use global replaces. The single-occurrence
 * `.replace('[', ...)` calls are the bug being guarded against; making them
 * global here would make this test pass while CI still breaks.
 */
function generateMatchPattern(pullRequestTitlePattern: string, componentNoSpace = false) {
  const DEFAULT = 'chore${scope}: release${component} ${version}';
  return new RegExp(
    `^${(pullRequestTitlePattern || DEFAULT)
      .replace('[', '\\[')
      .replace(']', '\\]')
      .replace('(', '\\(')
      .replace(')', '\\)')
      .replace('${scope}', '(\\((?<branch>[\\w-./]+)\\))?')
      .replace(
        '${component}',
        componentNoSpace === true
          ? '?(?<component>@?[\\w-./]*)?'
          : ' ?(?<component>@?[\\w-./]*)?'
      )
      .replace('${version}', 'v?(?<version>[0-9].*)')
      .replace('${branch}', '(?<branch>[\\w-./]+)?')}$`
  );
}

/** Render a title the way release-please does when it opens the PR. */
function renderTitle(pattern: string, component: string, version: string): string {
  return pattern
    .replace('${scope}', '')
    .replace('${component}', ` ${component}`)
    .replace('${version}', version)
    .replace('${branch}', '');
}

interface ReleasePackage {
  component: string;
  'pull-request-title-pattern': string;
}
const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as {
  packages: Record<string, ReleasePackage>;
};
const units = Object.entries(config.packages).map(([path, pkg]) => ({
  path,
  component: pkg.component,
  pattern: pkg['pull-request-title-pattern'],
}));

const SAMPLE_VERSIONS = ['1.0.0', '7.3.0', '10.20.30'];

test('every unit declares a pull-request-title-pattern', () => {
  assert.ok(units.length > 0, 'no packages found in release-please-config.json');
  for (const unit of units) {
    assert.equal(
      typeof unit.pattern,
      'string',
      `${unit.path} is missing pull-request-title-pattern`
    );
  }
});

// The core guard: generate -> parse round trip through the SHIPPED parser.
test('release PR titles round-trip through the shipped release-please parser', () => {
  for (const unit of units) {
    const regex = generateMatchPattern(unit.pattern);
    for (const version of SAMPLE_VERSIONS) {
      const title = renderTitle(unit.pattern, unit.component, version);
      const match = title.match(regex);

      assert.ok(
        match,
        `[${unit.component}] release-please cannot re-parse its own title.\n` +
          `  title : ${title}\n` +
          `  regex : ${regex.source}\n` +
          `  The tag and GitHub release would never be cut.`
      );
      assert.equal(
        match.groups?.version,
        version,
        `[${unit.component}] parsed the wrong version from ${title}`
      );
      assert.equal(
        match.groups?.component,
        unit.component,
        `[${unit.component}] parsed the wrong component from ${title}`
      );
    }
  }
});

// Direct statement of the constraint, so a future edit gets a precise failure
// message rather than only the round-trip's symptom. A release title
// never carries a skip marker such as `[skip ci]`: the release commit is
// the one commit that must deploy, and a marker in the title can be
// stripped by a hand edit, which makes the title unparseable and stalls
// the release train.
test('no title pattern contains a bracket', () => {
  for (const unit of units) {
    assert.ok(
      !unit.pattern.includes('['),
      `[${unit.component}] pattern contains '[': ${unit.pattern}\n` +
        `  The shipped parser escapes only the first bracket group, and a\n` +
        `  skip marker in a release title would skip the deploy on the\n` +
        `  release commit. Use 'chore: release\${component} \${version}'.`
    );
  }
});
