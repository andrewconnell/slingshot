---
number: "0002"
title: One release unit for the product, release-please manifest mode
status: Accepted
approval_date: 2026-12-12
---

# One release unit for the product, release-please manifest mode

## Context

### Problem

The repo holds four packages (`core`, `redirect`, `admin`, `cli`). Releases need a version, a tag and a changelog, and deploys are gated on versions (ADR [0003](0003-release-gated-deploys.md)). The question is whether each package is its own release unit or the whole product is one.

### Current State

- The author's other repo versions each deployable unit separately, with the package name as the tag prefix, because its units are independent.
- Here the packages ship together: both Workers depend on `core`, and the CLI talks to the admin REST API that ships with them.
- release-please matches changed files by path prefix and has no dependency-aware release logic.

### Goals

1. Every change that affects a shipped artifact produces a version that describes it.
1. The release process stays the same as in the author's other repo: release-please in manifest mode, the release gate, one standing release PR.
1. No release logic that has to understand package dependencies.

### Constraints & Considerations

- A `core` change affects `redirect`, `admin` and `cli`. With one unit per package, a `core` commit would bump only `core` under path matching, so the Workers that consume it would deploy at a version that does not describe them, unless dependency-aware logic is added.
- Scoped npm names (`@andrewconnell/slingshot-<name>`) do not fit the "package name is the tag prefix" rule used elsewhere.
- Release PRs are merged by squash and the PR title decides the version.

### Options Considered

**Option 1: one release unit for the product (chosen).**

- Summary: component `slingshot`, root path `.`, tags `slingshot@x.y.z`, one version for all packages.
- Pros: no dependency-aware logic; one standing release PR; one gate; tags and changelog describe the product.
- Cons: a change to one package bumps the shared version; packages cannot be released independently.

**Option 2: one release unit per package.**

- Summary: each `packages/<name>` is its own unit with its own tag.
- Pros: independent versions.
- Cons: `core` changes need dependency-aware release logic that release-please's path matching lacks; scoped npm names don't fit the tag-prefix rule; more standing release PRs and more gate runs.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | The packages ship together, so they share one version. This avoids release logic that tracks which package depends on which, and keeps the release process and gate unchanged. |
| Rejected Alternatives | Option 2: needs dependency-aware release logic and fights the scoped npm names |
| Key Assumptions | The packages always deploy together; independent publishing is not needed. If the CLI is later published to npm on its own cadence, revisit this ADR. |
| Implementation Outline | `release-please-config.json` and `.release-please-manifest.json` with one package at `.`, `include-component-in-tag` with `tag-separator: "@"`, a GitHub App token for release-please |
| Approval | 2026-12-12 |

The rules:

- **One unit:** component `slingshot`, root `.`, tags `slingshot@x.y.z`, with the version in the root `package.json`.
- **Manifest mode.** release-please derives the bump from squash-merge Conventional Commit titles: `feat` is minor, `fix`, `perf` and `revert` are patch, `!` or `BREAKING CHANGE:` is major, and `chore`, `docs`, `refactor`, `style`, `test`, `ci` and `build` do not bump.
- **Squash-only merges.** The squash title comes from the PR title, `delete_branch_on_merge` is on, and the default workflow token is read-only because the repo is public.
- **A GitHub App token, not `GITHUB_TOKEN`,** runs release-please. A merge or tag made with `GITHUB_TOKEN` does not trigger other workflows, so the release commit would deploy nothing. The App requests only the permissions the job uses (Contents and Pull requests).
- **The release PR title carries no bracket group:** `chore: release${component} ${version}`. A guard test round-trips the pattern through the shipped parser.
- **Never retitle a release PR.** The title is how release-please recovers the version after the merge.

## Consequences

Positive Impacts:

- One version, one tag stream, one changelog, one standing release PR.
- The gate has a single unit to evaluate.

Trade-Offs:

- A change to a single package still bumps the shared version.
- Merging the standing release PR promptly matters, because it holds every deploy while a bump is pending.

Risks & Mitigations:

- release-please cannot re-parse a hand-edited release PR title and the train stalls silently → never retitle, and the title-pattern guard test keeps the pattern valid.
- The App token asks for a permission the App installation lacks and token creation fails → request only Contents and Pull requests.

Follow-Up Actions:

- Add the release-please config, manifest and workflow in the foundation work.

## References

- Related ADRs: [0003](0003-release-gated-deploys.md), [0009](0009-naming-conventions.md)
- Release process: [`docs/build-code-release.md`](../build-code-release.md)
