---
number: "0006"
title: Tests gate pull requests, not deploys
status: Accepted
approval_date: 2026-12-12
---

# Tests gate pull requests, not deploys

## Context

### Problem

Tests and coverage thresholds need a place to be enforced. A threshold inside a deploy workflow first fails after merge, when the bad change is already on `main`, and it can block the release commit that the release gate requires to deploy.

### Current State

- Deploys are release-gated (ADR [0003](0003-release-gated-deploys.md)): the release commit is the one commit that must deploy.
- The repo has two kinds of tests: repo tooling and guard tests under `scripts/` (`test-scripts.yml`), and the workspace packages' Vitest suites (`test-packages.yml`).

### Goals

1. A failing test or coverage drop is caught before merge, on the PR that caused it.
1. Coverage never blocks a deploy, least of all a release commit.
1. One stable check that can be made required.

### Constraints & Considerations

- A required check must always report, so the PR trigger cannot sit behind a path filter that skips the workflow entirely.
- The same tree already passed on the PR and on the push to `main`, so re-testing inside the deploy gains nothing.

### Options Considered

**Option 1: separate PR workflows for tests (chosen).**

- Summary: `test-scripts.yml` and `test-packages.yml` run on every PR and on pushes to `main`. Deploys run no coverage gate.
- Pros: failures land on the PR; deploys are never held by coverage; one roll-up check can be required.
- Cons: the PR and deploy paths can drift in what they run.

**Option 2: gate tests inside each deploy.**

- Pros: no new workflow.
- Cons: runs only after merge; a coverage dip can strand the release commit; nothing tests PRs.

**Option 3: both.**

- Pros: belt and braces.
- Cons: inherits Option 2's release-commit hazard for no gain.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Catches regressions before merge and keeps tests and coverage out of the release-gated deploy path |
| Rejected Alternatives | Option 2 (post-merge only, can strand a release commit); Option 3 (adds Option 2's hazard) |
| Key Assumptions | Making the roll-up check required is a repository setting |
| Implementation Outline | `test-scripts.yml` and `test-packages.yml`, `scripts/package-tests-coverage.test.mts` guarding that every workspace package is covered |
| Approval | 2026-12-12 |

The rules:

- **Tests run on pull requests and on pushes to `main`,** with the PR trigger unfiltered so the check always reports.
- **Deploy workflows run no coverage gate.** Build and test jobs are never gated by the release gate, and the release gate never waits on tests.
- **`scripts/package-tests-coverage.test.mts`** fails when a workspace package is missing from the package tests workflow, so a new package cannot silently go untested.

## Consequences

Positive Impacts:

- Regressions and coverage drops fail the PR that causes them.
- A release commit always deploys, whatever coverage says.

Trade-Offs:

- A new package must be listed where the guard test expects it.

Risks & Mitigations:

- A cancelled run on `main` leaves a push untested there → it was tested on its PR.

Follow-Up Actions:

- Add the roll-up checks as required checks in the repository's branch ruleset.

## Amendments

- 2026-12-27, issue [#38](https://github.com/andrewconnell/slingshot/issues/38): the product site is an exception. `test-site.yml` is path-filtered, so it is not a required check, and `site-pages.yml` type-checks and tests the site again before it publishes. The site has no release gate, so no release commit is held. See ADR [0031](0031-the-product-site-publishes-without-a-release-gate.md).

## References

- Related ADRs: [0003](0003-release-gated-deploys.md)
