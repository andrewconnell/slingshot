---
number: "0003"
title: Release-gated deploys, nothing pending a version bump reaches production
status: Accepted
approval_date: 2026-12-12
---

# Release-gated deploys: nothing pending a version bump reaches production

## Context

### Problem

If a deploy fires on the merge of a feature PR, the product runs at the previous version while `main` already holds the change. If the deploy is skipped on the release commit, the release that describes the change never deploys. Whatever the product reports about itself, including its version, is then routinely wrong on `main`.

### Current State

- release-please and the deploy workflows both trigger off the same push to `main` and run concurrently. On the release commit, the new tag may not exist yet when a deploy job looks for it.
- A merge or tag created with `GITHUB_TOKEN` does not trigger workflows, so auto-merging release PRs cannot deploy them.
- Deploy workflows arrive with the Worker issues (#2 to #5). The gate is specified here so every one of them uses it.

### Goals

1. What is live is always at a released version, by construction rather than by convention.
1. Non-versioning changes (docs, chores) keep deploying continuously.
1. Every skipped or failed deploy says why in the job summary.

### Constraints & Considerations

- The gate must not depend on anything running concurrently with it.
- Checkout needs full history and `filter: blob:none` so the gate can walk a tag-to-HEAD range and read an old blob on demand.
- `actions/checkout` must precede any `./` composite action, and every composite `run` step needs `shell: bash`.

### Options Considered

**Option 1: accept the window and deploy on both commits.**

- Pros: tiny change; `main` stays continuously deployed.
- Cons: between the two merges production runs the previous version's number.

**Option 2: make releases the only deploy trigger (reusable workflows called from the release workflow).**

- Pros: reaches the same invariant from the other end.
- Cons: non-bumping commits never auto-deploy, so source can sit on `main` indefinitely; more caller plumbing and per-unit concurrency overhead.

**Option 3: ask GitHub whether a release PR is open.**

- Pros: reflects release-please's own state.
- Cons: races on every feature merge, because the deploy workflow starts before the release PR exists and waves the commit through.

**Option 4: a pending-bump gate over git history (chosen).**

- Summary: the product deploys only when it is not sitting on unreleased commits that would bump it. The release commit always deploys.
- Pros: an absolute invariant; non-bumping changes still deploy; depends on nothing running concurrently.
- Cons: the list of bumping types must agree with release-please's defaults; gated checkouts need full history; a pending bump holds deploys until the release PR merges.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 4 |
| Rationale | Closes the ordering window instead of labelling it, keeps continuous deployment for non-versioning changes, and races with nothing because it reads committed history. |
| Rejected Alternatives | Options 1 to 3, for the reasons above |
| Key Assumptions | Squash titles are honest Conventional Commits; a `slingshot@<version>` tag exists for the version in `.release-please-manifest.json`; release PRs are merged promptly |
| Implementation Outline | `.github/actions/check-pending-release`, `scripts/which-units.mts --pending`, the gate wired into every deploy workflow, a `force` dispatch input |
| Approval | 2026-12-12 |

### The rule order

For a trigger on `main`, in this order:

1. **Did the `version` field in the root `package.json` change in this push?** Deploy. This is the release commit.
1. **Else, is the `slingshot@<version>` tag for the manifest version missing?** Fail the job. The range to inspect cannot be computed.
1. **Else, do any commits since that tag bump the product?** Skip. A release is pending, and its release commit will deploy.
1. **Else** deploy.

The order is the design. On the release commit, release-please and the deploy workflow run concurrently, so the new tag may not exist yet when the deploy job asks. A tag-based check is untrustworthy on exactly the one commit that must always deploy. The first check is a pure two-tree diff of one JSON field (`git show <before>:package.json` against `HEAD`) and depends on no tag, API or other workflow. Putting a tag-based check first reintroduces the original defect intermittently, as a race.

The first check keys on the version field, not the file, because a feature commit can touch `package.json` to add a dependency without cutting anything.

The second check asks "is a bump pending?", not "did this push bump?". Otherwise a bumping commit followed by a non-bumping one lets the second ship the first at the old version.

### Failure behavior

- **Missing tag fails the job.** Deploying forfeits the invariant, and silently skipping blocks production with no signal.
- **A skip is loud.** The gate writes the pending bump level, the range base and the first bumping commit title to the job summary.
- **A release deploy lost to cancellation or a transient failure needs a `force` dispatch.** Deploy jobs set `cancel-in-progress: false`, but if the release deploy is lost, a later push does not self-heal it: the tag exists, so the gate sees no version change and finds the newer pending bump.
- **`force: true` is a `workflow_dispatch` input** and is unavailable to automatic triggers.
- **Tests and builds are never gated.** Only the deploy step waits.

## Consequences

Positive Impacts:

- Production always reports a released version.
- Non-bumping merges keep deploying.

Trade-Offs:

- While a bump is pending, every deploy waits. Merging the release PR is a prerequisite for shipping, not bookkeeping.
- Auto-merging release PRs is not an available mitigation, because a merge by `GITHUB_TOKEN` suppresses the deploy run.

Risks & Mitigations:

- The bumping-type list drifts from release-please's → a guard test and the release-title-pattern test check the config, and `which-units.mts` is the single resolver.
- A missing tag wedges deploys → the job fails red the same day, and the fix is to cut the missing release, not to bypass the gate.

Follow-Up Actions:

- Wire the gate into each deploy workflow as it is added (issues #2 to #5).

## Amendments

- 2026-12-27, issue [#38](https://github.com/andrewconnell/slingshot/issues/38): the product site is an exception. It publishes from `main` without this gate, because it is not part of the released product. See ADR [0031](0031-the-product-site-publishes-without-a-release-gate.md). The gate for the Workers is unchanged.

## References

- Release process: [`docs/build-code-release.md`](../build-code-release.md)
- Related ADRs: [0002](0002-one-release-unit-for-the-product.md), [0006](0006-tests-gate-prs-not-deploys.md), [0007](0007-least-privilege-workflows-and-zizmor.md)
